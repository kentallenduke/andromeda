//! Direct SDP and RFCOMM sockets for a receiver found over BLE.
use super::{rfcomm, sdp};
use socket2::{Domain, SockAddr, SockAddrStorage, Socket, Type};
use std::{io, mem::size_of, os::fd::AsRawFd, time::Duration};
use tokio::{
    io::{unix::AsyncFd, Interest},
    time::Instant,
};

const BTPROTO_L2CAP: libc::c_int = 0;
const BTPROTO_RFCOMM: libc::c_int = 3;
const SOL_BLUETOOTH: libc::c_int = 274;
const BT_SECURITY: libc::c_int = 4;
const BT_SECURITY_LOW: u8 = 1;
const SDP_PSM: u16 = 1;
pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) struct DialError {
    pub stage: &'static str,
    pub error: io::Error,
}
fn at_stage(stage: &'static str) -> impl FnOnce(io::Error) -> DialError {
    move |error| DialError { stage, error }
}

#[repr(C)]
struct L2Addr {
    family: libc::sa_family_t,
    psm: u16,
    address: [u8; 6],
    cid: u16,
    address_type: u8,
    padding: u8,
}
#[repr(C)]
struct RfcommAddr {
    family: libc::sa_family_t,
    address: [u8; 6],
    channel: u8,
    padding: u8,
}
fn l2cap_address(mut address: [u8; 6], psm: u16) -> SockAddr {
    address.reverse(); // bdaddr_t is stored least significant octet first.
    let mut storage = SockAddrStorage::zeroed();
    // SAFETY: L2Addr has the Linux sockaddr_l2 layout and fits in storage.
    unsafe {
        *storage.view_as::<L2Addr>() = L2Addr {
            family: libc::AF_BLUETOOTH as _,
            psm: psm.to_le(),
            address,
            cid: 0,
            address_type: 0, // BDADDR_BREDR
            padding: 0,
        };
        SockAddr::new(storage, size_of::<L2Addr>() as _)
    }
}
fn rfcomm_address(mut address: [u8; 6], channel: u8) -> SockAddr {
    address.reverse();
    let mut storage = SockAddrStorage::zeroed();
    // SAFETY: RfcommAddr has the Linux sockaddr_rc layout and fits in storage.
    unsafe {
        *storage.view_as::<RfcommAddr>() = RfcommAddr {
            family: libc::AF_BLUETOOTH as _,
            address,
            channel,
            padding: 0,
        };
        SockAddr::new(storage, size_of::<RfcommAddr>() as _)
    }
}
fn socket(kind: Type, protocol: libc::c_int) -> io::Result<Socket> {
    Socket::new(
        Domain::from(libc::AF_BLUETOOTH),
        kind.nonblocking(),
        Some(protocol.into()),
    )
}
async fn connected(socket: Socket, remote: SockAddr) -> io::Result<AsyncFd<Socket>> {
    let pending = match socket.connect(&remote) {
        Ok(()) => false,
        Err(error) if error.raw_os_error() == Some(libc::EINPROGRESS) => true,
        Err(error) => return Err(error),
    };
    // SAFETY: this nonblocking descriptor is exclusively owned by AsyncFd.
    let socket = unsafe { AsyncFd::register(socket)? };
    if pending {
        let _ = socket.writable().await?;
        if let Some(error) = socket.get_ref().take_error()? {
            return Err(error);
        }
    }
    Ok(socket)
}
fn low_security(socket: &Socket) -> io::Result<()> {
    let security = [BT_SECURITY_LOW, 0]; // struct bt_security { level, key_size }
                                         // SAFETY: the fd is live and security is readable for the stated length.
    let result = unsafe {
        libc::setsockopt(
            socket.as_raw_fd(),
            SOL_BLUETOOTH,
            BT_SECURITY,
            security.as_ptr().cast(),
            security.len() as _,
        )
    };
    if result < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
async fn read_packet(socket: &AsyncFd<Socket>, bytes: &mut [u8]) -> io::Result<usize> {
    socket
        .async_io(Interest::READABLE, |socket| {
            // SAFETY: bytes is writable for its length and the fd is live.
            let count =
                unsafe { libc::read(socket.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len()) };
            usize::try_from(count).map_err(|_| io::Error::last_os_error())
        })
        .await
}
async fn write_packet(socket: &AsyncFd<Socket>, bytes: &[u8]) -> io::Result<usize> {
    socket
        .async_io(Interest::WRITABLE, |socket| {
            // SAFETY: bytes is readable for its length and the fd is live.
            let count =
                unsafe { libc::write(socket.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) };
            usize::try_from(count).map_err(|_| io::Error::last_os_error())
        })
        .await
}
async fn exchange(socket: &AsyncFd<Socket>) -> io::Result<u8> {
    let mut attributes = Vec::new();
    let mut reply = [0; sdp::MAX_REPLY + 1];
    let mut state = &[][..];
    for transaction in 1..=sdp::MAX_CONTINUATIONS.saturating_add(1) {
        let request = sdp::request(transaction, state);
        let sent = write_packet(socket, &request).await?;
        if sent != request.len() {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "short Bluetooth SDP request",
            ));
        }
        let count = read_packet(socket, &mut reply).await?;
        let (fragment, next) = sdp::response(
            reply
                .get(..count)
                .ok_or_else(|| io::Error::other("invalid SDP socket count"))?,
            transaction,
        )?;
        if attributes.len().saturating_add(fragment.len()) > sdp::MAX_ATTRIBUTES {
            break;
        }
        attributes.extend_from_slice(fragment);
        if next.is_empty() {
            return sdp::channel(&attributes);
        }
        state = next;
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "Bluetooth SDP continuation limit",
    ))
}

