//! KDE Connect payload uploads: the TCP listener is also the TLS server.
use super::{Action, Event, Info};
use crate::{
    features, lan,
    link::{self, Credentials, Io},
    send_files::{Files, Metadata, Reader},
};
use andromeda_connect_proto::Packet;
use serde_json::json;
use std::{
    future::Future,
    io,
    net::SocketAddr,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncWrite, AsyncWriteExt},
    sync::{mpsc, watch},
    time::{timeout, timeout_at, Instant},
};
use tokio_rustls::TlsAcceptor;
use zbus::fdo;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
const DRAIN_TIMEOUT: Duration = Duration::from_millis(250);
const CHUNK: usize = 64 * 1024;

pub struct Target {
    pub name: String,
    pub pin: Vec<u8>,
    pub credentials: Credentials,
    pub local_address: SocketAddr,
    pub packets: mpsc::Sender<Packet>,
    pub unlinked: watch::Receiver<()>,
}
impl Target {
    pub fn is_current(&self) -> bool {
        matches!(self.unlinked.has_changed(), Ok(false)) && !self.packets.is_closed()
    }
}
pub(crate) fn unavailable() -> fdo::Error {
    fdo::Error::Failed("Phone Link transfer unavailable".into())
}

fn request(file: &Metadata, size: u64, port: u16) -> Packet {
    let mut packet = features::packet("share.request", json!({"filename":file.name, "open":false}));
    packet.id = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|time| i64::try_from(time.as_millis()).ok())
        .unwrap_or_default();
    if let Some(modified) = file.modified_ms {
        packet.body.insert("lastModified".into(), json!(modified));
    }
    packet.payload_size = Some(size);
    packet.payload_transfer_info = Some(serde_json::Map::from_iter([("port".into(), json!(port))]));
    packet
}

#[derive(Debug, PartialEq, Eq)]
enum Error {
    Canceled,
    Failed(&'static str),
}
type Result<T> = std::result::Result<T, Error>;

struct Stop {
    actions: mpsc::Receiver<Action>,
    disabled: watch::Receiver<bool>,
    unlinked: watch::Receiver<()>,
}
impl Stop {
    async fn wait(&mut self) {
        if *self.disabled.borrow() {
            return;
        }
        tokio::select! {
            _ = self.actions.recv() => {},
            _ = self.disabled.changed() => {},
            _ = self.unlinked.changed() => {},
        }
    }
    async fn check(&mut self) -> Result<()> {
        tokio::select! {
            biased;
            _ = self.wait() => Err(Error::Canceled),
            _ = std::future::ready(()) => Ok(()),
        }
    }
}

struct Upload<'a> {
    id: &'a str,
    name: &'a str,
    events: &'a mpsc::Sender<Event>,
    total: u64,
    done: u64,
    last_progress: Option<Instant>,
}
impl Upload<'_> {
    async fn report(&self, state: &'static str, error: Option<&'static str>) -> crate::Result<()> {
        let mut info = Info::new();
        info.string("device-name", self.name)?;
        info.boolean("linked", true)?;
        if state == "transferring" {
            info.number("done", self.done)?;
            info.number("total", self.total)?;
        }
        if let Some(error) = error {
            info.string("error", error)?;
        }
        self.events
            .send(Event::Changed(self.id.into(), state, info))
            .await?;
        Ok(())
    }

    async fn progress(&mut self) -> Result<()> {
        self.report("transferring", None)
            .await
            .map_err(|_| Error::Canceled)?;
        self.last_progress = Some(Instant::now());
        Ok(())
    }

    async fn copy(
        &mut self,
        reader: &Reader,
        writer: &mut (impl AsyncWrite + Unpin),
        index: usize,
        mut remaining: u64,
        idle: Duration,
    ) -> Result<()> {
        if self.last_progress.is_none() {
            self.progress().await?;
        }
        while remaining > 0 {
            let count = usize::try_from(remaining).unwrap_or(usize::MAX).min(CHUNK);
            let bytes = timeout(idle, reader.read(index, count))
                .await
                .map_err(|_| Error::Failed("read-idle"))?
                .map_err(|_| Error::Failed("source-read-failed"))?;
            let mut pending = bytes.as_slice();
            while !pending.is_empty() {
                let written = timeout(idle, writer.write(pending))
                    .await
                    .map_err(|_| Error::Failed("write-idle"))?
                    .map_err(|_| Error::Failed("transfer-failed"))?;
                if written == 0 {
                    return Err(Error::Failed("transfer-failed"));
                }
                pending = pending
                    .get(written..)
                    .ok_or(Error::Failed("transfer-failed"))?;
                remaining = remaining.saturating_sub(written as u64);
                self.done = self.done.saturating_add(written as u64);
                if self.done < self.total
                    && self
                        .last_progress
                        .is_some_and(|last| last.elapsed() >= Duration::from_millis(250))
                {
                    self.progress().await?;
                }
            }
        }
        timeout(idle, writer.flush())
            .await
            .map_err(|_| Error::Failed("write-idle"))?
            .map_err(|_| Error::Failed("transfer-failed"))
    }
}

