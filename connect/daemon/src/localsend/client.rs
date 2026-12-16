use super::{
    super::{outbound, Action, Event, Info},
    discovery,
    model::{self, Device, API, JSON_BYTES},
    tls::Identity,
};
use crate::{
    send_files::{Files, Reader, Sources, CHUNK},
    Result,
};
use andromeda_connect_quickshare::{payload::MAX_BYTES, Error};
use http_body_util::{channel::Channel, BodyExt, Full, Limited};
use hyper::{
    body::{Body, Bytes, Incoming},
    client::conn::http1,
    header, Request, Response, StatusCode as Status,
};
use hyper_util::rt::TokioIo;
use rustls_pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap, fmt::Write, future::Future, net::SocketAddrV4, sync::Arc, time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    sync::{mpsc, watch},
    time::{self, Instant},
};
use tokio_rustls::client::TlsStream;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const UPLOAD_IDLE: Duration = Duration::from_secs(30);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(2);
const CONNECT_FAILED: Error = Error("connect-failed");
pub(in crate::quickshare) const TEXT_TOO_LONG: Error = Error("text-too-long");

pub(super) async fn register(
    identity: &Identity,
    peer: SocketAddrV4,
    pin: String,
    own: Device,
) -> bool {
    let mut proven = false;
    let _ = time::timeout(Duration::from_secs(5), async {
        let socket = TcpStream::connect(peer).await?;
        let stream = connect_tls(identity, peer, pin, socket).await?;
        // The TLS handshake proves the peer even if it refuses the POST.
        proven = true;
        let request = Request::post(format!("{API}register"))
            .header(header::HOST, peer.to_string())
            .header(header::CONNECTION, "close")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Full::new(Bytes::from(serde_json::to_vec(&own)?)))?;
        post(stream, request, async |_| Ok(())).await
    })
    .await;
    proven
}

pub(super) async fn connect_tls<S: AsyncRead + AsyncWrite + Unpin>(
    identity: &Identity,
    peer: SocketAddrV4,
    pin: String,
    socket: S,
) -> Result<TlsStream<S>> {
    Ok(identity
        .connector(pin)?
        .connect(ServerName::IpAddress((*peer.ip()).into()), socket)
        .await?)
}

pub(in crate::quickshare) struct Payload {
    files: Vec<model::File>,
    sources: Sources,
    text: Option<Bytes>,
}

impl Payload {
    pub fn files(files: Files) -> Result<Self> {
        let metadata = files
            .metadata
            .into_iter()
            .enumerate()
            .map(|(index, file)| {
                Ok(model::File {
                    id: index.to_string(),
                    file_type: outbound::mime(&file.name).0.into(),
                    file_name: file.name,
                    size: u64::try_from(file.size)?,
                    sha256: None,
                    preview: None,
                })
            })
            .collect::<Result<_>>()?;
        Ok(Self {
            files: metadata,
            sources: files.sources,
            text: None,
        })
    }

    fn text(own: &Device, text: String) -> Result<Self> {
        let size = u64::try_from(text.len())?;
        if size > MAX_BYTES {
            return Err("text too large".into());
        }
        let file = model::File {
            id: "0".into(),
            file_name: "message.txt".into(),
            file_type: "text/plain".into(),
            size,
            sha256: None,
            preview: Some(text),
        };
        let body = serde_json::to_vec(&Offer {
            info: own,
            files: BTreeMap::from([(file.id.as_str(), &file)]),
        })?;
        if body.len() > JSON_BYTES {
            return Err(TEXT_TOO_LONG.into());
        }
        Ok(Self {
            files: vec![],
            sources: Sources::default(),
            text: Some(body.into()),
        })
    }
}

#[derive(Serialize)]
struct Offer<'a> {
    info: &'a Device,
    files: BTreeMap<&'a str, &'a model::File>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Grant {
    session_id: String,
    files: BTreeMap<String, String>,
}

pub(in crate::quickshare) struct Sender {
    identity: Arc<Identity>,
    own: Device,
    multicast: SocketAddrV4,
}

