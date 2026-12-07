use super::{
    super::{
        admission::{IncomingLimit, PeerKey, PendingOffer},
        download::{Destination, Worker},
        wait_until, Action, Event, Info,
    },
    model::{self, Accepted, Device, Prepare, API, JSON_BYTES},
    tls, Mode,
};
use andromeda_connect_quickshare::random;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Body, Bytes, Incoming},
    header::CONTENT_TYPE,
    server::conn::http1,
    service::service_fn,
    Method, Request, Response, StatusCode as Status,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use ring::digest::{Context, SHA256};
use std::{
    collections::{BTreeMap, HashMap},
    convert::Infallible,
    net::{Ipv4Addr, SocketAddrV4},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    sync::{mpsc, oneshot, watch, OwnedSemaphorePermit},
    time::{self, Instant},
};

pub(super) const HEAD_BYTES: usize = 16 * 1024;
const UPLOAD_RATE_WINDOW: Duration = Duration::from_secs(30);
const UPLOAD_MIN_BYTES: u64 = 16 * 1024;
pub(super) const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
pub(super) const CONNECTIONS: usize = 16;
const PER_IP: usize = 4;
const UPLOAD_ATTEMPTS: u8 = 3;
type Reply = Response<Full<Bytes>>;

#[derive(Default, Clone)]
pub(super) struct Connections(Arc<Mutex<HashMap<Ipv4Addr, usize>>>);
impl Connections {
    pub fn acquire(&self, ip: Ipv4Addr) -> Option<ConnectionSlot> {
        let mut counts = self.0.lock().ok()?;
        if counts.values().copied().sum::<usize>() >= CONNECTIONS {
            return None;
        }
        let count = counts.entry(ip).or_default();
        if *count >= PER_IP {
            return None;
        }
        *count = count.saturating_add(1);
        Some(ConnectionSlot(self.clone(), ip))
    }
}
pub(super) struct ConnectionSlot(Connections, Ipv4Addr);
impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        if let Ok(mut counts) = self.0 .0.lock() {
            if let Some(count) = counts.get_mut(&self.1) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    counts.remove(&self.1);
                }
            }
        }
    }
}

#[derive(Clone)]
pub(super) struct Server {
    mode: Arc<dyn Fn() -> Mode + Send + Sync>,
    offers: mpsc::Sender<Offer>,
    registrations: mpsc::Sender<(Ipv4Addr, Device, bool)>,
    session: Arc<Mutex<Option<Arc<Session>>>>,
    limit: IncomingLimit,
}
impl Server {
    pub fn new(
        mode: impl Fn() -> Mode + Send + Sync + 'static,
        registrations: mpsc::Sender<(Ipv4Addr, Device, bool)>,
    ) -> (Self, mpsc::Receiver<Offer>) {
        let (offers, incoming) = mpsc::channel(2);
        (
            Self {
                mode: Arc::new(mode),
                offers,
                registrations,
                session: Default::default(),
                limit: IncomingLimit::new(2),
            },
            incoming,
        )
    }
    pub fn cancel(&self) {
        if let Ok(slot) = self.session.lock() {
            if let Some(session) = slot.as_ref() {
                session.cancel.send_replace(true);
            }
        }
    }
    pub async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
        self,
        socket: S,
        ip: Ipv4Addr,
        own: Device,
        identity: &tls::Identity,
        deadline: Instant,
    ) {
        let Ok(Ok(stream)) = time::timeout_at(deadline, identity.acceptor.accept(socket)).await
        else {
            return;
        };
        let certificate = stream
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|certs| certs.first())
            .map(|cert| tls::fingerprint(cert.as_ref()));
        self.http(stream, ip, certificate, &own, deadline).await;
    }

    async fn http<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        stream: S,
        ip: Ipv4Addr,
        certificate: Option<String>,
        own: &Device,
        deadline: Instant,
    ) {
        let now = Instant::now();
        if now >= deadline {
            return;
        }
        let service = service_fn(|request| async {
            Ok::<_, Infallible>(self.route(request, ip, certificate.as_deref(), own).await)
        });
        let _ = http1::Builder::new()
            .timer(TokioTimer::new())
            .header_read_timeout(deadline.duration_since(now))
            .max_header_size(HEAD_BYTES)
            .max_buf_size(HEAD_BYTES)
            .half_close(false)
            .keep_alive(false)
            .serve_connection(TokioIo::new(stream), service)
            .await;
    }

    async fn route(
        &self,
        request: Request<Incoming>,
        ip: Ipv4Addr,
        cert: Option<&str>,
        own: &Device,
    ) -> Reply {
        let method = request.method();
        let route = request.uri().path().strip_prefix(API);
        let mode = (self.mode)();
        let registering = route == Some("register") && method == Method::POST;
        if !(mode.visible() || (mode.active() && registering)) {
            return reply(Status::FORBIDDEN);
        }
        match (method, route) {
            (&Method::POST, Some("register")) => {
                let mut device = match read_json::<Device>(request.into_body()).await {
                    Ok(device) => device,
                    Err(status) => return reply(status),
                };
                if !device.validate_from(cert) {
                    return reply(Status::BAD_REQUEST);
                }
                let proven = cert.is_some() && device.protocol == "https";
                let _ = self.registrations.try_send((ip, device, proven));
                json(own)
            }
            (&Method::GET, Some("info")) => json(own),
            (&Method::POST, Some("prepare-upload")) => {
                let mut prepare = match read_json::<Prepare>(request.into_body()).await {
                    Ok(prepare) => prepare,
                    Err(status) => return reply(status),
                };
                if !prepare.info.validate_from(cert) || prepare.info.protocol != "https" {
                    return reply(Status::BAD_REQUEST);
                }
                let Some(total) = prepare.total() else {
                    return reply(Status::BAD_REQUEST);
                };
                match self.start(ip, prepare, total) {
                    Ok(response) => response.await.unwrap_or_else(|_| reply(Status::FORBIDDEN)),
                    Err(status) => reply(status),
                }
            }
            (&Method::POST, Some("upload")) => self.upload(request, ip).await,
            (&Method::POST, Some("cancel")) => {
                let Some(query) = model::query(request.uri().query()) else {
                    return reply(Status::BAD_REQUEST);
                };
                let Some(session) = self.current() else {
                    return reply(Status::CONFLICT);
                };
                if session.ip != ip || !session.can_cancel(query.get("sessionId")) {
                    return reply(Status::FORBIDDEN);
                }
                session.cancel.send_replace(true);
                // Wait for the offer to release its slot so a retry can start.
                let _ = session.released.clone().changed().await;
                reply(Status::OK)
            }
            _ => reply(Status::NOT_FOUND),
        }
    }

    fn current(&self) -> Option<Arc<Session>> {
        self.session.lock().ok()?.clone()
    }

    fn start(
        &self,
        ip: Ipv4Addr,
        prepare: Prepare,
        total: u64,
    ) -> Result<oneshot::Receiver<Reply>, Status> {
        let mut slot = self
            .session
            .lock()
            .map_err(|_| Status::SERVICE_UNAVAILABLE)?;
        if !(self.mode)().visible() {
            return Err(Status::FORBIDDEN);
        }
        if slot.is_some() {
            return Err(Status::CONFLICT);
        }
        let (pending, permit) = self
            .limit
            .try_acquire(PeerKey::Lan(ip))
            .ok_or(Status::TOO_MANY_REQUESTS)?;
        let id = secret().map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
        let session_id = secret().map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
        let queue = self
            .offers
            .try_reserve()
            .map_err(|_| Status::TOO_MANY_REQUESTS)?;
        // One reserved terminal slot per upload connection and room to submit a chunk.
        let (uploads, incoming) = mpsc::channel(PER_IP + 1);
        let (release, released) = watch::channel(());
        let session = Arc::new(Session {
            id: session_id,
            ip,
            uploads,
            grants: Default::default(),
            cancel: watch::channel(false).0,
            released,
        });
        *slot = Some(session.clone());
        let (reply, response) = oneshot::channel();
        queue.send(Offer {
            id,
            session,
            slot: SessionSlot {
                current: self.session.clone(),
                _release: release,
            },
            pending,
            _permit: permit,
            prepare,
            total,
            reply,
            incoming,
        });
        Ok(response)
    }

    async fn upload(&self, request: Request<Incoming>, ip: Ipv4Addr) -> Reply {
        let Some(query) = model::query(request.uri().query()) else {
            return reply(Status::BAD_REQUEST);
        };
        let (Some(id), Some(file), Some(token)) = (
            query.get("sessionId"),
            query.get("fileId"),
            query.get("token"),
        ) else {
            return reply(Status::BAD_REQUEST);
        };
        let Some(session) = self.current() else {
            return reply(Status::CONFLICT);
        };
        if session.ip != ip || !matches_secret(&session.id, id) {
            return reply(Status::FORBIDDEN);
        }
        let Ok(end) = session.uploads.clone().reserve_owned().await else {
            return reply(Status::CONFLICT);
        };
        let grant = match session.claim(file, token) {
            Ok(claim) => claim,
            Err(status) => return reply(status),
        };
        let attempt = Attempt {
            file: file.clone(),
            index: grant.index,
            end: Some(end),
        };
        let mut cancel = session.cancel.subscribe();
        let result = tokio::select! {
            biased;
            _ = cancel.wait_for(|canceled| *canceled) => return reply(Status::CONFLICT),
            result = read_upload(request.into_body(), &grant, &session.uploads) => result,
        };
        match result {
            Ok(_) | Err(Status::BAD_REQUEST | Status::UNPROCESSABLE_ENTITY) => {
                reply(attempt.finish(result).await)
            }
            Err(status) => reply(status),
        }
    }
}

