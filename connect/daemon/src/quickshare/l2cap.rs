//! Inbound BLE credit-based channels. The kernel handles L2CAP credits; Nearby
//! messages span arbitrary numbers of SEQPACKET records.
use super::{
    admission::PendingOffer,
    link_close::{Cause, CloseLog, Reason},
    rfcomm,
};
use andromeda_connect_quickshare::{coc, framing};
use socket2::SockRef;
use std::{
    ffi::OsStr,
    io,
    mem::{size_of, size_of_val},
    os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd},
    pin::Pin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    task::{ready, Context, Poll, Waker},
    time::Duration,
};
use tokio::{
    io::{
        self as aio, unix::AsyncFd, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt,
        DuplexStream, Interest, ReadBuf,
    },
    sync::{mpsc, oneshot, watch, OwnedSemaphorePermit},
    task::JoinHandle,
    time::{self, Instant},
};

// Linux Bluetooth socket ABI (bluetooth.h, l2cap.h).
const SOL_BLUETOOTH: libc::c_int = 274;
const BTPROTO_L2CAP: libc::c_int = 0;
const BT_SECURITY: libc::c_int = 4;
const BT_SECURITY_LOW: u8 = 1;
const BT_SNDMTU: libc::c_int = 12;
const BT_RCVMTU: libc::c_int = 13;
const BDADDR_LE_PUBLIC: u8 = 1;
const SOCK_FLAGS: libc::c_int = libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC;
const BACKLOG: libc::c_int = 4;
const SETUP_TIMEOUT: Duration = Duration::from_secs(5);
const READY_TIMEOUT: Duration = Duration::from_secs(1);
const MIN_LE_MTU: u16 = 672;
const MAX_RECEIVE_QUEUE: usize = 1024 * 1024;
static MTU_OVERRIDE: OnceLock<Option<u16>> = OnceLock::new();

pub(crate) fn init_mtu_override() {
    MTU_OVERRIDE.get_or_init(|| {
        let value = std::env::var_os("ANDROMEDA_CONNECT_L2CAP_MTU")?;
        let mtu = parse_mtu_override(&value);
        if mtu.is_none() {
            tracing::info!("quick share: l2cap mtu override ignored");
        }
        mtu
    });
}

fn parse_mtu_override(value: &OsStr) -> Option<u16> {
    let mtu = value.to_str()?.parse().ok()?;
    (mtu >= MIN_LE_MTU).then_some(mtu)
}

fn receive_queue_request(mtu: usize) -> usize {
    // Linux doubles SO_RCVBUF for bookkeeping. Allow eight SDUs plus overhead.
    mtu.saturating_mul(8).min(MAX_RECEIVE_QUEUE / 2)
}

fn raise_receive_queue(socket: &SockRef<'_>, mtu: u16) {
    let request = receive_queue_request(usize::from(mtu));
    if socket.recv_buffer_size().unwrap_or_default() < request.saturating_mul(2)
        && socket.set_recv_buffer_size(request).is_err()
    {
        tracing::info!("quick share: l2cap receive buffer override failed");
    }
}

#[repr(C)]
struct L2Addr {
    family: libc::sa_family_t,
    psm: u16,
    address: [u8; 6],
    cid: u16,
    address_type: u8,
}

pub(super) struct Listener {
    fd: AsyncFd<OwnedFd>,
    psm: u16,
    window: watch::Sender<()>,
}

