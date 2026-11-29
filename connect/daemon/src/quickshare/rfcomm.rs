//! RFCOMM streams for BlueZ Profile1 connections and direct outbound dials.
use std::{
    io,
    os::fd::{AsRawFd, OwnedFd},
    pin::Pin,
    sync::Arc,
    task::{ready, Context, Poll},
};
use tokio::io::{unix::AsyncFd, AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{watch, OwnedMutexGuard};

use super::{
    classic_profile::{Lease, Ready},
    link_close::{Cause, CloseLog, Reason},
};

#[derive(Clone, Default)]
pub(super) struct Links(watch::Sender<u32>);
impl Links {
    pub fn subscribe(&self) -> watch::Receiver<u32> {
        self.0.subscribe()
    }
    pub fn opened(&self) -> Link {
        self.0.send_modify(|count| *count = count.saturating_add(1));
        Link(self.0.clone())
    }
}
pub(super) struct Link(watch::Sender<u32>);
impl Drop for Link {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count = count.saturating_sub(1));
    }
}

// BlueZ keeps its own descriptor after NewConnection succeeds. Closing our
// duplicate alone leaves the link up; every exit, including rejected sockets
// and failed AsyncFd registration, must shut down the shared socket first.
pub(super) struct Socket(OwnedFd, CloseLog);
impl From<OwnedFd> for Socket {
    fn from(fd: OwnedFd) -> Self {
        Self(fd, CloseLog::new("rfcomm"))
    }
}
impl From<zbus::OwnedFd> for Socket {
    fn from(fd: zbus::OwnedFd) -> Self {
        Self::from(OwnedFd::from(fd))
    }
}
impl AsRawFd for Socket {
    fn as_raw_fd(&self) -> std::os::fd::RawFd {
        self.0.as_raw_fd()
    }
}
impl Drop for Socket {
    fn drop(&mut self) {
        // SAFETY: the owned fd is live until after drop. Already disconnected
        // sockets (ENOTCONN etc.) need no further cleanup.
        unsafe { libc::shutdown(self.as_raw_fd(), libc::SHUT_RDWR) };
    }
}
impl Socket {
    pub fn stream(self) -> io::Result<Stream> {
        let fd = self;
        // SAFETY: fd is live and both fcntl operations take integer arguments.
        let flags = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GETFL) };
        if flags < 0
            || unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
        {
            fd.1.cause.record(Reason::SetupError);
            return Err(io::Error::last_os_error());
        }
        let cause = fd.1.cause.clone();
        // SAFETY: AsyncFd exclusively owns this live fd until deregistration.
        Ok(Stream {
            socket: unsafe { AsyncFd::register(fd) }
                .inspect_err(|_| cause.record(Reason::SetupError))?,
            device: None,
            _link: None,
        })
    }
}
pub(super) struct Stream {
    socket: AsyncFd<Socket>,
    device: Option<(Arc<Lease>, OwnedMutexGuard<()>, Ready)>,
    _link: Option<Link>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        if let Some((lease, guard, ready)) = self.device.take() {
            // Shut down BlueZ's duplicate before dispatching profile cleanup.
            // SAFETY: AsyncFd still owns the live socket.
            unsafe { libc::shutdown(self.socket.as_raw_fd(), libc::SHUT_RDWR) };
            tokio::spawn(async move {
                lease.disconnect(&ready).await;
                drop(guard);
            });
        }
    }
}
impl Stream {
    pub fn close_cause(&self) -> Cause {
        self.socket.get_ref().1.cause.clone()
    }