async fn read_json<T: serde::de::DeserializeOwned>(body: Incoming) -> Result<T, Status> {
    if body.size_hint().lower() > JSON_BYTES as u64 {
        return Err(Status::PAYLOAD_TOO_LARGE);
    }
    let data = time::timeout(REQUEST_TIMEOUT, Limited::new(body, JSON_BYTES).collect())
        .await
        .map_err(|_| Status::REQUEST_TIMEOUT)?
        .map_err(|error| {
            if error.is::<http_body_util::LengthLimitError>() {
                Status::PAYLOAD_TOO_LARGE
            } else {
                Status::BAD_REQUEST
            }
        })?;
    model::parse(&data.to_bytes(), JSON_BYTES).ok_or(Status::BAD_REQUEST)
}

fn reply(status: Status) -> Reply {
    let mut response = Response::new(Full::default());
    *response.status_mut() = status;
    response
}

fn json(data: &impl serde::Serialize) -> Reply {
    let Ok(body) = serde_json::to_vec(data) else {
        return reply(Status::INTERNAL_SERVER_ERROR);
    };
    let mut response = Response::new(Full::new(Bytes::from(body)));
    response.headers_mut().insert(
        CONTENT_TYPE,
        hyper::header::HeaderValue::from_static("application/json"),
    );
    response
}

fn secret() -> crate::Result<String> {
    Ok(tls::hex(&random::<16>()?))
}

#[allow(deprecated)]
fn matches_secret(expected: &str, actual: &str) -> bool {
    ring::constant_time::verify_slices_are_equal(expected.as_bytes(), actual.as_bytes()).is_ok()
}

struct Session {
    id: String,
    ip: Ipv4Addr,
    grants: Mutex<Option<BTreeMap<String, Grant>>>,
    cancel: watch::Sender<bool>,
    released: watch::Receiver<()>,
    uploads: mpsc::Sender<Upload>,
}
impl Session {
    fn can_cancel(&self, id: Option<&String>) -> bool {
        match id {
            Some(id) => matches_secret(&self.id, id),
            None => self.grants.lock().is_ok_and(|grants| grants.is_none()),
        }
    }

    fn claim(&self, file: &str, token: &str) -> Result<Grant, Status> {
        let mut grants = self
            .grants
            .lock()
            .map_err(|_| Status::SERVICE_UNAVAILABLE)?;
        let grant = grants
            .as_mut()
            .ok_or(Status::CONFLICT)?
            .get_mut(file)
            .ok_or(Status::BAD_REQUEST)?;
        if !matches_secret(&grant.token, token) {
            return Err(Status::FORBIDDEN);
        }
        if grant.blocked || *self.cancel.borrow() {
            return Err(Status::CONFLICT);
        }
        grant.blocked = true;
        Ok(grant.clone())
    }