async fn dial(local: [u8; 6], peer: [u8; 6]) -> Result<rfcomm::Stream, DialError> {
    #[cfg(feature = "connect-test")]
    if let Some(dir) = std::env::var_os("ANDROMEDA_CONNECT_QS_BT_DIAL_DIR") {
        let address = peer.map(|byte| format!("{byte:02X}")).join(":");
        return async {
            let stream =
                tokio::net::UnixStream::connect(std::path::Path::new(&dir).join(address)).await?;
            rfcomm::Socket::from(std::os::fd::OwnedFd::from(stream.into_std()?)).stream()
        }
        .await
        .map_err(at_stage("dial"));
    }
    let sdp = async {
        let socket = socket(Type::SEQPACKET, BTPROTO_L2CAP)?;
        socket.bind(&l2cap_address(local, 0))?;
        connected(socket, l2cap_address(peer, SDP_PSM)).await
    }
    .await
    .map_err(at_stage("l2cap"))?;
    let channel = exchange(&sdp).await.map_err(at_stage("sdp"))?;
    drop(sdp);
    async {
        let socket = socket(Type::STREAM, BTPROTO_RFCOMM)?;
        low_security(&socket)?;
        socket.bind(&rfcomm_address(local, 0))?;
        let socket = connected(socket, rfcomm_address(peer, channel))
            .await?
            .into_inner();
        rfcomm::Socket::from(std::os::fd::OwnedFd::from(socket)).stream()
    }
    .await
    .map_err(at_stage("rfcomm-connect"))
}
pub(super) async fn connect(
    local: [u8; 6],
    peer: [u8; 6],
    link: rfcomm::Link,
    deadline: Instant,
) -> Result<rfcomm::Stream, DialError> {
    connect_with_deadline(dial(local, peer), link, deadline).await
}

