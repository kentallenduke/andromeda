//! Sender wire sequence ported from rqs_lib c9ac93f5 (GPL-3.0-only).
use super::{
    bluetooth_dial, deadline_after,
    discovery::{on_local_subnet, Target, Targets},
    link_close::{Cause, Reason},
    rfcomm,
    session::{Packet, Wire},
    Action, Event, Info, Result,
};
use crate::send_files::{Files, Reader, Sources};
use andromeda_connect_quickshare::{
    self as qs,
    crypto::ClientHandshake,
    endpoint::{self, Endpoint},
    payload::MAX_BYTES,
    proto::{location_nearby_connections as n, sharing_nearby as s},
    wire,
};
use n::payload_transfer_frame::{payload_header::PayloadType, PayloadChunk, PayloadHeader};
use prost::Message;
use s::connection_response_frame::Status;
use s::v1_frame::FrameType;
use std::{
    collections::HashSet,
    future::Future,
    io,
    net::{IpAddr, SocketAddrV4},
    path::Path,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    sync::{mpsc, watch},
    time::Instant,
};

pub(super) const SEND_CONSENT: Duration = Duration::from_secs(60);
pub(super) const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

struct Timeouts {
    consent: Duration,
    idle: Duration,
    completion: Duration,
}
impl Default for Timeouts {
    fn default() -> Self {
        Self {
            consent: SEND_CONSENT,
            idle: Duration::from_secs(30),
            completion: Duration::from_secs(15),
        }
    }
}
pub(super) struct Payload {
    sources: Sources,
    intro: s::IntroductionFrame,
    text: Option<Vec<u8>>,
    total: u64,
}
pub(super) const TOO_MUCH_METADATA: qs::Error =
    qs::Error("Quick Share file metadata exceeds 1 MiB");

fn introduction(intro: s::IntroductionFrame) -> s::Frame {
    wire::sharing(s::V1Frame {
        r#type: Some(FrameType::Introduction.into()),
        introduction: Some(intro),
        ..Default::default()
    })
}
pub(super) fn mime(name: &str) -> (&'static str, s::file_metadata::Type) {
    use s::file_metadata::Type::*;
    match Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => ("image/jpeg", Image),
        "png" => ("image/png", Image),
        "gif" => ("image/gif", Image),
        "webp" => ("image/webp", Image),
        "heic" => ("image/heic", Image),
        "mp4" => ("video/mp4", Video),
        "mov" => ("video/quicktime", Video),
        "mp3" => ("audio/mpeg", Audio),
        "m4a" => ("audio/mp4", Audio),
        "pdf" => ("application/pdf", Unknown),
        "txt" => ("text/plain", Unknown),
        "zip" => ("application/zip", Unknown),
        "apk" => ("application/vnd.android.package-archive", App),
        _ => ("application/octet-stream", Unknown),
    }
}
impl Payload {
    // Called on a blocking worker during the D-Bus call, before returning an id.
    pub fn files(files: Files) -> Result<Self> {
        let Files {
            metadata,
            sources,
            total,
        } = files;
        let mut intro = s::IntroductionFrame::default();
        let mut ids = HashSet::new();
        for file in metadata {
            let (mime, kind) = mime(&file.name);
            let id = loop {
                let id = i64::from_be_bytes(qs::random::<8>()?);
                if ids.insert(id) {
                    break id;
                }
            };
            intro.file_metadata.push(s::FileMetadata {
                name: Some(file.name),
                size: Some(file.size),
                payload_id: Some(id),
                mime_type: Some(mime.into()),
                r#type: Some(kind.into()),
                parent_folder: file.parent_folder,
                ..Default::default()
            });
        }
        // The receiver charges all sharing frames against the same BYTES budget.
        let frame = introduction(intro);
        let encoded = frame
            .encoded_len()
            .saturating_add(wire::paired_key()?.encoded_len())
            .saturating_add(wire::paired_result().encoded_len());
        if u64::try_from(encoded)? > MAX_BYTES {
            return Err(TOO_MUCH_METADATA.into());
        }
        let intro = frame
            .v1
            .and_then(|frame| frame.introduction)
            .ok_or("missing introduction")?;
        Ok(Self {
            sources,
            intro,
            text: None,
            total,
        })
    }
    pub fn text(text: String, is_url: bool) -> Result<Self> {
        if text.len() > 64 * 1024 {
            return Err("text too large".into());
        }
        let size = i64::try_from(text.len())?;
        let id = i64::from_be_bytes(qs::random::<8>()?);
        Ok(Self {
            sources: Sources::default(),
            text: Some(text.into_bytes()),
            total: u64::try_from(size)?,
            intro: s::IntroductionFrame {
                text_metadata: vec![s::TextMetadata {
                    payload_id: Some(id),
                    id: Some(id),
                    size: Some(size),
                    r#type: Some(
                        if is_url {
                            s::text_metadata::Type::Url
                        } else {
                            s::text_metadata::Type::Text
                        }
                        .into(),
                    ),
                    text_title: None,
                }],
                ..Default::default()
            },
        })
    }
}
pub(super) struct Upload {
    payload: Payload,
    reader: Reader,
}
impl Upload {
    pub(super) fn new(mut payload: Payload) -> Self {
        let reader = Reader::new(std::mem::take(&mut payload.sources));
        Self { payload, reader }
    }
}
#[derive(Default)]
struct EarlySharing {
    paired_result: Option<s::V1Frame>,
    response: Option<s::V1Frame>,
}
impl EarlySharing {
    async fn wait<S: AsyncRead + AsyncWrite + Unpin>(
        &mut self,
        wire: &mut Wire<S>,
        expected: FrameType,
        reason: &'static str,
    ) -> Result<Option<s::V1Frame>> {
        let early = match expected {
            FrameType::PairedKeyResult => self.paired_result.take(),
            FrameType::Response => self.response.take(),
            _ => None,
        };
        if early.is_some() {
            return Ok(early);
        }
        loop {
            let frame = match wire.packet(None).await? {
                Packet::Canceled | Packet::Disconnected => return Ok(None),
                Packet::Sharing(frame) => frame,
                _ => return Err(qs::Error(reason).into()),
            };
            if frame.r#type == Some(expected.into()) {
                return Ok(Some(frame));
            }
            wire.skip_frame()?;
            // Some peers send the result or consent before we reach that stage.
            if frame.r#type == Some(FrameType::PairedKeyResult.into())
                && expected == FrameType::PairedKeyEncryption
                && frame.paired_key_result.is_some()
            {
                self.paired_result.get_or_insert(frame);
            } else if frame.r#type == Some(FrameType::Response.into())
                && frame
                    .connection_response
                    .as_ref()
                    .is_some_and(|r| r.status.is_some())
            {
                self.response.get_or_insert(frame);
            }
        }
    }
}
async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    endpoint: &Endpoint,
    intro: s::IntroductionFrame,
    early: &mut EarlySharing,
) -> Result<Option<String>> {
    wire.set_endpoint_id(endpoint::endpoint_id()?);
    let mut request = wire::connection_request(endpoint, wire.endpoint_id())?;
    super::wifi_direct::advertise(&mut request).await;
    wire.send(&request).await?;
    let (client, init) = ClientHandshake::start()?;
    wire.send_raw(&init).await?;
    let (keys, finish) = client
        .finish(&wire.read_ukey2().await?)
        .map_err(|_| qs::Error("key-exchange-failed"))?;
    let pin = keys.pin.clone();
    wire.send_raw(&finish).await?;
    wire.send(&wire::connection_response()).await?;
    let response = wire.read_offline().await?;
    if response.r#type != Some(n::v1_frame::FrameType::ConnectionResponse.into())
        || response.connection_response.and_then(|r| r.response)
            != Some(n::connection_response_frame::ResponseStatus::Accept.into())
    {
        return Err(qs::Error("connection-rejected").into());
    }
    wire.channel = Some(keys.channel(false));
    wire.sharing(&wire::paired_key()?).await?;
    let Some(key) = early
        .wait(wire, FrameType::PairedKeyEncryption, "expected-paired-key")
        .await?
    else {
        return Ok(None);
    };
    if key.paired_key_encryption.is_none() {
        return Err(qs::Error("expected-paired-key").into());
    }
    wire.sharing(&wire::paired_result()).await?;
    let Some(result) = early
        .wait(wire, FrameType::PairedKeyResult, "expected-paired-result")
        .await?
    else {
        return Ok(None);
    };
    if result.paired_key_result.is_none() {
        return Err(qs::Error("expected-paired-result").into());
    }
    wire.sharing(&introduction(intro)).await?;
    Ok(Some(pin))
}
fn chunk(header: &PayloadHeader, offset: i64, body: Vec<u8>, last: bool) -> n::OfflineFrame {
    wire::offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::PayloadTransfer.into()),
        payload_transfer: Some(n::PayloadTransferFrame {
            packet_type: Some(n::payload_transfer_frame::PacketType::Data.into()),
            payload_header: Some(header.clone()),
            payload_chunk: Some(PayloadChunk {
                offset: Some(offset),
                flags: Some(i32::from(last)),
                body: Some(body),
            }),
            ..Default::default()
        }),
        ..Default::default()
    })
}
pub(super) async fn progress(
    events: &mpsc::Sender<Event>,
    id: &str,
    done: u64,
    total: u64,
) -> Result<()> {
    let mut info = Info::new();
    info.number("done", done)?;
    info.number("total", total)?;
    events
        .send(Event::Changed(id.into(), "transferring", info))
        .await?;
    Ok(())
}
pub(super) async fn wait_for_peer<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
) -> Result<&'static str> {
    loop {
        match wire.packet(None).await {
            Ok(Packet::Disconnected) if !wire.switching() => return Ok("peer-disconnect"),
            Ok(Packet::Canceled) => return Err(qs::Error("peer-canceled").into()),
            Ok(Packet::Sharing(frame)) => {
                if frame.r#type == Some(FrameType::Response.into())
                    && frame.connection_response.and_then(|r| r.status)
                        != Some(Status::Accept.into())
                {
                    return Err(qs::Error("peer-rejected").into());
                }
                wire.skip_frame()?;
            }
            Ok(_) => return Err(qs::Error("unexpected-transfer-packet").into()),
            Err(error)
                if !wire.switching()
                    && error
                        .downcast_ref::<io::Error>()
                        .is_some_and(|e| e.kind() == io::ErrorKind::UnexpectedEof) =>
            {
                return Ok("peer-eof");
            }
            Err(error) => return Err(error),
        }
    }
}
async fn send<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    id: &str,
    endpoint: &Endpoint,
    payload: Payload,
    reader: &Reader,
    events: &mpsc::Sender<Event>,
    timeouts: Timeouts,
) -> Result<&'static str> {
    // The sender has already chosen the peer and agreed to share.
    wire.allow_upgrades()?;
    let mut early = EarlySharing::default();
    let intro = payload.intro.clone();
    let pin = match wire
        .with_handshake(async |wire| handshake(wire, endpoint, intro, &mut early).await)
        .await?
    {
        Some(pin) => pin,
        None => return Ok("canceled"),
    };
    let mut info = Info::new();
    info.string("pin", &pin)?;
    events
        .send(Event::Changed(id.into(), "waiting", info))
        .await?;
    // The remote answer deadline is always 60 s; keep-alives do not extend it.
    let response = match tokio::time::timeout(
        timeouts.consent,
        early.wait(wire, FrameType::Response, "expected-response"),
    )
    .await
    {
        Ok(result) => result?,
        Err(_) => return Err(qs::Error("consent-timeout").into()),
    };
    let Some(response) = response else {
        return Ok("canceled");
    };
    let status = response
        .connection_response
        .and_then(|r| r.status)
        .ok_or(qs::Error("expected-response"))?;
    match Status::try_from(status) {
        Ok(Status::Accept) => {}
        Ok(Status::Reject) => return Ok("declined"),
        Ok(Status::NotEnoughSpace) => return Ok("no-space"),
        Ok(Status::TimedOut) => return Ok("timed-out"),
        _ => return Err(qs::Error("unsupported-response").into()),
    }
    wire.set_read_idle(timeouts.idle);
    progress(events, id, 0, payload.total).await?;
    let mut done = 0u64;
    let mut last_progress = Instant::now();
    let headers = if let Some(meta) = payload.intro.text_metadata.first() {
        vec![PayloadHeader {
            id: meta.payload_id,
            total_size: meta.size,
            r#type: Some(PayloadType::Bytes.into()),
            is_sensitive: Some(false),
            ..Default::default()
        }]
    } else {
        payload
            .intro
            .file_metadata
            .iter()
            .map(|meta| PayloadHeader {
                id: meta.payload_id,
                total_size: meta.size,
                file_name: meta.name.clone(),
                parent_folder: meta.parent_folder.clone(),
                r#type: Some(PayloadType::File.into()),
                is_sensitive: Some(false),
            })
            .collect()
    };
    for (index, header) in headers.into_iter().enumerate() {
        let size = header.total_size.ok_or("missing size")?;
        let mut offset = 0i64;
        // Empty files also receive LAST, unlike the reference's empty-file bug.
        while offset < size {
            let bytes = if let Some(text) = &payload.text {
                text.clone()
            } else {
                let remaining = size.checked_sub(offset).ok_or("invalid offset")?;
                let count = usize::try_from(remaining.min(i64::try_from(wire.file_chunk_size())?))?;
                tokio::select! {
                    biased;
                    result = wire.watch_upload() => { result?; return Ok("canceled"); },
                    bytes = reader.read(index, count) => bytes.map_err(|_| qs::Error("source-read-failed"))?,
                }
            };
            let count = i64::try_from(bytes.len())?;
            if !wire
                .send_payload(&chunk(&header, offset, bytes, false))
                .await?
            {
                return Ok("canceled");
            }
            offset = offset.checked_add(count).ok_or("offset overflow")?;
            done = done
                .checked_add(u64::try_from(count)?)
                .ok_or("size overflow")?;
            if last_progress.elapsed() >= PROGRESS_INTERVAL && done < payload.total {
                progress(events, id, done, payload.total).await?;
                last_progress = Instant::now();
            }
        }
        if !wire
            .send_payload(&chunk(&header, size, vec![], true))
            .await?
        {
            return Ok("canceled");
        }
    }
    wire.prepare_close_wait().await?;
    progress(events, id, done, payload.total).await?;
    let reason = match tokio::time::timeout(timeouts.completion, wait_for_peer(wire)).await {
        Ok(result) => result?,
        Err(_) => {
            wire.close_wait_expired()?;
            "ceiling"
        }
    };
    super::trace_outcome("send", reason);
    Ok(if reason == "ceiling" {
        "done-unacknowledged"
    } else {
        "done"
    })
}
fn lan_dial(address: SocketAddrV4) -> io::Result<impl Future<Output = io::Result<TcpStream>>> {
    if !on_local_subnet(*address.ip()) {
        return Err(io::Error::other(
            "address is no longer eligible for LAN discovery",
        ));
    }
    Ok(TcpStream::connect(address))
}