    // Open the link guard when dialing starts and move it into the
    // connected stream. Dropping a failed dial or the old channel releases it.
    pub fn track_link(mut self, link: Link) -> Self {
        self._link = Some(link);
        self
    }
    pub fn own_device(
        mut self,
        lease: Arc<Lease>,
        guard: OwnedMutexGuard<()>,
        ready: Ready,
    ) -> Self {
        self.device = Some((lease, guard, ready));
        self
    }
    #[cfg(test)]
    pub fn new(fd: OwnedFd) -> io::Result<Self> {
        Socket::from(fd).stream()
    }
}
fn count(result: libc::ssize_t) -> io::Result<usize> {
    if result < 0 {
        Err(io::Error::last_os_error())
    } else {
        usize::try_from(result).map_err(|_| io::Error::other("invalid socket count"))
    }
}
impl AsyncRead for Stream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if buffer.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        loop {
            let cause = &self.socket.get_ref().1.cause;
            let mut guard = ready!(self.socket.poll_read_ready(cx))
                .inspect_err(|error| cause.record(Reason::read(error)))?;
            let bytes = buffer.initialize_unfilled();
            let result = guard.try_io(|fd| {
                // SAFETY: the initialized writable slice and fd outlive read.
                count(unsafe { libc::read(fd.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len()) })
            });
            match result {
                Ok(Ok(n)) => {
                    if n == 0 {
                        cause.record(Reason::PeerEof);
                    }
                    buffer.advance(n);
                    return Poll::Ready(Ok(()));
                }
                Ok(Err(e)) if e.kind() == io::ErrorKind::Interrupted => continue,
                Ok(Err(e)) => {
                    cause.record(Reason::read(&e));
                    return Poll::Ready(Err(e));
                }
                Err(_) => continue,
            }
        }
    }
}
impl AsyncWrite for Stream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        loop {
            let cause = &self.socket.get_ref().1.cause;
            let mut guard = ready!(self.socket.poll_write_ready(cx))
                .inspect_err(|_| cause.record(Reason::WriteError))?;
            let result = guard.try_io(|fd| {
                // SAFETY: the readable slice and fd outlive write. Rust's runtime
                // ignores SIGPIPE; a closed peer is returned as EPIPE.
                count(unsafe { libc::write(fd.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) })
            });
            match result {
                Ok(Err(e)) if e.kind() == io::ErrorKind::Interrupted => continue,
                Ok(result) => {
                    if result.is_err() || (matches!(&result, Ok(0)) && !bytes.is_empty()) {
                        cause.record(Reason::WriteError);
                    }
                    return Poll::Ready(result);
                }
                Err(_) => continue,
            }
        }
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        // SAFETY: the fd remains owned until the stream is dropped.
        let result = unsafe { libc::shutdown(self.socket.as_raw_fd(), libc::SHUT_WR) };
        Poll::Ready(if result < 0 {
            self.socket.get_ref().1.cause.record(Reason::WriteError);
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn live_links_follow_dials_and_streams() {
        let links = Links::default();
        let mut count = links.subscribe();
        assert_eq!(*count.borrow(), 0);
        let dial = links.opened();
        assert_eq!(*count.borrow_and_update(), 1);
        let (local, _peer) = std::os::unix::net::UnixStream::pair().unwrap();
        let stream = Stream::new(local.into()).unwrap().track_link(dial);
        assert!(!count.has_changed().unwrap());

        let failed_dial = links.opened();
        assert_eq!(*count.borrow_and_update(), 2);
        drop(failed_dial);
        assert_eq!(*count.borrow_and_update(), 1);
        drop(stream);
        assert_eq!(*count.borrow_and_update(), 0);
    }

    #[tokio::test]
    async fn socketpair_backpressure_eof_and_closed_peer() {
        let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
        let mut a = Stream::new(a.into()).unwrap();
        let mut b = Stream::new(b.into()).unwrap();
        let cause = b.close_cause();
        let data = vec![42u8; 1024 * 1024];
        let send = tokio::spawn(async move {
            a.write_all(&data).await.unwrap();
            a.flush().await.unwrap();
            drop(a);
        });
        let mut received = Vec::new();
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            b.read_to_end(&mut received),
        )
        .await
        .unwrap()
        .unwrap();
        send.await.unwrap();
        assert_eq!(received, vec![42u8; 1024 * 1024]);
        assert!(b.write_all(b"closed").await.is_err());
        assert_eq!(cause.reason(), Reason::PeerEof);
    }

    #[tokio::test]
    async fn closed_peer_during_write_records_write_error() {
        let (local, peer) = std::os::unix::net::UnixStream::pair().unwrap();
        let mut stream = Stream::new(local.into()).unwrap();
        let cause = stream.close_cause();
        drop(peer);
        assert!(stream.write_all(b"closed").await.is_err());
        assert_eq!(cause.reason(), Reason::WriteError);
    }
}