impl Sender {
    pub(super) fn new(identity: Arc<Identity>, own: Device, multicast: SocketAddrV4) -> Self {
        Self {
            identity,
            own,
            multicast,
        }
    }

    pub fn text(&self, text: String) -> Result<Payload> {
        Payload::text(&self.own, text)
    }

    pub async fn run(
        &self,
        (address, fingerprint): (SocketAddrV4, String),
        id: String,
        payload: Payload,
        actions: mpsc::Receiver<Action>,
        events: mpsc::Sender<Event>,
        stop: watch::Receiver<bool>,
    ) {
        Peer {
            own: &self.own,
            address,
            connect: || self.connect(address, &fingerprint),
        }
        .run(id, payload, actions, events, stop)
        .await;
    }

    async fn connect(
        &self,
        address: SocketAddrV4,
        fingerprint: &str,
    ) -> Result<TlsStream<TcpStream>> {
        time::timeout(CONNECT_TIMEOUT, async {
            // Discovery's interface snapshot may have changed since the Shell chose the peer.
            let interfaces = discovery::interfaces(self.multicast).await?;
            if !discovery::on_subnet(&interfaces, self.multicast, *address.ip()) {
                return Err("peer is outside the LocalSend subnet".into());
            }
            let socket = TcpStream::connect(address).await?;
            connect_tls(&self.identity, address, fingerprint.to_owned(), socket).await
        })
        .await?
    }
}

struct Peer<'a, Connect> {
    own: &'a Device,
    address: SocketAddrV4,
    connect: Connect,
}

enum SendStage {
    Connecting,
    Waiting,
    Granted(String),
}