async fn connect_with_deadline(
    dial: impl std::future::Future<Output = Result<rfcomm::Stream, DialError>>,
    link: rfcomm::Link,
    deadline: Instant,
) -> Result<rfcomm::Stream, DialError> {
    let stream = tokio::time::timeout_at(deadline, dial)
        .await
        .map_err(|error| DialError {
            stage: "timeout",
            error: error.into(),
        })??;
    Ok(stream.track_link(link))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> (AsyncFd<Socket>, AsyncFd<Socket>) {
        let (client, server) =
            Socket::pair(Domain::UNIX, Type::SEQPACKET.nonblocking(), None).unwrap();
        // SAFETY: each nonblocking descriptor is exclusively owned by AsyncFd.
        unsafe {
            (
                AsyncFd::register(client).unwrap(),
                AsyncFd::register(server).unwrap(),
            )
        }
    }

    // A paused clock jumps to the next timer when the runtime is idle, before socket data
    // arrives. Polling again at once keeps the runtime busy, with a limit in real time.
    async fn real_time<T>(future: impl std::future::Future<Output = T>) -> T {
        let start = std::time::Instant::now();
        let mut future = std::pin::pin!(future);
        std::future::poll_fn(|cx| {
            let poll = future.as_mut().poll(cx);
            if poll.is_pending() {
                assert!(start.elapsed() < Duration::from_secs(2), "no socket data");
                cx.waker().wake_by_ref();
            }
            poll
        })
        .await
    }

    async fn request_from(socket: &AsyncFd<Socket>) -> Vec<u8> {
        let mut request = [0; 64];
        let len = real_time(read_packet(socket, &mut request)).await.unwrap();
        request[..len].to_vec()
    }

    async fn respond(server: &AsyncFd<Socket>, tx: u16, attributes: &[u8], state: &[u8]) {
        let reply = sdp::tests::reply(tx, attributes, state);
        assert_eq!(write_packet(server, &reply).await.unwrap(), reply.len());
    }

    #[tokio::test]
    async fn sdp_continuations_carry_state_and_stop_at_the_round_limit() {
        let attrs = sdp::tests::ATTRIBUTES;
        for complete in [true, false] {
            let (client, server) = pair();
            let responder = async {
                let mut state = vec![];
                for tx in 1..=5 {
                    assert_eq!(request_from(&server).await, sdp::request(tx, &state));
                    if complete && tx == 5 {
                        respond(&server, tx, &attrs[4..], &[]).await;
                    } else {
                        state = vec![0xaf, tx as u8];
                        respond(
                            &server,
                            tx,
                            &attrs[usize::from(tx - 1)..usize::from(tx)],
                            &state,
                        )
                        .await;
                    }
                }
            };
            let (result, ()) = tokio::time::timeout(Duration::from_secs(2), async {
                tokio::join!(exchange(&client), responder)
            })
            .await
            .unwrap();
            assert_eq!(result.ok(), complete.then_some(14));
        }
    }

    #[tokio::test]
    async fn cancel_while_waiting_for_sdp_closes_the_socket() {
        let (client, server) = pair();
        let dial = tokio::spawn(async move { exchange(&client).await });
        assert_eq!(request_from(&server).await, sdp::request(1, &[]));
        dial.abort();
        assert!(dial.await.unwrap_err().is_cancelled());
        assert!(request_from(&server).await.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn dial_deadline_closes_stalled_lookup_or_connect() {
        for finish_lookup in [false, true] {
            let (sdp_client, sdp_server) = pair();
            let (rfcomm_peer, connecting) = tokio::sync::oneshot::channel();
            let links = rfcomm::Links::default();
            let live = links.subscribe();
            let start = tokio::time::Instant::now();
            let dial = tokio::spawn(connect_with_deadline(
                async move {
                    let channel = exchange(&sdp_client).await.map_err(at_stage("sdp"))?;
                    drop(sdp_client);
                    assert_eq!(channel, 14);
                    let (_rfcomm_client, rfcomm_server) = pair();
                    rfcomm_peer.send(rfcomm_server).unwrap();
                    std::future::pending().await
                },
                links.opened(),
                start + CONNECT_TIMEOUT,
            ));
            assert_eq!(request_from(&sdp_server).await, sdp::request(1, &[]));
            let stalled_peer = if finish_lookup {
                // A new deadline for the connect phase would exceed the dial budget.
                tokio::time::sleep_until(start + Duration::from_secs(15)).await;
                respond(&sdp_server, 1, sdp::tests::ATTRIBUTES, &[]).await;
                let server = real_time(connecting).await.unwrap();
                assert!(request_from(&sdp_server).await.is_empty());
                server
            } else {
                sdp_server
            };
            tokio::time::sleep_until(start + Duration::from_secs(19)).await;
            assert!(!dial.is_finished());
            assert_eq!(*live.borrow(), 1);
            let error = tokio::time::timeout_at(start + Duration::from_secs(21), dial)
                .await
                .expect("dial exceeded its deadline")
                .unwrap()
                .err()
                .expect("dial timed out");
            assert_eq!(error.stage, "timeout");
            assert_eq!(error.error.kind(), io::ErrorKind::TimedOut);
            assert_eq!(start.elapsed(), Duration::from_secs(20));
            assert!(request_from(&stalled_peer).await.is_empty());
            assert_eq!(*live.borrow(), 0);
        }
    }
}