struct PayloadServer<'a> {
    tls: TlsAcceptor,
    pin: &'a [u8],
    connect: Duration,
    idle: Duration,
}
impl PayloadServer<'_> {
    async fn send_file<S: Io>(
        &self,
        accept_one: impl Future<Output = io::Result<S>>,
        upload: &mut Upload<'_>,
        reader: &Reader,
        index: usize,
        size: u64,
        stop: &mut Stop,
    ) -> Result<()> {
        let deadline = Instant::now()
            .checked_add(self.connect)
            .ok_or(Error::Failed("connect-timeout"))?;
        // The future owns the listener. It is dropped after the first accept or
        // cancellation, before TLS starts, so no second connection can get in.
        let mut socket = tokio::select! {
            biased;
            _ = stop.wait() => return Err(Error::Canceled),
            result = timeout_at(deadline, accept_one) => result
                .map_err(|_| Error::Failed("connect-timeout"))?
                .map_err(|_| Error::Failed("connect-failed"))?,
        };
        let result = {
            let handshake = tokio::select! {
                biased;
                _ = stop.wait() => Err(Error::Canceled),
                result = timeout_at(deadline, self.tls.accept(&mut socket)) => result
                    .map_err(|_| Error::Failed("connect-timeout"))
                    .and_then(|result| result.map_err(|_| Error::Failed("handshake-failed"))),
            };
            match handshake {
                Ok(mut tls) => {
                    let result = if link::payload_peer_matches(tls.get_ref().1, self.pin) {
                        tokio::select! {
                            biased;
                            _ = stop.wait() => Err(Error::Canceled),
                            result = upload.copy(reader, &mut tls, index, size, self.idle) => result,
                        }
                    } else {
                        Err(Error::Failed("certificate-mismatch"))
                    };
                    let closed =
                        timeout(CLOSE_TIMEOUT.saturating_sub(DRAIN_TIMEOUT), tls.shutdown())
                            .await
                            .ok()
                            .and_then(std::result::Result::ok)
                            .ok_or(Error::Failed("transfer-failed"));
                    result.and(closed)
                }
                Err(error) => Err(error),
            }
        };
        // TLS shutdown sends close_notify and half-closes TCP. Also half-close
        // after a failed handshake, then drain the raw transport. TLS EOF can
        // leave transport data unread, which would turn close into a TCP reset.
        let _ = timeout(DRAIN_TIMEOUT, async {
            let _ = socket.shutdown().await;
            let _ = tokio::io::copy(&mut socket, &mut tokio::io::sink()).await;
        })
        .await;
        if result != Err(Error::Canceled) {
            stop.check().await?;
        }
        result
    }
}

async fn send(
    target: &Target,
    metadata: Vec<Metadata>,
    upload: &mut Upload<'_>,
    reader: &Reader,
    stop: &mut Stop,
) -> Result<()> {
    let server = PayloadServer {
        tls: link::payload_acceptor(&target.credentials)
            .map_err(|_| Error::Failed("handshake-failed"))?,
        pin: &target.pin,
        connect: CONNECT_TIMEOUT,
        idle: IDLE_TIMEOUT,
    };
    for (index, file) in metadata.into_iter().enumerate() {
        stop.check().await?;
        let size = u64::try_from(file.size).map_err(|_| Error::Failed("source-read-failed"))?;
        let (listener, port) = lan::payload_listener(target.local_address)
            .map_err(|_| Error::Failed("listen-failed"))?;
        target
            .packets
            .try_send(request(&file, size, port.port()))
            .map_err(|_| Error::Failed("connect-failed"))?;
        server
            .send_file(
                async move { listener.accept().await.map(|(socket, _)| socket) },
                upload,
                reader,
                index,
                size,
                stop,
            )
            .await?;
    }
    upload.progress().await
}