    fn retry(&self, file: &str) -> crate::Result<bool> {
        let mut grants = self
            .grants
            .lock()
            .map_err(|_| "LocalSend grants unavailable")?;
        let grant = grants
            .as_mut()
            .and_then(|files| files.get_mut(file))
            .ok_or("missing LocalSend grant")?;
        grant.failures = grant.failures.saturating_add(1);
        grant.blocked = grant.failures >= UPLOAD_ATTEMPTS;
        Ok(grant.blocked)
    }
}
#[derive(Clone)]
struct Grant {
    token: String,
    index: i64,
    size: u64,
    hash: Option<String>,
    blocked: bool,
    failures: u8,
}
struct Upload {
    operation: Operation,
    response: Option<oneshot::Sender<Status>>,
}
enum Operation {
    Write {
        index: i64,
        offset: u64,
        data: Bytes,
        last: bool,
    },
    Restart {
        index: i64,
        file: String,
        status: Status,
    },
}
struct Attempt {
    file: String,
    index: i64,
    end: Option<mpsc::OwnedPermit<Upload>>,
}
impl Attempt {
    fn send_end(&mut self, result: Result<u64, Status>, response: Option<oneshot::Sender<Status>>) {
        if let Some(end) = self.end.take() {
            let operation = match result {
                Ok(offset) => Operation::Write {
                    index: self.index,
                    offset,
                    data: Bytes::new(),
                    last: true,
                },
                Err(status) => Operation::Restart {
                    index: self.index,
                    file: std::mem::take(&mut self.file),
                    status,
                },
            };
            end.send(Upload {
                operation,
                response,
            });
        }
    }
    async fn finish(mut self, result: Result<u64, Status>) -> Status {
        let (response, finished) = oneshot::channel();
        self.send_end(result, Some(response));
        finished.await.unwrap_or(Status::CONFLICT)
    }
}
impl Drop for Attempt {
    fn drop(&mut self) {
        // Hyper can drop the request future on disconnect. The reserved slot
        // lets us reset the part after any already queued chunk.
        self.send_end(Err(Status::BAD_REQUEST), None);
    }
}

async fn read_upload(
    mut body: Incoming,
    grant: &Grant,
    uploads: &mpsc::Sender<Upload>,
) -> Result<u64, Status> {
    if body
        .size_hint()
        .exact()
        .is_some_and(|size| size != grant.size)
    {
        return Err(Status::BAD_REQUEST);
    }
    let mut offset = 0u64;
    let mut sha = grant.hash.as_ref().map(|_| Context::new(&SHA256));
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| Status::BAD_REQUEST)?;
        let Ok(data) = frame.into_data() else {
            continue;
        };
        if data.is_empty() {
            continue;
        }
        let end = offset
            .checked_add(data.len() as u64)
            .filter(|end| *end <= grant.size)
            .ok_or(Status::BAD_REQUEST)?;
        if let Some(sha) = &mut sha {
            sha.update(&data);
        }
        // The HTTP buffer is capped at HEAD_BYTES. Move each frame to the
        // worker and wait for its write before polling the body again.
        let (response, written) = oneshot::channel();
        uploads
            .send(Upload {
                operation: Operation::Write {
                    index: grant.index,
                    offset,
                    data,
                    last: false,
                },
                response: Some(response),
            })
            .await
            .map_err(|_| Status::CONFLICT)?;
        let status = written.await.unwrap_or(Status::CONFLICT);
        if status != Status::OK {
            return Err(status);
        }
        offset = end;
    }
    if offset != grant.size {
        return Err(Status::BAD_REQUEST);
    }
    if let Some((expected, sha)) = grant.hash.as_ref().zip(sha) {
        if !expected.eq_ignore_ascii_case(&tls::hex(sha.finish().as_ref())) {
            return Err(Status::UNPROCESSABLE_ENTITY);
        }
    }
    Ok(offset)
}

struct SessionSlot {
    current: Arc<Mutex<Option<Arc<Session>>>>,
    _release: watch::Sender<()>,
}
impl Drop for SessionSlot {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.current.lock() {
            if let Some(session) = slot.take() {
                session.cancel.send_replace(true);
            }
        }
    }
}

pub(super) struct Offer {
    id: String,
    session: Arc<Session>,
    slot: SessionSlot,
    pending: PendingOffer,
    _permit: OwnedSemaphorePermit,
    prepare: Prepare,
    total: u64,
    reply: oneshot::Sender<Reply>,
    incoming: mpsc::Receiver<Upload>,
}

fn info() -> Info {
    let mut info = Info::new();
    let _ = info.string("protocol", "localsend");
    info
}

impl Offer {
    pub async fn run(
        self,
        destination: Destination,
        events: mpsc::Sender<Event>,
        consent: Duration,
    ) {
        let id = self.id.clone();
        let (state, result) = match self.receive(destination, &events, consent).await {
            Ok(outcome) => outcome,
            Err(_) => ("failed", info()),
        };
        let _ = events.send(Event::Changed(id.clone(), state, result)).await;
        let _ = events.send(Event::Finished(id)).await;
    }