impl Listener {
    pub fn bind(mut address: [u8; 6]) -> Result<Self, &'static str> {
        // SAFETY: socket returns a new owned descriptor or a negative error.
        let fd = owned(unsafe {
            libc::socket(
                libc::AF_BLUETOOTH,
                libc::SOCK_SEQPACKET | SOCK_FLAGS,
                BTPROTO_L2CAP,
            )
        })
        .map_err(|_| "socket")?;
        let raw = fd.as_raw_fd();
        // struct bt_security { level, key_size }
        let security = [BT_SECURITY_LOW, 0];
        // SAFETY: each pointer below refers to its live object for the stated length.
        check(unsafe {
            libc::setsockopt(
                raw,
                SOL_BLUETOOTH,
                BT_SECURITY,
                security.as_ptr().cast(),
                size_of_val(&security) as _,
            )
        })
        .map_err(|_| "security")?;
        address.reverse(); // bdaddr_t is stored least significant octet first.
        let mut local = L2Addr {
            family: libc::AF_BLUETOOTH as _,
            psm: 0,
            address,
            cid: 0,
            address_type: BDADDR_LE_PUBLIC,
        };
        let mut size = size_of::<L2Addr>() as libc::socklen_t;
        check(unsafe { libc::bind(raw, (&local as *const L2Addr).cast(), size) })
            .map_err(|_| "bind")?;
        if let Some(receive_mtu) = MTU_OVERRIDE.get().copied().flatten() {
            // The bound listener's receive MTU is inherited by incoming channels.
            // SAFETY: BT_RCVMTU expects a native-endian u16.
            if check(unsafe {
                libc::setsockopt(
                    raw,
                    SOL_BLUETOOTH,
                    BT_RCVMTU,
                    (&receive_mtu as *const u16).cast(),
                    size_of_val(&receive_mtu) as _,
                )
            })
            .is_err()
            {
                tracing::info!("quick share: l2cap receive mtu override failed");
            }
            raise_receive_queue(&SockRef::from(&fd), receive_mtu);
        }
        check(unsafe { libc::listen(raw, BACKLOG) }).map_err(|_| "listen")?;
        check(unsafe { libc::getsockname(raw, (&mut local as *mut L2Addr).cast(), &mut size) })
            .map_err(|_| "psm")?;
        let psm = u16::from_le(local.psm);
        if size as usize != size_of::<L2Addr>() || !(0x0080..=0x00ff).contains(&psm) {
            return Err("psm");
        }
        Ok(Self {
            fd: register(fd).map_err(|_| "readiness")?,
            psm,
            window: watch::channel(()).0,
        })
    }

    pub fn psm(&self) -> u16 {
        self.psm
    }

    pub async fn accept(&self) -> io::Result<Accepted> {
        tokio::task::consume_budget().await;
        let (fd, address, close) = readiness(&self.fd, Interest::READABLE, |fd| {
            // SAFETY: zero is valid for the integer fields and the kernel fills the address.
            let mut remote: L2Addr = unsafe { std::mem::zeroed() };
            let mut size = size_of::<L2Addr>() as libc::socklen_t;
            let accepted = owned(unsafe {
                libc::accept4(
                    fd,
                    (&mut remote as *mut L2Addr).cast(),
                    &mut size,
                    SOCK_FLAGS,
                )
            })?;
            let close = CloseLog::new("l2cap");
            if size as usize != size_of::<L2Addr>()
                || i32::from(remote.family) != libc::AF_BLUETOOTH
            {
                close.cause.record(Reason::SetupError);
                return Err(invalid());
            }
            remote.address.reverse();
            Ok((accepted, remote.address, close))
        })
        .await?;
        let accepted_at = Instant::now();
        let socket = SockRef::from(&fd);
        if let Some(receive_mtu) = MTU_OVERRIDE.get().copied().flatten() {
            // Linux initializes an L2CAP child's receive queue independently of its parent.
            raise_receive_queue(&socket, receive_mtu);
        }
        let receive_mtu = mtu(&fd, BT_RCVMTU);
        let send_mtu = mtu(&fd, BT_SNDMTU);
        // A zero value marks an option the kernel could not report for this link.
        let rx = receive_mtu.as_ref().copied().unwrap_or_default();
        let tx = send_mtu.as_ref().copied().unwrap_or_default();
        let rcvbuf = socket.recv_buffer_size().unwrap_or_default();
        tracing::info!("quick share: l2cap link mtu rx {rx} tx {tx} rcvbuf {rcvbuf}");
        Ok(Accepted {
            fd,
            address,
            accepted_at,
            window: self.window.subscribe(),
            close,
            mtus: receive_mtu.and_then(|rx| send_mtu.map(|tx| (rx, tx))),
        })
    }
}

pub(super) struct Accepted {
    fd: OwnedFd,
    pub address: [u8; 6],
    accepted_at: Instant,
    window: watch::Receiver<()>,
    close: CloseLog,
    mtus: io::Result<(usize, usize)>,
}

impl Accepted {
    pub async fn setup(self, link: rfcomm::Link) -> io::Result<Stream> {
        let (receive_mtu, send_mtu) = self
            .mtus
            .inspect_err(|_| self.close.cause.record(Reason::SetupError))?;
        let socket = SeqPacket::new(self.fd, send_mtu, self.close)?;
        Stream::setup_in_window(socket, receive_mtu, link, self.accepted_at, self.window).await
    }
}

pub(super) struct Incoming {
    pub accepted: Accepted,
    pub pending: PendingOffer,
    pub permit: OwnedSemaphorePermit,
    pub link: rfcomm::Link,
    pub id: [u8; 4],
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid Quick Share CoC message",
    )
}

fn protocol(error: andromeda_connect_quickshare::Error) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error)
}

fn check(result: libc::c_int) -> io::Result<()> {
    if result < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn owned(fd: RawFd) -> io::Result<OwnedFd> {
    check(fd)?;
    // SAFETY: callers pass a new descriptor from socket or accept4.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn register(fd: OwnedFd) -> io::Result<AsyncFd<OwnedFd>> {
    // SAFETY: these descriptors are nonblocking and exclusively owned by AsyncFd.
    Ok(unsafe { AsyncFd::register(fd)? })
}

async fn readiness<T>(
    fd: &AsyncFd<OwnedFd>,
    interest: Interest,
    mut io: impl FnMut(RawFd) -> io::Result<T>,
) -> io::Result<T> {
    loop {
        match fd.async_io(interest, |fd| io(fd.as_raw_fd())).await {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => return result,
        }
    }
}

fn mtu(fd: &OwnedFd, option: libc::c_int) -> io::Result<usize> {
    let mut mtu = 0u16;
    let mut size = size_of::<u16>() as libc::socklen_t;
    // SAFETY: getsockopt receives a matching writable buffer and in/out length.
    check(unsafe {
        libc::getsockopt(
            fd.as_raw_fd(),
            SOL_BLUETOOTH,
            option,
            (&mut mtu as *mut u16).cast(),
            &mut size,
        )
    })?;
    if size as usize != size_of::<u16>() || mtu == 0 {
        return Err(invalid());
    }
    Ok(usize::from(mtu))
}

struct SeqPacket {
    fd: AsyncFd<OwnedFd>,
    send_mtu: usize,
    close: CloseLog,
}
impl SeqPacket {
    fn new(fd: OwnedFd, send_mtu: usize, close: CloseLog) -> io::Result<Self> {
        Ok(Self {
            fd: register(fd).inspect_err(|_| close.cause.record(Reason::SetupError))?,
            send_mtu,
            close,
        })
    }

    async fn receive(&self, buffer: &mut [u8]) -> io::Result<usize> {
        readiness(&self.fd, Interest::READABLE, |fd| {
            let mut iov = libc::iovec {
                iov_base: buffer.as_mut_ptr().cast(),
                iov_len: buffer.len(),
            };
            // SAFETY: a zeroed msghdr supplies null pointers for unused name and control buffers.
            let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
            msg.msg_iov = &mut iov;
            msg.msg_iovlen = 1;
            // SAFETY: msg and its one writable iov are live throughout recvmsg.
            let count = unsafe { libc::recvmsg(fd, &mut msg, 0) };
            let count = usize::try_from(count).map_err(|_| io::Error::last_os_error())?;
            self.close.record_stats(|stats| {
                stats.in_bytes = stats.in_bytes.saturating_add(count as u64);
            });
            if msg.msg_flags & libc::MSG_TRUNC != 0 {
                self.close.cause.record(Reason::TruncatedSdu);
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "truncated CoC SDU",
                ));
            }
            if count == 0 {
                return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
            }
            Ok(count)
        })
        .await
        .inspect_err(|error| self.close.cause.record(Reason::read(error)))
    }

    async fn send(&self, message: &[u8]) -> io::Result<()> {
        for sdu in message.chunks(self.send_mtu) {
            readiness(&self.fd, Interest::WRITABLE, |fd| {
                // SAFETY: the fd and readable SDU slice remain live throughout write.
                // Rust ignores SIGPIPE, so a closed socket returns EPIPE.
                let count = unsafe { libc::write(fd, sdu.as_ptr().cast(), sdu.len()) };
                let count = usize::try_from(count).map_err(|_| io::Error::last_os_error())?;
                self.close.record_stats(|stats| {
                    stats.out_bytes = stats.out_bytes.saturating_add(count as u64);
                });
                if count != sdu.len() {
                    return Err(io::Error::from(io::ErrorKind::WriteZero));
                }
                Ok(())
            })
            .await
            .inspect_err(|_| self.close.cause.record(Reason::WriteError))?;
        }
        if !message.is_empty() {
            self.close.record_stats(|stats| {
                stats.out_frames = stats.out_frames.saturating_add(1);
            });
        }
        Ok(())
    }
}