const LAN_DIAL_TIMEOUT: Duration = Duration::from_secs(15);
const FIRST_DIAL_WITH_ALTERNATE: Duration = Duration::from_secs(8);
fn dial_timeout(target: &Target) -> Duration {
    if matches!(target, Target::Bluetooth { .. }) {
        bluetooth_dial::CONNECT_TIMEOUT
    } else {
        LAN_DIAL_TIMEOUT
    }
}
fn dial_timeout_reason(target: &Target) -> qs::Error {
    if matches!(target, Target::Bluetooth { .. }) {
        qs::Error("Couldn't connect over Bluetooth")
    } else {
        qs::Error("connect-timeout")
    }
}
fn peer_suffix(first: u8, last: u8) -> String {
    format!("…:{first:02x}:{last:02x}")
}

// Both transports use the same handshake, consent, upgrades and transfer caps.
trait Transport: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Transport for T {}
type Dialed = (Box<dyn Transport>, Option<IpAddr>, Option<Cause>);

async fn dial(target: &Target, links: &rfcomm::Links, deadline: Instant) -> Result<Dialed> {
    match *target {
        Target::LocalSend { .. } => Err(qs::Error("unsupported").into()),
        Target::Lan(address) => {
            let [.., first, last] = address.ip().octets();
            let peer = peer_suffix(first, last);
            let dial = async {
                let socket = lan_dial(address)?.await?;
                let address = socket.peer_addr()?.ip();
                Ok::<_, io::Error>((Box::new(socket) as Box<dyn Transport>, Some(address), None))
            };
            match tokio::time::timeout_at(deadline, dial).await {
                Ok(Ok(connection)) => Ok(connection),
                Ok(Err(error)) => {
                    tracing::warn!(medium = "lan", stage = "dial", %peer, %error, "Quick Share dial failed");
                    Err(qs::Error("connect-failed").into())
                }
                Err(error) => {
                    tracing::warn!(medium = "lan", stage = "timeout", %peer, %error, "Quick Share dial failed");
                    Err(dial_timeout_reason(target).into())
                }
            }
        }
        Target::Bluetooth { local, peer } => {
            match bluetooth_dial::connect(local, peer, links.opened(), deadline).await {
                Ok(socket) => {
                    let cause = socket.close_cause();
                    Ok((Box::new(socket) as Box<dyn Transport>, None, Some(cause)))
                }
                Err(bluetooth_dial::DialError { stage, error }) => {
                    let [.., first, last] = peer;
                    let peer = peer_suffix(first, last);
                    tracing::warn!(medium = "rfcomm", stage, %peer, %error, "Quick Share dial failed");
                    Err(qs::Error("Couldn't connect over Bluetooth").into())
                }
            }
        }
    }
}