    async fn receive(
        self,
        destination: Destination,
        events: &mpsc::Sender<Event>,
        consent: Duration,
    ) -> crate::Result<(&'static str, Info)> {
        let Self {
            id,
            session,
            slot: _slot,
            pending,
            _permit,
            prepare,
            total,
            mut reply,
            incoming,
        } = self;
        // Resolving many duplicate preview names can be expensive. Keep it
        // off the runtime thread, with the offer slot held until it finishes.
        let (prepare, preview) = tokio::task::spawn_blocking(move || -> crate::Result<_> {
            let preview = prepare.preview_files()?;
            Ok((prepare, preview))
        })
        .await??;
        let text = prepare.text();
        let mut introduction = info();
        introduction.string("device-name", &prepare.info.alias)?;
        introduction.string("device-type", prepare.info.kind())?;
        introduction.string("kind", if text.is_some() { "text" } else { "files" })?;
        introduction.files(preview)?;
        introduction.number("total-size", total)?;
        if let Some(text) = text {
            introduction.string("text-preview", text)?;
        }
        let (control, mut actions) = mpsc::channel(4);
        let (published, shown) = oneshot::channel();
        let mut cancel = session.cancel.subscribe();
        tokio::select! {
            biased;
            _ = cancel.wait_for(|canceled| *canceled) => {
                pending.cool_down();
                return Ok(("canceled", info()));
            },
            _ = reply.closed() => {
                pending.cool_down();
                return Ok(("canceled", info()));
            },
            published = events.send(Event::LocalSendOffer {
                id: id.clone(), info: introduction, control, published,
            }) => published?,
        }
        let action = tokio::select! {
            biased;
            _ = cancel.wait_for(|canceled| *canceled) => Some(Action::Cancel),
            _ = reply.closed() => Some(Action::Cancel),
            outcome = async { shown.await.ok()?; time::timeout(consent, actions.recv()).await.ok().flatten() } => outcome,
        };
        match action {
            Some(Action::Answer(true)) => drop(pending),
            action => {
                pending.cool_down();
                let state = match action {
                    Some(Action::Answer(false)) => "declined",
                    None => "timed-out",
                    _ => "canceled",
                };
                let _ = reply.send(self::reply(Status::FORBIDDEN));
                return Ok((state, info()));
            }
        }
        if let Some(text) = text {
            let mut result = info();
            result.string("text", text)?;
            return Ok(if reply.send(self::reply(Status::NO_CONTENT)).is_ok() {
                ("done", result)
            } else {
                ("canceled", info())
            });
        }

        let worker = Worker::new();
        let result = receive_files(
            Files {
                prepare,
                total,
                destination,
                reply,
                incoming,
            },
            &session,
            &worker,
            (&id, events),
            (&mut actions, &mut cancel),
        )
        .await;
        session.cancel.send_replace(true);
        worker.cleanup().await?;
        result
    }
}

struct Files {
    prepare: Prepare,
    total: u64,
    destination: Destination,
    reply: oneshot::Sender<Reply>,
    incoming: mpsc::Receiver<Upload>,
}

async fn receive_files(
    files: Files,
    session: &Session,
    worker: &Worker,
    (id, events): (&str, &mpsc::Sender<Event>),
    (actions, cancel): (&mut mpsc::Receiver<Action>, &mut watch::Receiver<bool>),
) -> crate::Result<(&'static str, Info)> {
    let Files {
        prepare,
        total,
        destination,
        mut reply,
        mut incoming,
    } = files;
    let startup = async {
        worker
            .prepare(destination.clone(), id.into(), prepare.offered_files()?)
            .await?;
        worker.start(total).await
    };
    let started = tokio::select! {
        biased;
        _ = cancel.wait_for(|canceled| *canceled) => return Ok(("canceled", info())),
        _ = actions.recv() => return Ok(("canceled", info())),
        _ = reply.closed() => return Ok(("canceled", info())),
        result = startup => result,
    };
    if !matches!(started, Ok(true)) {
        let no_space = started.is_ok()
            || started.as_ref().err().is_some_and(|error| {
                error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.raw_os_error() == Some(libc::ENOSPC))
            });
        let _ = reply.send(self::reply(Status::INSUFFICIENT_STORAGE));
        return Ok((if no_space { "no-space" } else { "failed" }, info()));
    }

    let mut grants = BTreeMap::new();
    for (index, (key, file)) in prepare.files.into_iter().enumerate() {
        grants.insert(
            key,
            Grant {
                token: secret()?,
                index: i64::try_from(index)?,
                size: file.size,
                hash: file.sha256,
                blocked: false,
                failures: 0,
            },
        );
    }
    let accepted = json(&Accepted {
        session_id: &session.id,
        files: grants
            .iter()
            .map(|(key, grant)| (key.as_str(), grant.token.as_str()))
            .collect(),
    });
    *session
        .grants
        .lock()
        .map_err(|_| "LocalSend grants unavailable")? = Some(grants);
    let mut last_report = Instant::now();
    let mut deadline = last_report
        .checked_add(UPLOAD_RATE_WINDOW)
        .ok_or("invalid LocalSend deadline")?;
    let mut window_bytes = 0u64;
    if reply.send(accepted).is_err() {
        return Ok(("canceled", info()));
    }
    progress(events, id, 0, total).await?;
    let mut reported = 0;
    let mut done = 0;
    loop {
        let report_at = if done == reported {
            None
        } else if last_report.elapsed() >= PROGRESS_INTERVAL {
            progress(events, id, done, total).await?;
            reported = done;
            last_report = Instant::now();
            None
        } else {
            last_report.checked_add(PROGRESS_INTERVAL)
        };
        let Upload {
            operation,
            response,
        } = tokio::select! {
            biased;
            _ = cancel.wait_for(|canceled| *canceled) => return Ok(("canceled", info())),
            _ = actions.recv() => return Ok(("canceled", info())),
            _ = time::sleep_until(deadline) => {
                if window_bytes < UPLOAD_MIN_BYTES {
                    return Ok(("timed-out", info()));
                }
                window_bytes = 0;
                deadline = deadline.checked_add(UPLOAD_RATE_WINDOW).ok_or("invalid LocalSend deadline")?;
                continue;
            },
            _ = wait_until(report_at) => continue,
            upload = incoming.recv() => upload.ok_or("LocalSend uploads closed")?,
        };
        let (result, status, retry) = match operation {
            Operation::Write {
                index,
                offset,
                data,
                last,
            } => (
                worker.write_upload(index, offset, data, last).await,
                Status::OK,
                None,
            ),
            Operation::Restart {
                index,
                file,
                status,
            } => (
                worker.restart(index).await.map(|done| (done, None)),
                status,
                Some(file),
            ),
        };
        let (updated, paths) = match result {
            Ok(result) => result,
            Err(error) => {
                if let Some(response) = response {
                    let _ = response.send(Status::INTERNAL_SERVER_ERROR);
                }
                return Err(error);
            }
        };
        window_bytes = window_bytes.saturating_add(updated.saturating_sub(done));
        done = updated;
        let exhausted = match retry {
            Some(file) => session.retry(&file)?,
            None => false,
        };
        if let Some(response) = response {
            let _ = response.send(status);
        }
        if exhausted {
            if reported > done {
                progress(events, id, done, total).await?;
            }
            return Ok(("failed", info()));
        }
        if let Some(paths) = paths {
            destination.record_received(&paths, &prepare.info.alias);
            if reported != done {
                progress(events, id, done, total).await?;
            }
            let mut result = info();
            result.paths(paths)?;
            return Ok(("done", result));
        }
    }
}