struct Records {
    sdu: Vec<u8>,
    start: usize,
    end: usize,
}
impl Records {
    fn new(receive_mtu: usize) -> Self {
        Self {
            sdu: vec![0; receive_mtu],
            start: 0,
            end: 0,
        }
    }

    async fn bytes(&mut self, socket: &SeqPacket) -> io::Result<&[u8]> {
        if self.start == self.end {
            self.end = socket.receive(&mut self.sdu).await?;
            self.start = 0;
        }
        self.sdu.get(self.start..self.end).ok_or_else(invalid)
    }
}

struct Reader {
    records: Records,
    decoder: coc::Decoder,
    frame_size: usize,
}
impl Reader {
    async fn next(
        &mut self,
        socket: &SeqPacket,
        maximum: impl Fn() -> usize,
    ) -> io::Result<coc::Packet> {
        loop {
            let mut bytes = self.records.bytes(socket).await?;
            let original = bytes.len();
            let packet = self.decoder.next(&mut bytes, maximum()).map_err(|error| {
                socket.close.cause.record(Reason::decoder(error));
                protocol(error.into())
            })?;
            let consumed = original.saturating_sub(bytes.len());
            self.records.start = self.records.start.saturating_add(consumed);
            self.frame_size = self.frame_size.saturating_add(consumed);
            if let Some(packet) = packet {
                // A data-length event is the point to ACK, partway through a frame.
                if !matches!(packet, coc::Packet::DataLength(_)) {
                    let size = std::mem::take(&mut self.frame_size);
                    socket
                        .close
                        .record_stats(|stats| stats.received_frame(size));
                }
                return Ok(packet);
            }
        }
    }

    fn unexpected(socket: &SeqPacket, packet: coc::Packet) -> io::Error {
        let reason = match packet {
            coc::Packet::Request => Reason::BadFrame("unexpected request"),
            coc::Packet::Introduction => Reason::BadFrame("unexpected introduction"),
            coc::Packet::Disconnect => Reason::PeerDisconnect,
            coc::Packet::Ack => Reason::BadFrame("unexpected ack"),
            coc::Packet::DataLength(_) => Reason::BadFrame("unexpected data-length"),
            coc::Packet::Data(_) => Reason::BadFrame("unexpected data"),
        };
        socket.close.cause.record(reason);
        invalid()
    }
}

type Ack = (Vec<u8>, oneshot::Sender<()>);

#[derive(Clone, Default)]
pub(super) struct FrameLimit(Arc<AtomicBool>);

impl FrameLimit {
    pub(super) fn enable_encrypted_frames(&self) {
        self.0.store(true, Ordering::Release);
    }

    fn maximum(&self) -> usize {
        if self.0.load(Ordering::Acquire) {
            framing::MAX_FRAME
        } else {
            framing::MAX_CLEARTEXT_FRAME
        }
    }
}

async fn forward(
    socket: &SeqPacket,
    mut reader: Reader,
    mut session: impl AsyncWrite + Unpin,
    first: Vec<u8>,
    acks: mpsc::Sender<Ack>,
    limit: FrameLimit,
) -> io::Result<()> {
    let mut frame = first;
    loop {
        session
            .write_u32(u32::try_from(frame.len()).map_err(|_| invalid())?)
            .await?;
        session.write_all(&frame).await?;
        frame = loop {
            tokio::task::consume_budget().await;
            match reader.next(socket, || limit.maximum()).await? {
                coc::Packet::DataLength(size) => {
                    let ack = coc::ack(size).map_err(protocol)?;
                    let (sent, done) = oneshot::channel();
                    acks.send((ack, sent))
                        .await
                        .map_err(|_| io::ErrorKind::BrokenPipe)?;
                    done.await.map_err(|_| io::ErrorKind::BrokenPipe)?;
                }
                coc::Packet::Data(frame) => break frame,
                coc::Packet::Ack => (),
                coc::Packet::Disconnect => {
                    socket.close.cause.record(Reason::PeerDisconnect);
                    return Ok(());
                }
                packet => return Err(Reader::unexpected(socket, packet)),
            }
        };
    }
}