impl<S, Connect, Connection> Peer<'_, Connect>
where
    S: AsyncRead + AsyncWrite + Unpin,
    Connect: Fn() -> Connection,
    Connection: Future<Output = Result<S>>,
{
    async fn run(
        &self,
        id: String,
        payload: Payload,
        mut actions: mpsc::Receiver<Action>,
        events: mpsc::Sender<Event>,
        mut stop: watch::Receiver<bool>,
    ) {
        let Payload {
            files,
            sources,
            text,
        } = payload;
        let reader = Reader::new(sources);
        let mut stage = SendStage::Connecting;
        let result = tokio::select! {
            biased;
            _ = stop.wait_for(|stopped| *stopped) => Ok("canceled"),
            _ = actions.recv() => Ok("canceled"),
            result = self.send((&id, &events), files, text, &reader, &mut stage) => result,
        };
        let result =
            cancel_unsuccessful(result, &stage, async |session| self.cancel(session).await).await;
        let cleanup = reader.close().await;
        let result = match result {
            Ok("done") => cleanup.map(|()| "done"),
            result => result,
        };
        outbound::finish(id, result, events).await;
    }

    fn request(&self, route: &str) -> hyper::http::request::Builder {
        Request::post(format!("{API}{route}"))
            .header(header::HOST, self.address.to_string())
            .header(header::CONNECTION, "close")
    }

    async fn send(
        &self,
        (id, events): (&str, &mpsc::Sender<Event>),
        files: Vec<model::File>,
        text: Option<Bytes>,
        reader: &Reader,
        stage: &mut SendStage,
    ) -> Result<&'static str> {
        let offer = Offer {
            info: self.own,
            files: files.iter().map(|file| (file.id.as_str(), file)).collect(),
        };
        let is_text = text.is_some();
        let body = match text {
            Some(body) => body,
            None => serde_json::to_vec(&offer)?.into(),
        };
        let request = self
            .request("prepare-upload")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Full::new(body))?;
        events
            .send(Event::Changed(id.into(), "connecting", Info::new()))
            .await?;
        let stream = (self.connect)().await.map_err(|_| CONNECT_FAILED)?;
        events
            .send(Event::Changed(id.into(), "waiting", Info::new()))
            .await?;
        *stage = SendStage::Waiting;
        let (status, grant) = time::timeout(
            outbound::SEND_CONSENT,
            post(stream, request, async |response| {
                let status = response.status();
                let grant = if status == Status::OK && !is_text {
                    let body = Limited::new(response.into_body(), JSON_BYTES)
                        .collect()
                        .await
                        .map_err(|err| {
                            if err.is::<http_body_util::LengthLimitError>() {
                                Error("transfer-failed")
                            } else {
                                CONNECT_FAILED
                            }
                        })?;
                    Some(serde_json::from_slice::<Grant>(&body.to_bytes())?)
                } else {
                    None
                };
                Ok((status, grant))
            }),
        )
        .await
        .map_err(|_| Error("consent-timeout"))??;
        if is_text && status == Status::NO_CONTENT {
            return Ok("done");
        }
        let Some(grant) = grant else {
            return refusal(status);
        };
        if !valid_query_value(&grant.session_id) {
            return Err("invalid LocalSend session".into());
        }
        let session_id = &grant.session_id;
        *stage = SendStage::Granted(session_id.clone());
        if !grant
            .files
            .iter()
            .all(|(id, token)| offer.files.contains_key(id.as_str()) && valid_query_value(token))
        {
            return Err("invalid LocalSend grant".into());
        }
        if grant.files.is_empty() {
            return Ok("declined");
        }
        // The receiver can accept a subset of the offer.
        let accepted = files.iter().enumerate().filter_map(|(index, file)| {
            grant.files.get(&file.id).map(|token| (index, file, token))
        });
        let total = accepted.clone().try_fold(0u64, |total, (_, file, _)| {
            total.checked_add(file.size).ok_or("size overflow")
        })?;
        let mut progress = Progress {
            id,
            events,
            done: 0,
            total,
            last: Instant::now(),
        };
        outbound::progress(events, id, 0, total).await?;
        for (index, file, token) in accepted {
            let route = format!(
                "upload?sessionId={}&fileId={}&token={}",
                escape(session_id),
                escape(&file.id),
                escape(token)
            );
            let status = upload(
                (self.connect)().await.map_err(|_| CONNECT_FAILED)?,
                self.request(&route),
                (index, file.size),
                reader,
                &mut progress,
            )
            .await?;
            if status != Status::OK {
                return refusal(status);
            }
        }
        outbound::progress(events, id, progress.done, total).await?;
        Ok("done")
    }

    async fn cancel(&self, session: Option<&str>) -> Result<()> {
        let stream = (self.connect)().await?;
        let route = session.map_or_else(
            || "cancel".into(),
            |id| format!("cancel?sessionId={}", escape(id)),
        );
        let request = self.request(&route).body(Full::<Bytes>::default())?;
        post(stream, request, async |response| {
            if response.status().is_success() {
                Ok(())
            } else {
                Err(format!("HTTP {}", response.status().as_u16()).into())
            }
        })
        .await
    }
}

async fn cancel_unsuccessful(
    result: Result<&'static str>,
    stage: &SendStage,
    cancel: impl AsyncFnOnce(Option<&str>) -> Result<()>,
) -> Result<&'static str> {
    let session = match stage {
        SendStage::Granted(session) if !matches!(result, Ok("done")) => Some(session.as_str()),
        SendStage::Waiting if matches!(result, Ok("canceled")) => None,
        _ => return result,
    };
    let error = match time::timeout(CANCEL_TIMEOUT, cancel(session)).await {
        Ok(Ok(())) => return result,
        Ok(Err(error)) => error,
        Err(error) => error.into(),
    };
    tracing::debug!(%error, "LocalSend cancel failed");
    result
}