async fn progress(
    events: &mpsc::Sender<Event>,
    id: &str,
    done: u64,
    total: u64,
) -> crate::Result<()> {
    let mut info = info();
    info.number("done", done)?;
    info.number("total", total)?;
    events
        .send(Event::Changed(id.into(), "transferring", info))
        .await?;
    Ok(())
}

pub(super) async fn bind(ports: impl IntoIterator<Item = u16>) -> Option<tokio::net::TcpListener> {
    for port in ports {
        if let Ok(listener) =
            tokio::net::TcpListener::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port)).await
        {
            return Some(listener);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{fs, os::unix::fs::MetadataExt, path::PathBuf};
    use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};

    const ALICE: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 2);
    const BOB: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 3);

    struct Harness {
        server: Server,
        mode: watch::Sender<Mode>,
        offers: mpsc::Receiver<Offer>,
        registered: mpsc::Receiver<(Ipv4Addr, Device, bool)>,
        events: mpsc::Sender<Event>,
        received: mpsc::Receiver<Event>,
        path: PathBuf,
    }
    impl Harness {
        fn new(receiving: bool, discovering: bool) -> Self {
            let (mode, current) = watch::channel(Mode {
                receiving,
                discovering,
            });
            let (registrations, registered) = mpsc::channel(16);
            let (server, offers) = Server::new(move || *current.borrow(), registrations);
            let (events, received) = mpsc::channel(8);
            let path =
                std::env::temp_dir().join(format!("andromeda-ls-test-{}", secret().unwrap()));
            fs::create_dir(&path).unwrap();
            Self {
                server,
                mode,
                offers,
                registered,
                events,
                received,
                path,
            }
        }
        fn downloads(&self) -> PathBuf {
            self.path.join("Downloads/Swoop Share")
        }
        async fn open(&self, ip: Ipv4Addr, request: Vec<u8>, cert: Option<String>) -> DuplexStream {
            let (server, mut client) = tokio::io::duplex(2 * JSON_BYTES);
            let handler = self.server.clone();
            tokio::spawn(async move {
                handler
                    .http(
                        server,
                        ip,
                        cert,
                        &device(),
                        Instant::now() + REQUEST_TIMEOUT,
                    )
                    .await
            });
            client.write_all(&request).await.unwrap();
            client
        }
        async fn request(&self, ip: Ipv4Addr, route: &str, body: &[u8]) -> (u16, Vec<u8>) {
            response(self.open(ip, post(route, body), None).await).await
        }
        async fn prepare(
            &mut self,
            files: Value,
            consent: Duration,
        ) -> (DuplexStream, mpsc::Sender<Action>, Info) {
            let client = self
                .open(ALICE, post("prepare-upload", &intro(files)), None)
                .await;
            let job = self.offers.recv().await.unwrap();
            tokio::spawn(job.run(self.downloads().into(), self.events.clone(), consent));
            let Event::LocalSendOffer {
                info,
                control,
                published,
                ..
            } = self.received.recv().await.unwrap()
            else {
                panic!("expected offer");
            };
            published.send(()).unwrap();
            (client, control, info)
        }
        async fn terminal(&mut self, expected: &str) -> Info {
            let mut terminal = None;
            loop {
                match self.received.recv().await.unwrap() {
                    Event::Changed(_, "transferring", _) => {}
                    Event::Changed(_, state, info) => {
                        assert_eq!(state, expected);
                        assert!(terminal.replace(info).is_none());
                    }
                    Event::Finished(_) => return terminal.unwrap(),
                    _ => panic!("unexpected event"),
                }
            }
        }
        async fn progress(&mut self, done: u64, total: u64) {
            let event = time::timeout(Duration::from_secs(3), self.received.recv())
                .await
                .unwrap()
                .unwrap();
            let Event::Changed(_, "transferring", info) = event else {
                panic!("expected progress");
            };
            assert_eq!(u64::try_from(&info["done"]).unwrap(), done);
            assert_eq!(u64::try_from(&info["total"]).unwrap(), total);
        }
    }
    impl Drop for Harness {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.path).unwrap();
        }
    }

    fn device() -> Device {
        Device::local("Peer".into(), "AB".repeat(32), 1234)
    }
    fn intro(files: Value) -> Vec<u8> {
        serde_json::to_vec(&json!({"info": device(), "files": files})).unwrap()
    }
    fn file(id: &str, name: &str, size: u64) -> Value {
        json!({"id": id, "fileName": name, "size": size, "fileType": "application/octet-stream"})
    }
    fn text() -> Value {
        json!({"t": {"id": "t", "fileName": "message", "size": 5, "fileType": "text/plain", "preview": "hello"}})
    }
    fn post_head(route: &str, len: usize) -> Vec<u8> {
        format!("POST {API}{route} HTTP/1.1\r\nHost: test\r\nContent-Length: {len}\r\n\r\n")
            .into_bytes()
    }
    fn post(route: &str, body: &[u8]) -> Vec<u8> {
        let mut bytes = post_head(route, body.len());
        bytes.extend_from_slice(body);
        bytes
    }
    fn first_chunk(route: &str, body: &[u8]) -> Vec<u8> {
        let mut bytes = format!("POST {API}{route} HTTP/1.1\r\nHost: test\r\nTransfer-Encoding: chunked\r\n\r\n{:X}\r\n", body.len()).into_bytes();
        bytes.extend_from_slice(body);
        bytes.extend_from_slice(b"\r\n");
        bytes
    }
    fn chunked(route: &str, body: &[u8]) -> Vec<u8> {
        let mut bytes = first_chunk(route, body);
        bytes.extend_from_slice(b"0\r\n\r\n");
        bytes
    }
    async fn response(mut io: DuplexStream) -> (u16, Vec<u8>) {
        let mut bytes = Vec::new();
        io.read_to_end(&mut bytes).await.unwrap();
        let head = bytes.windows(4).position(|b| b == b"\r\n\r\n").unwrap();
        let status = std::str::from_utf8(&bytes[..head])
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        (status, bytes[head + 4..].to_vec())
    }
    async fn accept(client: DuplexStream, actions: &mpsc::Sender<Action>) -> Value {
        actions.send(Action::Answer(true)).await.unwrap();
        let (status, bytes) = response(client).await;
        assert_eq!(status, 200);
        serde_json::from_slice(&bytes).unwrap()
    }
    fn upload(grant: &Value, file: &str) -> String {
        format!(
            "upload?sessionId={}&fileId={file}&token={}",
            grant["sessionId"].as_str().unwrap(),
            grant["files"][file].as_str().unwrap()
        )
    }

    #[tokio::test]
    async fn hidden_allows_only_register_while_discovering() {
        let mut harness = Harness::new(false, false);
        let device = serde_json::to_vec(&device()).unwrap();
        assert_eq!(harness.request(ALICE, "register", &device).await.0, 403);
        harness.mode.send_replace(Mode {
            receiving: false,
            discovering: true,
        });
        for route in ["prepare-upload", "upload", "cancel", "info", "unknown"] {
            assert_eq!(harness.request(ALICE, route, b"").await.0, 403, "{route}");
        }
        let get = format!("GET {API}info HTTP/1.1\r\nHost: test\r\n\r\n").into_bytes();
        assert_eq!(response(harness.open(ALICE, get, None).await).await.0, 403);
        let certificate = "CD".repeat(32);
        let register = post("register", &device);
        let (status, body) = response(
            harness
                .open(ALICE, register, Some(certificate.clone()))
                .await,
        )
        .await;
        assert_eq!(status, 200);
        let own: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(own["protocol"], "https");
        assert!(own.get("announce").is_none());
        let (ip, registered, proven) = harness.registered.recv().await.unwrap();
        assert_eq!(ip, ALICE);
        assert_eq!(registered.fingerprint, certificate);
        assert!(proven);
        assert_eq!(harness.request(BOB, "register", &device).await.0, 200);
        let (ip, registered, proven) = harness.registered.recv().await.unwrap();
        assert_eq!(ip, BOB);
        assert_eq!(registered.fingerprint, "AB".repeat(32));
        assert!(!proven);
        assert!(harness.offers.try_recv().is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn pending_times_out_and_rejects_parallel_offers_without_touching_downloads() {
        let mut harness = Harness::new(true, false);
        let (client, _actions, info) = harness
            .prepare(json!({"a": file("a", "a", 3)}), Duration::from_secs(60))
            .await;
        assert_eq!(<&str>::try_from(&info["protocol"]).unwrap(), "localsend");
        assert!(!info.contains_key("trusted"));
        assert!(!harness.downloads().exists());
        let another = intro(text());
        for peer in [ALICE, BOB, Ipv4Addr::LOCALHOST] {
            assert_eq!(
                harness.request(peer, "prepare-upload", &another).await.0,
                409
            );
        }
        time::advance(Duration::from_secs(60)).await;
        assert_eq!(response(client).await.0, 403);
        harness.terminal("timed-out").await;
        assert!(!harness.downloads().exists());
    }

    #[tokio::test(start_paused = true)]
    async fn sender_cancel_disconnect_decline_and_text_all_withdraw_the_offer() {
        let mut harness = Harness::new(true, false);
        let consent = Duration::from_secs(60);
        let another = intro(text());
        let (client, _actions, _) = harness.prepare(text(), consent).await;
        assert_eq!(harness.request(BOB, "cancel", b"").await.0, 403);
        assert_eq!(
            harness
                .request(ALICE, "cancel?sessionId=wrong", b"")
                .await
                .0,
            403
        );
        assert_eq!(harness.request(ALICE, "cancel", b"").await.0, 200);
        assert_eq!(response(client).await.0, 403);
        harness.terminal("canceled").await;
        assert_eq!(
            harness.request(ALICE, "prepare-upload", &another).await.0,
            429
        );
        time::advance(Duration::from_secs(10)).await;

        let (client, _actions, _) = harness.prepare(text(), consent).await;
        drop(client);
        harness.terminal("canceled").await;
        time::advance(Duration::from_millis(9999)).await;
        assert_eq!(
            harness.request(ALICE, "prepare-upload", &another).await.0,
            429
        );
        time::advance(Duration::from_millis(1)).await;

        let (client, actions, _) = harness.prepare(text(), consent).await;
        actions.send(Action::Answer(false)).await.unwrap();
        assert_eq!(response(client).await.0, 403);
        harness.terminal("declined").await;
        assert_eq!(
            harness.request(ALICE, "prepare-upload", &another).await.0,
            429
        );
        time::advance(Duration::from_secs(10)).await;

        let (client, actions, info) = harness.prepare(text(), consent).await;
        assert_eq!(<&str>::try_from(&info["text-preview"]).unwrap(), "hello");
        actions.send(Action::Answer(true)).await.unwrap();
        let (status, body) = response(client).await;
        assert_eq!(status, 204);
        assert!(body.is_empty());
        assert_eq!(
            <&str>::try_from(&harness.terminal("done").await["text"]).unwrap(),
            "hello"
        );
        assert!(!harness.downloads().exists());
    }

    #[tokio::test]
    async fn uploads_check_binding_hash_and_replay_then_commit_safe_names() {
        let mut harness = Harness::new(true, false);
        let mut first = file("a", "../photo", 3);
        first["sha256"] = json!(tls::fingerprint(b"abc").to_lowercase());
        let (client, actions, _) = harness
            .prepare(
                json!({"a": first, "b": file("b", "/photo", 0)}),
                Duration::from_secs(60),
            )
            .await;
        assert!(!harness.downloads().exists());
        let grant = accept(client, &actions).await;
        assert_eq!(harness.request(ALICE, "cancel", b"").await.0, 403);
        let path = upload(&grant, "a");
        let token = grant["files"]["a"].as_str().unwrap();
        let session = grant["sessionId"].as_str().unwrap();
        assert_eq!(token.len(), 32);
        assert_ne!(grant["files"]["a"], grant["files"]["b"]);
        assert_eq!(harness.request(BOB, &path, b"abc").await.0, 403);
        assert_eq!(
            harness
                .request(ALICE, &path.replace(token, &"F".repeat(32)), b"abc")
                .await
                .0,
            403
        );
        assert_eq!(
            harness
                .request(ALICE, &path.replace(session, &"F".repeat(32)), b"abc")
                .await
                .0,
            403
        );
        let part = fs::read_dir(harness.downloads())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| {
                path.file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .starts_with(".photo.")
            })
            .unwrap();
        let inode = fs::metadata(&part).unwrap().ino();
        let mut bad = harness.open(ALICE, first_chunk(&path, b"bad"), None).await;
        harness.progress(0, 3).await;
        harness.progress(3, 3).await;
        assert_eq!(fs::read(&part).unwrap(), b"bad");
        assert_eq!(harness.request(ALICE, &path, b"abc").await.0, 409);
        bad.write_all(b"0\r\n\r\n").await.unwrap();
        assert_eq!(response(bad).await.0, 422);
        assert!(!harness.downloads().join("photo").exists());
        let metadata = fs::metadata(&part).unwrap();
        assert_eq!(metadata.len(), 0);
        assert_eq!(metadata.ino(), inode);
        harness.progress(0, 3).await;
        assert_eq!(harness.request(ALICE, &path, b"abc").await.0, 200);
        assert_eq!(harness.request(ALICE, &path, b"abc").await.0, 409);
        assert_eq!(
            harness.request(ALICE, &upload(&grant, "b"), b"").await.0,
            200
        );
        harness.terminal("done").await;
        assert_eq!(fs::read(harness.downloads().join("photo")).unwrap(), b"abc");
        assert_eq!(
            fs::read(harness.downloads().join("photo (1)")).unwrap(),
            b""
        );
        assert_eq!(fs::read_dir(harness.downloads()).unwrap().count(), 2);
    }

    #[tokio::test]
    async fn wrong_sizes_can_retry_and_three_mixed_failures_fail_the_transfer() {
        let mut harness = Harness::new(true, false);
        let mut hashed = file("c", "c", 3);
        hashed["sha256"] = json!(tls::fingerprint(b"abc"));
        let (client, actions, _) = harness
            .prepare(
                json!({
                    "a": file("a", "a", 3), "b": file("b", "b", 3), "c": hashed,
                }),
                Duration::from_secs(60),
            )
            .await;
        let grant = accept(client, &actions).await;
        let first = upload(&grant, "a");
        let mut over = first_chunk(&first, b"abc");
        over.extend_from_slice(b"1\r\nd\r\n");
        assert_eq!(response(harness.open(ALICE, over, None).await).await.0, 400);
        assert_eq!(harness.request(ALICE, &first, b"abc").await.0, 200);

        let second = upload(&grant, "b");
        let under = chunked(&second, b"x");
        assert_eq!(
            response(harness.open(ALICE, under, None).await).await.0,
            400
        );
        let mut incomplete = post_head(&second, 3);
        incomplete.extend_from_slice(b"x");
        let mut incomplete = harness.open(ALICE, incomplete, None).await;
        incomplete.shutdown().await.unwrap();
        assert_eq!(response(incomplete).await.0, 400);
        assert_eq!(harness.request(ALICE, &second, b"abc").await.0, 200);

        let path = upload(&grant, "c");
        assert_eq!(harness.request(ALICE, &path, b"long").await.0, 400);
        assert_eq!(harness.request(ALICE, &path, b"x").await.0, 400);
        assert_eq!(harness.request(ALICE, &path, b"bad").await.0, 422);
        harness.terminal("failed").await;
        assert_eq!(fs::read_dir(harness.downloads()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn cancel_releases_the_session_before_acknowledging_a_failed_upload() {
        let mut harness = Harness::new(true, false);
        let files = json!({"a": file("a", "a", 3)});
        let (client, actions, _) = harness
            .prepare(files.clone(), Duration::from_secs(60))
            .await;
        let grant = accept(client, &actions).await;
        assert_eq!(
            harness.request(ALICE, &upload(&grant, "a"), b"x").await.0,
            400
        );
        let cancel = format!("cancel?sessionId={}", grant["sessionId"].as_str().unwrap());
        assert_eq!(harness.request(ALICE, &cancel, b"").await.0, 200);
        let retry = model::parse::<Prepare>(&intro(files), JSON_BYTES).unwrap();
        assert!(harness.server.start(ALICE, retry, 3).is_ok());
        harness.terminal("canceled").await;
    }

    #[tokio::test]
    async fn large_upload_reaches_disk_before_the_body_ends() {
        let mut harness = Harness::new(true, false);
        let len = 2 * JSON_BYTES;
        let piece = [b'z'; 8192];
        let mut sha = Context::new(&SHA256);
        for _ in 0..len / piece.len() {
            sha.update(&piece);
        }
        let mut large = file("a", "large", len as u64);
        large["sha256"] = json!(tls::hex(sha.finish().as_ref()));
        let (client, actions, _) = harness
            .prepare(json!({"a": large}), Duration::from_secs(60))
            .await;
        let grant = accept(client, &actions).await;
        let request = post_head(&upload(&grant, "a"), len);
        let mut body = harness.open(ALICE, request, None).await;
        body.write_all(&piece).await.unwrap();
        harness.progress(0, len as u64).await;
        harness.progress(piece.len() as u64, len as u64).await;
        let part = fs::read_dir(harness.downloads())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(fs::read(part).unwrap(), piece);
        assert!(!harness.downloads().join("large").exists());

        for _ in 1..len / piece.len() {
            body.write_all(&piece).await.unwrap();
        }
        assert_eq!(response(body).await.0, 200);
        harness.terminal("done").await;
        assert_eq!(
            fs::metadata(harness.downloads().join("large"))
                .unwrap()
                .len(),
            len as u64
        );
        assert_eq!(fs::read_dir(harness.downloads()).unwrap().count(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn trickling_upload_times_out_and_removes_its_staged_bytes() {
        let mut harness = Harness::new(true, false);
        let (client, actions, _) = harness
            .prepare(json!({"a": file("a", "a", 3)}), Duration::from_secs(60))
            .await;
        let grant = accept(client, &actions).await;
        let session = harness.server.current().unwrap();
        let mut body = harness
            .open(ALICE, post_head(&upload(&grant, "a"), 3), None)
            .await;
        harness.progress(0, 3).await;
        time::advance(Duration::from_secs(29)).await;
        body.write_all(b"x").await.unwrap();
        harness.progress(1, 3).await;
        assert!(!*session.cancel.borrow());

        time::advance(Duration::from_millis(1001)).await;
        tokio::task::yield_now().await;
        assert!(*session.cancel.borrow());
        harness.terminal("timed-out").await;
        assert_eq!(response(body).await.0, 409);
        assert_eq!(fs::read_dir(harness.downloads()).unwrap().count(), 0);
        assert!(harness.server.current().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn upload_at_64_kib_per_second_passes_the_rate_window() {
        let mut harness = Harness::new(true, false);
        let piece = [b'z'; 64 * 1024];
        let len = 32 * piece.len();
        let (client, actions, _) = harness
            .prepare(
                json!({"a": file("a", "a", len as u64)}),
                Duration::from_secs(60),
            )
            .await;
        let grant = accept(client, &actions).await;
        let mut body = harness
            .open(ALICE, post_head(&upload(&grant, "a"), len), None)
            .await;
        harness.progress(0, len as u64).await;
        for _ in 0..len / piece.len() {
            time::advance(Duration::from_secs(1)).await;
            body.write_all(&piece).await.unwrap();
            assert!(matches!(
                harness.received.recv().await,
                Some(Event::Changed(_, "transferring", _))
            ));
        }
        assert_eq!(response(body).await.0, 200);
        harness.terminal("done").await;
        assert_eq!(
            fs::metadata(harness.downloads().join("a")).unwrap().len(),
            len as u64
        );
    }

    #[tokio::test]
    async fn overflow_is_bad_request_and_a_valid_huge_file_reaches_disk_admission() {
        let mut harness = Harness::new(true, false);
        let files = intro(json!({"a": file("a", "a", u64::MAX), "b": file("b", "b", 1)}));
        assert_eq!(
            harness.request(ALICE, "prepare-upload", &files).await.0,
            400
        );
        assert!(harness.offers.try_recv().is_err());

        let (client, actions, _) = harness
            .prepare(
                json!({"a": file("a", "a", u64::MAX)}),
                Duration::from_secs(60),
            )
            .await;
        assert!(!harness.downloads().exists());
        actions.send(Action::Answer(true)).await.unwrap();
        assert_eq!(response(client).await.0, 507);
        harness.terminal("no-space").await;
        assert_eq!(fs::read_dir(harness.downloads()).unwrap().count(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn tls_rejects_plaintext_and_waits_at_most_ten_seconds() {
        let harness = Harness::new(true, false);
        let store = crate::state::Store::new(harness.path.clone());
        let mut config = store.load("TLS test".into()).unwrap();
        store.ensure_identity(&mut config).unwrap();
        let identity = Arc::new(tls::Identity::load(&store).unwrap());

        for plaintext in [true, false] {
            let (server_io, mut client_io) = tokio::io::duplex(8192);
            let start = Instant::now();
            let server = harness.server.clone();
            let identity = identity.clone();
            tokio::spawn(async move {
                server
                    .serve(
                        server_io,
                        ALICE,
                        device(),
                        &identity,
                        start + REQUEST_TIMEOUT,
                    )
                    .await;
            });
            if plaintext {
                client_io
                    .write_all(b"GET / HTTP/1.1\r\nHost: test\r\n\r\n")
                    .await
                    .unwrap();
            }
            let mut bytes = Vec::new();
            client_io.read_to_end(&mut bytes).await.unwrap();
            assert!(!bytes.starts_with(b"HTTP/"));
            if !plaintext {
                assert!(start.elapsed() >= REQUEST_TIMEOUT);
                assert!(start.elapsed() <= REQUEST_TIMEOUT + Duration::from_millis(1));
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn request_head_and_both_json_framings_enforce_size_and_deadline() {
        let mut harness = Harness::new(true, false);
        let head = format!(
            "GET {API}info HTTP/1.1\r\nHost: test\r\nX-Test: {}\r\n\r\n",
            "x".repeat(HEAD_BYTES)
        );
        assert_eq!(
            response(harness.open(ALICE, head.into_bytes(), None).await)
                .await
                .0,
            431
        );
        let mut slow = harness
            .open(ALICE, b"POST /api/localsend/".to_vec(), None)
            .await;
        let mut bytes = Vec::new();
        slow.read_to_end(&mut bytes).await.unwrap();
        assert!(bytes.is_empty());

        let over = format!(
            "POST {API}prepare-upload HTTP/1.1\r\nHost: test\r\nContent-Length: {}\r\n\r\n",
            JSON_BYTES + 1
        );
        assert_eq!(
            response(harness.open(ALICE, over.into_bytes(), None).await)
                .await
                .0,
            413
        );
        let chunks = chunked("register", &vec![b' '; JSON_BYTES + 1]);
        assert_eq!(
            response(harness.open(ALICE, chunks, None).await).await.0,
            413
        );
        assert_eq!(harness.request(ALICE, "prepare-upload", b"{").await.0, 400);
        assert!(harness.offers.try_recv().is_err());
        assert!(harness.registered.try_recv().is_err());
    }

    #[test]
    fn connection_and_admission_limits_keep_separate_budgets() {
        let connections = Connections::default();
        let mut slots: Vec<_> = (0..PER_IP)
            .map(|_| connections.acquire(ALICE).unwrap())
            .collect();
        assert!(connections.acquire(ALICE).is_none());
        for n in 0..CONNECTIONS - PER_IP {
            slots.push(
                connections
                    .acquire(Ipv4Addr::new(10, 1, 0, n as u8))
                    .unwrap(),
            );
        }
        assert!(connections.acquire(BOB).is_none());
        slots.pop();
        assert!(connections.acquire(BOB).is_some());

        let localsend = IncomingLimit::new(2);
        let quick_share = IncomingLimit::new(4);
        let _a = localsend.try_acquire(PeerKey::Lan(ALICE)).unwrap();
        assert!(localsend.try_acquire(PeerKey::Lan(ALICE)).is_none());
        let _b = localsend.try_acquire(PeerKey::Lan(BOB)).unwrap();
        assert!(localsend
            .try_acquire(PeerKey::Lan(Ipv4Addr::LOCALHOST))
            .is_none());
        assert!(quick_share.try_acquire(PeerKey::Lan(ALICE)).is_some());
    }
}