async fn connect<F: Future<Output = Result<Dialed>>>(
    targets: Targets,
    mut dial: impl FnMut(&Target, Instant) -> F,
    actions: &mut mpsc::Receiver<Action>,
    stop: &mut watch::Receiver<bool>,
) -> Result<Option<(Target, Dialed)>> {
    let connect = async {
        let Targets { primary, alternate } = targets;
        let timeout = dial_timeout(&primary);
        let deadline = deadline_after(if alternate.is_some() {
            timeout.min(FIRST_DIAL_WITH_ALTERNATE)
        } else {
            timeout
        });
        let error = match dial(&primary, deadline).await {
            Ok(connection) => return Ok((primary, connection)),
            Err(error) => error,
        };
        if matches!(primary, Target::LocalSend { .. }) {
            return Err(error);
        }
        let (target, deadline) = match alternate {
            Some(alternate) => {
                let deadline = deadline_after(dial_timeout(&alternate));
                (alternate, deadline)
            }
            None => {
                if Instant::now() >= deadline {
                    return Err(error);
                }
                let retry = deadline_after(Duration::from_secs(1));
                tokio::time::sleep_until(retry.min(deadline)).await;
                if Instant::now() >= deadline {
                    return Err(dial_timeout_reason(&primary).into());
                }
                (primary, deadline)
            }
        };
        let connection = dial(&target, deadline).await?;
        Ok((target, connection))
    };
    tokio::select! {
        biased;
        _ = async { if !*stop.borrow() { let _ = stop.changed().await; } } => Ok(None),
        _ = actions.recv() => Ok(None),
        result = connect => result.map(Some),
    }
}

pub(super) async fn run(
    (targets, links): (Targets, rfcomm::Links),
    id: String,
    endpoint: Endpoint,
    payload: Payload,
    actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    stop: watch::Receiver<bool>,
) {
    run_with_dial(
        (targets, |target: &Target, deadline| {
            let target = target.clone();
            let links = links.clone();
            async move { dial(&target, &links, deadline).await }
        }),
        id,
        endpoint,
        payload,
        actions,
        events,
        stop,
    )
    .await;
}

async fn run_with_dial<F: Future<Output = Result<Dialed>>>(
    (targets, dial): (Targets, impl FnMut(&Target, Instant) -> F),
    id: String,
    endpoint: Endpoint,
    payload: Payload,
    mut actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    mut stop: watch::Receiver<bool>,
) {
    let upload = Upload::new(payload);
    let _ = events
        .send(Event::Changed(id.clone(), "connecting", Info::new()))
        .await;
    let primary_bluetooth = matches!(targets.primary, Target::Bluetooth { .. });
    let result = match connect(targets, dial, &mut actions, &mut stop).await {
        Ok(Some((target, (socket, peer, cause)))) => {
            let bluetooth = matches!(target, Target::Bluetooth { .. });
            if bluetooth != primary_bluetooth {
                let medium = if bluetooth { "bluetooth" } else { "wifi-lan" };
                let _ = events.send(Event::Medium(id.clone(), medium)).await;
            }
            let mut wire = Wire::traced(socket, "send");
            wire.set_base_rfcomm(bluetooth);
            wire.set_close_cause(cause);
            wire.set_base_peer(peer);
            run_connected(wire, id, endpoint, upload, actions, events, stop).await;
            return;
        }
        Ok(None) => Ok("canceled"),
        Err(error) => Err(error),
    };
    let cleanup = upload.reader.close().await;
    finish(id, result.and_then(|state| cleanup.map(|()| state)), events).await;
}
#[cfg(test)]
pub(super) async fn run_stream<S: AsyncRead + AsyncWrite + Unpin>(
    socket: S,
    id: String,
    endpoint: Endpoint,
    upload: Upload,
    actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    stop: watch::Receiver<bool>,
) {
    run_connected(
        Wire::traced(socket, "send"),
        id,
        endpoint,
        upload,
        actions,
        events,
        stop,
    )
    .await;
}

#[cfg(test)]
pub(super) async fn run_coc_test_peer<S: AsyncRead + AsyncWrite + Unpin>(
    socket: S,
    id: String,
    endpoint: Endpoint,
    upload: Upload,
    events: mpsc::Sender<Event>,
) {
    let Upload { payload, reader } = upload;
    let mut wire = Wire::traced(socket, "send");
    let result = send(
        &mut wire,
        &id,
        &endpoint,
        payload,
        &reader,
        &events,
        Timeouts::default(),
    )
    .await;
    // The receiving daemon closes CoC after sending Disconnection. A reply
    // from Wire::close could enter the socket queue as the bridge shuts down.
    drop(wire);
    let cleanup = reader.close().await;
    finish(id, result.and_then(|state| cleanup.map(|()| state)), events).await;
}