async fn upload<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    request: hyper::http::request::Builder,
    (index, size): (usize, u64),
    reader: &Reader,
    progress: &mut Progress<'_>,
) -> Result<Status> {
    let (mut tx, body) = Channel::<Bytes>::new(1);
    let request = request
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, size)
        .body(body)?;
    let response = post(stream, request, async |response| Ok(response.status()));
    tokio::pin!(response);
    let end = progress.done.checked_add(size).ok_or("size overflow")?;
    let produce = async {
        let count = u64::try_from(CHUNK)?;
        while progress.done < end {
            let left = end.checked_sub(progress.done).ok_or("invalid offset")?;
            let chunk = time::timeout(UPLOAD_IDLE, async {
                let bytes = reader
                    .read(index, usize::try_from(left.min(count))?)
                    .await
                    .map_err(|_| Error("source-read-failed"))?;
                let size = u64::try_from(bytes.len())?;
                Result::Ok(tx.send_data(Bytes::from(bytes)).await.ok().map(|()| size))
            })
            .await
            .map_err(|_| Error("read-idle"))??;
            let Some(size) = chunk else { break };
            progress.sent(size).await?;
        }
        drop(tx);
        Result::Ok(())
    };
    let status = tokio::select! {
        biased;
        status = &mut response => status?,
        finished = produce => {
            finished?;
            time::timeout(UPLOAD_IDLE, response).await.map_err(|_| Error("read-idle"))??
        }
    };
    if status == Status::OK && progress.done != end {
        return Err("LocalSend acknowledged an incomplete upload".into());
    }
    Ok(status)
}

pub(super) async fn post<S, B, T>(
    stream: S,
    request: Request<B>,
    handle: impl AsyncFnOnce(Response<Incoming>) -> Result<T>,
) -> Result<T>
where
    S: AsyncRead + AsyncWrite + Unpin,
    B: Body + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let (mut sender, connection) = http1::Builder::new()
        .max_header_size(super::server::HEAD_BYTES)
        .max_buf_size(super::server::HEAD_BYTES)
        .handshake(TokioIo::new(stream))
        .await
        .map_err(|_| CONNECT_FAILED)?;
    let response = async {
        let response = sender
            .send_request(request)
            .await
            .map_err(|_| CONNECT_FAILED)?;
        handle(response).await
    };
    tokio::pin!(response);
    // Poll the connection here so canceling a request also drops the socket.
    tokio::select! {
        biased;
        result = &mut response => result,
        _ = connection => response.await,
    }
}

struct Progress<'a> {
    id: &'a str,
    events: &'a mpsc::Sender<Event>,
    done: u64,
    total: u64,
    last: Instant,
}

impl Progress<'_> {
    async fn sent(&mut self, size: u64) -> Result<()> {
        self.done = self.done.checked_add(size).ok_or("size overflow")?;
        if self.last.elapsed() >= outbound::PROGRESS_INTERVAL && self.done < self.total {
            outbound::progress(self.events, self.id, self.done, self.total).await?;
            self.last = Instant::now();
        }
        Ok(())
    }
}

fn refusal(status: Status) -> Result<&'static str> {
    match status {
        Status::FORBIDDEN => Ok("declined"),
        Status::UNAUTHORIZED => Err(Error("pin-required").into()),
        Status::CONFLICT | Status::TOO_MANY_REQUESTS => Err(Error("busy").into()),
        _ => Err(Error("transfer-failed").into()),
    }
}

fn valid_query_value(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256
}