async fn read_frame(session: &mut (impl AsyncRead + Unpin)) -> io::Result<Vec<u8>> {
    let size = framing::length(session.read_u32().await?.to_be_bytes()).map_err(protocol)?;
    let mut frame = vec![0; size];
    session.read_exact(&mut frame).await?;
    Ok(frame)
}

async fn transmit(
    socket: &SeqPacket,
    mut session: impl AsyncRead + Unpin,
    mut acks: mpsc::Receiver<Ack>,
    progress: &Mutex<WriteProgress>,
) -> io::Result<()> {
    loop {
        // An ACK may arrive while reading a partial session write. Keep that
        // read future alive, and serialize complete CoC messages on the socket.
        let frame = read_frame(&mut session);
        tokio::pin!(frame);
        let frame = loop {
            tokio::select! {
                biased;
                Some((ack, sent)) = acks.recv() => {
                    socket.send(&ack).await?;
                    let _ = sent.send(());
                },
                frame = &mut frame => break frame?,
            }
        };
        socket.send(&coc::data(&frame).map_err(protocol)?).await?;
        update_progress(progress, |state| {
            state.sent = state
                .sent
                .saturating_add(frame.len() as u64)
                .saturating_add(4);
        });
    }
}

#[derive(Default)]
struct WriteProgress {
    sent: u64,
    closed: bool,
    waiter: Option<Waker>,
}

fn update_progress(progress: &Mutex<WriteProgress>, update: impl FnOnce(&mut WriteProgress)) {
    let waiter = progress.lock().ok().and_then(|mut state| {
        update(&mut state);
        state.waiter.take()
    });
    if let Some(waiter) = waiter {
        waiter.wake();
    }
}

pub(super) struct Stream {
    pipe: DuplexStream,
    bridge: JoinHandle<()>,
    written: u64,
    progress: Arc<Mutex<WriteProgress>>,
    cause: Cause,
    frame_limit: FrameLimit,
}
impl Stream {
    pub fn close_cause(&self) -> Cause {
        self.cause.clone()
    }

    pub fn frame_limit(&self) -> FrameLimit {
        self.frame_limit.clone()
    }

    async fn setup_in_window(
        socket: SeqPacket,
        receive_mtu: usize,
        link: rfcomm::Link,
        accepted_at: Instant,
        mut window: watch::Receiver<()>,
    ) -> io::Result<Self> {
        let deadline = accepted_at.checked_add(SETUP_TIMEOUT).ok_or_else(invalid)?;
        let (reader, first) = tokio::select! {
            biased;
            _ = window.changed() => Err(io::Error::from(io::ErrorKind::ConnectionAborted)),
            _ = time::sleep_until(deadline) => {
                socket.close.cause.record(Reason::SetupTimeout);
                Err(io::Error::from(io::ErrorKind::TimedOut))
            },
            result = Self::handshake(&socket, receive_mtu) => result,
        }?;
        Ok(Self::start(socket, link, reader, first))
    }

    #[cfg(test)]
    async fn setup(socket: SeqPacket, receive_mtu: usize, link: rfcomm::Link) -> io::Result<Self> {
        let (reader, first) = Self::handshake(&socket, receive_mtu).await?;
        Ok(Self::start(socket, link, reader, first))
    }

    async fn handshake(socket: &SeqPacket, receive_mtu: usize) -> io::Result<(Reader, Vec<u8>)> {
        let max = || framing::MAX_CLEARTEXT_FRAME;
        let mut reader = Reader {
            records: Records::new(receive_mtu),
            decoder: coc::Decoder::default(),
            frame_size: 0,
        };
        let request = reader.next(socket, max).await?;
        if request != coc::Packet::Request {
            return Err(Reader::unexpected(socket, request));
        }
        time::timeout(READY_TIMEOUT, socket.send(&coc::READY))
            .await
            .inspect_err(|_| socket.close.cause.record(Reason::SetupTimeout))??;
        let introduction = reader.next(socket, max).await?;
        if introduction != coc::Packet::Introduction {
            return Err(Reader::unexpected(socket, introduction));
        }
        let length = reader.next(socket, max).await?;
        let coc::Packet::DataLength(size) = length else {
            return Err(Reader::unexpected(socket, length));
        };
        socket.send(&coc::ack(size).map_err(protocol)?).await?;
        let data = reader.next(socket, max).await?;
        let coc::Packet::Data(first) = data else {
            return Err(Reader::unexpected(socket, data));
        };
        Ok((reader, first))
    }