async fn run_connected<S: AsyncRead + AsyncWrite + Unpin>(
    mut wire: Wire<S>,
    id: String,
    endpoint: Endpoint,
    upload: Upload,
    mut actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    mut stop: watch::Receiver<bool>,
) {
    let Upload { payload, reader } = upload;
    wire.observe(&id, &events);
    let deadline = wire.deadline();
    let result = tokio::select! {
        biased;
        _ = async { if !*stop.borrow() { let _ = stop.changed().await; } } => Ok("canceled"),
        _ = actions.recv() => Ok("canceled"),
        _ = super::session::deadline_elapsed(deadline) => Err(wire.upgrade_timeout().into()),
        result = send(&mut wire, &id, &endpoint, payload, &reader, &events, Timeouts::default()) => result,
    };
    match &result {
        Ok("canceled") => wire.note_close(Reason::Cancelled),
        Ok(_) => (),
        Err(error) => wire.note_close(Reason::session(error.as_ref())),
    }
    close(wire).await;
    let cleanup = reader.close().await;
    finish(id, result.and_then(|state| cleanup.map(|()| state)), events).await;
}
pub(super) async fn close<S: AsyncRead + AsyncWrite + Unpin>(mut wire: Wire<S>) {
    wire.close().await;
    let notification = wire.take_notification();
    drop(wire);
    if let Some(notification) = notification {
        notification.await;
    }
}
pub(super) async fn finish(id: String, result: Result<&'static str>, events: mpsc::Sender<Event>) {
    let mut info = Info::new();
    let (state, reason) = match result {
        Ok("done-unacknowledged") => ("done", "done-unacknowledged"),
        Ok(state) => (state, state),
        Err(error)
            if error.downcast_ref::<qs::Error>() == Some(&qs::Error("base disconnected")) =>
        {
            ("canceled", "canceled")
        }
        Err(error) => {
            let reason = match error.downcast_ref::<qs::Error>() {
                Some(qs::Error(
                    reason @ ("connect-failed"
                    | "pin-required"
                    | "busy"
                    | "connect-timeout"
                    | "connection-rejected"
                    | "key-exchange-failed"
                    | "handshake-timeout"
                    | "consent-timeout"
                    | "expected-paired-key"
                    | "expected-paired-result"
                    | "expected-response"
                    | "unsupported-response"
                    | "too-many-skipped-frames"
                    | "unexpected-transfer-packet"
                    | "peer-canceled"
                    | "peer-rejected"
                    | "Couldn't connect over Bluetooth"
                    | "source-read-failed"
                    | "read-idle"),
                )) => *reason,
                _ => "transfer-failed",
            };
            let state = match reason {
                "read-idle" | "connect-timeout" | "handshake-timeout" | "consent-timeout" => {
                    "timed-out"
                }
                _ => "failed",
            };
            let _ = info.string("error", reason);
            (state, reason)
        }
    };
    super::trace_outcome("send", reason);
    let _ = events.send(Event::Changed(id.clone(), state, info)).await;
    let _ = events.send(Event::Finished(id)).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quickshare::session::MAX_IGNORED_FRAMES;
    use crate::send_files::CHUNK;
    use prost::Message;
    use qs::crypto::ServerHandshake;
    use std::{
        fs::File,
        io::Read,
        os::{fd::AsRawFd, unix::fs::symlink},
        path::PathBuf,
        pin::Pin,
        task::{Context, Poll},
    };
    use tokio::io::{AsyncReadExt, ReadBuf};

    // Observe actual socket writes so tests cancel while a payload is blocked.
    struct Observed {
        socket: tokio::io::DuplexStream,
        writes: watch::Sender<usize>,
    }
    impl AsyncRead for Observed {
        fn poll_read(
            mut self: Pin<&mut Self>,
            cx: &mut Context<'_>,
            buf: &mut ReadBuf<'_>,
        ) -> Poll<std::io::Result<()>> {
            Pin::new(&mut self.socket).poll_read(cx, buf)
        }
    }
    impl AsyncWrite for Observed {
        fn poll_write(
            mut self: Pin<&mut Self>,
            cx: &mut Context<'_>,
            buf: &[u8],
        ) -> Poll<std::io::Result<usize>> {
            let count = std::task::ready!(Pin::new(&mut self.socket).poll_write(cx, buf))?;
            self.writes.send_modify(|total| *total += count);
            Poll::Ready(Ok(count))
        }
        fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Pin::new(&mut self.socket).poll_flush(cx)
        }
        fn poll_shutdown(
            mut self: Pin<&mut Self>,
            cx: &mut Context<'_>,
        ) -> Poll<std::io::Result<()>> {
            Pin::new(&mut self.socket).poll_shutdown(cx)
        }
    }

    // Make the peer's reply readable in the same poll that writes LAST.
    struct ReplyAfterWrite {
        reply: std::io::Cursor<Vec<u8>>,
        written: bool,
    }
    impl AsyncRead for ReplyAfterWrite {
        fn poll_read(
            mut self: Pin<&mut Self>,
            _: &mut Context<'_>,
            buf: &mut ReadBuf<'_>,
        ) -> Poll<std::io::Result<()>> {
            if !self.written {
                return Poll::Pending;
            }
            let count = Read::read(&mut self.reply, buf.initialize_unfilled())?;
            buf.advance(count);
            Poll::Ready(Ok(()))
        }
    }
    impl AsyncWrite for ReplyAfterWrite {
        fn poll_write(
            mut self: Pin<&mut Self>,
            _: &mut Context<'_>,
            buf: &[u8],
        ) -> Poll<std::io::Result<usize>> {
            self.written = true;
            Poll::Ready(Ok(buf.len()))
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Poll::Ready(Ok(()))
        }
        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
            Poll::Ready(Ok(()))
        }
    }

    async fn completion_after_last(reply: &[n::OfflineFrame]) -> Result<&'static str> {
        let (client, init) = qs::crypto::ClientHandshake::start().unwrap();
        let (server, response) = ServerHandshake::start(&init).unwrap();
        let (keys, finish) = client.finish(&response).unwrap();
        let mut peer = server.finish(&finish).unwrap().channel(true);
        let reply = reply
            .iter()
            .flat_map(|frame| {
                qs::framing::encode(&peer.encrypt(&frame.encode_to_vec()).unwrap()).unwrap()
            })
            .collect();
        let mut wire = Wire::new(ReplyAfterWrite {
            reply: std::io::Cursor::new(reply),
            written: false,
        });
        wire.channel = Some(keys.channel(false));
        let header = PayloadHeader {
            id: Some(42),
            total_size: Some(0),
            r#type: Some(PayloadType::File.into()),
            ..Default::default()
        };
        if !wire.send_payload(&chunk(&header, 0, vec![], true)).await? {
            return Ok("canceled");
        }
        wire.prepare_close_wait().await?;
        wait_for_peer(&mut wire).await
    }

    #[tokio::test]
    async fn disconnection_immediately_after_last_is_completion() {
        assert_eq!(
            completion_after_last(&[wire::disconnect()]).await.unwrap(),
            "peer-disconnect"
        );
    }

    #[tokio::test]
    async fn eof_immediately_after_last_is_completion() {
        assert_eq!(completion_after_last(&[]).await.unwrap(), "peer-eof");
    }

    #[tokio::test]
    async fn cancel_immediately_after_last_wins_over_completion() {
        let cancel = wire::bytes_frames(&wire::cancel()).unwrap();
        let error = completion_after_last(&cancel).await.unwrap_err();
        assert_eq!(
            error.downcast_ref::<qs::Error>(),
            Some(&qs::Error("peer-canceled"))
        );
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "andromeda-qs-send-{}",
                crate::state::random_id().unwrap()
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn file(&self, name: &str, data: &[u8]) -> String {
            let path = self.0.join(name);
            std::fs::write(&path, data).unwrap();
            path.to_str().unwrap().into()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn endpoint() -> Endpoint {
        Endpoint {
            name: "Our computer".into(),
            kind: 3,
        }
    }
    async fn receiver<S: AsyncRead + AsyncWrite + Unpin>(
        socket: S,
    ) -> (Wire<S>, String, s::IntroductionFrame) {
        let (mut wire, pin) = receiver_with_paired_key(socket).await;
        wire.sharing(&wire::paired_key().unwrap()).await.unwrap();
        expect_paired_result(&mut wire).await;
        wire.sharing(&wire::paired_result()).await.unwrap();
        let intro = expect_introduction(&mut wire).await;
        (wire, pin, intro)
    }
    async fn receiver_with_paired_key<S: AsyncRead + AsyncWrite + Unpin>(
        socket: S,
    ) -> (Wire<S>, String) {
        let mut wire = Wire::new(socket);
        let request = wire::parse_offline(&wire.raw().await.unwrap()).unwrap();
        assert_eq!(
            request.r#type,
            Some(n::v1_frame::FrameType::ConnectionRequest.into())
        );
        let request = request.connection_request.unwrap();
        assert_eq!(request.endpoint_name.unwrap(), b"Our computer");
        assert_eq!(
            Endpoint::decode(&request.endpoint_info.unwrap()).unwrap(),
            endpoint()
        );
        assert_eq!(
            request.mediums,
            [n::connection_request_frame::Medium::WifiLan as i32]
        );
        let (server, reply) = ServerHandshake::start(&wire.raw().await.unwrap()).unwrap();
        wire.send_raw(&reply).await.unwrap();
        let keys = server.finish(&wire.raw().await.unwrap()).unwrap();
        let pin = keys.pin.clone();
        let response = wire::parse_offline(&wire.raw().await.unwrap()).unwrap();
        assert_eq!(
            response.connection_response.unwrap().response,
            Some(n::connection_response_frame::ResponseStatus::Accept.into())
        );
        wire.send(&wire::connection_response()).await.unwrap();
        wire.channel = Some(keys.channel(true));
        assert!(
            matches!(wire.packet(None).await.unwrap(), Packet::Sharing(f) if f.paired_key_encryption.is_some())
        );
        (wire, pin)
    }
    async fn expect_paired_result<S: AsyncRead + AsyncWrite + Unpin>(wire: &mut Wire<S>) {
        assert!(
            matches!(wire.packet(None).await.unwrap(), Packet::Sharing(f) if f.paired_key_result.is_some())
        );
    }
    async fn expect_introduction<S: AsyncRead + AsyncWrite + Unpin>(
        wire: &mut Wire<S>,
    ) -> s::IntroductionFrame {
        let Packet::Sharing(f) = wire.packet(None).await.unwrap() else {
            panic!("expected introduction");
        };
        assert_eq!(f.r#type, Some(FrameType::Introduction.into()));
        f.introduction.unwrap()
    }
    fn states(mut events: mpsc::Receiver<Event>) -> Vec<(&'static str, Info)> {
        let mut result = vec![];
        while let Ok(event) = events.try_recv() {
            if let Event::Changed(id, state, info) = event {
                assert_eq!(id, "send");
                result.push((state, info));
            }
        }
        result
    }

    #[test]
    fn lan_dial_refuses_an_ineligible_cached_address_before_connecting() {
        let address = SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, 12345);
        assert!(lan_dial(address).is_err());
    }

    fn lan_target() -> Target {
        Target::Lan("192.0.2.1:12345".parse().unwrap())
    }

    #[tokio::test(start_paused = true)]
    async fn retry_uses_the_alternate_immediately_or_the_same_medium_after_one_second() {
        let bluetooth = Target::Bluetooth {
            local: [1; 6],
            peer: [2; 6],
        };
        for alternate in [Some(bluetooth.clone()), None] {
            let primary = lan_target();
            let retry = alternate.clone().unwrap_or_else(|| primary.clone());
            let delay = if alternate.is_some() {
                Duration::ZERO
            } else {
                Duration::from_secs(1)
            };
            let (_actions, mut actions) = mpsc::channel(1);
            let (_stop, mut stop) = watch::channel(false);
            let mut calls = Vec::new();
            let start = Instant::now();
            let error = connect(
                Targets {
                    primary: primary.clone(),
                    alternate,
                },
                |target, deadline| {
                    calls.push((target.clone(), start.elapsed(), deadline));
                    std::future::ready(Err(qs::Error(if calls.len() == 1 {
                        "connect-failed"
                    } else {
                        "connect-timeout"
                    })
                    .into()))
                },
                &mut actions,
                &mut stop,
            )
            .await
            .err()
            .unwrap();
            let (first_deadline, retry_deadline) = if retry == primary {
                let deadline = start + LAN_DIAL_TIMEOUT;
                (deadline, deadline)
            } else {
                (
                    start + Duration::from_secs(8),
                    start + bluetooth_dial::CONNECT_TIMEOUT,
                )
            };
            assert_eq!(
                calls,
                [
                    (primary, Duration::ZERO, first_deadline),
                    (retry, delay, retry_deadline)
                ]
            );
            assert_eq!(
                error.downcast_ref::<qs::Error>(),
                Some(&qs::Error("connect-timeout"))
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_lan_dial_reaches_the_bluetooth_alternate_after_eight_seconds() {
        let primary = lan_target();
        let alternate = Target::Bluetooth {
            local: [1; 6],
            peer: [2; 6],
        };
        let (_actions, mut actions) = mpsc::channel(1);
        let (_stop, mut stop) = watch::channel(false);
        let start = Instant::now();
        let mut calls = Vec::new();
        let (target, _) = connect(
            Targets {
                primary: primary.clone(),
                alternate: Some(alternate.clone()),
            },
            |target, deadline| {
                calls.push((target.clone(), Instant::now(), deadline));
                let lan = matches!(target, Target::Lan(_));
                async move {
                    if lan {
                        tokio::time::sleep_until(deadline).await;
                        Err(qs::Error("connect-timeout").into())
                    } else {
                        let (socket, _peer) = tokio::io::duplex(1024);
                        Ok((Box::new(socket) as Box<dyn Transport>, None, None))
                    }
                }
            },
            &mut actions,
            &mut stop,
        )
        .await
        .unwrap()
        .unwrap();

        let retry = start + Duration::from_secs(8);
        assert_eq!(target, alternate);
        assert_eq!(Instant::now(), retry);
        assert_eq!(
            calls,
            [
                (primary, start, retry),
                (alternate, retry, retry + bluetooth_dial::CONNECT_TIMEOUT)
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn cancel_during_the_retry_wait_finishes_the_send() {
        let (actions, receiver) = mpsc::channel(1);
        let (_stop, stop) = watch::channel(false);
        let (events, changes) = mpsc::channel(8);
        let (attempted, attempt) = tokio::sync::oneshot::channel();
        let mut attempted = Some(attempted);
        let send = run_with_dial(
            (
                Targets {
                    primary: lan_target(),
                    alternate: None,
                },
                |_: &Target, _| {
                    attempted.take().unwrap().send(()).unwrap();
                    std::future::ready(Err(qs::Error("connect-failed").into()))
                },
            ),
            "send".into(),
            endpoint(),
            Payload::text("test".into(), false).unwrap(),
            receiver,
            events,
            stop,
        );
        let cancel = async {
            attempt.await.unwrap();
            tokio::time::advance(Duration::from_millis(500)).await;
            actions.send(Action::Cancel).await.unwrap();
        };
        let start = Instant::now();
        tokio::join!(send, cancel);
        assert_eq!(start.elapsed(), Duration::from_millis(500));
        let states: Vec<_> = states(changes)
            .into_iter()
            .map(|(state, _)| state)
            .collect();
        assert_eq!(states, ["connecting", "canceled"]);
    }

    #[tokio::test(start_paused = true)]
    async fn disconnect_after_the_first_nearby_frame_does_not_retry_the_dial() {
        let (_actions, actions) = mpsc::channel(1);
        let (_stop, stop) = watch::channel(false);
        let (events, changes) = mpsc::channel(8);
        let (socket, peer) = tokio::io::duplex(1024);
        let mut socket = Some(socket);
        let send = run_with_dial(
            (
                Targets {
                    primary: lan_target(),
                    alternate: None,
                },
                |_: &Target, _| {
                    std::future::ready(Ok((
                        Box::new(socket.take().unwrap()) as Box<dyn Transport>,
                        None,
                        None,
                    )))
                },
            ),
            "send".into(),
            endpoint(),
            Payload::text("test".into(), false).unwrap(),
            actions,
            events,
            stop,
        );
        let disconnect = async {
            let mut peer = Wire::new(peer);
            let request = wire::parse_offline(&peer.raw().await.unwrap()).unwrap();
            assert!(request.connection_request.is_some());
        };
        tokio::join!(send, disconnect);
        assert!(socket.is_none());
        assert_ne!(states(changes).last().unwrap().0, "connecting");
    }

    fn progress_frame() -> s::Frame {
        wire::sharing(s::V1Frame {
            r#type: Some(7),
            ..Default::default()
        })
    }
    fn unknown_offline() -> n::OfflineFrame {
        wire::offline(n::V1Frame {
            r#type: Some(12),
            ..Default::default()
        })
    }
    async fn offline<S: AsyncRead + AsyncWrite + Unpin>(peer: &mut Wire<S>) -> n::V1Frame {
        let bytes = peer.raw().await.unwrap();
        let bytes = peer.channel.as_mut().unwrap().decrypt(&bytes).unwrap();
        wire::parse_offline(&bytes).unwrap()
    }
    async fn expect_disconnect_and_eof<S: AsyncRead + AsyncWrite + Unpin>(peer: &mut Wire<S>) {
        assert!(matches!(
            peer.packet(None).await.unwrap(),
            Packet::Disconnected
        ));
        let error = peer.raw().await.unwrap_err();
        assert_eq!(
            error.downcast_ref::<io::Error>().unwrap().kind(),
            io::ErrorKind::UnexpectedEof
        );
    }
    fn file_payload(paths: Vec<String>) -> Result<Payload> {
        Payload::files(Files::open_share(paths, None, || Ok(()))?)
    }
    #[test]
    fn file_count_within_limit_can_exceed_the_introduction_budget() {
        let parent = vec!["x".repeat(225); 5].join("/");
        let metadata = (0..1000)
            .map(|index| crate::send_files::Metadata {
                name: format!("{index}.txt"),
                size: 0,
                modified_ms: None,
                parent_folder: Some(parent.clone()),
            })
            .collect();
        let result = Payload::files(Files {
            metadata,
            sources: Sources::default(),
            total: 0,
        });
        assert_eq!(
            result.err().unwrap().downcast_ref::<qs::Error>(),
            Some(&TOO_MUCH_METADATA)
        );
    }
    #[test]
    fn call_time_descriptors_bounds_and_mime() {
        let fixture = Fixture::new();
        let path = fixture.file("Sample.JPG", b"original");
        let mut payload = file_payload(vec![path.clone()]).unwrap();
        assert_eq!(
            payload.intro.file_metadata[0].name.as_deref(),
            Some("Sample.JPG")
        );
        assert_eq!(
            payload.intro.file_metadata[0].mime_type.as_deref(),
            Some("image/jpeg")
        );
        assert_eq!(payload.intro.file_metadata[0].size, Some(8));
        // SAFETY: the owned file is live throughout the fcntl call.
        assert_ne!(
            unsafe { libc::fcntl(payload.sources.files[0].as_raw_fd(), libc::F_GETFD) }
                & libc::FD_CLOEXEC,
            0
        );
        std::fs::remove_file(&path).unwrap();
        fixture.file("Sample.JPG", b"replacement");
        let mut bytes = vec![];
        payload.sources.files[0].read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"original");
        assert!(file_payload(vec![]).is_err());
        // This existing relative file must fail validation before any open.
        assert!(Path::new("Cargo.toml").is_file());
        assert_eq!(
            file_payload(vec!["Cargo.toml".into()])
                .err()
                .unwrap()
                .to_string(),
            "paths must be absolute"
        );
        assert_eq!(
            file_payload(vec![
                fixture.0.join("missing").to_str().unwrap().into(),
                "Cargo.toml".into()
            ])
            .err()
            .unwrap()
            .to_string(),
            "paths must be absolute"
        );
        assert!(file_payload(vec![path; 1001]).is_err());
        let empty = fixture.0.join("empty-folder");
        std::fs::create_dir(&empty).unwrap();
        assert!(file_payload(vec![empty.to_str().unwrap().into()]).is_err());
        assert!(file_payload(vec![fixture.0.join("missing").to_str().unwrap().into()]).is_err());
        let fifo = fixture.0.join("fifo");
        let cpath = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
        // SAFETY: valid NUL-terminated fixture path, inside its private directory.
        assert_eq!(unsafe { libc::mkfifo(cpath.as_ptr(), 0o600) }, 0);
        assert!(file_payload(vec![fifo.to_str().unwrap().into()]).is_err());
        symlink(fixture.0.join("Sample.JPG"), fixture.0.join("alias.txt")).unwrap();
        assert!(file_payload(vec![fixture.0.join("alias.txt").to_str().unwrap().into()]).is_ok());
        assert!(Payload::text("🪐".repeat(16384), false).is_ok());
        assert!(Payload::text("🪐".repeat(16385), true).is_err());
        for (extension, expected) in [
            ("jpeg", "image/jpeg"),
            ("png", "image/png"),
            ("gif", "image/gif"),
            ("webp", "image/webp"),
            ("heic", "image/heic"),
            ("mp4", "video/mp4"),
            ("mov", "video/quicktime"),
            ("mp3", "audio/mpeg"),
            ("m4a", "audio/mp4"),
            ("pdf", "application/pdf"),
            ("txt", "text/plain"),
            ("zip", "application/zip"),
            ("apk", "application/vnd.android.package-archive"),
            ("other", "application/octet-stream"),
        ] {
            assert_eq!(mime(&format!("file.{extension}")).0, expected);
        }
    }

    #[test]
    fn folder_walk_names_files_relative_to_the_selected_folders_parent() {
        let fixture = Fixture::new();
        let root = fixture.0.join("Photos");
        std::fs::create_dir_all(root.join("2026")).unwrap();
        std::fs::create_dir(root.join("empty")).unwrap();
        std::fs::write(root.join("2026/photo.jpg"), b"abc").unwrap();
        std::fs::write(root.join(".hidden"), b"").unwrap();
        let outside = fixture.file("outside", b"do not walk");
        symlink(&outside, root.join("file-link")).unwrap();
        symlink(&fixture.0, root.join("directory-link")).unwrap();
        let payload = file_payload(vec![root.to_str().unwrap().into(), outside]).unwrap();
        let names = payload
            .intro
            .file_metadata
            .iter()
            .map(|meta| {
                (
                    meta.name.as_deref().unwrap(),
                    (meta.parent_folder.as_deref(), meta.size.unwrap()),
                )
            })
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(
            names,
            [
                (".hidden", (Some("Photos"), 0)),
                ("outside", (None, 11)),
                ("photo.jpg", (Some("Photos/2026"), 3)),
            ]
            .into()
        );
        assert_eq!(payload.total, 14);
        assert!(file_payload(vec![root.join("directory-link").to_str().unwrap().into()]).is_err());
    }

    #[test]
    fn folder_walk_caps_depth() {
        use crate::send_files::{MAX_FOLDER_DEPTH, TOO_MANY_FILES};
        let fixture = Fixture::new();
        let root = fixture.0.join("tree");
        let mut leaf = root.clone();
        for _ in 1..MAX_FOLDER_DEPTH {
            leaf.push("d");
        }
        std::fs::create_dir_all(&leaf).unwrap();
        std::fs::write(leaf.join("x"), b"x").unwrap();
        let paths = vec![root.to_str().unwrap().to_owned()];
        assert!(file_payload(paths.clone()).is_ok());
        std::fs::create_dir(leaf.join("too-deep")).unwrap();
        assert_eq!(
            file_payload(paths)
                .err()
                .unwrap()
                .downcast_ref::<qs::Error>(),
            Some(&TOO_MANY_FILES)
        );
    }

    #[test]
    fn folder_walk_caps_total_files_across_roots() {
        use crate::{
            open_files::{self, HEADROOM},
            send_files::TOO_MANY_FILES,
        };
        use qs::payload::MAX_FILES;
        if std::env::var_os("ANDROMEDA_TEST_NOFILE_CHILD").is_none() {
            let hard = open_files::limit().unwrap().rlim_max.min(4096);
            // The two shallow roots need one directory, iterator and entry fd.
            if hard >= (MAX_FILES + HEADROOM + 3) as libc::rlim_t {
                open_files::test_subprocess(
                    "quickshare::outbound::tests::folder_walk_caps_total_files_across_roots",
                    hard,
                    hard,
                );
            } else {
                eprintln!("Inherited hard limit cannot fit 1000 files with descriptor headroom");
            }
            return;
        }
        let fixture = Fixture::new();
        let roots = ["one", "two"].map(|name| fixture.0.join(name));
        for root in &roots {
            std::fs::create_dir(root).unwrap();
            for index in 0..500 {
                std::fs::write(root.join(index.to_string()), b"").unwrap();
            }
        }
        let paths = roots
            .iter()
            .map(|p| p.to_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        assert_eq!(
            file_payload(paths.clone()).unwrap().sources.files.len(),
            1000
        );
        std::fs::write(roots[1].join("extra"), b"").unwrap();
        assert_eq!(
            file_payload(paths)
                .err()
                .unwrap()
                .downcast_ref::<qs::Error>(),
            Some(&TOO_MANY_FILES)
        );
    }
    #[tokio::test]
    async fn duplex_file_chunks_last_empty_and_pin() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new(); let data = vec![0xa5; CHUNK * 2 + 3];
            let payload = file_payload(vec![fixture.file("sample.bin", &data), fixture.file("empty.txt", b"")]).unwrap();
            let (local, remote) = tokio::io::duplex(64 * 1024);
            let (_control, actions) = mpsc::channel(4); let (events, mut incoming) = mpsc::channel(32); let (_stop, stopped) = watch::channel(false);
            let sender = tokio::spawn(run_stream(local, "send".into(), endpoint(), Upload::new(payload), actions, events, stopped));
            let (mut peer, pin, intro) = receiver(remote).await;
            assert_eq!(intro.file_metadata.len(), 2);
            let Some(Event::Changed(_, "waiting", info)) = incoming.recv().await else { panic!("waiting"); };
            assert_eq!(<&str>::try_from(&info["pin"]).unwrap(), pin);
            tokio::select! { biased; _ = peer.packet(None) => panic!("data before consent"), _ = std::future::ready(()) => {} }
            peer.sharing(&wire::response(Status::Accept)).await.unwrap();
            let mut actual = vec![];
            for (index, meta) in intro.file_metadata.iter().enumerate() {
                let mut offset = 0;
                loop {
                    let Packet::File(header, chunk) = peer.packet(None).await.unwrap() else { panic!("file chunk"); };
                    assert_eq!(header.id, meta.payload_id); assert_eq!(header.file_name, meta.name);
                    assert_eq!(chunk.offset, Some(offset)); let body = chunk.body.unwrap();
                    if chunk.flags == Some(1) { assert!(body.is_empty()); assert_eq!(offset, meta.size.unwrap()); break; }
                    assert_eq!(chunk.flags, Some(0));
                    assert_eq!(body.len(), if offset == (CHUNK * 2) as i64 { 3 } else { CHUNK });
                    offset += body.len() as i64; if index == 0 { actual.extend(body); }
                }
            }
            peer.send(&wire::keepalive(false)).await.unwrap();
            peer.sharing(&progress_frame()).await.unwrap();
            peer.send(&unknown_offline()).await.unwrap();
            let ack = offline(&mut peer).await;
            assert_eq!(ack.r#type, Some(n::v1_frame::FrameType::KeepAlive.into()));
            assert!(ack.keep_alive.unwrap().ack());
            peer.send(&wire::disconnect()).await.unwrap();
            expect_disconnect_and_eof(&mut peer).await;
            // Exceed the duplex capacity to verify the sender drains input after FIN.
            peer.send_raw(&vec![0; 96 * 1024]).await.unwrap();
            drop(peer);
            sender.await.unwrap(); assert_eq!(actual, data);
            let states = states(incoming); assert_eq!(states.last().unwrap().0, "done");
            assert_eq!(u64::try_from(&states[states.len()-2].1["done"]).unwrap(), data.len() as u64);
        }).await.unwrap();
    }
    #[tokio::test]
    async fn duplex_completion_ceiling_reports_done_without_peer_close() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let (local, remote) = tokio::io::duplex(64 * 1024);
            let (events, incoming) = mpsc::channel(32);
            let completion = Duration::from_millis(100);
            let sender = tokio::spawn(async move {
                let mut wire = Wire::new(local);
                let reader = Reader::new(Sources::default());
                let result = send(
                    &mut wire,
                    "send",
                    &endpoint(),
                    Payload::text("hello".into(), false).unwrap(),
                    &reader,
                    &events,
                    Timeouts {
                        completion,
                        ..Default::default()
                    },
                )
                .await;
                assert_eq!(result.as_ref().unwrap(), &"done-unacknowledged");
                wire.close().await;
                reader.close().await.unwrap();
                finish("send".into(), result, events).await;
            });
            let (mut peer, _, intro) = receiver(remote).await;
            let started = Instant::now();
            peer.sharing(&wire::response(Status::Accept)).await.unwrap();
            assert!(matches!(
                peer.packet(intro.text_metadata[0].payload_id).await.unwrap(),
                Packet::Text(_, bytes) if bytes == b"hello"
            ));
            expect_disconnect_and_eof(&mut peer).await;
            assert!(started.elapsed() >= completion);
            // Keep the peer's write side open past the bounded drain as well.
            sender.await.unwrap();
            assert_eq!(states(incoming).last().unwrap().0, "done");
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_post_transfer_cancel_or_rejection_fails() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for (frame, reason) in [
                (wire::cancel(), "peer-canceled"),
                (wire::response(Status::NotEnoughSpace), "peer-rejected"),
            ] {
                let fixture = Fixture::new();
                let payload = file_payload(vec![fixture.file("sample.txt", b"abc")]).unwrap();
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (_control, actions) = mpsc::channel(4);
                let (events, incoming) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let sender = tokio::spawn(run_stream(
                    local,
                    "send".into(),
                    endpoint(),
                    Upload::new(payload),
                    actions,
                    events,
                    stopped,
                ));
                let (mut peer, _, _) = receiver(remote).await;
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::File(_, chunk) if chunk.body.as_deref() == Some(b"abc")
                ));
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::File(_, chunk) if chunk.flags == Some(1)
                ));
                peer.sharing(&frame).await.unwrap();
                expect_disconnect_and_eof(&mut peer).await;
                drop(peer);
                sender.await.unwrap();
                let states = states(incoming);
                let (state, info) = states.last().unwrap();
                assert_eq!(*state, "failed");
                assert_eq!(<&str>::try_from(&info["error"]).unwrap(), reason);
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_tolerates_stray_and_early_frames_up_to_session_cap() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let path = fixture.file("two-chunks", &vec![5; CHUNK * 2]);
            let progress = progress_frame();
            let unknown = unknown_offline();
            // The regular exchange skips six frames across the handshake, consent and upload.
            for (early_result, early_response, extra, expected) in [
                (false, None, 0, "done"),
                (true, None, 0, "done"),
                (false, Some(Status::Accept), 0, "done"),
                (true, Some(Status::Reject), 0, "declined"),
                (false, None, MAX_IGNORED_FRAMES - 6, "done"),
                (false, None, MAX_IGNORED_FRAMES - 5, "failed"),
            ] {
                let payload = file_payload(vec![path.clone()]).unwrap();
                let (local, remote) = tokio::io::duplex(1024);
                let (_control, actions) = mpsc::channel(4);
                let (events, incoming) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let sender = tokio::spawn(run_stream(
                    local,
                    "send".into(),
                    endpoint(),
                    Upload::new(payload),
                    actions,
                    events,
                    stopped,
                ));
                let (mut peer, _) = receiver_with_paired_key(remote).await;
                peer.sharing(&progress).await.unwrap();
                peer.send(&unknown).await.unwrap();
                if early_result {
                    peer.sharing(&wire::paired_result()).await.unwrap();
                }
                if let Some(status) = early_response {
                    peer.sharing(&wire::response(status)).await.unwrap();
                }
                peer.sharing(&wire::paired_key().unwrap()).await.unwrap();
                expect_paired_result(&mut peer).await;
                if !early_result {
                    peer.sharing(&progress).await.unwrap();
                    peer.sharing(&wire::paired_result()).await.unwrap();
                }
                expect_introduction(&mut peer).await;
                if early_response.is_none() {
                    peer.sharing(&progress).await.unwrap();
                    for _ in 0..extra {
                        peer.send(&unknown).await.unwrap();
                    }
                    peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                }
                if expected != "declined" {
                    assert!(matches!(peer.packet(None).await.unwrap(), Packet::File(..)));
                    // The second chunk can't fit until the peer resumes reading.
                    peer.sharing(&progress).await.unwrap();
                    peer.send(&unknown).await.unwrap();
                }
                let mut saw_last = false;
                loop {
                    match peer.packet(None).await.unwrap() {
                        Packet::File(_, chunk) if chunk.flags == Some(1) => {
                            saw_last = true;
                            peer.send(&wire::disconnect()).await.unwrap();
                        }
                        Packet::File(..) => {}
                        Packet::Disconnected => break,
                        _ => panic!("expected file data or disconnect"),
                    }
                }
                sender.await.unwrap();
                let states = states(incoming);
                let (state, info) = states.last().unwrap();
                assert_eq!(
                    *state, expected,
                    "early_result={early_result} early_response={early_response:?} extra={extra}"
                );
                assert_eq!(saw_last, expected == "done");
                if expected == "failed" {
                    assert_eq!(
                        <&str>::try_from(&info["error"]).unwrap(),
                        "too-many-skipped-frames"
                    );
                }
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_cancel_during_paired_key_and_result() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for after_key in [false, true] {
                let (local, remote) = tokio::io::duplex(1024);
                let (_control, actions) = mpsc::channel(4);
                let (events, incoming) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let sender = tokio::spawn(run_stream(
                    local,
                    "send".into(),
                    endpoint(),
                    Upload::new(Payload::text("hello".into(), false).unwrap()),
                    actions,
                    events,
                    stopped,
                ));
                let (mut peer, _) = receiver_with_paired_key(remote).await;
                if after_key {
                    peer.sharing(&wire::paired_key().unwrap()).await.unwrap();
                    expect_paired_result(&mut peer).await;
                }
                peer.sharing(&progress_frame()).await.unwrap();
                peer.sharing(&wire::cancel()).await.unwrap();
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::Disconnected
                ));
                sender.await.unwrap();
                let states = states(incoming);
                assert_eq!(states.len(), 1);
                assert_eq!(states[0].0, "canceled");
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_text_url_rejection_and_cancellation_states() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mode in [
                "text", "url", "eof", "decline", "space", "timeout", "bad", "missing", "remote",
                "cancel", "off",
            ] {
                let payload = Payload::text("Hello 🪐".into(), mode == "url").unwrap();
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (control, actions) = mpsc::channel(4);
                let (events, mut incoming) = mpsc::channel(32);
                let (stop, stopped) = watch::channel(false);
                let sender = tokio::spawn(run_stream(
                    local,
                    "send".into(),
                    endpoint(),
                    Upload::new(payload),
                    actions,
                    events,
                    stopped,
                ));
                let (mut peer, _, intro) = receiver(remote).await;
                assert_eq!(
                    intro.text_metadata[0].r#type,
                    Some(
                        if mode == "url" {
                            s::text_metadata::Type::Url
                        } else {
                            s::text_metadata::Type::Text
                        }
                        .into()
                    )
                );
                assert!(matches!(
                    incoming.recv().await,
                    Some(Event::Changed(_, "waiting", _))
                ));
                match mode {
                    "text" | "url" | "eof" => {
                        peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                        let Packet::Text(_, bytes) = peer
                            .packet(intro.text_metadata[0].payload_id)
                            .await
                            .unwrap()
                        else {
                            panic!("text");
                        };
                        assert_eq!(bytes, "Hello 🪐".as_bytes());
                        if mode != "eof" {
                            peer.send(&wire::disconnect()).await.unwrap();
                        }
                    }
                    "cancel" => {
                        control.send(Action::Cancel).await.unwrap();
                    }
                    "off" => {
                        stop.send_replace(true);
                    }
                    "remote" => {
                        peer.sharing(&wire::cancel()).await.unwrap();
                    }
                    "missing" => {
                        peer.sharing(&wire::sharing(s::V1Frame {
                            r#type: Some(FrameType::Response.into()),
                            ..Default::default()
                        }))
                        .await
                        .unwrap();
                    }
                    _ => {
                        peer.sharing(&wire::response(match mode {
                            "decline" => Status::Reject,
                            "space" => Status::NotEnoughSpace,
                            "timeout" => Status::TimedOut,
                            _ => Status::Unknown,
                        }))
                        .await
                        .unwrap();
                    }
                }
                if mode != "eof" {
                    expect_disconnect_and_eof(&mut peer).await;
                }
                drop(peer);
                sender.await.unwrap();
                let states = states(incoming);
                let expected = match mode {
                    "text" | "url" | "eof" => "done",
                    "decline" => "declined",
                    "space" => "no-space",
                    "timeout" => "timed-out",
                    "bad" | "missing" => "failed",
                    _ => "canceled",
                };
                assert_eq!(states.last().unwrap().0, expected);
                if let Some(reason) = match mode {
                    "bad" => Some("unsupported-response"),
                    "missing" => Some("expected-response"),
                    _ => None,
                } {
                    assert_eq!(
                        <&str>::try_from(&states.last().unwrap().1["error"]).unwrap(),
                        reason
                    );
                }
                assert_eq!(
                    states
                        .iter()
                        .filter(|(state, _)| *state != "transferring")
                        .count(),
                    1
                );
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_answer_deadline_and_mid_file_cancel() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let (local, remote) = tokio::io::duplex(64 * 1024);
            let (events, mut incoming) = mpsc::channel(32);
            let sender = tokio::spawn(async move {
                let reader = Reader::new(Sources::default());
                let mut wire = Wire::new(local);
                let result = send(
                    &mut wire,
                    "send",
                    &endpoint(),
                    Payload::text("x".into(), false).unwrap(),
                    &reader,
                    &events,
                    Timeouts {
                        consent: Duration::from_millis(10),
                        ..Default::default()
                    },
                )
                .await;
                reader.close().await.unwrap();
                finish("send".into(), result, events).await;
            });
            let (mut peer, _, _) = receiver(remote).await;
            assert!(matches!(
                incoming.recv().await,
                Some(Event::Changed(_, "waiting", _))
            ));
            peer.sharing(&progress_frame()).await.unwrap();
            sender.await.unwrap();
            let terminal = states(incoming);
            let (state, info) = terminal.last().unwrap();
            assert_eq!(*state, "timed-out");
            assert_eq!(<&str>::try_from(&info["error"]).unwrap(), "consent-timeout");
            for mode in ["cancel", "off", "remote", "truncated"] {
                let fixture = Fixture::new();
                let path = fixture.file("big", &vec![5; CHUNK * 4]);
                let size = if mode == "cancel" {
                    let size = 5 * 1024i64.pow(3);
                    File::options()
                        .write(true)
                        .open(&path)
                        .unwrap()
                        .set_len(size as u64)
                        .unwrap();
                    size
                } else {
                    (CHUNK * 4) as i64
                };
                let payload = file_payload(vec![path.clone()]).unwrap();
                if mode == "truncated" {
                    std::fs::write(path, []).unwrap();
                }
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (control, actions) = mpsc::channel(4);
                let (events, mut incoming) = mpsc::channel(32);
                let (stop, stopped) = watch::channel(false);
                let sender = tokio::spawn(run_stream(
                    local,
                    "send".into(),
                    endpoint(),
                    Upload::new(payload),
                    actions,
                    events,
                    stopped,
                ));
                let (mut peer, _, intro) = receiver(remote).await;
                assert_eq!(intro.file_metadata[0].size, Some(size));
                incoming.recv().await.unwrap();
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                let Some(Event::Changed(_, "transferring", info)) = incoming.recv().await else {
                    panic!("expected upload progress");
                };
                assert_eq!(u64::try_from(&info["total"]).unwrap(), size as u64);
                if mode != "truncated" {
                    assert!(matches!(
                        peer.packet(None).await.unwrap(),
                        Packet::File(header, chunk) if header.total_size == Some(size)
                            && chunk.offset == Some(0) && chunk.body().len() == CHUNK
                    ));
                    match mode {
                        "cancel" => {
                            control.send(Action::Cancel).await.unwrap();
                        }
                        "off" => {
                            stop.send_replace(true);
                        }
                        _ => {
                            peer.send(&wire::disconnect()).await.unwrap();
                        }
                    }
                }
                loop {
                    if matches!(peer.packet(None).await.unwrap(), Packet::Disconnected) {
                        break;
                    }
                }
                sender.await.unwrap();
                assert_eq!(
                    states(incoming).last().unwrap().0,
                    if mode == "truncated" {
                        "failed"
                    } else {
                        "canceled"
                    }
                );
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_cancel_during_one_chunk_text_and_last_writes() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mode in ["file", "text", "last", "disconnect", "unexpected"] {
                let fixture = Fixture::new();
                let payload = match mode {
                    "text" => Payload::text("x".repeat(64 * 1024), false).unwrap(),
                    "last" => file_payload(vec![fixture.file("empty", &[])]).unwrap(),
                    _ => file_payload(vec![fixture.file("one-chunk", &vec![5; CHUNK])]).unwrap(),
                };
                // Even the empty file's LAST cannot fit in the transport.
                let (local, remote) = tokio::io::duplex(if mode == "last" { 1 } else { 1024 });
                let (writes, mut written) = watch::channel(0);
                let (_control, actions) = mpsc::channel(4);
                let (events, mut incoming) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let sender = tokio::spawn(run_stream(
                    Observed {
                        socket: local,
                        writes,
                    },
                    "send".into(),
                    endpoint(),
                    Upload::new(payload),
                    actions,
                    events,
                    stopped,
                ));
                let (mut peer, _, _) = receiver(remote).await;
                incoming.recv().await.unwrap();
                let before = *written.borrow_and_update();
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                written.wait_for(|count| *count > before).await.unwrap();
                match mode {
                    "disconnect" => peer.send(&wire::disconnect()).await.unwrap(),
                    "unexpected" => {
                        let header = PayloadHeader {
                            r#type: Some(PayloadType::File.into()),
                            ..Default::default()
                        };
                        peer.send(&chunk(&header, 0, vec![], true)).await.unwrap();
                    }
                    _ => peer.sharing(&wire::cancel()).await.unwrap(),
                }
                // Drain the interrupted frame so best-effort cleanup can finish immediately.
                while !matches!(peer.packet(None).await.unwrap(), Packet::Disconnected) {}
                sender.await.unwrap();
                assert_eq!(
                    states(incoming).last().unwrap().0,
                    if mode == "unexpected" {
                        "failed"
                    } else {
                        "canceled"
                    },
                    "{mode}"
                );
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_slow_drain_cancel_bounds_cleanup_and_releases_resources() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let path = fixture.file("one-chunk", &vec![5; CHUNK]);
            let payload = file_payload(vec![path.clone()]).unwrap();
            let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(1));
            let permit = slots.clone().acquire_owned().await.unwrap();
            let (local, mut remote) = tokio::io::duplex(1024);
            let (writes, mut written) = watch::channel(0);
            let (control, actions) = mpsc::channel(4);
            let (events, mut incoming) = mpsc::channel(32);
            let (_stop, stopped) = watch::channel(false);
            let sender = tokio::spawn(async move {
                run_stream(
                    Observed {
                        socket: local,
                        writes,
                    },
                    "send".into(),
                    endpoint(),
                    Upload::new(payload),
                    actions,
                    events,
                    stopped,
                )
                .await;
                drop(permit);
            });
            let (mut peer, _, _) = receiver(&mut remote).await;
            incoming.recv().await.unwrap();
            let before = *written.borrow_and_update();
            peer.sharing(&wire::response(Status::Accept)).await.unwrap();
            written.wait_for(|count| *count > before).await.unwrap();
            drop(peer);
            let drain = tokio::spawn(async move {
                let mut total = 0;
                let mut bytes = [0; 256];
                loop {
                    let count = remote.read(&mut bytes).await.unwrap();
                    if count == 0 {
                        break;
                    }
                    total += count;
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                total
            });
            let start = Instant::now();
            control.send(Action::Cancel).await.unwrap();
            tokio::time::timeout(Duration::from_millis(2750), sender)
                .await
                .unwrap()
                .unwrap();
            assert!(start.elapsed() >= Duration::from_millis(1900));
            assert_eq!(slots.available_permits(), 1);
            assert_eq!(states(incoming).last().unwrap().0, "canceled");
            // No descriptor for this unique source survives the joined worker.
            assert!(!std::fs::read_dir("/proc/self/fd")
                .unwrap()
                .filter_map(|entry| std::fs::read_link(entry.ok()?.path()).ok())
                .any(|target| target == Path::new(&path)));
            assert!(drain.await.unwrap() < CHUNK);
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_keepalive_during_payload_write_is_acked() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let payload =
                file_payload(vec![fixture.file("two-chunks", &vec![5; CHUNK * 2])]).unwrap();
            let (local, remote) = tokio::io::duplex(1024);
            let (writes, mut written) = watch::channel(0);
            let (_control, actions) = mpsc::channel(4);
            let (events, mut incoming) = mpsc::channel(32);
            let (_stop, stopped) = watch::channel(false);
            let sender = tokio::spawn(run_stream(
                Observed {
                    socket: local,
                    writes,
                },
                "send".into(),
                endpoint(),
                Upload::new(payload),
                actions,
                events,
                stopped,
            ));
            let (mut peer, _, _) = receiver(remote).await;
            incoming.recv().await.unwrap();
            let before = *written.borrow_and_update();
            peer.sharing(&wire::response(Status::Accept)).await.unwrap();
            written.wait_for(|count| *count > before).await.unwrap();
            peer.send(&wire::keepalive(false)).await.unwrap();
            let frame = offline(&mut peer).await;
            assert_eq!(
                frame
                    .payload_transfer
                    .unwrap()
                    .payload_chunk
                    .unwrap()
                    .body
                    .unwrap()
                    .len(),
                CHUNK
            );
            let frame = offline(&mut peer).await;
            assert_eq!(frame.r#type, Some(n::v1_frame::FrameType::KeepAlive.into()));
            assert_eq!(frame.keep_alive.unwrap().ack, Some(true));
            loop {
                match peer.packet(None).await.unwrap() {
                    Packet::File(_, chunk) if chunk.flags == Some(1) => break,
                    Packet::File(..) => {}
                    _ => panic!("expected file data"),
                }
            }
            peer.send(&wire::disconnect()).await.unwrap();
            assert!(matches!(
                peer.packet(None).await.unwrap(),
                Packet::Disconnected
            ));
            sender.await.unwrap();
            assert_eq!(states(incoming).last().unwrap().0, "done");
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_upload_read_idle_and_keepalive_renewal() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mode in ["idle", "keep-alive", "ignored"] {
                let (local, remote) = tokio::io::duplex(1024);
                let (events, mut incoming) = mpsc::channel(32);
                let mut sender = tokio::spawn(async move {
                    let mut wire = Wire::new(local);
                    let reader = Reader::new(Sources::default());
                    let result = send(
                        &mut wire,
                        "send",
                        &endpoint(),
                        Payload::text("x".repeat(64 * 1024), false).unwrap(),
                        &reader,
                        &events,
                        Timeouts {
                            idle: Duration::from_millis(100),
                            ..Default::default()
                        },
                    )
                    .await;
                    drop(wire);
                    reader.close().await.unwrap();
                    finish("send".into(), result, events).await;
                });
                let (mut peer, _, _) = receiver(remote).await;
                incoming.recv().await.unwrap();
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                assert!(matches!(
                    incoming.recv().await,
                    Some(Event::Changed(_, "transferring", _))
                ));
                if mode == "keep-alive" {
                    // Keep the write blocked longer than the injected idle period.
                    for _ in 0..6 {
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        peer.send(&wire::keepalive(false)).await.unwrap();
                        assert!(!sender.is_finished());
                    }
                    peer.sharing(&wire::cancel()).await.unwrap();
                }
                if mode == "ignored" {
                    let progress = progress_frame();
                    let unknown = unknown_offline();
                    tokio::select! {
                        result = &mut sender => result.unwrap(),
                        _ = async {
                            let mut tick = tokio::time::interval(Duration::from_millis(20));
                            for _ in 0..12 {
                                tick.tick().await;
                                if peer.sharing(&progress).await.is_err()
                                    || peer.send(&unknown).await.is_err()
                                {
                                    std::future::pending::<()>().await;
                                }
                            }
                        } => panic!("ignored frames extended the upload idle deadline"),
                    }
                } else {
                    sender.await.unwrap();
                }
                let states = states(incoming);
                let (state, info) = states.last().unwrap();
                if mode == "keep-alive" {
                    assert_eq!(*state, "canceled");
                } else {
                    assert_eq!(*state, "timed-out");
                    assert_eq!(<&str>::try_from(&info["error"]).unwrap(), "read-idle");
                }
            }
        })
        .await
        .unwrap();
    }
}