fn escape(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    #[test]
    fn text_checks_the_serialized_offer_against_the_json_cap() {
        let own = Device::local("Test".into(), "AB".repeat(32), 53317);
        let text = "é".repeat(MAX_BYTES as usize / 2);
        let body = Payload::text(&own, text.clone()).unwrap().text.unwrap();
        let offer = model::parse::<model::Prepare>(&body, JSON_BYTES).unwrap();
        assert_eq!(offer.text(), Some(text.as_str()));

        let error = Payload::text(&own, "\n".repeat(MAX_BYTES as usize))
            .err()
            .unwrap();
        assert_eq!(error.downcast_ref::<Error>(), Some(&TEXT_TOO_LONG));
    }

    #[tokio::test(start_paused = true)]
    async fn cancel_requests_preserve_the_original_outcome() {
        let granted = SendStage::Granted("test".into());
        for (result, stage, cancellation) in [
            (Ok("done"), &granted, None),
            (Ok("canceled"), &SendStage::Connecting, None),
            (Ok("canceled"), &SendStage::Waiting, Some(None)),
            (refusal(Status::FORBIDDEN), &SendStage::Waiting, None),
            (Ok("canceled"), &granted, Some(Some("test"))),
            (refusal(Status::FORBIDDEN), &granted, Some(Some("test"))),
            (refusal(Status::CONFLICT), &granted, Some(Some("test"))),
            (
                Err(Error("source-read-failed").into()),
                &granted,
                Some(Some("test")),
            ),
            (Err(Error("read-idle").into()), &granted, Some(Some("test"))),
        ] {
            let expected = result.as_ref().map_err(ToString::to_string).copied();
            let mut called = false;
            let start = Instant::now();
            let result = cancel_unsuccessful(result, stage, async |session| {
                assert_eq!(Some(session), cancellation);
                called = true;
                std::future::pending().await
            })
            .await;
            assert_eq!(called, cancellation.is_some());
            assert_eq!(
                start.elapsed(),
                if called {
                    Duration::from_secs(2)
                } else {
                    Duration::ZERO
                }
            );
            assert_eq!(result.map_err(|error| error.to_string()), expected);
        }
    }

    #[tokio::test]
    async fn cancel_reaches_tls_peer_during_a_held_upload() {
        cancel_reaches_tls_peer(false).await;
    }

    #[tokio::test]
    async fn cancel_without_session_id_reaches_tls_peer_while_waiting_for_consent() {
        cancel_reaches_tls_peer(true).await;
    }

    async fn cancel_reaches_tls_peer(waiting: bool) {
        use hyper::{server::conn::http1, service::service_fn};
        use std::{convert::Infallible, fs};

        let root = std::env::temp_dir().join(format!(
            "andromeda-localsend-cancel-{}",
            crate::state::random_id().unwrap()
        ));
        crate::state::private_dir(&root).unwrap();
        let store = crate::state::Store::new(root.clone());
        let mut config = store.load("Test".into()).unwrap();
        store.ensure_identity(&mut config).unwrap();
        let identity = Identity::load(&store).unwrap();
        fs::remove_dir_all(root).unwrap();

        let address: SocketAddrV4 = "127.0.0.1:53317".parse().unwrap();
        let own = Device::local("Test".into(), identity.fingerprint.clone(), address.port());
        let (control, actions) = mpsc::channel(1);
        let (cancel, mut canceled) = mpsc::channel(1);
        let service = service_fn(move |mut request: Request<Incoming>| {
            let (control, cancel) = (control.clone(), cancel.clone());
            async move {
                assert_eq!(request.method(), hyper::Method::POST);
                let route = request.uri().path_and_query().unwrap().as_str();
                let body = match route.strip_prefix(API).unwrap() {
                    "prepare-upload" => {
                        request.into_body().collect().await.unwrap();
                        if waiting {
                            control.send(Action::Cancel).await.unwrap();
                            return std::future::pending().await;
                        }
                        Bytes::from_static(br#"{"sessionId":"test","files":{"0":"token"}}"#)
                    }
                    "upload?sessionId=test&fileId=0&token=token" => {
                        let frame = request.body_mut().frame().await.unwrap().unwrap();
                        assert!(!frame.into_data().unwrap().is_empty());
                        control.send(Action::Cancel).await.unwrap();
                        return std::future::pending().await;
                    }
                    "cancel" if waiting => {
                        cancel.try_send(()).unwrap();
                        Bytes::new()
                    }
                    "cancel?sessionId=test" if !waiting => {
                        cancel.try_send(()).unwrap();
                        Bytes::new()
                    }
                    _ => panic!("unexpected request {route}"),
                };
                Ok::<_, Infallible>(Response::new(Full::new(body)))
            }
        });
        let peer = Peer {
            own: &own,
            address,
            connect: || async {
                let (client, server) = tokio::io::duplex(16 * 1024);
                let (acceptor, service) = (identity.acceptor.clone(), service.clone());
                tokio::spawn(async move {
                    let stream = acceptor.accept(server).await.unwrap();
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(stream), service)
                        .await;
                });
                connect_tls(&identity, address, identity.fingerprint.clone(), client).await
            },
        };
        let payload = Payload {
            files: vec![model::File {
                id: "0".into(),
                file_name: "large.bin".into(),
                file_type: "application/octet-stream".into(),
                size: 32 * 1024 * 1024,
                sha256: None,
                preview: None,
            }],
            sources: Sources::unreserved(vec![File::open("/dev/zero").unwrap()]),
            text: None,
        };
        let (events, mut updates) = mpsc::channel(8);
        let (_stop, stopped) = watch::channel(false);
        time::timeout(
            Duration::from_secs(5),
            peer.run("test".into(), payload, actions, events, stopped),
        )
        .await
        .unwrap();

        assert_eq!(canceled.try_recv(), Ok(()), "peer did not receive /cancel");
        let mut terminal = None;
        while let Some(event) = updates.recv().await {
            match event {
                Event::Changed(_, state, _) => terminal = Some(state),
                Event::Finished(_) => break,
                _ => panic!("unexpected event"),
            }
        }
        assert_eq!(terminal, Some("canceled"));
    }

    #[tokio::test]
    async fn http_refusals_use_quick_share_terminal_states_and_reasons() {
        for (status, state, reason) in [
            (Status::FORBIDDEN, "declined", None),
            (Status::UNAUTHORIZED, "failed", Some("pin-required")),
            (Status::CONFLICT, "failed", Some("busy")),
            (Status::TOO_MANY_REQUESTS, "failed", Some("busy")),
            (Status::BAD_REQUEST, "failed", Some("transfer-failed")),
        ] {
            let (events, mut updates) = mpsc::channel(2);
            outbound::finish("test".into(), refusal(status), events).await;
            let Some(Event::Changed(_, actual, info)) = updates.recv().await else {
                panic!("missing terminal state");
            };
            assert_eq!(actual, state);
            assert_eq!(
                info.get("error")
                    .and_then(|error| <&str>::try_from(error).ok()),
                reason
            );
            assert!(matches!(updates.recv().await, Some(Event::Finished(_))));
        }
    }

    #[tokio::test]
    async fn upload_streams_reader_chunks_with_content_length_including_empty_files() {
        use hyper::{server::conn::http1, service::service_fn};
        use std::{convert::Infallible, fs};

        let payload = vec![42; CHUNK + 1];
        let path = std::env::temp_dir().join(format!(
            "andromeda-localsend-upload-{}",
            crate::state::random_id().unwrap()
        ));
        crate::state::write_new(&path, &payload).unwrap();
        let source = File::open(&path).unwrap();
        fs::remove_file(path).unwrap();
        let reader = Reader::new(Sources::unreserved(vec![source]));
        let (events, _updates) = mpsc::channel(8);
        for expected in [&[][..], payload.as_slice()] {
            let size = expected.len() as u64;
            let (client, server) = tokio::io::duplex(4096);
            let mut progress = Progress {
                id: "test",
                events: &events,
                done: 0,
                total: size,
                last: Instant::now(),
            };
            let (status, server_result) = time::timeout(Duration::from_secs(5), async {
                let request = Request::post("/api/localsend/v2/upload")
                    .header(header::HOST, "test")
                    .header(header::CONNECTION, "close");
                let service = service_fn(|request: Request<Incoming>| async move {
                    assert_eq!(request.headers()[header::CONTENT_LENGTH], size.to_string());
                    assert!(!request.headers().contains_key(header::TRANSFER_ENCODING));
                    assert_eq!(
                        request.into_body().collect().await.unwrap().to_bytes(),
                        expected
                    );
                    Ok::<_, Infallible>(Response::new(Full::<Bytes>::default()))
                });
                tokio::join!(
                    upload(client, request, (0, size), &reader, &mut progress),
                    http1::Builder::new().serve_connection(TokioIo::new(server), service),
                )
            })
            .await
            .unwrap();
            assert_eq!(status.unwrap(), Status::OK);
            server_result.unwrap();
            assert_eq!(progress.done, size);
        }
        reader.close().await.unwrap();
    }
}