    fn start(socket: SeqPacket, link: rfcomm::Link, reader: Reader, first: Vec<u8>) -> Self {
        let (pipe, peer) = aio::duplex(16 * 1024);
        let progress = Arc::new(Mutex::new(WriteProgress::default()));
        let sent = progress.clone();
        let cause = socket.close.cause.clone();
        let frame_limit = FrameLimit::default();
        let limit = frame_limit.clone();
        let bridge = tokio::spawn(async move {
            let _link = link;
            let (rx, tx) = aio::split(peer);
            let (acks, responses) = mpsc::channel(1);
            // Close both directions when the transport, session or old
            // channel after an upgrade goes away.
            tokio::select! {
                // Errors on the socket have already recorded their cause.
                result = forward(&socket, reader, tx, first, acks, limit) => {
                    if result.is_err() {
                        socket.close.cause.record(Reason::SessionError("forward"));
                    }
                },
                result = transmit(&socket, rx, responses, &sent) => {
                    let reason = match result {
                        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Reason::SessionEnded,
                        Err(error) if error.kind() == io::ErrorKind::InvalidData => Reason::outgoing(&error),
                        _ => Reason::SessionError("transmit"),
                    };
                    socket.close.cause.record(reason);
                },
            }
            drop(socket);
            update_progress(&sent, |state| state.closed = true);
        });
        Self {
            pipe,
            bridge,
            written: 0,
            progress,
            cause,
            frame_limit,
        }
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.bridge.abort();
    }
}
impl AsyncRead for Stream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.pipe).poll_read(cx, buffer)
    }
}
impl AsyncWrite for Stream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let count = ready!(Pin::new(&mut self.pipe).poll_write(cx, bytes))?;
        self.written = self.written.saturating_add(count as u64);
        Poll::Ready(Ok(count))
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        // A flushed frame has reached the socket, including its final SDU.
        // Session handoff may close this stream immediately after a flush.
        let mut state = self
            .progress
            .lock()
            .map_err(|_| io::Error::other("CoC write state"))?;
        if state.sent >= self.written {
            Poll::Ready(Ok(()))
        } else if state.closed {
            Poll::Ready(Err(io::Error::from(io::ErrorKind::BrokenPipe)))
        } else {
            state.waiter = Some(cx.waker().clone());
            Poll::Pending
        }
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        ready!(self.as_mut().poll_flush(cx))?;
        Pin::new(&mut self.pipe).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quickshare::{
        admission::{IncomingLimit, PeerKey},
        outbound::{self, Payload, Upload},
        session, Action, Event,
    };
    use andromeda_connect_quickshare::endpoint::Endpoint;
    use std::os::unix::ffi::OsStrExt;

    const MTU: usize = 127;
    const REQUEST: &[u8] = b"\0\0\0\x01\x03";
    const INTRO: &[u8] = b"\0\0\0\x26\0\0\0\x08\x01\x12\x1f\x0a\x03\xfc\x9f\x5e\x10\x02\x1a\x16\x31\x48\x7a\x6e\x46\x4d\x78\x79\x41\x76\x61\x54\x54\x64\x64\x75\x67\x56\x77\x4c\x4c\x77";
    const DISCONNECT: &[u8] = b"\0\0\0\x0c\0\0\0\x08\x02\x1a\x05\x0a\x03\xfc\x9f\x5e";

    fn pair() -> (SeqPacket, SeqPacket) {
        pair_with_mtu(MTU)
    }

    fn pair_with_mtu(mtu: usize) -> (SeqPacket, SeqPacket) {
        let mut fds = [-1; 2];
        // SAFETY: fds holds two writable descriptors. socketpair initializes both.
        check(unsafe {
            libc::socketpair(
                libc::AF_UNIX,
                libc::SOCK_SEQPACKET | SOCK_FLAGS,
                0,
                fds.as_mut_ptr(),
            )
        })
        .unwrap();
        let [local, peer] =
            fds.map(|fd| SeqPacket::new(owned(fd).unwrap(), mtu, CloseLog::new("l2cap")).unwrap());
        (local, peer)
    }

    fn ack(size: usize) -> Vec<u8> {
        let mut varint = Vec::new();
        prost::encoding::encode_varint(size as u64, &mut varint);
        let mut bytes = vec![
            0,
            0,
            0,
            13 + varint.len() as u8,
            0,
            0,
            0,
            8,
            3,
            0x22,
            6 + varint.len() as u8,
            0x0a,
            3,
            0xfc,
            0x9f,
            0x5e,
            0x10,
        ];
        bytes.extend(varint);
        bytes
    }

    fn wrap(frame: &[u8]) -> Vec<u8> {
        let size = frame.len() as u32;
        [
            &(size + 7).to_be_bytes()[..],
            b"\xfc\x9f\x5e",
            &size.to_be_bytes(),
            frame,
        ]
        .concat()
    }

    async fn read_bytes(
        socket: &SeqPacket,
        records: &mut Records,
        mut dest: &mut [u8],
    ) -> io::Result<()> {
        while !dest.is_empty() {
            let bytes = records.bytes(socket).await?;
            let count = bytes.len().min(dest.len());
            let (write, remaining) = dest.split_at_mut(count);
            write.copy_from_slice(&bytes[..count]);
            records.start += count;
            dest = remaining;
        }
        Ok(())
    }

    #[test]
    fn mtu_override_accepts_only_in_range_integers() {
        for (value, mtu) in [("672", 672), ("8192", 8192), ("65535", u16::MAX)] {
            assert_eq!(parse_mtu_override(OsStr::new(value)), Some(mtu));
        }
        for value in ["", "0", "671", "-672", "65536", "8192.0", " 8192", "mtu"] {
            assert_eq!(parse_mtu_override(OsStr::new(value)), None, "{value:?}");
        }
        assert_eq!(parse_mtu_override(OsStr::from_bytes(b"\xff")), None);
    }

    #[test]
    fn receive_buffers_follow_mtu_and_queue_cap() {
        assert_eq!(receive_queue_request(672), 5376);
        assert_eq!(receive_queue_request(65_535) * 2, 1_048_560);
        assert_eq!(receive_queue_request(usize::MAX) * 2, 1_048_576);
        assert_eq!(Records::new(672).sdu.len(), 672);
        assert_eq!(Records::new(65_535).sdu.len(), 65_535);
    }

    #[tokio::test]
    async fn truncation_fails_setup() {
        let (socket, mut peer) = pair();
        let cause = socket.close.cause.clone();
        peer.send_mtu = MTU * 2;
        let mut oversized = REQUEST.to_vec();
        oversized.resize(MTU + 1, 0);
        peer.send(&oversized).await.unwrap();
        let links = rfcomm::Links::default();
        let result = Stream::setup(socket, MTU, links.opened()).await;
        assert!(
            matches!(result, Err(error) if error.kind() == io::ErrorKind::InvalidData && error.to_string() == "truncated CoC SDU")
        );
        assert_eq!(*links.subscribe().borrow(), 0);
        assert_eq!(cause.reason(), Reason::TruncatedSdu);
    }

    #[tokio::test]
    async fn setup_classifies_peer_eof_and_invalid_frames() {
        for (bytes, reason) in [
            (&[][..], "peer-eof"),
            (b"\0\0\0\x01\x17", "bad-frame: command"),
            (b"\xff\xff\xff\xff", "oversized-frame in"),
            (b"\0\0\0\x05\0\0\0\x08\x04", "bad-frame: control-kind 4"),
            (INTRO, "bad-frame: unexpected introduction"),
            (DISCONNECT, "peer-disconnect"),
        ] {
            let (socket, peer) = pair();
            let cause = socket.close.cause.clone();
            peer.send(bytes).await.unwrap();
            drop(peer);
            assert!(
                Stream::setup(socket, MTU, rfcomm::Links::default().opened())
                    .await
                    .is_err()
            );
            assert_eq!(cause.reason().to_string(), reason);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn setup_expires_from_accept_and_stops_when_window_closes() {
        let links = rfcomm::Links::default();
        for close_window in [false, true] {
            let (socket, _peer) = pair();
            let cause = socket.close.cause.clone();
            let (window, open) = watch::channel(());
            let accepted_at = Instant::now();
            time::advance(Duration::from_secs(4)).await;
            let expected = if close_window {
                drop(window);
                io::ErrorKind::ConnectionAborted
            } else {
                io::ErrorKind::TimedOut
            };
            let result =
                Stream::setup_in_window(socket, MTU, links.opened(), accepted_at, open).await;
            assert!(matches!(result, Err(error) if error.kind() == expected));
            let expected_elapsed = if close_window { 4 } else { 5 };
            assert_eq!(accepted_at.elapsed(), Duration::from_secs(expected_elapsed));
            assert_eq!(
                cause.reason(),
                if close_window {
                    Reason::Cancelled
                } else {
                    Reason::SetupTimeout
                }
            );
            assert_eq!(*links.subscribe().borrow(), 0);
        }
    }

    #[tokio::test]
    async fn header_is_acked_before_the_body_and_disconnect_closes_stream() {
        time::timeout(Duration::from_secs(2), async {
            let (socket, peer) = pair();
            let links = rfcomm::Links::default();
            let mut count = links.subscribe();
            let task = tokio::spawn(Stream::setup(socket, MTU, links.opened()));
            assert_eq!(*count.borrow_and_update(), 1);
            for bytes in REQUEST.chunks(1) {
                peer.send(bytes).await.unwrap();
            }
            let mut records = Records::new(MTU);
            let mut ready = [0; 5];
            read_bytes(&peer, &mut records, &mut ready).await.unwrap();
            assert_eq!(ready, [0, 0, 0, 1, 0x17]);
            let frame = vec![0xab; 843];
            let wrapped = wrap(&frame);
            peer.send(&[INTRO, &wrapped[..11]].concat()).await.unwrap();
            let mut received_ack = vec![0; ack(frame.len()).len()];
            read_bytes(&peer, &mut records, &mut received_ack)
                .await
                .unwrap();
            assert_eq!(received_ack, ack(frame.len()));
            peer.send(&wrapped[11..]).await.unwrap();
            peer.send(DISCONNECT).await.unwrap();
            let mut stream = task.await.unwrap().unwrap();
            let cause = stream.close_cause();
            let mut output = Vec::new();
            stream.read_to_end(&mut output).await.unwrap();
            assert_eq!(output, framing::encode(&frame).unwrap());
            count.wait_for(|count| *count == 0).await.unwrap();
            assert_eq!(cause.reason(), Reason::PeerDisconnect);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn subsequent_coc_frames_use_the_current_session_limit() {
        for encrypted in [false, true] {
            time::timeout(Duration::from_secs(2), async {
                let (socket, peer) = pair();
                let setup = tokio::spawn(Stream::setup(
                    socket,
                    MTU,
                    rfcomm::Links::default().opened(),
                ));
                peer.send(REQUEST).await.unwrap();
                let mut records = Records::new(MTU);
                read_bytes(&peer, &mut records, &mut [0; 5]).await.unwrap();
                let first = b"first";
                peer.send(&[INTRO, &wrap(first)].concat()).await.unwrap();
                read_bytes(&peer, &mut records, &mut vec![0; ack(first.len()).len()])
                    .await
                    .unwrap();
                let mut stream = setup.await.unwrap().unwrap();
                assert_eq!(read_frame(&mut stream).await.unwrap(), first);
                // Switch after the bridge starts waiting for its next socket record.
                tokio::task::yield_now().await;
                if encrypted {
                    stream.frame_limit().enable_encrypted_frames();
                }
                let large = vec![0xab; framing::MAX_CLEARTEXT_FRAME + 1];
                let wrapped = wrap(&large);
                peer.send(&wrapped[..11]).await.unwrap();
                if encrypted {
                    read_bytes(&peer, &mut records, &mut vec![0; ack(large.len()).len()])
                        .await
                        .unwrap();
                    let (sent, received) =
                        tokio::join!(peer.send(&wrapped[11..]), read_frame(&mut stream));
                    sent.unwrap();
                    assert_eq!(received.unwrap(), large);
                } else {
                    assert_eq!(
                        read_bytes(&peer, &mut records, &mut [0; 1])
                            .await
                            .unwrap_err()
                            .kind(),
                        io::ErrorKind::UnexpectedEof,
                        "oversized prefix must not be ACKed"
                    );
                    assert_eq!(
                        read_frame(&mut stream).await.unwrap_err().kind(),
                        io::ErrorKind::UnexpectedEof
                    );
                    assert_eq!(
                        stream.close_cause().reason().to_string(),
                        "oversized-frame in"
                    );
                }
            })
            .await
            .unwrap();
        }
    }

    async fn while_relaying_acks<T>(
        socket: &SeqPacket,
        acks: &mut mpsc::UnboundedReceiver<Vec<u8>>,
        next: impl std::future::Future<Output = T>,
    ) -> io::Result<T> {
        tokio::pin!(next);
        loop {
            tokio::select! {
                biased;
                Some(ack) = acks.recv() => socket.send(&ack).await?,
                result = &mut next => return Ok(result),
            }
        }
    }

    // The client speaks the captured CoC wire format around the existing Nearby
    // sender. It checks each ACK and all frame lengths independently of the codec.
    async fn client(socket: SeqPacket, sender: DuplexStream) {
        let mtu = socket.send_mtu;
        socket.send(REQUEST).await.unwrap();
        let mut records = Records::new(mtu);
        let mut ready = [0; 5];
        read_bytes(&socket, &mut records, &mut ready).await.unwrap();
        assert_eq!(ready, [0, 0, 0, 1, 0x17]);
        socket.send(INTRO).await.unwrap();
        let (mut from_sender, mut to_sender) = aio::split(sender);
        let (sent, mut sizes) = mpsc::channel::<(usize, oneshot::Sender<()>)>(1);
        let (acknowledge, mut acks) = mpsc::unbounded_channel();
        let socket = &socket;
        let read = async move {
            let mut split = false;
            loop {
                let mut outer = [0; 4];
                if let Err(error) = read_bytes(socket, &mut records, &mut outer).await {
                    // The sender's close is EOF, or a reset when it closes with a record still queued.
                    assert!(
                        matches!(
                            error.kind(),
                            io::ErrorKind::UnexpectedEof | io::ErrorKind::ConnectionReset
                        ),
                        "{error}"
                    );
                    if mtu == MTU {
                        assert!(split, "server never sent a message larger than the MTU");
                    }
                    break;
                }
                let mut body = vec![0; u32::from_be_bytes(outer) as usize];
                read_bytes(socket, &mut records, &mut body).await.unwrap();
                if body.starts_with(&[0; 3]) {
                    let (size, received) = sizes.try_recv().expect("unexpected packet ACK");
                    let expected = ack(size);
                    assert_eq!(body, expected[4..]);
                    let _ = received.send(());
                } else {
                    assert_eq!(body[..3], [0xfc, 0x9f, 0x5e]);
                    assert_eq!(
                        u32::from_be_bytes(body[3..7].try_into().unwrap()) as usize,
                        body.len() - 7
                    );
                    split |= body.len() + 4 > mtu;
                    let _ = acknowledge.send(ack(body.len() - 7));
                    if let Err(error) = to_sender.write_all(&body[3..]).await {
                        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
                    }
                }
            }
            drop(sizes);
            // Relay socket EOF even if the sender is still waiting for its
            // final Nearby reply and has kept its write half open.
            to_sender.shutdown().await.unwrap();
        };
        let write = async move {
            let mut split = false;
            let result = async {
                while let Ok(frame) =
                    while_relaying_acks(socket, &mut acks, read_frame(&mut from_sender)).await?
                {
                    let message = wrap(&frame);
                    let is_split = message.len() > mtu;
                    let prefix = if is_split {
                        mtu
                    } else {
                        message.len() - frame.len()
                    };
                    let (received, done) = oneshot::channel();
                    if sent.send((frame.len(), received)).await.is_err() {
                        break;
                    }
                    // Hold back the rest of the frame until its length ACK is checked.
                    // At EOF the peer can leave an unfinished frame in the socket queue.
                    // Queue reverse ACKs until after the body to keep CoC messages contiguous.
                    socket.send(&message[..prefix]).await?;
                    if done.await.is_err() {
                        break;
                    }
                    socket.send(&message[prefix..]).await?;
                    split |= is_split;
                }
                Ok::<(), io::Error>(())
            }
            .await;
            if let Err(error) = result {
                assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
            }
            assert!(split, "peer never sent a message larger than the MTU");
        };
        tokio::join!(read, write);
    }

    #[tokio::test]
    async fn seqpacket_client_relays_peer_eof() {
        time::timeout(Duration::from_secs(2), async {
            let mtu = usize::from(u16::MAX);
            let (socket, peer) = pair_with_mtu(mtu);
            let (mut sender, pipe) = aio::duplex(mtu + 4);
            let client = tokio::spawn(client(peer, pipe));
            let mut records = Records::new(mtu);
            let mut request = [0; REQUEST.len()];
            read_bytes(&socket, &mut records, &mut request)
                .await
                .unwrap();
            assert_eq!(request, REQUEST);
            socket.send(&coc::READY).await.unwrap();
            let mut intro = [0; INTRO.len()];
            read_bytes(&socket, &mut records, &mut intro).await.unwrap();
            assert_eq!(intro, INTRO);

            let frame = vec![0xab; mtu];
            sender
                .write_all(&framing::encode(&frame).unwrap())
                .await
                .unwrap();
            let expected = wrap(&frame);
            let mut message = vec![0; expected.len()];
            read_bytes(&socket, &mut records, &mut message[..mtu])
                .await
                .unwrap();
            socket.send(&ack(frame.len())).await.unwrap();
            read_bytes(&socket, &mut records, &mut message[mtu..])
                .await
                .unwrap();
            assert_eq!(message, expected);

            // Close with a new frame's header on the wire and no length ACK.
            let trailing = b"late";
            sender
                .write_all(&framing::encode(trailing).unwrap())
                .await
                .unwrap();
            let mut header = [0; 11];
            read_bytes(&socket, &mut records, &mut header)
                .await
                .unwrap();
            assert_eq!(header, wrap(trailing)[..11]);
            drop(socket);

            assert_eq!(sender.read(&mut [0]).await.unwrap(), 0);
            drop(sender);
            client.await.unwrap();
        })
        .await
        .expect("CoC fixture did not forward EOF to the sender");
    }

    #[tokio::test]
    async fn seqpacket_socketpair_transfers_file_with_consent() {
        transfer_file(MTU, 230_000).await;
    }

    #[tokio::test]
    async fn seqpacket_socketpair_transfers_file_at_max_sdu_size() {
        transfer_file(usize::from(u16::MAX), 2_741_888).await;
    }

    async fn transfer_file(mtu: usize, size: usize) {
        time::timeout(Duration::from_secs(10), async {
            let root = std::env::temp_dir().join(format!(
                "andromeda-coc-{}",
                crate::state::random_id().unwrap()
            ));
            std::fs::create_dir(&root).unwrap();
            let _fixture = Fixture(&root);
            let (source, downloads) = (root.join("shared.bin"), root.join("Downloads"));
            let content: Vec<_> = (0..=255).cycle().take(size).collect();
            std::fs::write(&source, &content).unwrap();
            let files = crate::send_files::Files::open_share(
                vec![source.to_str().unwrap().into()],
                None,
                || Ok(()),
            )
            .unwrap();
            let upload = Upload::new(Payload::files(files).unwrap());
            let (socket, peer) = pair_with_mtu(mtu);
            let (sender, peer_pipe) = aio::duplex(16 * 1024);
            let peer_task = tokio::spawn(client(peer, peer_pipe));
            let (actions, answers) = mpsc::channel(4);
            let (events, mut incoming) = mpsc::channel(32);
            let (_stop, stopped) = watch::channel(false);
            let (controller, mut queries) = mpsc::channel(4);
            let links = rfcomm::Links::default();
            let mut count = links.subscribe();
            let limit = IncomingLimit::new(4);
            let (pending, _permit) = limit.try_acquire(PeerKey::BleL2cap([1; 6])).unwrap();
            assert!(limit.try_acquire(PeerKey::BleL2cap([1; 6])).is_none());
            let receiver = tokio::spawn({
                let downloads = downloads.clone();
                async move {
                    let stream = Stream::setup(socket, mtu, links.opened()).await.unwrap();
                    let link = session::Link {
                        id: *b"Test",
                        disconnected: None,
                        pending: Some(pending),
                        coc_limit: Some(stream.frame_limit()),
                    };
                    let peer = session::Peer {
                        controller: crate::dbus::Handle(controller),
                        address: None,
                    };
                    let cause = stream.close_cause();
                    session::run_link(
                        (stream, link, Some(cause)),
                        "receive".into(),
                        downloads,
                        answers,
                        events,
                        stopped,
                        peer,
                    )
                    .await;
                }
            });
            let (events, outgoing) = mpsc::channel(32);
            let sender = tokio::spawn(outbound::run_coc_test_peer(
                sender,
                "send".into(),
                Endpoint {
                    name: "Phone".into(),
                    kind: 1,
                },
                upload,
                events,
            ));
            let Some(Event::Offer(_, offer, published)) = incoming.recv().await else {
                panic!("expected offer");
            };
            assert_eq!(*count.borrow_and_update(), 1);
            assert!(!bool::try_from(&offer["trusted"]).unwrap());
            assert!(matches!(
                queries.try_recv(),
                Err(mpsc::error::TryRecvError::Empty)
            ));
            assert!(std::fs::read_dir(&downloads).unwrap().next().is_none());
            published.send(()).unwrap();
            actions.send(Action::Answer(true)).await.unwrap();

            receiver.await.unwrap();
            sender.await.unwrap();
            peer_task.await.unwrap();
            count.wait_for(|count| *count == 0).await.unwrap();
            assert_eq!(
                std::fs::read(downloads.join("shared.bin")).unwrap(),
                content
            );
            for (side, mut events) in [("receiver", incoming), ("sender", outgoing)] {
                let mut states = Vec::new();
                while let Some(event) = events.recv().await {
                    if let Event::Changed(_, state, _) = event {
                        states.push(state);
                    }
                }
                assert_eq!(states.last(), Some(&"done"), "{side} states: {states:?}");
            }
        })
        .await
        .unwrap();
    }

    struct Fixture<'a>(&'a std::path::Path);
    impl Drop for Fixture<'_> {
        fn drop(&mut self) {
            std::fs::remove_dir_all(self.0).unwrap();
        }
    }
}