pub(super) async fn run(
    target: Target,
    id: String,
    files: Files,
    actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    disabled: watch::Receiver<bool>,
) {
    let mut stop = Stop {
        actions,
        disabled,
        unlinked: target.unlinked.clone(),
    };
    let reader = Reader::new(files.sources);
    let mut upload = Upload {
        id: &id,
        name: &target.name,
        events: &events,
        total: files.total,
        done: 0,
        last_progress: None,
    };
    let result = match upload.report("connecting", None).await {
        Ok(()) => send(&target, files.metadata, &mut upload, &reader, &mut stop).await,
        Err(_) => Err(Error::Canceled),
    };
    // Joining also drops every source fd before reporting the terminal state.
    let closed = reader
        .close()
        .await
        .map_err(|_| Error::Failed("source-read-failed"));
    let result = if result == Err(Error::Canceled) {
        result
    } else {
        stop.check().await.and(result).and(closed)
    };
    let (state, error) = match result {
        Ok(()) => ("done", None),
        Err(Error::Canceled) => ("canceled", None),
        Err(Error::Failed(reason)) => ("failed", Some(reason)),
    };
    let _ = upload.report(state, error).await;
    let _ = events.send(Event::Finished(id)).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{link::tests::credentials, state::random_id};
    use rustls_pki_types::ServerName;
    use std::path::PathBuf;
    use tokio::io::{duplex, AsyncReadExt, DuplexStream};
    use tokio_rustls::{client::TlsStream, TlsConnector};

    struct Fixture {
        file: PathBuf,
        server: Credentials,
        phone: Credentials,
    }
    impl Fixture {
        fn new(bytes: &[u8]) -> Self {
            let file =
                std::env::temp_dir().join(format!("andromeda-linked-{}", random_id().unwrap()));
            std::fs::write(&file, bytes).unwrap();
            Self {
                file,
                server: credentials(&"a".repeat(32)),
                phone: credentials(&"b".repeat(32)),
            }
        }
        fn spawn(
            &self,
            incoming: mpsc::Receiver<DuplexStream>,
            actions: mpsc::Receiver<Action>,
            events: mpsc::Sender<Event>,
            connect: Duration,
            idle: Duration,
        ) -> tokio::task::JoinHandle<Result<()>> {
            let files =
                Files::open_share(vec![self.file.to_str().unwrap().into()], None, || Ok(()))
                    .unwrap();
            let pin = self.phone.cert.as_ref().to_vec();
            let tls = link::payload_acceptor(&self.server).unwrap();
            tokio::spawn(async move {
                let mut incoming = incoming;
                let (_disable, disabled) = watch::channel(false);
                let (_unlink, unlinked) = watch::channel(());
                let mut stop = Stop {
                    actions,
                    disabled,
                    unlinked,
                };
                let mut upload = Upload {
                    id: "test",
                    name: "Paired phone",
                    events: &events,
                    total: files.total,
                    done: 0,
                    last_progress: None,
                };
                let reader = Reader::new(files.sources);
                let result = PayloadServer {
                    tls,
                    pin: &pin,
                    connect,
                    idle,
                }
                .send_file(
                    async move {
                        incoming
                            .recv()
                            .await
                            .ok_or(io::ErrorKind::ConnectionAborted.into())
                    },
                    &mut upload,
                    &reader,
                    0,
                    files.total,
                    &mut stop,
                )
                .await;
                reader.close().await.unwrap();
                result
            })
        }
        async fn connect(
            &self,
            socket: DuplexStream,
            creds: &Credentials,
        ) -> TlsStream<DuplexStream> {
            let (client, _) = creds.configs().unwrap();
            let peer = TlsConnector::from(client)
                .connect(ServerName::try_from("kdeconnect.local").unwrap(), socket)
                .await
                .unwrap();
            assert!(link::payload_peer_matches(
                peer.get_ref().1,
                self.server.cert.as_ref()
            ));
            peer
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_file(&self.file).unwrap();
        }
    }

    #[test]
    fn share_request_has_v8_payload_fields() {
        let file = Metadata {
            parent_folder: None,
            name: "test.bin".into(),
            size: 123,
            modified_ms: Some(1_712_000_000_123),
        };
        let packet = serde_json::to_value(request(&file, 123, 1739)).unwrap();
        assert_eq!(packet["type"], "kdeconnect.share.request");
        assert_eq!(
            packet["body"],
            json!({"filename":"test.bin","open":false,"lastModified":1_712_000_000_123u64})
        );
        assert_eq!(packet["payloadSize"], 123);
        assert_eq!(packet["payloadTransferInfo"], json!({"port":1739}));
    }

    #[tokio::test]
    async fn duplex_accepts_once_and_sends_identical_bytes_with_orderly_close() {
        timeout(Duration::from_secs(5), async {
            let bytes: Vec<_> = (0..=255).cycle().take(CHUNK * 2 + 17).collect();
            let fixture = Fixture::new(&bytes);
            let (listener, incoming) = mpsc::channel(2);
            let (_control, actions) = mpsc::channel(1);
            let (events, mut reports) = mpsc::channel(8);
            let task = fixture.spawn(incoming, actions, events, CONNECT_TIMEOUT, IDLE_TIMEOUT);
            let (socket, phone) = duplex(4096);
            listener.send(socket).await.unwrap();
            let mut phone = fixture.connect(phone, &fixture.phone).await;
            assert!(matches!(
                listener.try_send(duplex(4096).0),
                Err(mpsc::error::TrySendError::Closed(_))
            ));
            let mut received = Vec::new();
            phone.read_to_end(&mut received).await.unwrap();
            assert_eq!(received, bytes);
            // The peer saw close_notify. Leave extra transport bytes for the
            // sender to drain. More than the duplex buffer must be accepted.
            let (mut socket, _) = phone.into_inner();
            socket.write_all(&[1; 16 * 1024]).await.unwrap();
            socket.shutdown().await.unwrap();
            assert_eq!(task.await.unwrap(), Ok(()));
            let Some(Event::Changed(_, "transferring", info)) = reports.recv().await else {
                panic!("missing progress");
            };
            assert_eq!(u64::try_from(&info["done"]).unwrap(), 0);
            assert_eq!(u64::try_from(&info["total"]).unwrap(), bytes.len() as u64);
            assert_eq!(
                <&str>::try_from(&info["device-name"]).unwrap(),
                "Paired phone"
            );
            assert!(bool::try_from(&info["linked"]).unwrap());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn duplex_rejects_a_different_certificate_with_the_same_identity() {
        timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new(b"private file");
            let wrong_cert = credentials(&"b".repeat(32));
            let (listener, incoming) = mpsc::channel(1);
            let (_control, actions) = mpsc::channel(1);
            let (events, mut reports) = mpsc::channel(8);
            let task = fixture.spawn(incoming, actions, events, CONNECT_TIMEOUT, IDLE_TIMEOUT);
            let (socket, phone) = duplex(4096);
            listener.send(socket).await.unwrap();
            let mut phone = fixture.connect(phone, &wrong_cert).await;
            let mut received = Vec::new();
            phone.read_to_end(&mut received).await.unwrap();
            assert!(received.is_empty());
            phone.shutdown().await.unwrap();
            assert_eq!(
                task.await.unwrap(),
                Err(Error::Failed("certificate-mismatch"))
            );
            assert!(reports.recv().await.is_none());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn duplex_accept_and_handshake_have_a_deadline_and_can_be_canceled() {
        timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new(b"test");
            for tcp_connected in [false, true] {
                for cancel in [false, true] {
                    let (listener, incoming) = mpsc::channel(1);
                    let (control, actions) = mpsc::channel(1);
                    let (events, _reports) = mpsc::channel(8);
                    let connect = if cancel {
                        CONNECT_TIMEOUT
                    } else {
                        Duration::from_millis(30)
                    };
                    let task = fixture.spawn(incoming, actions, events, connect, IDLE_TIMEOUT);
                    let (socket, mut phone) = duplex(4096);
                    if tcp_connected {
                        listener.send(socket).await.unwrap();
                        listener.closed().await; // accepted, with no TLS handshake bytes
                    }
                    if cancel {
                        control.send(Action::Cancel).await.unwrap();
                    }
                    if tcp_connected {
                        assert_eq!(phone.read(&mut [0]).await.unwrap(), 0);
                        phone.shutdown().await.unwrap();
                    }
                    let expected = if cancel {
                        Error::Canceled
                    } else {
                        Error::Failed("connect-timeout")
                    };
                    assert_eq!(task.await.unwrap(), Err(expected));
                    assert!(listener.is_closed());
                }
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn duplex_stalled_upload_can_be_canceled_or_time_out() {
        timeout(Duration::from_secs(7), async {
            let fixture = Fixture::new(&vec![5; CHUNK * 8]);
            for cancel in [true, false] {
                let (listener, incoming) = mpsc::channel(1);
                let (control, actions) = mpsc::channel(1);
                let (events, mut reports) = mpsc::channel(8);
                let idle = if cancel {
                    IDLE_TIMEOUT
                } else {
                    Duration::from_millis(30)
                };
                let task = fixture.spawn(incoming, actions, events, CONNECT_TIMEOUT, idle);
                let (socket, phone) = duplex(1024);
                listener.send(socket).await.unwrap();
                let phone = fixture.connect(phone, &fixture.phone).await;
                assert!(matches!(
                    reports.recv().await,
                    Some(Event::Changed(_, "transferring", _))
                ));
                if cancel {
                    control.send(Action::Cancel).await.unwrap();
                }
                // Withhold reads so both the payload write and TLS shutdown block.
                let expected = if cancel {
                    Error::Canceled
                } else {
                    Error::Failed("write-idle")
                };
                assert_eq!(task.await.unwrap(), Err(expected));
                drop(phone);
            }
        })
        .await
        .unwrap();
    }
}
