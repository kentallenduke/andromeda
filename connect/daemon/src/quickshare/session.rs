use super::{
    admission::PendingOffer,
    download::{OfferedFile, Worker},
    hotspot, lan_offer,
    link_close::{outgoing_frame_error, Cause, CloseLog, Reason},
    wifi_direct, Action, Event, Info, Result,
};
use andromeda_connect_quickshare::{
    self as qs, bwu,
    crypto::{Channel, ServerHandshake},
    endpoint::Endpoint,
    framing::Decoder,
    payload::{Assembler, MAX_BYTES, MAX_FILES},
    proto::{location_nearby_connections as n, sharing_nearby as s},
    wire,
};
use n::bandwidth_upgrade_negotiation_frame::{
    upgrade_path_info::Medium, EventType, UpgradePathInfo,
};
use n::payload_transfer_frame::{payload_header::PayloadType, PayloadChunk, PayloadHeader};
use prost::Message;
use s::connection_response_frame::Status;
#[cfg(test)]
use std::path::PathBuf;
use std::{
    collections::{HashSet, VecDeque},
    future::Future,
    io,
    net::IpAddr,
    pin::Pin,
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadHalf, WriteHalf},
    sync::{mpsc, oneshot, watch},
    time::{Instant, Interval},
};

pub(super) const MAX_IGNORED_FRAMES: usize = 64;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
const DRAIN_TIMEOUT: Duration = Duration::from_millis(250);
// Nearby's Bluetooth payload size keeps a file frame from holding up LAST_WRITE.
const RFCOMM_FILE_CHUNK: usize = 1980;
const AUTO_ACCEPT_MAX_BYTES: u64 = 1 << 30;
const AUTO_ACCEPT_MAX_FILES: usize = 100;

pub(super) struct Link {
    pub id: [u8; 4],
    pub disconnected: Option<watch::Receiver<bool>>,
    pub pending: Option<PendingOffer>,
    pub coc_limit: Option<super::l2cap::FrameLimit>,
}

pub(super) struct Peer {
    pub(super) controller: crate::dbus::Handle,
    pub(super) address: Option<IpAddr>,
}
impl Peer {
    async fn linked(&self) -> Option<crate::dbus::QuickSharePeer> {
        self.controller.quick_share_peer(self.address?).await
    }

    async fn trust(&self, id: &str) -> Option<crate::controller::QuickShareTrust> {
        self.controller.quick_share_trust(self.address?, id).await
    }
}

pub(super) struct Reader<R> {
    pub(super) socket: R,
    decoder: Decoder,
    pending: Vec<u8>,
    idle_deadline: Option<Instant>,
    idle_timeout: Duration,
}
impl<R: AsyncRead + Unpin> Reader<R> {
    pub(super) fn new(socket: R) -> Self {
        Self {
            socket,
            decoder: Decoder::default(),
            pending: Vec::new(),
            idle_deadline: None,
            idle_timeout: Duration::from_secs(30),
        }
    }
    pub(super) async fn next(&mut self, maximum: usize) -> Result<Vec<u8>> {
        loop {
            if self
                .idle_deadline
                .is_some_and(|deadline| Instant::now() >= deadline)
            {
                return Err(qs::Error("read-idle").into());
            }
            let (used, frame) = self.decoder.consume_limited(&self.pending, maximum)?;
            self.pending = self.pending.get(used..).ok_or("invalid framing")?.to_vec();
            if let Some(frame) = frame {
                return Ok(frame);
            }
            let mut bytes = [0; 16 * 1024];
            let count = if let Some(deadline) = self.idle_deadline {
                tokio::time::timeout_at(deadline, self.socket.read(&mut bytes))
                    .await
                    .map_err(|_| qs::Error("read-idle"))??
            } else {
                self.socket.read(&mut bytes).await?
            };
            if count == 0 {
                return Err(io::Error::from(io::ErrorKind::UnexpectedEof).into());
            }
            self.pending
                .extend_from_slice(bytes.get(..count).ok_or("invalid read")?);
        }
    }
    fn renew_idle(&mut self) {
        if self.idle_deadline.is_some() {
            self.idle_deadline = Instant::now().checked_add(self.idle_timeout);
        }
    }
}
use super::upgrade::{Preparation, Prepared, Stage, Transport, Upgrade, MIN_PROPOSAL_BYTES};
const MAX_DIRECT_JOINS: u8 = 2;
const MAX_PAUSED_PACKETS: usize = 1024;
const DIRECT_REPLY_TIMEOUT: Duration = Duration::from_secs(15);
type Notification = Pin<Box<dyn Future<Output = ()> + Send>>;
type DirectProbe = Pin<Box<dyn Future<Output = Option<wifi_direct::Request>> + Send>>;
enum DirectRequest {
    Eligible,
    Checking(DirectProbe),
    Writing { await_reply: bool },
    Pending(Instant),
}
enum UpgradeOffer {
    Lan(bwu::LanOffer),
    Direct(wifi_direct::Offer),
}
struct DeferredUpgrade {
    offer: Option<UpgradeOffer>,
    failure: n::OfflineFrame,
}
enum UpgradeConsent {
    Granted,
    // Boxed: an offer carries Wi-Fi Direct credentials and dwarfs `Granted`.
    Pending(Option<Box<DeferredUpgrade>>),
}
pub(super) struct Wire<S> {
    reader: Reader<ReadHalf<Transport<S>>>,
    writer: WriteHalf<Transport<S>>,
    upgrade: Option<Upgrade>,
    upgrade_consent: UpgradeConsent,
    lan_offers: Option<lan_offer::Offers>,
    direct_request: Option<DirectRequest>,
    direct_attempted: bool,
    direct_joins: u8,
    remaining: u64,
    hotspot_request: Option<String>,
    hotspot_lan: hotspot::Lan,
    hotspot_opening: Option<hotspot::Opening>,
    hotspot_lease: Option<hotspot::Lease>,
    direct_lease: Option<watch::Receiver<bool>>,
    upgraded: bool,
    plaintext_upgrade: bool,
    deferred: VecDeque<n::OfflineFrame>,
    deferred_size: usize,
    packets: VecDeque<Packet>,
    packets_size: usize,
    endpoint_id: [u8; 4],
    base_peer: Option<IpAddr>,
    base_rfcomm: bool,
    observation: Option<(String, mpsc::Sender<Event>)>,
    medium_notification: Option<Notification>,
    link: Option<watch::Receiver<bool>>,
    close_cause: Option<Cause>,
    handshake_deadline: watch::Sender<Option<Instant>>,
    handshake_remaining: Option<Duration>,
    deadlines: watch::Sender<Option<Instant>>,
    pub(super) channel: Option<Channel>,
    coc_limit: Option<super::l2cap::FrameLimit>,
    assembler: Assembler,
    keepalive: Interval,
    outgoing: Vec<u8>,
    written: usize,
    waiting_for_peer_close: bool,
    ignored_offline_frames_left: usize,
    ignored_sharing_frames_left: usize,
    trace_direction: Option<&'static str>,
}
pub(super) enum Packet {
    Sharing(s::V1Frame),
    File(PayloadHeader, PayloadChunk),
    Text(i64, Vec<u8>),
    Canceled,
    Disconnected,
    // Consumed internally by packet() or the upload control loop.
    KeepAlive(bool),
}
impl<S: AsyncRead + AsyncWrite + Unpin> Wire<S> {
    pub(super) fn new(socket: S) -> Self {
        let (reader, writer) = tokio::io::split(Transport::Base(socket));
        Self {
            reader: Reader::new(reader),
            upgrade: None,
            upgrade_consent: UpgradeConsent::Pending(None),
            lan_offers: None,
            direct_request: None,
            direct_attempted: false,
            direct_joins: 0,
            remaining: 0,
            hotspot_request: None,
            hotspot_lan: hotspot::Lan::Unknown,
            hotspot_opening: None,
            hotspot_lease: None,
            direct_lease: None,
            upgraded: false,
            plaintext_upgrade: false,
            deferred: VecDeque::new(),
            deferred_size: 0,
            packets: VecDeque::new(),
            packets_size: 0,
            endpoint_id: *b"0000",
            base_peer: None,
            base_rfcomm: false,
            observation: None,
            medium_notification: None,
            link: None,
            close_cause: None,
            handshake_deadline: watch::channel(None).0,
            handshake_remaining: None,
            deadlines: watch::channel(None).0,
            writer,
            channel: None,
            coc_limit: None,
            outgoing: Vec::new(),
            written: 0,
            waiting_for_peer_close: false,
            ignored_offline_frames_left: MAX_IGNORED_FRAMES,
            ignored_sharing_frames_left: MAX_IGNORED_FRAMES,
            trace_direction: None,
            assembler: Assembler::default(),
            keepalive: tokio::time::interval_at(
                Instant::now()
                    .checked_add(Duration::from_secs(10))
                    .unwrap_or_else(Instant::now),
                Duration::from_secs(10),
            ),
        }
    }
    pub(super) fn traced(socket: S, direction: &'static str) -> Self {
        let mut wire = Self::new(socket);
        if super::TRACE.get() == Some(&true) {
            wire.trace_direction = Some(direction);
        }
        wire
    }
    fn trace_frame(&self, offline_type: Option<i32>, sharing_type: Option<i32>) {
        if let Some(direction) = self.trace_direction {
            tracing::info!(direction, offline_type, sharing_type, "Quick Share frame");
        }
    }
    pub(super) fn skip_frame(&mut self) -> Result<()> {
        // The sender charges both sharing and offline frames to this budget.
        self.ignored_offline_frames_left = self
            .ignored_offline_frames_left
            .checked_sub(1)
            .ok_or(qs::Error("too-many-skipped-frames"))?;
        Ok(())
    }
    async fn flush(&mut self) -> Result<()> {
        self.check_direct_lease()?;
        if !self.paused() {
            return Self::flush_pending(
                &mut self.writer,
                &mut self.outgoing,
                &mut self.written,
                false,
                self.close_cause.as_ref(),
            )
            .await;
        }
        while let Some(packet) = self.drive(None, true).await? {
            self.buffer_packet(packet)?;
        }
        Ok(())
    }
    fn buffer_packet(&mut self, packet: Packet) -> Result<()> {
        let size = self
            .packets_size
            .checked_add(packet.size())
            .ok_or("packet queue full")?;
        if self.packets.len() >= MAX_PAUSED_PACKETS || size > qs::framing::MAX_FRAME {
            return Err("packet queue full".into());
        }
        self.packets_size = size;
        self.packets.push_back(packet);
        Ok(())
    }
    async fn flush_pending(
        writer: &mut WriteHalf<Transport<S>>,
        outgoing: &mut Vec<u8>,
        written: &mut usize,
        request_writing: bool,
        cause: Option<&Cause>,
    ) -> Result<()> {
        // Retain the buffer/offset if consent or cancellation interrupts a write.
        while *written < outgoing.len() {
            let bytes = outgoing.get(*written..).ok_or("invalid write offset")?;
            let write = writer.write(bytes);
            let result = if request_writing {
                write.await
            } else {
                tokio::time::timeout(Duration::from_secs(5), write)
                    .await
                    .inspect_err(|_| {
                        if let Some(cause) = cause {
                            cause.record(Reason::WriteTimeout);
                        }
                    })?
            };
            let count = match result {
                Ok(count) if count > 0 => count,
                // Keep the encrypted bytes in sequence. On a write error,
                // wait for another branch to make progress before retrying.
                _ if request_writing => return std::future::pending().await,
                Ok(_) => return Err("connection closed".into()),
                Err(error) => return Err(error.into()),
            };
            *written = written.checked_add(count).ok_or("invalid write offset")?;
        }
        if !outgoing.is_empty() {
            let flush = writer.flush();
            if request_writing {
                if flush.await.is_err() {
                    return std::future::pending().await;
                }
            } else {
                Self::flush_with_timeout(flush, cause).await?;
            }
        }
        outgoing.clear();
        *written = 0;
        Ok(())
    }

    async fn flush_with_timeout(
        flush: impl Future<Output = io::Result<()>>,
        cause: Option<&Cause>,
    ) -> Result<()> {
        tokio::time::timeout(Duration::from_secs(5), flush)
            .await
            .inspect_err(|_| {
                if let Some(cause) = cause {
                    cause.record(Reason::FlushTimeout);
                }
            })??;
        Ok(())
    }
    fn queue(&mut self, frame: &n::OfflineFrame) -> Result<()> {
        if self.paused() {
            if self.deferred.len() >= MAX_PAUSED_PACKETS {
                return Err("outgoing queue full".into());
            }
            self.deferred_size = self
                .deferred_size
                .checked_add(
                    std::mem::size_of::<n::OfflineFrame>()
                        .saturating_add(frame.encoded_len())
                        .saturating_mul(2),
                )
                .ok_or("outgoing queue full")?;
            if self.deferred_size > qs::framing::MAX_FRAME {
                return Err("outgoing queue full".into());
            }
            self.deferred.push_back(frame.clone());
            return Ok(());
        }
        self.queue_frame(frame)
    }
    fn queue_frame(&mut self, frame: &n::OfflineFrame) -> Result<()> {
        let bytes = frame.encode_to_vec();
        let bytes = match &mut self.channel {
            Some(channel) => channel.encrypt(&bytes).map_err(outgoing_frame_error)?,
            None => bytes,
        };
        let bytes = qs::framing::encode(&bytes).map_err(outgoing_frame_error)?;
        // Control replies follow any partially sent frame, with a bounded queue.
        self.outgoing.drain(..self.written);
        self.written = 0;
        if self.outgoing.len().saturating_add(bytes.len()) > qs::framing::MAX_FRAME {
            return Err("outgoing queue full".into());
        }
        self.outgoing.extend_from_slice(&bytes);
        Ok(())
    }
    pub(super) async fn send_raw(&mut self, bytes: &[u8]) -> Result<()> {
        self.flush().await?;
        self.outgoing = qs::framing::encode(bytes).map_err(outgoing_frame_error)?;
        self.flush().await
    }
    pub(super) async fn send(&mut self, frame: &n::OfflineFrame) -> Result<()> {
        if frame
            .v1
            .as_ref()
            .is_some_and(|v| v.r#type == Some(n::v1_frame::FrameType::Disconnection.into()))
        {
            self.settle().await?;
        }
        self.flush().await?;
        self.queue(frame)?;
        self.flush().await
    }
    pub(super) async fn prepare_close_wait(&mut self) -> Result<()> {
        // The completion ceiling replaces the transfer's read-idle deadline.
        self.reader.idle_deadline = None;
        self.flush().await?;
        Self::flush_with_timeout(self.writer.flush(), self.close_cause.as_ref()).await?;
        self.waiting_for_peer_close = true;
        Ok(())
    }
    pub(super) fn close_wait_expired(&mut self) -> Result<()> {
        if self
            .upgrade
            .as_ref()
            .is_some_and(|u| matches!(u.stage, Stage::Disconnecting | Stage::Closing))
        {
            // Both encrypted markers arrived. The deadline may cut short
            // optional teardown, then close on the replacement link.
            self.install_transport()?;
        } else if self.switching() {
            return Err(self.upgrade_timeout().into());
        }
        Ok(())
    }
    pub(super) async fn close(&mut self) {
        // A pending introduction owns its own socket. Drop it before sending
        // Disconnection. Once a handoff is committed, dropping Wire closes
        // both sockets without writing session frames on the prior channel.
        self.drop_pending_proposals();
        if self.switching() {
            return;
        }
        self.upgrade = None;
        self.direct_lease = None;
        let now = Instant::now();
        let deadline = now.checked_add(CLOSE_TIMEOUT).unwrap_or(now);
        // Leave time to send FIN and drain even if a pending frame blocks the write.
        let write_deadline = deadline.checked_sub(DRAIN_TIMEOUT).unwrap_or(now);
        let _ = tokio::time::timeout_at(write_deadline, self.send(&wire::disconnect())).await;
        let _ = tokio::time::timeout_at(deadline, self.writer.shutdown()).await;
        self.note_close(Reason::SessionEnded);
        let drain_timeout = deadline
            .saturating_duration_since(Instant::now())
            .min(DRAIN_TIMEOUT);
        // Read transport bytes directly, including after partial or invalid frames.
        let _ = tokio::time::timeout(
            drain_timeout,
            tokio::io::copy(&mut self.reader.socket, &mut tokio::io::sink()),
        )
        .await;
    }
    pub(super) async fn sharing(&mut self, frame: &s::Frame) -> Result<()> {
        for frame in wire::bytes_frames(frame)? {
            self.send(&frame).await?;
        }
        Ok(())
    }
    pub(super) async fn read_ukey2(&mut self) -> Result<Vec<u8>> {
        let bytes = self.raw().await?;
        self.trace_frame(None, None);
        Ok(bytes)
    }
    pub(super) async fn read_offline(&mut self) -> Result<n::V1Frame> {
        let frame = wire::parse_offline(&self.raw().await?).inspect_err(|error| {
            self.note_close(Reason::frame(*error, "session-offline"));
        });
        self.trace_frame(frame.as_ref().ok().and_then(|f| f.r#type), None);
        Ok(frame?)
    }
    pub(super) async fn raw(&mut self) -> Result<Vec<u8>> {
        let maximum = if self.channel.is_some() || self.plaintext_upgrade {
            qs::framing::MAX_FRAME
        } else {
            qs::framing::MAX_CLEARTEXT_FRAME
        };
        loop {
            self.check_direct_lease()?;
            tokio::select! {
                data = self.reader.next(maximum) => return data,
                _ = async { match &mut self.link {
                    Some(link) => { if !*link.borrow() { let _ = link.changed().await; } },
                    None => std::future::pending().await,
                } }, if !self.upgraded => return Err(qs::Error("base disconnected").into()),
                _ = self.keepalive.tick() => { self.send(&wire::keepalive(false)).await?; },
            }
        }
    }
    pub(super) async fn packet(&mut self, text_id: Option<i64>) -> Result<Packet> {
        self.check_direct_lease()?;
        if let Some(packet) = self.packets.pop_front() {
            self.packets_size = self.packets_size.saturating_sub(packet.size());
            return Ok(packet);
        }
        loop {
            if let Some(packet) = self.drive(text_id, false).await? {
                return Ok(packet);
            }
        }
    }
    fn ignore_sharing(&mut self) -> bool {
        if let Some(left) = self.ignored_sharing_frames_left.checked_sub(1) {
            self.ignored_sharing_frames_left = left;
            return true;
        }
        false
    }
    pub(super) async fn settle(&mut self) -> Result<()> {
        while self.upgrade.is_some() {
            if let Some(packet) = self.drive(None, false).await? {
                match packet {
                    Packet::Canceled => return Err(qs::Error("peer-canceled").into()),
                    Packet::Disconnected => return Err("disconnected during upgrade".into()),
                    _ => self.buffer_packet(packet)?,
                }
            }
        }
        Ok(())
    }
    pub(super) fn set_read_idle(&mut self, timeout: Duration) {
        self.reader.idle_timeout = timeout;
        self.reader.idle_deadline = Instant::now().checked_add(timeout);
    }
    pub(super) async fn with_handshake<T>(
        &mut self,
        handshake: impl AsyncFnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        self.handshake_deadline
            .send_replace(Some(super::deadline_after(HANDSHAKE_TIMEOUT)));
        let deadline = self.handshake_deadline.subscribe();
        let result = tokio::select! {
            biased;
            _ = deadline_elapsed(deadline) => Err(qs::Error("handshake-timeout").into()),
            result = Box::pin(handshake(self)) => result,
        };
        if result.as_ref().is_err_and(|error| {
            error.downcast_ref::<qs::Error>() == Some(&qs::Error("handshake-timeout"))
        }) {
            self.note_close(Reason::SetupTimeout);
        }
        self.handshake_deadline.send_replace(None);
        self.handshake_remaining = None;
        result
    }
    pub(super) fn deadline(&self) -> watch::Receiver<Option<Instant>> {
        self.deadlines.subscribe()
    }
    pub(super) fn upgrade_timeout(&self) -> qs::Error {
        if self
            .upgrade
            .as_ref()
            .is_some_and(|u| u.stage == Stage::Barrier)
        {
            qs::Error("upgrade-barrier-timeout")
        } else {
            qs::Error("upgrade-drain-timeout")
        }
    }
    pub(super) fn switching(&self) -> bool {
        self.paused()
    }
    pub(super) fn set_endpoint_id(&mut self, id: [u8; 4]) {
        self.endpoint_id = id;
    }
    pub(super) fn endpoint_id(&self) -> [u8; 4] {
        self.endpoint_id
    }
    #[cfg(test)]
    fn set_link(&mut self, link: Option<watch::Receiver<bool>>) {
        self.link = link;
    }
    pub(super) fn set_base_rfcomm(&mut self, rfcomm: bool) {
        self.base_rfcomm = rfcomm;
    }
    pub(super) fn set_close_cause(&mut self, cause: Option<Cause>) {
        self.close_cause = cause;
    }
    pub(super) fn note_close(&self, reason: Reason) {
        if let Some(cause) = &self.close_cause {
            cause.record(reason);
        }
    }
    pub(super) fn set_base_peer(&mut self, peer: Option<IpAddr>) {
        self.base_peer = peer;
    }
    fn note_inbound_capabilities(
        &mut self,
        request: &n::ConnectionRequestFrame,
        bluetooth: bool,
        direct_enabled: bool,
    ) {
        self.hotspot_request = hotspot::request_id(request, bluetooth);
        if bluetooth {
            self.lan_offers = lan_offer::Offers::from_request(request);
            // The grant and station availability are checked after consent.
            self.direct_request = (direct_enabled && wifi_direct::peer_can_host(request))
                .then_some(DirectRequest::Eligible);
        }
    }
    pub(super) fn take_notification(&mut self) -> Option<Notification> {
        self.medium_notification.take()
    }
    pub(super) fn observe(&mut self, id: &str, events: &mpsc::Sender<Event>) {
        self.observation = Some((id.into(), events.clone()));
    }
    fn paused(&self) -> bool {
        self.upgrade
            .as_ref()
            .is_some_and(|u| u.stage != Stage::Preparing)
    }
    pub(super) fn file_chunk_size(&self) -> usize {
        if self.base_rfcomm && !self.upgraded {
            RFCOMM_FILE_CHUNK
        } else {
            crate::send_files::CHUNK
        }
    }
    pub(super) async fn send_payload(&mut self, frame: &n::OfflineFrame) -> Result<bool> {
        self.queue(frame)?;
        self.upload_control(true).await
    }
    pub(super) async fn watch_upload(&mut self) -> Result<()> {
        self.upload_control(false).await.map(|_| ())
    }
    async fn upload_control(&mut self, finish_write: bool) -> Result<bool> {
        loop {
            let packet = if let Some(packet) = self.packets.pop_front() {
                self.packets_size = self.packets_size.saturating_sub(packet.size());
                Some(packet)
            } else {
                self.drive(None, finish_write).await?
            };
            match packet {
                Some(Packet::Canceled | Packet::Disconnected) => return Ok(false),
                Some(Packet::Sharing(_)) => self.skip_frame()?,
                Some(_) => return Err(qs::Error("unexpected-transfer-packet").into()),
                None if finish_write => return Ok(true),
                None => {}
            }
        }
    }
    fn advance_upgrade(&mut self) -> Result<()> {
        if !self.outgoing.is_empty() {
            return Ok(());
        }
        if let Some(upgrade) = &mut self.upgrade {
            match upgrade.stage {
                Stage::Barrier => {
                    // The new transport is now the paused endpoint channel. Only
                    // shutdown controls use the prior transport from here onward.
                    upgrade.stage = Stage::Draining;
                    upgrade.failure = None;
                    upgrade.deadline = Instant::now().checked_add(Duration::from_secs(10));
                    self.deadlines.send_replace(upgrade.deadline);
                    let last = upgrade.last;
                    let medium = upgrade.medium;
                    if let Some((id, events)) = &self.observation {
                        let (id, events) = (id.clone(), events.clone());
                        // One coalesced notification. Poll it alongside the wire;
                        // publication backpressure must never block shutdown markers.
                        self.medium_notification = Some(Box::pin(async move {
                            let _ = events.send(Event::Medium(id, medium)).await;
                        }));
                    }
                    self.queue_frame(&bwu::last_write())?;
                    if last {
                        self.queue_frame(&bwu::safe_to_close())?;
                    }
                }
                Stage::Draining if upgrade.safe => {
                    upgrade.stage = Stage::Disconnecting;
                    // The markers completed the handoff. Remaining plaintext I/O
                    // uses the same deadline, but its timeout/error is optional.
                    self.deadlines.send_replace(None);
                    self.outgoing = qs::framing::encode(&bwu::disconnect().encode_to_vec())?;
                    self.written = 0;
                }
                Stage::Disconnecting => {
                    upgrade.stage = Stage::Closing;
                }
                _ => {}
            }
        }
        Ok(())
    }
    fn install_transport(&mut self) -> Result<()> {
        self.check_direct_lease()?;
        let upgrade = self.upgrade.take().ok_or("missing upgrade")?;
        let Prepared {
            reader,
            writer,
            plaintext,
        } = upgrade.next.ok_or("missing replacement")?;
        let socket = reader.socket.unsplit(writer);
        self.note_close(Reason::SessionEnded);
        let close = CloseLog::new(upgrade.medium);
        self.close_cause = Some(close.cause.clone());
        let (new_reader, writer) = tokio::io::split(Transport::Upgraded { socket, close });
        // Keep any coalesced new-channel bytes after the plaintext ACK.
        self.reader = Reader {
            socket: new_reader,
            decoder: reader.decoder,
            pending: reader.pending,
            idle_deadline: self.reader.idle_deadline,
            idle_timeout: self.reader.idle_timeout,
        };
        self.reader.renew_idle();
        self.writer = writer; // Drops both prior halves (RFCOMM Drop shuts down BlueZ's fd too).
        self.upgraded = true;
        self.plaintext_upgrade = plaintext;
        if plaintext {
            self.channel = None;
        }
        self.lan_offers = None;
        self.direct_request = None;
        if upgrade.medium == "wifi-direct" {
            let encryption = if plaintext { "off" } else { "on" };
            tracing::info!("quick share: upgrade result WIFI_DIRECT ok (encryption {encryption})");
        } else if let Some(proposal) = upgrade.proposal {
            let medium = proposal.medium().as_str_name();
            if proposal.medium() == Medium::WifiHotspot {
                tracing::info!("quick share: hotspot: ok");
            }
            tracing::info!("quick share: upgrade result {medium} ok");
        }
        self.outgoing.clear();
        self.written = 0;
        self.deadlines.send_replace(None);
        if let Some(remaining) = self.handshake_remaining.take() {
            self.handshake_deadline
                .send_replace(Instant::now().checked_add(remaining));
        }
        self.link = None;
        self.deferred_size = 0;
        while let Some(frame) = self.deferred.pop_front() {
            self.queue_frame(&frame)?;
        }
        Ok(())
    }
    fn check_direct_lease(&mut self) -> Result<()> {
        if self
            .direct_lease
            .as_ref()
            .is_some_and(|lease| *lease.borrow())
        {
            self.direct_lease_changed()?;
        }
        Ok(())
    }
    fn direct_lease_changed(&mut self) -> Result<()> {
        if !self
            .upgrade
            .as_ref()
            .is_some_and(|upgrade| matches!(upgrade.stage, Stage::Preparing | Stage::Barrier))
        {
            return Err(qs::Error("wifi-direct: lease changed").into());
        }
        self.direct_lease = None;
        let upgrade = self.upgrade.take().ok_or("missing Direct upgrade")?;
        let failure = upgrade.failure.ok_or("missing Direct failure reply")?;
        self.deadlines.send_replace(None);
        if let Some(remaining) = self.handshake_remaining.take() {
            self.handshake_deadline
                .send_replace(Instant::now().checked_add(remaining));
        }
        self.queue_frame(&failure)?;
        self.deferred_size = 0;
        while let Some(frame) = self.deferred.pop_front() {
            self.queue_frame(&frame)?;
        }
        Ok(())
    }
    async fn drive(&mut self, text_id: Option<i64>, finish_write: bool) -> Result<Option<Packet>> {
        let mut flush_refusal = false;
        loop {
            self.check_direct_lease()?;
            if self
                .hotspot_lease
                .as_mut()
                .is_some_and(hotspot::Lease::is_lost)
            {
                self.hotspot_disconnected()?;
            }
            self.advance_upgrade()?;
            self.expire_direct_request();
            if self.can_open_hotspot() {
                let peer_id = self.hotspot_request.take().ok_or("missing hotspot peer")?;
                self.hotspot_opening = Some(Box::pin(hotspot::open(peer_id, self.hotspot_lan)));
            }
            if self.can_check_direct_request() {
                self.direct_request = Some(DirectRequest::Checking(Box::pin(
                    wifi_direct::direct_request(true),
                )));
            }
            let direct_deadline = match self.direct_request {
                Some(DirectRequest::Pending(deadline)) => Some(deadline),
                _ => None,
            };
            let request_writing =
                matches!(self.direct_request, Some(DirectRequest::Writing { .. }));
            let closing = self
                .upgrade
                .as_ref()
                .is_some_and(|u| u.stage == Stage::Closing);
            let deadline = self.upgrade.as_ref().and_then(|u| u.deadline);
            let paused = self.paused();
            let link_active = !paused && !self.upgraded;
            let read_enabled = !self.upgrade.as_ref().is_some_and(|u| {
                u.stage == Stage::Disconnecting || (u.stage == Stage::Draining && u.safe)
            });
            let can_propose = self.upgrade.is_none() && !self.upgraded;
            let can_open_lan = can_propose && self.hotspot_opening.is_none();
            let preparing = self.upgrade.as_mut().and_then(|u| u.preparation.as_mut());
            tokio::select! {
                biased;
                _ = async { match &mut self.direct_lease {
                    Some(lease) => wifi_direct::lease_lost(lease).await,
                    None => std::future::pending().await,
                } } => self.direct_lease_changed()?,
                _ = async { match deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending().await,
                } } => {
                    if self.upgrade.as_ref().is_some_and(|u| matches!(u.stage, Stage::Disconnecting | Stage::Closing)) {
                        self.install_transport()?;
                        if !finish_write { return Ok(None); }
                    } else {
                        return Err(self.upgrade_timeout().into());
                    }
                },
                _ = async { match &mut self.medium_notification {
                    Some(notification) => notification.await,
                    None => std::future::pending().await,
                } } => self.medium_notification = None,
                _ = async { match &mut self.hotspot_lease {
                    Some(lease) => lease.lost().await,
                    None => std::future::pending().await,
                } } => {
                    self.hotspot_disconnected()?;
                },
                result = async { match preparing {
                    Some(preparation) => preparation.await,
                    None => std::future::pending().await,
                } } => {
                    let upgrade = self.upgrade.as_mut().ok_or("missing upgrade")?;
                    upgrade.preparation = None;
                    match result {
                        Ok(next) => {
                            upgrade.next = Some(next);
                            if self.direct_lease.is_none() {
                                upgrade.failure = None;
                            }
                            upgrade.stage = Stage::Barrier;
                            let now = Instant::now();
                            upgrade.deadline = now.checked_add(Duration::from_secs(5));
                            self.deadlines.send_replace(upgrade.deadline);
                            // The replacement is ready. Its barrier and drain
                            // now own the clock until we install the socket.
                            self.handshake_remaining = self.handshake_deadline.send_replace(None)
                                .map(|deadline| deadline.saturating_duration_since(now));
                        },
                        Err(error) => {
                            self.direct_lease = None;
                            let upgrade = self.upgrade.take().ok_or("missing upgrade")?;
                            if let Some(proposal) = upgrade.proposal {
                                self.proposal_failed(proposal.medium(), error.downcast::<lan_offer::Failure>()
                                    .map(|failure| *failure).unwrap_or_else(|_| lan_offer::Failure::refused()));
                                continue;
                            }
                            let failure = upgrade.failure.ok_or("missing failure")?;
                            self.queue_frame(&failure)?;
                            // The normal write branch lets a queued peer close win over a refusal.
                            flush_refusal = !request_writing;
                        },
                    }
                },
                listeners = async { match &mut self.lan_offers {
                    Some(offers) => offers.open_next().await,
                    None => std::future::pending().await,
                } }, if can_open_lan => {
                    self.start_lan_offer(listeners)?;
                },
                offer = async { match &mut self.hotspot_opening {
                    Some(opening) => opening.await,
                    None => std::future::pending().await,
                } }, if can_propose => {
                    self.hotspot_opening = None;
                    if let Some(mut offer) = offer {
                        if offer.lease.is_lost() {
                            tracing::info!("quick share: hotspot: activation failed");
                            continue;
                        }
                        let (proposal, preparation) = offer.listeners.propose(offer.path, offer.peer_id);
                        self.queue_frame(&proposal.frame())?;
                        self.hotspot_lease = Some(offer.lease);
                        self.upgrade = Some(Upgrade::proposing(proposal, preparation));
                        self.interrupt_direct_request();
                    }
                },
                _ = super::wait_until(direct_deadline) => self.expire_direct_request(),
                // A queued Cancel wins while the write is still pending.
                bytes = self.reader.next(qs::framing::MAX_FRAME), if read_enabled => {
                    if closing {
                        // One plaintext read, including EOF/error, is deliberately ignored.
                        self.install_transport()?;
                        if !finish_write { return Ok(None); }
                        continue;
                    }
                    let bytes = bytes.inspect_err(|error| {
                        if self.upgraded {
                            if let Some(error) = error.downcast_ref::<io::Error>() {
                                self.note_close(Reason::read(error));
                            }
                        }
                    })?;
                    match self.decode_packet(&bytes, text_id)? {
                        Some(Packet::KeepAlive(false)) => self.queue(&wire::keepalive(true))?,
                        Some(Packet::KeepAlive(true)) | None => {},
                        Some(packet) => {
                            let ending = matches!(packet, Packet::Canceled | Packet::Disconnected);
                            // Keep receiving payload and Cancel while the optional request is queued.
                            // At completion, a sharing frame may precede the peer's disconnect.
                            if !finish_write && !ending && !request_writing && !self.waiting_for_peer_close {
                                self.flush_before(deadline).await?;
                                self.proposal_written();
                            }
                            return Ok(Some(packet));
                        },
                    }
                },
                _ = async { match &mut self.link {
                    Some(link) => { if !*link.borrow() { let _ = link.changed().await; } },
                    None => std::future::pending().await,
                } }, if link_active => return Ok(Some(Packet::Canceled)),
                available = async { match &mut self.direct_request {
                    Some(DirectRequest::Checking(check)) => check.await,
                    _ => std::future::pending().await,
                } }, if self.outgoing.is_empty() => {
                    self.direct_request = None;
                    if let Some(request) = available.filter(|_| self.can_send_direct_request()) {
                        self.queue_frame(&request.frame())?;
                        self.direct_request = Some(DirectRequest::Writing { await_reply: true });
                    }
                },
                result = Self::flush_pending(&mut self.writer, &mut self.outgoing, &mut self.written, request_writing, self.close_cause.as_ref()),
                    if !self.outgoing.is_empty() => {
                        if self.upgrade.as_ref().is_some_and(|u| u.stage == Stage::Disconnecting) {
                            // A peer may close the old fd immediately after SAFE.
                            self.outgoing.clear();
                            self.written = 0;
                        } else {
                            result?;
                            if let Some(DirectRequest::Writing { await_reply }) = self.direct_request {
                                self.direct_request = await_reply.then(|| DirectRequest::Pending(super::deadline_after(DIRECT_REPLY_TIMEOUT)));
                                tracing::info!("quick share: upgrade requested WIFI_DIRECT");
                            }
                            self.proposal_written();
                            if !paused && (finish_write || flush_refusal) {
                                // Leave a fast post-LAST reply for the completion reader.
                                // After a refusal, let settle observe the failed preparation.
                                return Ok(None);
                            }
                        }
                    },
                _ = std::future::ready(()), if finish_write && self.outgoing.is_empty() && !paused => return Ok(None),
                _ = self.keepalive.tick() => self.queue(&wire::keepalive(false))?,
            }
        }
    }
    async fn flush_before(&mut self, deadline: Option<Instant>) -> Result<()> {
        let flush = Self::flush_pending(
            &mut self.writer,
            &mut self.outgoing,
            &mut self.written,
            false,
            self.close_cause.as_ref(),
        );
        match deadline {
            Some(deadline) => tokio::time::timeout_at(deadline, flush)
                .await
                .map_err(|_| self.upgrade_timeout())?,
            None => flush.await,
        }
    }
    fn decode_packet(&mut self, bytes: &[u8], text_id: Option<i64>) -> Result<Option<Packet>> {
        let frame = if self.plaintext_upgrade {
            wire::parse_offline(bytes)
        } else {
            self.channel
                .as_mut()
                .ok_or(qs::Error("missing channel"))
                .and_then(|channel| channel.decrypt(bytes))
                .and_then(|bytes| wire::parse_offline(&bytes))
        }
        .inspect_err(|error| self.note_close(Reason::frame(*error, "session-packet")));
        let offline_type = frame.as_ref().ok().and_then(|f| f.r#type);
        let mut sharing_type = None;
        let packet = (|| {
            let frame = frame?;
            match n::v1_frame::FrameType::try_from(offline_type.ok_or("missing frame type")?) {
                Ok(n::v1_frame::FrameType::KeepAlive) => {
                    let keepalive = frame.keep_alive.ok_or("missing keepalive")?;
                    self.reader.renew_idle();
                    return Ok(Some(Packet::KeepAlive(keepalive.ack())));
                }
                Ok(n::v1_frame::FrameType::BandwidthUpgradeNegotiation) => {
                    if let Some(negotiation) = frame.bandwidth_upgrade_negotiation {
                        if self.handle_upgrade(negotiation)? {
                            self.reader.renew_idle();
                            return Ok(None);
                        }
                    }
                    self.skip_frame()?;
                }
                Ok(n::v1_frame::FrameType::Disconnection) => {
                    self.note_close(Reason::PeerDisconnect);
                    return Ok(Some(Packet::Disconnected));
                }
                Ok(n::v1_frame::FrameType::PayloadTransfer) => {
                    let transfer = frame.payload_transfer.ok_or("missing payload")?;
                    if transfer.packet_type
                        != Some(n::payload_transfer_frame::PacketType::Data as i32)
                    {
                        return Err("unsupported payload packet".into());
                    }
                    let header = transfer.payload_header.ok_or("missing payload header")?;
                    let chunk = transfer.payload_chunk.ok_or("missing payload chunk")?;
                    match PayloadType::try_from(header.r#type.ok_or("missing payload type")?)? {
                        PayloadType::File => {
                            header.id.ok_or("missing payload id")?;
                            let size =
                                u64::try_from(header.total_size.ok_or("missing payload size")?)?;
                            let offset =
                                u64::try_from(chunk.offset.ok_or("missing chunk offset")?)?;
                            let end = offset
                                .checked_add(u64::try_from(chunk.body().len())?)
                                .ok_or("chunk too large")?;
                            if end > size
                                || chunk.flags() & !1 != 0
                                || (chunk.flags() & 1 != 0 && end != size)
                            {
                                return Err("invalid file chunk".into());
                            }
                            self.reader.renew_idle();
                            return Ok(Some(Packet::File(header, chunk)));
                        }
                        PayloadType::Bytes => {
                            let id = header.id.ok_or("missing payload id")?;
                            let bytes = self.assembler.push(&header, &chunk)?;
                            // Only the advertised text can count as payload activity.
                            if Some(id) == text_id {
                                self.record_received(u64::try_from(chunk.body().len())?);
                                self.reader.renew_idle();
                                return Ok(bytes.map(|bytes| Packet::Text(id, bytes)));
                            }
                            if let Some(bytes) = bytes {
                                let sharing = wire::parse_sharing(&bytes)?;
                                sharing_type = sharing.r#type;
                                if sharing_type == Some(s::v1_frame::FrameType::Cancel as i32) {
                                    return Ok(Some(Packet::Canceled));
                                }
                                return Ok(Some(Packet::Sharing(sharing)));
                            }
                        }
                        _ => return Err("unsupported payload".into()),
                    }
                }
                _ => self.skip_frame()?,
            }
            Ok(None)
        })();
        self.trace_frame(offline_type, sharing_type);
        packet
    }
    fn handle_upgrade(&mut self, negotiation: n::BandwidthUpgradeNegotiationFrame) -> Result<bool> {
        match negotiation
            .event_type
            .and_then(|v| EventType::try_from(v).ok())
        {
            Some(EventType::UpgradePathAvailable) => {
                let Some(path) = negotiation.upgrade_path_info else {
                    return Ok(false);
                };
                self.handle_upgrade_offer(path)?;
            }
            Some(EventType::UpgradeFailure) => {
                if self.take_direct_reply() {
                    tracing::info!("quick share: upgrade request reply refused");
                    return Ok(true);
                }
                let Some(proposal) = self
                    .upgrade
                    .as_ref()
                    .filter(|upgrade| upgrade.stage == Stage::Preparing)
                    .and_then(|upgrade| upgrade.proposal.as_ref())
                    .filter(|proposal| {
                        proposal.was_refused(negotiation.upgrade_path_info.as_ref())
                    })
                else {
                    return Ok(false);
                };
                let medium = proposal.medium();
                self.upgrade = None;
                self.proposal_failed(medium, lan_offer::Failure::refused());
            }
            Some(EventType::LastWriteToPriorChannel) => {
                let Some(upgrade) = self.upgrade.as_mut().filter(|upgrade| !upgrade.last) else {
                    return Ok(false);
                };
                upgrade.last = true;
                if upgrade.stage == Stage::Draining {
                    self.queue_frame(&bwu::safe_to_close())?;
                }
            }
            Some(EventType::SafeToClosePriorChannel) => {
                let Some(upgrade) = &mut self.upgrade else {
                    return Ok(false);
                };
                if upgrade.stage != Stage::Draining || !upgrade.last {
                    return Err(qs::Error("unexpected-safe-to-close").into());
                }
                upgrade.safe = true;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    fn proposal_written(&mut self) {
        if let Some(proposal) = self
            .upgrade
            .as_mut()
            .and_then(|upgrade| upgrade.proposal.as_mut())
        {
            proposal.written();
        }
    }

    fn proposal_failed(&mut self, medium: Medium, failure: lan_offer::Failure) {
        if medium == Medium::WifiHotspot {
            self.hotspot_failed(failure);
        } else {
            self.lan_offer_failed(failure);
        }
    }

    fn hotspot_disconnected(&mut self) -> Result<()> {
        if self.upgraded
            || self
                .upgrade
                .as_ref()
                .and_then(|upgrade| upgrade.proposal.as_ref())
                .is_some_and(|proposal| !proposal.abandon_before_ack())
        {
            return Err("hotspot disconnected".into());
        }
        self.upgrade = None;
        self.hotspot_failed(lan_offer::Failure::refused());
        self.deadlines.send_replace(None);
        if let Some(remaining) = self.handshake_remaining.take() {
            self.handshake_deadline
                .send_replace(Instant::now().checked_add(remaining));
        }
        self.deferred_size = 0;
        while let Some(frame) = self.deferred.pop_front() {
            self.queue_frame(&frame)?;
        }
        Ok(())
    }

    fn hotspot_failed(&mut self, failure: lan_offer::Failure) {
        self.hotspot_lease = None;
        tracing::info!("quick share: hotspot: no client");
        tracing::info!("quick share: upgrade result WIFI_HOTSPOT {failure}");
    }

    fn lan_offer_failed(&mut self, failure: lan_offer::Failure) {
        if let Some(offers) = &mut self.lan_offers {
            if offers.first_attempt() {
                self.hotspot_lan = hotspot::Lan::FirstFailed;
            }
            offers.failed(failure);
        }
    }

    fn start_lan_offer(
        &mut self,
        listeners: io::Result<Option<lan_offer::Listeners>>,
    ) -> Result<()> {
        let offers = self.lan_offers.as_mut().ok_or("missing LAN offer policy")?;
        match listeners.and_then(|listeners| {
            listeners
                .map(|listeners| listeners.propose_lan(offers.peer_id.clone()))
                .transpose()
        }) {
            Ok(Some((proposal, preparation))) => {
                self.queue_frame(&proposal.frame())?;
                self.upgrade = Some(Upgrade::proposing(proposal, preparation));
                self.interrupt_direct_request();
            }
            Ok(None) => self.hotspot_lan = hotspot::Lan::NoAddress,
            Err(_) => self.lan_offer_failed(lan_offer::Failure::refused()),
        }
        Ok(())
    }

    fn drop_pending_proposals(&mut self) {
        self.direct_request = None;
        self.lan_offers = None;
        self.hotspot_request = None;
        self.hotspot_opening = None;
        if self
            .upgrade
            .as_ref()
            .is_some_and(|u| u.stage == Stage::Preparing && u.proposal.is_some())
        {
            self.upgrade = None;
            self.hotspot_lease = None;
        }
    }

    fn can_open_hotspot(&self) -> bool {
        self.upgrade.is_none()
            && !self.upgraded
            && !self
                .lan_offers
                .as_ref()
                .is_some_and(lan_offer::Offers::first_scheduled)
            && hotspot::can_check(
                matches!(self.upgrade_consent, UpgradeConsent::Granted),
                self.remaining,
                self.hotspot_request.is_some(),
            )
    }

    fn can_check_direct_request(&self) -> bool {
        matches!(self.direct_request, Some(DirectRequest::Eligible))
            && !self.direct_attempted
            && self.can_send_direct_request()
            && self.remaining >= MIN_PROPOSAL_BYTES
            && self.hotspot_opening.is_none()
            && !self.can_open_hotspot()
            && self.upgrade.is_none()
            && !self.upgraded
            && !self
                .lan_offers
                .as_ref()
                .is_some_and(lan_offer::Offers::scheduled)
    }

    fn can_send_direct_request(&self) -> bool {
        self.channel.is_some() && matches!(self.upgrade_consent, UpgradeConsent::Granted)
    }

    fn record_received(&mut self, bytes: u64) {
        if let Some(offers) = &mut self.lan_offers {
            offers.received(bytes);
        }
        self.remaining = self.remaining.saturating_sub(bytes);
        if self.remaining < hotspot::MIN_BYTES {
            self.hotspot_opening = None;
        }
        if self.remaining < MIN_PROPOSAL_BYTES
            && matches!(
                self.direct_request,
                Some(DirectRequest::Eligible | DirectRequest::Checking(_))
            )
        {
            self.direct_request = None;
        }
    }

    fn expire_direct_request(&mut self) {
        if matches!(self.direct_request, Some(DirectRequest::Pending(at)) if at <= Instant::now()) {
            self.direct_request = None;
            tracing::info!("quick share: upgrade request reply timeout");
        }
    }

    fn take_direct_reply(&mut self) -> bool {
        self.expire_direct_request();
        if matches!(self.direct_request, Some(DirectRequest::Pending(_))) {
            self.direct_request = None;
            return true;
        }
        false
    }

    fn interrupt_direct_request(&mut self) {
        self.direct_request = match self.direct_request.take() {
            Some(DirectRequest::Checking(_)) => Some(DirectRequest::Eligible),
            Some(DirectRequest::Writing { .. }) => {
                Some(DirectRequest::Writing { await_reply: false })
            }
            Some(DirectRequest::Pending(_)) => None,
            request => request,
        };
    }

    fn handle_upgrade_offer(&mut self, mut path: UpgradePathInfo) -> Result<()> {
        let medium = path.medium.and_then(|v| Medium::try_from(v).ok());
        let medium_name = medium.map(|v| v.as_str_name()).unwrap_or("UNKNOWN_MEDIUM");
        let direct_enabled = wifi_direct::enabled();
        let offer = match medium {
            Some(Medium::WifiDirect) if direct_enabled => {
                let auth = wifi_direct::auth_type(&path);
                if self.take_direct_reply() {
                    tracing::info!(
                        "quick share: upgrade request reply WIFI_DIRECT (auth {})",
                        auth.reply_label()
                    );
                } else {
                    tracing::info!(
                        "quick share: upgrade offer WIFI_DIRECT (auth {})",
                        auth.offer_label()
                    );
                }
                let offer = wifi_direct::Offer::parse(&path).map(UpgradeOffer::Direct);
                if offer.is_none() {
                    tracing::info!("wifi-direct: invalid offer");
                }
                offer
            }
            _ => {
                self.expire_direct_request();
                if matches!(self.direct_request, Some(DirectRequest::Pending(_))) {
                    tracing::info!("quick share: upgrade request reply {medium_name} (auth none)");
                }
                if !direct_enabled {
                    // 4A treated these fields as unknown and omitted them from its failure echo.
                    if let Some(credentials) = &mut path.wifi_direct_credentials {
                        credentials.pin = None;
                        credentials.device_name = None;
                    }
                }
                tracing::info!(
                    "quick share: upgrade offer {} (ACK {})",
                    medium_name,
                    path.supports_client_introduction_ack()
                );
                bwu::LanOffer::parse(&path).ok().map(UpgradeOffer::Lan)
            }
        };
        let failure = bwu::negotiation(EventType::UpgradeFailure, Some(path));
        if let UpgradeConsent::Pending(deferred) = &mut self.upgrade_consent {
            // The initiator keeps the old channel active until a replacement
            // connects, so the sharing introduction can cross while BWU waits.
            *deferred = Some(Box::new(DeferredUpgrade { offer, failure }));
            return Ok(());
        }
        self.start_upgrade(offer, failure)
    }

    fn start_upgrade(
        &mut self,
        offer: Option<UpgradeOffer>,
        failure: n::OfflineFrame,
    ) -> Result<()> {
        if self.upgrade.is_none() && !self.upgraded {
            match offer {
                Some(UpgradeOffer::Lan(offer)) => {
                    self.upgrade = Some(Upgrade::new(
                        offer,
                        failure,
                        self.endpoint_id,
                        self.base_peer,
                    ));
                    self.hotspot_opening = None;
                    self.interrupt_direct_request();
                    return Ok(());
                }
                Some(UpgradeOffer::Direct(offer)) => {
                    let id = self.endpoint_id;
                    let deadline = *self.handshake_deadline.borrow();
                    return self
                        .start_direct(failure, || wifi_direct::prepare(offer, id, deadline));
                }
                _ => {}
            }
        }
        self.queue(&failure)
    }

    fn start_direct(
        &mut self,
        failure: n::OfflineFrame,
        prepare: impl FnOnce() -> Option<(Preparation, watch::Receiver<bool>)>,
    ) -> Result<()> {
        self.direct_attempted = true;
        self.interrupt_direct_request();
        if self.direct_joins < MAX_DIRECT_JOINS {
            if let Some((preparation, lease)) = prepare() {
                self.direct_joins = self.direct_joins.saturating_add(1);
                self.direct_lease = Some(lease);
                self.upgrade = Some(Upgrade::preparing("wifi-direct", preparation, failure));
                self.hotspot_opening = None;
                return Ok(());
            }
        }
        self.queue(&failure)
    }

    pub(super) fn allow_upgrades(&mut self) -> Result<()> {
        if let UpgradeConsent::Pending(Some(deferred)) =
            std::mem::replace(&mut self.upgrade_consent, UpgradeConsent::Granted)
        {
            let DeferredUpgrade { offer, failure } = *deferred;
            self.start_upgrade(offer, failure)?;
        }
        Ok(())
    }
}
// Watch deadline changes even while the session awaits a disk worker or D-Bus
// publisher, so those awaits cannot extend ownership of the prior transport.
pub(super) async fn deadline_elapsed(mut deadlines: watch::Receiver<Option<Instant>>) {
    loop {
        let deadline = *deadlines.borrow_and_update();
        tokio::select! {
            biased;
            changed = deadlines.changed() => { if changed.is_err() { std::future::pending::<()>().await; } },
            _ = async { match deadline {
                Some(deadline) => tokio::time::sleep_until(deadline).await,
                None => std::future::pending().await,
            } } => return,
        }
    }
}
impl Packet {
    fn size(&self) -> usize {
        let dynamic = match self {
            Self::Sharing(frame) => {
                let mut size = frame.encoded_len();
                if let Some(intro) = &frame.introduction {
                    size = size
                        .saturating_add(
                            intro
                                .file_metadata
                                .capacity()
                                .saturating_mul(std::mem::size_of::<s::FileMetadata>()),
                        )
                        .saturating_add(
                            intro
                                .text_metadata
                                .capacity()
                                .saturating_mul(std::mem::size_of::<s::TextMetadata>()),
                        )
                        .saturating_add(
                            intro
                                .wifi_credentials_metadata
                                .capacity()
                                .saturating_mul(std::mem::size_of::<s::WifiCredentialsMetadata>()),
                        );
                }
                if let Some(certificates) = &frame.certificate_info {
                    size = size.saturating_add(
                        certificates
                            .public_certificate
                            .capacity()
                            .saturating_mul(std::mem::size_of::<s::PublicCertificate>()),
                    );
                }
                size
            }
            Self::File(header, chunk) => header.encoded_len().saturating_add(chunk.encoded_len()),
            Self::Text(_, bytes) => bytes.capacity(),
            _ => 0,
        };
        // Charge the full enum slot, decoded repeated-message storage and spare
        // Vec/VecDeque capacity, even for empty/very small wire packets.
        std::mem::size_of::<Self>()
            .saturating_add(dynamic)
            .saturating_mul(2)
    }
}
struct Offer {
    endpoint: Endpoint,
    pin: String,
    files: Vec<OfferedFile>,
    total: u64,
    text: Option<i64>,
    preview: String,
    kind: &'static str,
}
impl Offer {
    fn parse(endpoint: Endpoint, pin: String, intro: s::IntroductionFrame) -> Result<Self> {
        if !intro.wifi_credentials_metadata.is_empty() {
            return Err(qs::Error("unsupported").into());
        }
        let mut offer = Self {
            endpoint,
            pin,
            files: vec![],
            total: 0,
            text: None,
            preview: String::new(),
            kind: "files",
        };
        if !intro.file_metadata.is_empty() && intro.text_metadata.is_empty() {
            if intro.file_metadata.len() > MAX_FILES {
                return Err("too many files".into());
            }
            let mut ids = HashSet::new();
            for file in intro.file_metadata {
                let id = file.payload_id.ok_or("missing payload id")?;
                let size = file.size.ok_or("missing file size")?;
                let unsigned = u64::try_from(size)?;
                if !ids.insert(id) {
                    return Err("duplicate payload id".into());
                }
                offer.total = offer.total.checked_add(unsigned).ok_or("size overflow")?;
                offer.files.push(OfferedFile {
                    id,
                    name: file.name.unwrap_or_default(),
                    size: unsigned,
                    parent_folder: file.parent_folder,
                });
            }
        } else if intro.file_metadata.is_empty() && intro.text_metadata.len() == 1 {
            let meta = intro
                .text_metadata
                .into_iter()
                .next()
                .ok_or("missing text metadata")?;
            offer.total = u64::try_from(meta.size.ok_or("missing text size")?)?;
            if offer.total > MAX_BYTES {
                return Err("text too large".into());
            }
            offer.kind =
                match s::text_metadata::Type::try_from(meta.r#type.ok_or("missing text kind")?)? {
                    s::text_metadata::Type::Url => "url",
                    s::text_metadata::Type::Text
                    | s::text_metadata::Type::Address
                    | s::text_metadata::Type::PhoneNumber => "text",
                    _ => return Err(qs::Error("unsupported").into()),
                };
            offer.text = Some(meta.payload_id.ok_or("missing text payload id")?);
            offer.preview = meta.text_title.unwrap_or_default();
        } else {
            return Err(qs::Error("unsupported").into());
        }
        Ok(offer)
    }
    fn info(&self, files: Vec<(String, u64)>) -> Result<Info> {
        let mut info = Info::new();
        info.string("device-name", &self.endpoint.name)?;
        info.string("device-type", self.endpoint.kind_name())?;
        info.string("pin", &self.pin)?;
        info.string("kind", self.kind)?;
        info.files(files)?;
        info.number("total-size", self.total)?;
        if self.text.is_some() {
            info.string("text-preview", &self.preview)?;
        }
        Ok(info)
    }
}
async fn handshake<S: AsyncRead + AsyncWrite + Unpin>(wire: &mut Wire<S>) -> Result<Offer> {
    let request = wire.read_offline().await?;
    if request.r#type != Some(n::v1_frame::FrameType::ConnectionRequest as i32) {
        return Err("expected connection request".into());
    }
    let request = request.connection_request.ok_or("missing request")?;
    wire.note_inbound_capabilities(&request, wire.base_peer.is_none(), wifi_direct::enabled());
    let endpoint = Endpoint::decode(request.endpoint_info.as_deref().ok_or("missing endpoint")?)?;
    let (server, reply) = ServerHandshake::start(&wire.read_ukey2().await?)?;
    wire.send_raw(&reply).await?;
    let keys = server.finish(&wire.read_ukey2().await?)?;
    let pin = keys.pin.clone();
    let response = wire.read_offline().await?;
    if response.r#type != Some(n::v1_frame::FrameType::ConnectionResponse as i32)
        || response
            .connection_response
            .ok_or("missing response")?
            .response
            != Some(n::connection_response_frame::ResponseStatus::Accept as i32)
    {
        return Err("connection rejected".into());
    }
    // All inbound cleartext handshake frames have been read and the keys are
    // ready. Arm the bridge before writing the response that lets the peer send.
    if let Some(limit) = wire.coc_limit.take() {
        limit.enable_encrypted_frames();
    }
    wire.send(&wire::connection_response()).await?;
    wire.channel = Some(keys.channel(true));
    wire.sharing(&wire::paired_key()?).await?;
    match wire.packet(None).await? {
        Packet::Sharing(frame)
            if frame.r#type == Some(s::v1_frame::FrameType::PairedKeyEncryption as i32)
                && frame.paired_key_encryption.is_some() => {}
        _ => return Err("expected paired key".into()),
    }
    wire.sharing(&wire::paired_result()).await?;
    match wire.packet(None).await? {
        Packet::Sharing(frame)
            if frame.r#type == Some(s::v1_frame::FrameType::PairedKeyResult as i32)
                && frame.paired_key_result.is_some() => {}
        _ => return Err("expected paired result".into()),
    }
    loop {
        match wire.packet(None).await? {
            Packet::Sharing(frame)
                if frame.r#type == Some(s::v1_frame::FrameType::Introduction as i32) =>
            {
                if wire.switching() {
                    wire.settle().await?;
                }
                return Offer::parse(
                    endpoint,
                    pin,
                    frame.introduction.ok_or("missing introduction")?,
                );
            }
            Packet::Sharing(frame)
                if frame.r#type == Some(s::v1_frame::FrameType::Response as i32)
                    && wire.ignore_sharing() => {}
            _ => return Err("expected introduction".into()),
        }
    }
}
struct Outcome {
    state: &'static str,
    reason: &'static str,
    info: Info,
}
struct SessionEvents<'a> {
    id: &'a str,
    events: &'a mpsc::Sender<Event>,
    offered: bool,
    pending: Option<PendingOffer>,
}
impl SessionEvents<'_> {
    fn cool_down(&mut self) {
        if let Some(pending) = self.pending.take() {
            pending.cool_down();
        }
    }
}
fn outcome(state: &'static str) -> Outcome {
    Outcome {
        state,
        reason: state,
        info: Info::new(),
    }
}
fn no_space(error: &(dyn std::error::Error + 'static)) -> bool {
    error
        .downcast_ref::<io::Error>()
        .is_some_and(|e| e.raw_os_error() == Some(libc::ENOSPC))
}
async fn reject<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    status: Status,
    state: &'static str,
) -> Result<Outcome> {
    if let UpgradeConsent::Pending(deferred) = &mut wire.upgrade_consent {
        *deferred = None;
    }
    let _ = wire.sharing(&wire::response(status)).await;
    Ok(outcome(state))
}
pub(super) fn consent_timeout() -> Duration {
    let seconds = std::env::var("ANDROMEDA_CONNECT_QS_CONSENT_SECONDS")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|v| (1..=60).contains(v))
        .unwrap_or(60);
    Duration::from_secs(seconds)
}
async fn receive<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    destination: &super::download::Destination,
    download: &Worker,
    actions: &mut mpsc::Receiver<Action>,
    peer: &Peer,
    publication: &mut SessionEvents<'_>,
    consent_timeout: Duration,
) -> Result<Outcome> {
    let id = publication.id;
    let events = publication.events;
    let offer = match wire.with_handshake(handshake::<S>).await {
        Ok(offer) => offer,
        Err(e) if e.downcast_ref::<qs::Error>() == Some(&qs::Error("unsupported")) => {
            let mut result = reject(wire, Status::UnsupportedAttachmentType, "failed").await?;
            result.info.string("error", "unsupported")?;
            result.reason = "unsupported";
            return Ok(result);
        }
        Err(e) if e.downcast_ref::<qs::Error>() == Some(&qs::Error("handshake-timeout")) => {
            return Ok(outcome("timed-out"));
        }
        Err(e) => return Err(e),
    };
    // Only the phone controller can authorize; recheck after all preflight awaits.
    // A busy, closed or timed-out request fails closed.
    let linked = peer.linked().await;
    if offer.text.is_some() && offer.total > wire.assembler.remaining() {
        return Err("bytes budget exceeded".into());
    }
    let files = if offer.kind == "files" {
        let files = match download
            .prepare(destination.clone(), id.into(), offer.files.clone())
            .await
        {
            Err(error)
                if no_space(error.as_ref()) || crate::open_files::exhausted(error.as_ref()) =>
            {
                let reason = if no_space(error.as_ref()) {
                    "no-space"
                } else {
                    "failed"
                };
                return reject(wire, Status::NotEnoughSpace, reason).await;
            }
            result => result?,
        };
        if !download.has_space(offer.total).await? {
            return reject(wire, Status::NotEnoughSpace, "no-space").await;
        }
        files
    } else {
        Vec::new()
    };
    let mut info = offer.info(files)?;
    // Reserve queue capacity before rechecking trust. Wait for the publisher to
    // process the offer and deliver the signal if Shell is present.
    let event = events.reserve().await?;
    let linked = match linked {
        Some(device) if device.trusted => peer
            .linked()
            .await
            .filter(|current| current.id == device.id),
        linked => linked,
    };
    let file_bytes = if offer.text.is_some() { 0 } else { offer.total };
    let auto_accept = linked.as_ref().filter(|device| {
        device.trusted
            && file_bytes <= AUTO_ACCEPT_MAX_BYTES
            && offer.files.len() <= AUTO_ACCEPT_MAX_FILES
    });
    info.boolean("trusted", auto_accept.is_some())?;
    if let Some(device) = &linked {
        info.string("device-id", &device.id)?;
        info.string("device-name", &device.name)?;
        if auto_accept.is_none() {
            info.boolean("linked", true)?;
        }
    }
    let (published, acknowledgement) = oneshot::channel();
    event.send(Event::Offer(id.into(), info, published));
    publication.offered = true;
    if acknowledgement.await.is_err() {
        publication.cool_down();
        return reject(wire, Status::Reject, "declined").await;
    }
    let grant = if let Some(device) = auto_accept {
        // The publisher's acknowledgement is an await: trust may have changed
        // while the signal was in flight. The controller can revoke this grant during setup.
        let Some(grant) = peer
            .trust(&device.id)
            .await
            .filter(|grant| grant.is_valid())
        else {
            publication.cool_down();
            return reject(wire, Status::Reject, "declined").await;
        };
        if !matches!(actions.try_recv(), Err(mpsc::error::TryRecvError::Empty)) {
            return Ok(outcome("canceled"));
        }
        Some(grant)
    } else {
        let consent = tokio::time::sleep(consent_timeout);
        tokio::pin!(consent);
        loop {
            tokio::select! {
                biased;
                action = actions.recv() => match action {
                    Some(Action::Answer(true)) => break,
                    Some(Action::Answer(false)) => {
                        publication.cool_down();
                        return reject(wire, Status::Reject, "declined").await;
                    },
                    _ => return Ok(outcome("canceled")),
                },
                _ = &mut consent => {
                    publication.cool_down();
                    return reject(wire, Status::TimedOut, "timed-out").await;
                },
                packet = wire.packet(offer.text) => match packet? {
                    Packet::Canceled | Packet::Disconnected => return Ok(outcome("canceled")),
                    Packet::Sharing(_) if wire.ignore_sharing() => {}
                    _ => return Err("payload before consent".into()),
                },
            }
        }
        drop(publication.pending.take());
        None
    };
    if offer.kind == "files" {
        match download.start(offer.total).await {
            Ok(true) => {}
            failed => {
                if grant.is_some() {
                    publication.cool_down();
                }
                let reason = match failed {
                    Err(error) if crate::open_files::exhausted(error.as_ref()) => "failed",
                    Err(error) if !no_space(error.as_ref()) => {
                        if grant.is_some() {
                            let _ = wire.sharing(&wire::response(Status::Reject)).await;
                        }
                        return Err(error);
                    }
                    _ => "no-space",
                };
                return reject(wire, Status::NotEnoughSpace, reason).await;
            }
        }
    }
    wire.set_read_idle(Duration::from_secs(30));
    if grant.is_some_and(|grant| !grant.is_valid()) {
        publication.cool_down();
        return reject(wire, Status::Reject, "declined").await;
    }
    wire.sharing(&wire::response(Status::Accept)).await?;
    drop(publication.pending.take());
    wire.allow_upgrades()?;
    wire.remaining = offer.total;
    if let Some(offers) = &mut wire.lan_offers {
        offers.start(offer.total);
    }
    let progress = |done| -> Result<Info> {
        let mut info = Info::new();
        info.number("done", done)?;
        info.number("total", offer.total)?;
        Ok(info)
    };
    events
        .send(Event::Changed(id.into(), "transferring", progress(0u64)?))
        .await?;
    let mut last_progress = Instant::now();
    loop {
        let packet = tokio::select! {
            biased;
            _ = actions.recv() => return Ok(outcome("canceled")),
            packet = wire.packet(offer.text) => packet?,
        };
        let mut terminal = None;
        let done = match packet {
            Packet::Canceled | Packet::Disconnected => return Ok(outcome("canceled")),
            Packet::Sharing(_) if wire.ignore_sharing() => continue,
            Packet::File(header, chunk) if offer.kind == "files" => {
                let received = u64::try_from(chunk.body().len())?;
                // Await each write before reading another chunk: one outstanding write per transfer.
                let (done, paths) = match download.write(header, chunk).await {
                    Ok(saved) => saved,
                    Err(error) => {
                        wire.note_close(Reason::SessionError("download-write"));
                        wire.drop_pending_proposals();
                        // The sender also accepts an orderly close as completion.
                        // Send the sharing cancellation before Disconnection or FIN.
                        let _ = wire.sharing(&wire::cancel()).await;
                        wire.close().await;
                        return Err(error);
                    }
                };
                wire.record_received(received);
                if let Some(paths) = paths {
                    let from = linked
                        .as_ref()
                        .map_or(&offer.endpoint.name, |device| &device.name);
                    destination.record_received(&paths, from);
                    let mut info = Info::new();
                    info.paths(paths)?;
                    terminal = Some(info);
                }
                done
            }
            Packet::Text(payload_id, bytes) if Some(payload_id) == offer.text => {
                if u64::try_from(bytes.len())? != offer.total {
                    return Err("text size mismatch".into());
                }
                let text = String::from_utf8(bytes)?;
                let mut info = Info::new();
                info.string("text", &text)?;
                terminal = Some(info);
                offer.total
            }
            _ => return Err("unexpected transfer payload".into()),
        };
        if terminal.is_some() {
            wire.drop_pending_proposals();
        }
        if terminal.is_some() || last_progress.elapsed() >= Duration::from_millis(250) {
            events
                .send(Event::Changed(id.into(), "transferring", progress(done)?))
                .await?;
            last_progress = Instant::now();
        }
        if let Some(info) = terminal {
            if wire.switching() {
                match wire.settle().await {
                    Err(error)
                        if error.downcast_ref::<qs::Error>()
                            == Some(&qs::Error("peer-canceled")) =>
                    {
                        return Ok(outcome("canceled"));
                    }
                    result => result?,
                }
            }
            // Otherwise close drops any pending preparation and uses the original link.
            wire.close().await;
            return Ok(Outcome {
                state: "done",
                reason: "done",
                info,
            });
        }
    }
}
#[cfg(test)]
pub(super) async fn run_stream<S: AsyncRead + AsyncWrite + Unpin>(
    socket: S,
    id: String,
    path: impl Into<super::download::Destination>,
    actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    stop: watch::Receiver<bool>,
    peer: Peer,
) {
    run_link(
        (
            socket,
            Link {
                id: *b"Test",
                disconnected: None,
                pending: None,
                coc_limit: None,
            },
            None,
        ),
        id,
        path,
        actions,
        events,
        stop,
        peer,
    )
    .await;
}

async fn receive_controlled<S: AsyncRead + AsyncWrite + Unpin>(
    wire: &mut Wire<S>,
    (path, download, peer): (&super::download::Destination, &Worker, &Peer),
    publication: &mut SessionEvents<'_>,
    actions: &mut mpsc::Receiver<Action>,
    stop: &mut watch::Receiver<bool>,
) -> Result<Outcome> {
    let deadline = wire.deadline();
    let (answers, mut responses) = mpsc::channel(4);
    // Cancellation surrounds every receive await, including a paused writer,
    // disk I/O and publication. Only consent answers enter the receive future.
    let canceled = async {
        while let Some(action) = actions.recv().await {
            match action {
                Action::Cancel => return,
                Action::Answer(answer) => {
                    if answers.send(Action::Answer(answer)).await.is_err() {
                        return;
                    }
                }
            }
        }
    };
    // The receive future carries large protocol frames across awaits.
    let receiving = Box::pin(receive(
        wire,
        path,
        download,
        &mut responses,
        peer,
        publication,
        consent_timeout(),
    ));
    tokio::select! {
        biased;
        _ = stop.changed() => Ok(outcome("canceled")),
        _ = canceled => Ok(outcome("canceled")),
        _ = deadline_elapsed(deadline) => Err(wire.upgrade_timeout().into()),
        result = receiving => result,
    }
}

pub(super) async fn run_link<S: AsyncRead + AsyncWrite + Unpin>(
    (socket, link, cause): (S, Link, Option<Cause>),
    id: String,
    path: impl Into<super::download::Destination>,
    mut actions: mpsc::Receiver<Action>,
    events: mpsc::Sender<Event>,
    mut stop: watch::Receiver<bool>,
    peer: Peer,
) {
    let mut wire = Wire::traced(socket, "receive");
    wire.endpoint_id = link.id;
    wire.link = link.disconnected;
    wire.coc_limit = link.coc_limit;
    wire.set_close_cause(cause);
    wire.set_base_peer(peer.address);
    wire.observe(&id, &events);
    let download = Worker::new();
    let mut publication = SessionEvents {
        id: &id,
        events: &events,
        offered: false,
        pending: link.pending,
    };
    let result = receive_controlled(
        &mut wire,
        (&path.into(), &download, &peer),
        &mut publication,
        &mut actions,
        &mut stop,
    )
    .await;
    match &result {
        Ok(outcome) if outcome.state == "canceled" => wire.note_close(Reason::Cancelled),
        Ok(_) => (),
        Err(error) => wire.note_close(Reason::session(error.as_ref())),
    }
    let request_write_interrupted = matches!(
        wire.direct_request.take(),
        Some(DirectRequest::Writing { .. })
    );
    wire.lan_offers = None;
    if result
        .as_ref()
        .is_ok_and(|outcome| outcome.state == "canceled")
        && wire.upgrade.is_none()
        && !request_write_interrupted
    {
        let _ =
            tokio::time::timeout(Duration::from_millis(100), wire.send(&wire::disconnect())).await;
    }
    let notification = wire.take_notification();
    wire.note_close(Reason::SessionEnded);
    drop(wire);
    // Also waits for a queued/in-flight write if receive was canceled during blocking I/O.
    let cleanup = download.cleanup().await;
    drop(publication.pending.take());
    let result = result.and_then(|outcome| {
        if outcome.state == "canceled" {
            Ok(outcome)
        } else {
            cleanup.map(|()| outcome)
        }
    });
    if let Some(notification) = notification {
        notification.await;
    }
    let outcome = match result {
        Ok(outcome) => outcome,
        Err(error) if error.downcast_ref::<qs::Error>() == Some(&qs::Error("read-idle")) => {
            Outcome {
                reason: "read-idle",
                ..outcome("timed-out")
            }
        }
        Err(error)
            if error.downcast_ref::<qs::Error>() == Some(&qs::Error("base disconnected")) =>
        {
            outcome("canceled")
        }
        Err(error) if no_space(error.as_ref()) => outcome("no-space"),
        Err(_) => Outcome {
            state: "failed",
            reason: "transfer-failed",
            info: {
                let mut info = Info::new();
                let _ = info.string("error", "transfer-failed");
                info
            },
        },
    };
    super::trace_outcome("receive", outcome.reason);
    if publication.offered {
        let _ = events
            .send(Event::Changed(id.clone(), outcome.state, outcome.info))
            .await;
    }
    let _ = events.send(Event::Finished(id)).await;
}

#[cfg(test)]
mod tests {
    use super::super::admission::{IncomingLimit, PeerKey};
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn base_flush_timeout_records_close_reason() {
        let cause = Cause::default();
        let result = Wire::<tokio::io::DuplexStream>::flush_with_timeout(
            std::future::pending(),
            Some(&cause),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(cause.reason(), Reason::FlushTimeout);
    }

    #[tokio::test(start_paused = true)]
    async fn handshake_timeout_records_close_reason_before_the_outcome_is_handled() {
        let (socket, _peer) = tokio::io::duplex(1024);
        let mut wire = Wire::new(socket);
        let cause = Cause::default();
        wire.set_close_cause(Some(cause.clone()));
        let result = wire
            .with_handshake(async |_| std::future::pending::<Result<()>>().await)
            .await;
        assert!(result.is_err());
        assert_eq!(cause.reason(), Reason::SetupTimeout);
    }

    fn replacement(
        local: &mut Wire<tokio::io::DuplexStream>,
        stage: Stage,
    ) -> Wire<tokio::io::DuplexStream> {
        start_upgrade(local, lan_path(false));
        let (a, b) = tokio::io::duplex(1024);
        let (reader, writer) = tokio::io::split(Box::new(a) as super::super::upgrade::NextSocket);
        let upgrade = local.upgrade.as_mut().unwrap();
        upgrade.preparation = None;
        upgrade.next = Some(Prepared {
            reader: Reader::new(reader),
            writer,
            plaintext: false,
        });
        upgrade.stage = stage;
        upgrade.deadline = Instant::now().checked_add(Duration::from_secs(10));
        local.deadlines.send_replace(upgrade.deadline);
        Wire::new(b)
    }
    #[tokio::test]
    async fn direct_lease_change_before_handoff_sends_failure_on_bluetooth() {
        for stage in [Stage::Preparing, Stage::Barrier] {
            let (mut local, mut peer) = upgrade_pair();
            let barrier = stage == Stage::Barrier;
            let _replacement = replacement(&mut local, stage);
            let failure = bwu::negotiation(EventType::UpgradeFailure, Some(lan_path(false)));
            local.upgrade.as_mut().unwrap().failure = Some(failure.clone());
            let (changed, lease) = watch::channel(false);
            local.direct_lease = Some(lease);
            let deferred = wire::keepalive(true);
            if barrier {
                local.handshake_remaining = Some(Duration::from_secs(5));
                local.queue(&deferred).unwrap();
                assert!(local.deferred_size > 0);
            }
            changed.send_replace(true);

            assert!(local.drive(None, true).await.unwrap().is_none());
            let reply = tokio::time::timeout(Duration::from_secs(1), encrypted_frame(&mut peer))
                .await
                .unwrap();
            assert_eq!(reply, failure.v1.unwrap());
            if barrier {
                assert_eq!(encrypted_frame(&mut peer).await, deferred.v1.unwrap());
                assert!(local.handshake_deadline.borrow().is_some());
            }
            assert!(local.upgrade.is_none() && local.direct_lease.is_none());
            assert!(local.deadlines.borrow().is_none() && local.handshake_remaining.is_none());
            assert!(local.deferred.is_empty() && local.deferred_size == 0);
            assert!(!local.upgraded);
        }
    }

    #[tokio::test]
    async fn direct_lease_change_after_commit_fails_session_without_resuming_bluetooth() {
        for installed in [false, true] {
            let (mut local, _peer) = upgrade_pair();
            let _replacement = replacement(&mut local, Stage::Closing);
            let (changed, lease) = watch::channel(false);
            local.direct_lease = Some(lease);
            if installed {
                local.install_transport().unwrap();
            }
            changed.send_replace(true);

            assert_eq!(
                local.packet(None).await.err().unwrap().to_string(),
                "wifi-direct: lease changed"
            );
            assert_eq!(local.upgraded, installed);
            assert_eq!(local.switching(), !installed);
        }
    }

    #[tokio::test]
    async fn duplicate_after_last_write_is_deferred_and_notification_backpressure_is_harmless() {
        use n::bandwidth_upgrade_negotiation_frame::EventType;
        tokio::time::timeout(Duration::from_secs(5), async {
            for closed_notifications in [false, true] {
                let (mut local, mut peer) = upgrade_pair();
                let mut next = replacement(&mut local, Stage::Barrier);
                let (events, mut notifications) = mpsc::channel(1);
                events
                    .try_send(Event::Finished("unrelated".into()))
                    .unwrap();
                local.observe("transfer", &events);
                if closed_notifications {
                    notifications.close();
                }
                local.advance_upgrade().unwrap();
                local.flush_before(None).await.unwrap();
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(EventType::LastWriteToPriorChannel.into())
                );
                inject(&mut local, &mut peer, bwu::last_write());
                let path = lan_path(false);
                inject(
                    &mut local,
                    &mut peer,
                    bwu::negotiation(EventType::UpgradePathAvailable, Some(path.clone())),
                );
                assert_eq!(local.deferred.len(), 1);
                local.flush_before(None).await.unwrap();
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(EventType::SafeToClosePriorChannel.into())
                );
                inject(&mut local, &mut peer, bwu::safe_to_close());
                let task = tokio::spawn(async move {
                    local.settle().await.unwrap();
                    local.send(&file_chunk(0, b"abc", true)).await.unwrap();
                    assert!(matches!(
                        local.packet(None).await.unwrap(),
                        Packet::File(_, _)
                    ));
                    local
                });
                assert!(wire::parse_offline(&peer.raw().await.unwrap())
                    .unwrap()
                    .disconnection
                    .is_some());
                peer.send_raw(&bwu::disconnect().encode_to_vec())
                    .await
                    .unwrap();
                next.channel = peer.channel.take();
                drop(peer);
                let refused = encrypted_frame(&mut next)
                    .await
                    .bandwidth_upgrade_negotiation
                    .unwrap();
                assert_eq!(refused.event_type, Some(EventType::UpgradeFailure.into()));
                assert_eq!(refused.upgrade_path_info, Some(path));
                assert!(matches!(
                    next.packet(None).await.unwrap(),
                    Packet::File(_, _)
                ));
                next.send(&file_chunk(0, b"xyz", true)).await.unwrap();
                let mut local = task.await.unwrap();
                // Both encrypted directions continued despite a saturated/closed event queue.
                assert!(local.upgraded);
                let notification = local.take_notification();
                drop(local);
                notifications.recv().await.unwrap();
                if let Some(notification) = notification {
                    notification.await;
                }
                if !closed_notifications {
                    assert!(matches!(
                        notifications.recv().await,
                        Some(Event::Medium(_, "wifi-lan"))
                    ));
                }
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn optional_teardown_write_read_errors_and_stalls_preserve_lan() {
        for mode in ["closed", "write-stalled", "read-stalled"] {
            let (mut local, mut peer) = upgrade_pair();
            let mut next = replacement(&mut local, Stage::Draining);
            next.channel = peer.channel.take();
            local.upgrade.as_mut().unwrap().safe = true;
            if mode == "write-stalled" {
                local.writer.write_all(&[0; 1024]).await.unwrap();
            }
            let mut peer = Some(peer);
            if mode == "closed" {
                peer.take();
            }
            let deadline = local.deadline();
            let began = Instant::now();
            let task = tokio::spawn(async move {
                tokio::select! {
                    biased;
                    _ = deadline_elapsed(deadline) => panic!("optional teardown failed the transfer"),
                    result = local.settle() => result.unwrap(),
                }
                assert!(local.upgraded);
                local.send(&file_chunk(0, b"abc", true)).await.unwrap();
                local
            });
            let local = task.await.unwrap();
            assert!(began.elapsed() <= Duration::from_secs(10));
            assert!(matches!(
                next.packet(None).await.unwrap(),
                Packet::File(_, _)
            ));
            drop(local);
        }
    }
    #[tokio::test]
    async fn outbound_completion_reads_terminal_packet_when_an_upgrade_fails() {
        for (cancel, sharing_first) in [(false, false), (true, false), (false, true), (true, true)]
        {
            let (mut local, mut peer) = upgrade_pair();
            let failure = bwu::negotiation(EventType::UpgradeFailure, Some(lan_path(true)));
            local.upgrade = Some(Upgrade::preparing(
                "wifi-lan",
                Box::pin(async { Err("LAN upgrade connect failed".into()) }),
                failure,
            ));
            local.prepare_close_wait().await.unwrap();
            if sharing_first {
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
            }
            if cancel {
                peer.sharing(&wire::cancel()).await.unwrap();
            } else {
                peer.send(&wire::disconnect()).await.unwrap();
            }
            // The terminal frame is readable, and a refusal write would return BrokenPipe.
            drop(peer);
            let result = super::super::outbound::wait_for_peer(&mut local).await;
            if cancel {
                assert_eq!(
                    result.unwrap_err().downcast_ref::<qs::Error>(),
                    Some(&qs::Error("peer-canceled"))
                );
            } else {
                assert_eq!(result.unwrap(), "peer-disconnect");
            }
        }
    }

    #[tokio::test]
    async fn outbound_completion_uses_the_replacement_receiver_after_handoff() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for cancel in [false, true] {
                let (mut local, mut peer) = upgrade_pair();
                let mut next = replacement(&mut local, Stage::Draining);
                local.upgrade.as_mut().unwrap().safe = true;
                let wait =
                    tokio::spawn(
                        async move { super::super::outbound::wait_for_peer(&mut local).await },
                    );
                assert!(wire::parse_offline(&peer.raw().await.unwrap())
                    .unwrap()
                    .disconnection
                    .is_some());
                peer.send_raw(&bwu::disconnect().encode_to_vec())
                    .await
                    .unwrap();
                next.channel = peer.channel.take();
                drop(peer);
                if cancel {
                    next.sharing(&wire::cancel()).await.unwrap();
                    let error = wait.await.unwrap().unwrap_err();
                    assert_eq!(
                        error.downcast_ref::<qs::Error>(),
                        Some(&qs::Error("peer-canceled"))
                    );
                } else {
                    next.send(&wire::disconnect()).await.unwrap();
                    assert_eq!(wait.await.unwrap().unwrap(), "peer-disconnect");
                }
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn barrier_flush_and_outer_watchdog_share_one_absolute_deadline() {
        for watchdog in [false, true] {
            let (mut local, mut peer) = upgrade_pair();
            let mut next = replacement(&mut local, Stage::Preparing);
            let prepared = local.upgrade.as_mut().unwrap().next.take().unwrap();
            local.upgrade.as_mut().unwrap().preparation = Some(Box::pin(async { Ok(prepared) }));
            local.upgrade.as_mut().unwrap().deadline = None;
            local.deadlines.send_replace(None);
            local.outgoing = vec![0; 8192];
            peer.send(&file_chunk(0, b"abc", true)).await.unwrap();
            let deadline = local.deadline();
            let began = Instant::now();
            let task = tokio::spawn(async move {
                let result = if watchdog {
                    tokio::select! {
                        biased;
                        _ = deadline_elapsed(deadline) => Err(local.upgrade_timeout().into()),
                        result = local.drive(None, false) => result,
                    }
                } else {
                    local.drive(None, false).await
                };
                assert_eq!(
                    result.err().unwrap().downcast_ref::<qs::Error>(),
                    Some(&qs::Error("upgrade-barrier-timeout"))
                );
            });
            let drainer = tokio::spawn(async move {
                loop {
                    if peer.reader.socket.read(&mut [0; 32]).await.unwrap() == 0 {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            });
            task.await.unwrap();
            assert_eq!(began.elapsed(), Duration::from_secs(5));
            assert!(next.raw().await.is_err());
            drainer.abort();
        }
    }
    #[tokio::test]
    async fn paused_packets_validate_file_headers_and_charge_slots_with_count_and_byte_limits() {
        let (mut local, mut peer) = upgrade_pair();
        for missing in [
            "id",
            "size",
            "offset",
            "negative-size",
            "negative-offset",
            "overflow",
            "flags",
            "short-last",
        ] {
            let mut frame = file_chunk(0, b"abc", true);
            let transfer = frame
                .v1
                .as_mut()
                .unwrap()
                .payload_transfer
                .as_mut()
                .unwrap();
            let header = transfer.payload_header.as_mut().unwrap();
            let chunk = transfer.payload_chunk.as_mut().unwrap();
            match missing {
                "id" => header.id = None,
                "size" => header.total_size = None,
                "offset" => chunk.offset = None,
                "negative-size" => header.total_size = Some(-1),
                "negative-offset" => chunk.offset = Some(-1),
                "overflow" => chunk.offset = Some(i64::MAX),
                "flags" => chunk.flags = Some(2),
                "short-last" => header.total_size = Some(4),
                _ => unreachable!(),
            }
            let encrypted = peer
                .channel
                .as_mut()
                .unwrap()
                .encrypt(&frame.encode_to_vec())
                .unwrap();
            assert!(local.decode_packet(&encrypted, None).is_err(), "{missing}");
            assert!(local.packets.is_empty());
        }
        for _ in 0..MAX_PAUSED_PACKETS {
            local
                .buffer_packet(Packet::File(
                    PayloadHeader {
                        id: Some(1),
                        total_size: Some(0),
                        r#type: Some(PayloadType::File.into()),
                        ..Default::default()
                    },
                    PayloadChunk::default(),
                ))
                .unwrap();
        }
        assert!(local.packets_size >= MAX_PAUSED_PACKETS * std::mem::size_of::<Packet>());
        assert!(local.buffer_packet(Packet::Canceled).is_err());
        let before = local.packets_size;
        local.packet(None).await.unwrap();
        assert!(local.packets_size < before);
        assert!(local
            .buffer_packet(Packet::Text(1, vec![0; qs::framing::MAX_FRAME]))
            .is_err());
    }
    #[tokio::test]
    async fn outbound_close_aborts_preparation_before_disconnecting_and_drops_drain() {
        for stage in [Stage::Preparing, Stage::Barrier, Stage::Draining] {
            let (mut local, mut peer) = upgrade_pair();
            let preparing = stage == Stage::Preparing;
            let mut next = replacement(&mut local, stage);
            if preparing {
                let upgrade = local.upgrade.as_mut().unwrap();
                let Prepared { reader, writer, .. } = upgrade.next.take().unwrap();
                upgrade.preparation = Some(Box::pin(super::super::upgrade::introduce(
                    reader.socket.unsplit(writer),
                    true,
                    *b"ours",
                    false,
                )));
                // Poll the real introduction future through its write, then leave
                // it owning both socket halves while the ACK is withheld.
                tokio::select! {
                    biased;
                    _ = upgrade.preparation.as_mut().unwrap() => panic!("missing ACK"),
                    _ = std::future::ready(()) => {},
                }
                let intro = wire::parse_offline(&next.raw().await.unwrap()).unwrap();
                assert_eq!(
                    intro.bandwidth_upgrade_negotiation.unwrap().event_type,
                    Some(
                        n::bandwidth_upgrade_negotiation_frame::EventType::ClientIntroduction
                            .into()
                    )
                );
            }
            let task = tokio::spawn(super::super::outbound::close(local));
            tokio::time::timeout(Duration::from_millis(500), async {
                assert!(next.raw().await.is_err());
                if preparing {
                    let bytes = peer.raw().await.unwrap();
                    let bytes = peer.channel.as_mut().unwrap().decrypt(&bytes).unwrap();
                    let frame = wire::parse_offline(&bytes).unwrap();
                    assert_eq!(
                        frame.r#type,
                        Some(n::v1_frame::FrameType::Disconnection.into())
                    );
                    assert!(frame.disconnection.is_some());
                }
                assert!(peer.raw().await.is_err());
                task.await.unwrap();
            })
            .await
            .expect("outbound cleanup must drop preparation without waiting for its ACK");
        }
    }
    #[tokio::test]
    async fn receive_cancel_drops_preparing_and_draining_transports_without_settling() {
        tokio::time::timeout(Duration::from_secs(2), async {
            for stage in [Stage::Preparing, Stage::Barrier, Stage::Draining] {
                let (mut local, mut peer) = upgrade_pair();
                let preparing = stage == Stage::Preparing;
                let mut next = replacement(&mut local, stage);
                if preparing {
                    let upgrade = local.upgrade.as_mut().unwrap();
                    let prepared = upgrade.next.take().unwrap();
                    upgrade.preparation = Some(Box::pin(async move {
                        std::future::pending::<()>().await;
                        Ok(prepared)
                    }));
                }
                let (events, _notifications) = mpsc::channel(8);
                let (commands, mut actions) = mpsc::channel(4);
                let (_stop, mut stop) = watch::channel(false);
                let fixture = Fixture::new();
                let task = tokio::spawn(async move {
                    let download = Worker::new();
                    let mut publication = SessionEvents {
                        id: "id",
                        events: &events,
                        offered: true,
                        pending: None,
                    };
                    let result = receive_controlled(
                        &mut local,
                        (&fixture.0.clone().into(), &download, &unknown_peer()),
                        &mut publication,
                        &mut actions,
                        &mut stop,
                    )
                    .await
                    .unwrap();
                    assert_eq!(result.state, "canceled");
                    drop(local);
                    download.cleanup().await.unwrap();
                });
                tokio::task::yield_now().await;
                let began = Instant::now();
                commands.send(Action::Cancel).await.unwrap();
                task.await.unwrap();
                assert!(began.elapsed() < Duration::from_millis(100));
                assert!(peer.raw().await.is_err());
                assert!(next.raw().await.is_err());
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn peer_cancel_after_last_during_handoff_is_canceled() {
        tokio::time::timeout(Duration::from_secs(2), async {
            let fixture = Fixture::new();
            let (local, remote) = tokio::io::duplex(1024);
            let mut local = Wire::new(local);
            let (replacement, new_peer) = tokio::io::duplex(1024);
            let (begin_upgrade, begin) = oneshot::channel();
            start_upgrade(&mut local, lan_path(false));
            local.upgrade.as_mut().unwrap().preparation = Some(Box::pin(async move {
                begin.await?;
                super::super::upgrade::introduce(Box::new(replacement), false, *b"Ours", false).await
            }));
            let (commands, mut actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(8);
            let (_stop, mut stopped) = watch::channel(false);
            let receive_file = async {
                let download = Worker::new();
                let mut publication = SessionEvents {
                    id: "id",
                    events: &events,
                    offered: false,
                    pending: None,
                };
                let result = receive_controlled(
                    &mut local,
                    (&fixture.0.clone().into(), &download, &unknown_peer()),
                    &mut publication,
                    &mut actions,
                    &mut stopped,
                )
                .await
                .expect("a peer Cancel during the handoff must yield a transfer outcome");
                assert_eq!(result.state, "canceled");
                drop(local);
                download.cleanup().await.unwrap();
            };
            let send_file = async {
                let (mut peer, _) = sender(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                )
                .await;
                let Some(Event::Offer(_, _, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                commands.send(Action::Answer(true)).await.unwrap();
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)
                ));
                begin_upgrade.send(()).unwrap();
                let mut next = Wire::new(new_peer);
                next.raw().await.unwrap(); // Plaintext ClientIntroduction.
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(n::bandwidth_upgrade_negotiation_frame::EventType::LastWriteToPriorChannel.into())
                );
                peer.send(&file_chunk(0, b"abc", true)).await.unwrap();
                loop {
                    if let Event::Changed(_, "transferring", info) = received.recv().await.unwrap() {
                        if u64::try_from(&info["done"]).unwrap() == 3 {
                            break;
                        }
                    }
                }
                peer.sharing(&wire::cancel()).await.unwrap();
                // Neither peer participates in further handoff or teardown.
                for closed in [peer.raw().await, next.raw().await] {
                    assert_eq!(
                        closed.unwrap_err().downcast_ref::<io::Error>().unwrap().kind(),
                        io::ErrorKind::UnexpectedEof
                    );
                }
            };
            tokio::join!(receive_file, send_file);
        })
        .await
        .expect("both transports must close promptly after the peer Cancel");
    }

    #[tokio::test(start_paused = true)]
    async fn peer_cancel_does_not_wait_for_a_blocked_handoff_marker() {
        let (mut local, mut peer) = upgrade_pair();
        let _replacement = replacement(&mut local, Stage::Draining);
        // Fill the prior transport while a handoff marker still needs to be written.
        local.writer.write_all(&[0; 1024]).await.unwrap();
        local.queue_frame(&bwu::safe_to_close()).unwrap();
        peer.sharing(&wire::cancel()).await.unwrap();
        let error = tokio::time::timeout(Duration::from_millis(100), local.settle())
            .await
            .expect("peer Cancel must interrupt the blocked marker")
            .unwrap_err();
        assert_eq!(
            error.downcast_ref::<qs::Error>(),
            Some(&qs::Error("peer-canceled"))
        );
    }

    fn upgrade_pair() -> (Wire<tokio::io::DuplexStream>, Wire<tokio::io::DuplexStream>) {
        let (client, init) = qs::crypto::ClientHandshake::start().unwrap();
        let (server, reply) = ServerHandshake::start(&init).unwrap();
        let (keys, finish) = client.finish(&reply).unwrap();
        let (a, b) = tokio::io::duplex(1024);
        let mut a = Wire::new(a);
        let mut b = Wire::new(b);
        assert!(matches!(a.upgrade_consent, UpgradeConsent::Pending(None)));
        a.allow_upgrades().unwrap();
        b.allow_upgrades().unwrap();
        a.channel = Some(keys.channel(false));
        b.channel = Some(server.finish(&finish).unwrap().channel(true));
        a.endpoint_id = *b"Ours";
        (a, b)
    }
    fn lan_path(ack: bool) -> n::bandwidth_upgrade_negotiation_frame::UpgradePathInfo {
        use n::bandwidth_upgrade_negotiation_frame::{
            upgrade_path_info::{Medium, WifiLanSocket},
            UpgradePathInfo,
        };
        UpgradePathInfo {
            medium: Some(Medium::WifiLan.into()),
            wifi_lan_socket: Some(WifiLanSocket {
                ip_address: Some(vec![10, 99, 0, 1]),
                wifi_port: Some(1234),
                ..Default::default()
            }),
            supports_client_introduction_ack: Some(ack),
            ..Default::default()
        }
    }
    fn start_upgrade<S>(
        local: &mut Wire<S>,
        path: n::bandwidth_upgrade_negotiation_frame::UpgradePathInfo,
    ) {
        use n::bandwidth_upgrade_negotiation_frame::EventType;
        local.upgrade = Some(Upgrade::new(
            bwu::LanOffer::parse(&path).unwrap(),
            bwu::negotiation(EventType::UpgradeFailure, Some(path)),
            local.endpoint_id,
            local.base_peer,
        ));
    }
    fn inject(
        local: &mut Wire<tokio::io::DuplexStream>,
        peer: &mut Wire<tokio::io::DuplexStream>,
        frame: n::OfflineFrame,
    ) {
        let encrypted = peer
            .channel
            .as_mut()
            .unwrap()
            .encrypt(&frame.encode_to_vec())
            .unwrap();
        assert!(local.decode_packet(&encrypted, None).unwrap().is_none());
    }
    async fn encrypted_frame<S: AsyncRead + AsyncWrite + Unpin>(peer: &mut Wire<S>) -> n::V1Frame {
        let bytes = peer.raw().await.unwrap();
        let bytes = peer.channel.as_mut().unwrap().decrypt(&bytes).unwrap();
        wire::parse_offline(&bytes).unwrap()
    }

    #[tokio::test(start_paused = true)]
    async fn direct_handoff_uses_the_offered_mode_and_rejects_the_other() {
        for flag in [None, Some(false), Some(true)] {
            let (mut local, mut peer) = upgrade_pair();
            let mut path = direct_path();
            path.supports_disabling_encryption = flag;
            let offer = wifi_direct::Offer::parse(&path).unwrap();
            let plaintext = flag == Some(true);
            let (a, b) = tokio::io::duplex(1024);
            let mut next = Wire::new(b);
            let payload = file_chunk(0, b"new", true);
            let (prepared, ()) = tokio::join!(
                super::super::upgrade::introduce(
                    Box::new(a),
                    true,
                    local.endpoint_id,
                    offer.plaintext
                ),
                async {
                    let intro = next
                        .read_offline()
                        .await
                        .unwrap()
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .client_introduction
                        .unwrap();
                    assert_eq!(intro.supports_disabling_encryption, Some(plaintext));
                    let ack = bwu::negotiation(EventType::ClientIntroductionAck, None);
                    let mut reply = qs::framing::encode(&ack.encode_to_vec()).unwrap();
                    if plaintext {
                        reply.extend(qs::framing::encode(&payload.encode_to_vec()).unwrap());
                    }
                    next.writer.write_all(&reply).await.unwrap();
                },
            );
            let prepared = prepared.unwrap();
            assert_eq!(!prepared.reader.pending.is_empty(), plaintext);
            local.upgrade = Some(Upgrade::preparing(
                "wifi-direct",
                Box::pin(std::future::pending()),
                bwu::negotiation(EventType::UpgradeFailure, Some(path)),
            ));
            let upgrade = local.upgrade.as_mut().unwrap();
            upgrade.next = Some(prepared);
            upgrade.stage = Stage::Barrier;
            local.queue(&wire::keepalive(true)).unwrap();
            tokio::join!(async { local.settle().await.unwrap() }, async {
                assert_eq!(
                    encrypted_frame(&mut peer).await,
                    bwu::last_write().v1.unwrap()
                );
                peer.send(&bwu::last_write()).await.unwrap();
                assert_eq!(
                    encrypted_frame(&mut peer).await,
                    bwu::safe_to_close().v1.unwrap()
                );
                peer.send(&bwu::safe_to_close()).await.unwrap();
                assert_eq!(
                    peer.read_offline().await.unwrap(),
                    bwu::disconnect().v1.unwrap()
                );
                let teardown = if plaintext {
                    bwu::disconnect().encode_to_vec()
                } else {
                    // Even a valid encrypted teardown read must leave the sequence intact.
                    peer.channel
                        .as_mut()
                        .unwrap()
                        .encrypt(&payload.encode_to_vec())
                        .unwrap()
                };
                peer.send_raw(&teardown).await.unwrap();
                if !plaintext {
                    next.send_raw(&teardown).await.unwrap();
                }
            },);
            assert_eq!(local.channel.is_none(), plaintext);
            if !plaintext {
                next.channel = peer.channel.take();
            }
            assert!(
                matches!(local.packet(None).await.unwrap(), Packet::File(_, chunk) if chunk.body() == b"new")
            );
            let deferred = if plaintext {
                next.read_offline().await.unwrap()
            } else {
                encrypted_frame(&mut next).await
            };
            assert_eq!(deferred, wire::keepalive(true).v1.unwrap());

            let clear = wire::keepalive(false).encode_to_vec();
            let wrong_mode = if plaintext {
                peer.channel.as_mut().unwrap().encrypt(&clear).unwrap()
            } else {
                clear
            };
            next.send_raw(&wrong_mode).await.unwrap();
            assert!(local.packet(None).await.is_err());
            assert_eq!(
                local.close_cause.unwrap().reason(),
                Reason::BadFrame("session-packet")
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn direct_ack_and_early_last_write_can_drain_a_bluetooth_upload() {
        let (mut local, mut peer) = upgrade_pair();
        local.set_base_rfcomm(true);
        assert_eq!(local.file_chunk_size(), RFCOMM_FILE_CHUNK);
        let (a, b) = tokio::io::duplex(1024);
        let mut next = Wire::new(b);
        local.upgrade = Some(Upgrade::preparing(
            "wifi-direct",
            Box::pin(super::super::upgrade::introduce(
                Box::new(a),
                true,
                local.endpoint_id,
                true,
            )),
            bwu::negotiation(EventType::UpgradeFailure, Some(direct_path())),
        ));
        let body = vec![42; local.file_chunk_size()];
        let payload = file_chunk(0, &body, false);
        let tail = file_chunk(body.len() as i64, b"tail", true);
        let sender = tokio::spawn({
            let tail = tail.clone();
            async move {
                assert!(local.send_payload(&payload).await.unwrap());
                assert!(local.upgraded);
                assert_eq!(local.file_chunk_size(), crate::send_files::CHUNK);
                assert!(local.send_payload(&tail).await.unwrap());
            }
        });

        next.read_offline().await.unwrap();
        next.send(&bwu::negotiation(EventType::ClientIntroductionAck, None))
            .await
            .unwrap();
        peer.send(&bwu::last_write()).await.unwrap();
        // A congested RFCOMM link must finish the old frame before either marker.
        let len = peer.reader.socket.read_u32().await.unwrap() as usize;
        let mut bytes = vec![0; len];
        for block in bytes.chunks_mut(1024) {
            tokio::time::sleep(Duration::from_millis(100)).await;
            peer.reader.socket.read_exact(block).await.unwrap();
        }
        let clear = peer.channel.as_mut().unwrap().decrypt(&bytes).unwrap();
        let old = wire::parse_offline(&clear)
            .unwrap()
            .payload_transfer
            .unwrap();
        assert_eq!(old.payload_chunk.unwrap().body(), body);
        assert_eq!(
            encrypted_frame(&mut peer).await,
            bwu::last_write().v1.unwrap()
        );
        assert_eq!(
            encrypted_frame(&mut peer).await,
            bwu::safe_to_close().v1.unwrap()
        );
        peer.send(&bwu::safe_to_close()).await.unwrap();
        assert_eq!(
            peer.read_offline().await.unwrap(),
            bwu::disconnect().v1.unwrap()
        );
        peer.send_raw(&bwu::disconnect().encode_to_vec())
            .await
            .unwrap();
        assert_eq!(next.read_offline().await.unwrap(), tail.v1.unwrap());
        sender.await.unwrap();
    }

    #[tokio::test]
    async fn upgrade_simulated_switch_drains_payload_and_preserves_crypto_in_both_directions() {
        use n::bandwidth_upgrade_negotiation_frame::EventType;
        tokio::time::timeout(Duration::from_secs(5), async {
            for uploading in [false, true] {
                for ack in [false, true] {
                    for early in [false, true] {
                        let (mut local, mut peer) = upgrade_pair();
                        let (events, mut notifications) = mpsc::channel(8);
                        local.observe("transfer", &events);
                        let (stopped, link) = watch::channel(false);
                        local.link = Some(link);
                        start_upgrade(&mut local, lan_path(ack));
                        if early {
                            inject(&mut local, &mut peer, bwu::last_write());
                        }
                        let (a, b) = tokio::io::duplex(1024);
                        local.upgrade.as_mut().unwrap().preparation = Some(Box::pin(
                            super::super::upgrade::introduce(Box::new(a), ack, *b"Ours", false),
                        ));
                        // A previously encrypted write must finish before LAST_WRITE.
                        local.queue_frame(&wire::keepalive(true)).unwrap();
                        let task = tokio::spawn(async move {
                            let mut chunks = Vec::new();
                            while local.upgrade.is_some() {
                                if let Some(Packet::File(_, chunk)) =
                                    local.drive(None, false).await.unwrap()
                                {
                                    chunks.extend_from_slice(chunk.body());
                                }
                            }
                            if uploading {
                                assert!(local
                                    .send_payload(&file_chunk(0, b"new upload", true))
                                    .await
                                    .unwrap());
                            } else {
                                let Packet::File(_, chunk) = local.packet(None).await.unwrap()
                                else {
                                    panic!("file");
                                };
                                chunks.extend_from_slice(chunk.body());
                            }
                            assert!(local.upgraded);
                            assert!(local.link.is_none());
                            chunks
                        });
                        let mut next = Wire::new(b);
                        let introduction = wire::parse_offline(&next.raw().await.unwrap())
                            .unwrap()
                            .bandwidth_upgrade_negotiation
                            .unwrap()
                            .client_introduction
                            .unwrap();
                        assert_eq!(introduction.endpoint_id.as_deref(), Some("Ours"));
                        assert_eq!(introduction.last_endpoint_id, introduction.endpoint_id);
                        assert_eq!(introduction.supports_disabling_encryption, Some(false));
                        if ack {
                            next.send(&bwu::negotiation(EventType::ClientIntroductionAck, None))
                                .await
                                .unwrap();
                        }
                        assert_eq!(
                            encrypted_frame(&mut peer).await.r#type,
                            Some(n::v1_frame::FrameType::KeepAlive.into())
                        );
                        let last = encrypted_frame(&mut peer)
                            .await
                            .bandwidth_upgrade_negotiation
                            .unwrap();
                        assert_eq!(
                            last.event_type,
                            Some(EventType::LastWriteToPriorChannel.into())
                        );
                        assert!(matches!(
                            notifications.recv().await,
                            Some(Event::Medium(_, "wifi-lan"))
                        ));
                        peer.send(&wire::keepalive(false)).await.unwrap();
                        if !early {
                            if !uploading {
                                peer.send(&file_chunk(0, b"old ", false)).await.unwrap();
                            }
                            peer.send(&bwu::last_write()).await.unwrap();
                        }
                        let safe = encrypted_frame(&mut peer)
                            .await
                            .bandwidth_upgrade_negotiation
                            .unwrap();
                        assert_eq!(
                            safe.event_type,
                            Some(EventType::SafeToClosePriorChannel.into())
                        );
                        // No ordinary encrypted traffic may escape onto the paused replacement.
                        assert!(tokio::time::timeout(Duration::from_millis(5), next.raw())
                            .await
                            .is_err());
                        peer.send(&bwu::safe_to_close()).await.unwrap();
                        assert_eq!(
                            wire::parse_offline(&peer.raw().await.unwrap())
                                .unwrap()
                                .disconnection,
                            bwu::disconnect().v1.unwrap().disconnection
                        );
                        peer.send_raw(&bwu::disconnect().encode_to_vec())
                            .await
                            .unwrap();
                        next.channel = peer.channel.take();
                        drop(peer);
                        // BlueZ may notify RequestDisconnection for the retired fd.
                        stopped.send_replace(true);
                        if uploading {
                            let keepalive = encrypted_frame(&mut next).await.keep_alive.unwrap();
                            assert_eq!(keepalive.ack, Some(true));
                            let Packet::File(_, chunk) = next.packet(None).await.unwrap() else {
                                panic!("upload");
                            };
                            assert_eq!(chunk.body(), b"new upload");
                        } else {
                            next.send(&file_chunk(if early { 0 } else { 4 }, b"new", true))
                                .await
                                .unwrap();
                        }
                        if !uploading {
                            assert_eq!(
                                encrypted_frame(&mut next).await.keep_alive.unwrap().ack,
                                Some(true)
                            );
                        }
                        let chunks = task.await.unwrap();
                        if !uploading {
                            assert_eq!(
                                chunks,
                                if early {
                                    b"new".to_vec()
                                } else {
                                    b"old new".to_vec()
                                }
                            );
                        }
                    }
                }
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn upgrade_missing_safe_to_close_has_absolute_ten_second_bound() {
        let (mut local, mut peer) = upgrade_pair();
        start_upgrade(&mut local, lan_path(false));
        let (a, b) = tokio::io::duplex(1024);
        local.upgrade.as_mut().unwrap().preparation = Some(Box::pin(
            super::super::upgrade::introduce(Box::new(a), false, *b"Ours", false),
        ));
        let start = Instant::now();
        let task = tokio::spawn(async move { local.settle().await });
        let mut next = Wire::new(b);
        next.raw().await.unwrap();
        encrypted_frame(&mut peer).await;
        peer.send(&bwu::last_write()).await.unwrap();
        encrypted_frame(&mut peer).await;
        let error = task.await.unwrap().unwrap_err();
        assert_eq!(
            error.downcast_ref::<qs::Error>(),
            Some(&qs::Error("upgrade-drain-timeout"))
        );
        assert_eq!(start.elapsed(), Duration::from_secs(10));
        assert!(peer.raw().await.is_err());
        assert!(next.raw().await.is_err());
    }
    #[tokio::test(start_paused = true)]
    async fn upgrade_setup_failure_and_duplicate_offer_echo_path_and_keep_base_channel() {
        use n::bandwidth_upgrade_negotiation_frame::EventType;
        for missing_ack in [false, true] {
            let (mut local, mut peer) = upgrade_pair();
            let path = lan_path(true);
            start_upgrade(&mut local, path.clone());
            let (a, b) = tokio::io::duplex(1024);
            local.upgrade.as_mut().unwrap().preparation = Some(Box::pin(
                super::super::upgrade::introduce(Box::new(a), true, *b"Ours", false),
            ));
            // A second offer gets one failure without replacing the first attempt.
            inject(
                &mut local,
                &mut peer,
                bwu::negotiation(EventType::UpgradePathAvailable, Some(path.clone())),
            );
            let task = tokio::spawn(async move {
                local.settle().await.unwrap();
                assert!(!local.upgraded);
                local
                    .send(&file_chunk(0, b"base channel", true))
                    .await
                    .unwrap();
            });
            let mut next = Wire::new(b);
            next.raw().await.unwrap();
            let second = encrypted_frame(&mut peer)
                .await
                .bandwidth_upgrade_negotiation
                .unwrap();
            assert_eq!(second.event_type, Some(EventType::UpgradeFailure.into()));
            assert_eq!(second.upgrade_path_info, Some(path.clone()));
            if !missing_ack {
                next.send_raw(&bwu::last_write().encode_to_vec())
                    .await
                    .unwrap();
            }
            let failure = encrypted_frame(&mut peer)
                .await
                .bandwidth_upgrade_negotiation
                .unwrap();
            assert_eq!(failure.event_type, Some(EventType::UpgradeFailure.into()));
            assert_eq!(failure.upgrade_path_info, Some(path));
            let Packet::File(_, chunk) = peer.packet(None).await.unwrap() else {
                panic!("base payload");
            };
            assert_eq!(chunk.body(), b"base channel");
            task.await.unwrap();
        }
    }

    #[tokio::test]
    async fn local_lan_offer_refuses_a_crossing_offer_on_the_base_channel() {
        let (mut local, mut peer) = upgrade_pair();
        let path = bwu::lan_path(&["10.99.1.1:4567".parse().unwrap()]).unwrap();
        let (sent, written) = oneshot::channel();
        let proposal = lan_offer::Proposal::new(path.clone(), sent);
        local.queue_frame(&proposal.frame()).unwrap();
        local.upgrade = Some(Upgrade::proposing(
            proposal,
            Box::pin(std::future::pending()),
        ));

        let check_local = async {
            assert!(matches!(
                local.packet(None).await.unwrap(),
                Packet::Disconnected
            ));
            assert!(local.upgrade.as_ref().is_some_and(|u| u.proposal.is_some()));
            assert!(!local.switching());
        };
        let check_peer = async {
            let offer = encrypted_frame(&mut peer)
                .await
                .bandwidth_upgrade_negotiation
                .unwrap();
            assert_eq!(
                offer.event_type,
                Some(EventType::UpgradePathAvailable.into())
            );
            assert_eq!(offer.upgrade_path_info, Some(path));
            assert!(written.await.is_ok());

            let crossing = lan_path(true);
            peer.send(&bwu::negotiation(
                EventType::UpgradePathAvailable,
                Some(crossing.clone()),
            ))
            .await
            .unwrap();
            let refused = encrypted_frame(&mut peer)
                .await
                .bandwidth_upgrade_negotiation
                .unwrap();
            assert_eq!(refused.event_type, Some(EventType::UpgradeFailure.into()));
            assert_eq!(refused.upgrade_path_info, Some(crossing));
            peer.send(&wire::disconnect()).await.unwrap();
        };
        tokio::join!(check_local, check_peer);
    }

    #[tokio::test]
    async fn hotspot_loss_uses_ack_completion_while_preparation_is_pending() {
        for written in [false, true] {
            let (mut wire, _) = upgrade_pair();
            let path = UpgradePathInfo {
                medium: Some(Medium::WifiHotspot.into()),
                ..Default::default()
            };
            let (sent, _written) = oneshot::channel();
            let proposal = lan_offer::Proposal::new(path, sent);
            if written {
                proposal.write_test_ack().await.unwrap();
            }
            wire.upgrade = Some(Upgrade::proposing(
                proposal,
                Box::pin(std::future::pending()),
            ));
            let result = wire.hotspot_disconnected();
            assert_eq!(result.is_err(), written);
            assert_eq!(wire.upgrade.is_some(), written);
        }
    }

    #[tokio::test]
    async fn first_lan_bind_failure_allows_hotspot_before_retry_and_direct() {
        let (mut wire, _) = upgrade_pair();
        wire.remaining = hotspot::MIN_BYTES;
        let request = n::ConnectionRequestFrame {
            endpoint_id: Some("Phon".into()),
            mediums: vec![n::connection_request_frame::Medium::WifiLan.into()],
            ..Default::default()
        };
        wire.hotspot_request = request.endpoint_id.clone();
        wire.direct_request = Some(DirectRequest::Eligible);
        wire.lan_offers = lan_offer::Offers::from_request(&request);
        let offers = wire.lan_offers.as_mut().unwrap();
        offers.start(wire.remaining);
        assert!(!wire.can_open_hotspot());
        assert!(!wire.can_check_direct_request());

        let offers = wire.lan_offers.as_mut().unwrap();
        offers.mock_listener_failure();
        let listeners = offers.open_next().await;
        assert!(listeners.is_err());
        wire.start_lan_offer(listeners).unwrap();
        assert!(wire.lan_offers.as_ref().unwrap().scheduled());
        assert!(matches!(wire.hotspot_lan, hotspot::Lan::FirstFailed));
        assert!(wire.can_open_hotspot());
        assert!(!wire.can_check_direct_request());

        wire.lan_offers = None;
        wire.hotspot_request = None;
        wire.hotspot_opening = Some(Box::pin(std::future::pending()));
        assert!(!wire.can_check_direct_request());
        wire.hotspot_opening = None;
        assert!(wire.can_check_direct_request());
    }

    #[tokio::test]
    async fn direct_request_respects_kill_switch_consent_and_lan_priority() {
        let (mut wire, _) = upgrade_pair();
        wire.remaining = MIN_PROPOSAL_BYTES;
        let request = n::ConnectionRequestFrame {
            endpoint_id: Some("Phon".into()),
            mediums: vec![
                n::connection_request_frame::Medium::WifiLan.into(),
                n::connection_request_frame::Medium::WifiDirect.into(),
            ],
            medium_metadata: Some(n::MediumMetadata {
                medium_role: Some(n::MediumRole {
                    support_wifi_direct_group_owner: Some(true),
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        };
        wire.note_inbound_capabilities(&request, false, true);
        assert!(!wire.can_check_direct_request());
        let (_link, stopped) = watch::channel(false);
        wire.set_link(Some(stopped));
        wire.note_inbound_capabilities(&request, true, false);
        assert!(wire.lan_offers.is_some());
        assert!(!wire.can_check_direct_request());

        wire.upgrade_consent = UpgradeConsent::Pending(None);
        wire.note_inbound_capabilities(&request, true, true);
        assert!(!wire.can_check_direct_request());

        wire.lan_offers.as_mut().unwrap().start(MIN_PROPOSAL_BYTES);
        wire.handle_upgrade_offer(lan_path(true)).unwrap();
        assert!(wire.upgrade.is_none());
        wire.allow_upgrades().unwrap();
        assert!(wire.upgrade.is_some());
        assert!(!wire.can_check_direct_request());

        wire.upgrade = None;
        assert!(!wire.can_check_direct_request());
        wire.lan_offers = None;
        assert!(wire.can_check_direct_request());
        wire.upgraded = true;
        assert!(!wire.can_check_direct_request());
        wire.upgraded = false;
        wire.record_received(1);
        assert!(!wire.can_check_direct_request());
    }

    fn direct_request() -> wifi_direct::Request {
        wifi_direct::Request {
            supports_5_ghz: true,
            ap_frequency: Some(2437),
        }
    }

    #[tokio::test]
    async fn direct_request_needs_consent_and_an_encrypted_channel_at_send() {
        for encrypted in [false, true] {
            let (mut wire, mut phone) = upgrade_pair();
            if encrypted {
                wire.upgrade_consent = UpgradeConsent::Pending(None);
            } else {
                wire.channel = None;
                wire.plaintext_upgrade = true;
                phone.channel = None;
            }
            let (checked, probe_finished) = oneshot::channel();
            wire.direct_request = Some(DirectRequest::Checking(Box::pin(async move {
                checked.send(()).unwrap();
                Some(direct_request())
            })));
            let daemon = async {
                assert!(matches!(
                    wire.packet(None).await.unwrap(),
                    Packet::Disconnected
                ));
                assert!(wire.direct_request.is_none());
                wire.send(&wire::disconnect()).await.unwrap();
            };
            let peer = async {
                probe_finished.await.unwrap();
                phone.send(&wire::disconnect()).await.unwrap();
                let frame = if encrypted {
                    encrypted_frame(&mut phone).await
                } else {
                    wire::parse_offline(&phone.raw().await.unwrap()).unwrap()
                };
                assert!(frame.disconnection.is_some());
            };
            tokio::join!(daemon, peer);
        }
    }

    #[tokio::test]
    async fn direct_request_with_no_idle_device_sends_no_frame() {
        let (mut wire, mut phone) = upgrade_pair();
        let (checked, probe_finished) = oneshot::channel();
        wire.direct_request = Some(DirectRequest::Checking(Box::pin(async move {
            checked.send(()).unwrap();
            None
        })));
        let daemon = async {
            assert!(matches!(
                wire.packet(None).await.unwrap(),
                Packet::Disconnected
            ));
            assert!(wire.direct_request.is_none());
            assert!(wire.outgoing.is_empty());
            wire.send(&wire::disconnect()).await.unwrap();
        };
        let peer = async {
            probe_finished.await.unwrap();
            phone.send(&wire::disconnect()).await.unwrap();
            assert!(encrypted_frame(&mut phone).await.disconnection.is_some());
        };
        tokio::join!(daemon, peer);
    }

    #[tokio::test(start_paused = true)]
    async fn stalled_direct_request_keeps_base_payload_and_peer_cancel_responsive() {
        let (mut wire, mut phone) = upgrade_pair();
        wire.set_read_idle(Duration::from_secs(30));
        // Leave room for only the first few bytes of the queued request.
        wire.writer.write_all(&[0; 1020]).await.unwrap();
        let (checked, probe_finished) = oneshot::channel();
        wire.direct_request = Some(DirectRequest::Checking(Box::pin(async move {
            checked.send(()).unwrap();
            Some(direct_request())
        })));
        let (received, payload_on_base) = oneshot::channel();
        let daemon = async {
            let Packet::File(_, chunk) = wire.packet(None).await.unwrap() else {
                panic!("expected payload while the Direct request write is stalled");
            };
            assert_eq!(chunk.body(), b"base channel");
            assert!(matches!(
                wire.direct_request,
                Some(DirectRequest::Writing { await_reply: true })
            ));
            assert_eq!(wire.written, 4);
            received.send(()).unwrap();
            let packet = tokio::time::timeout(Duration::from_millis(100), wire.packet(None))
                .await
                .expect("peer Cancel must interrupt the stalled request")
                .unwrap();
            assert!(matches!(packet, Packet::Canceled));
        };
        let peer = async {
            probe_finished.await.unwrap();
            // Remain stalled beyond the ordinary five-second write timeout.
            tokio::time::sleep(Duration::from_secs(6)).await;
            phone
                .send(&file_chunk(0, b"base channel", true))
                .await
                .unwrap();
            payload_on_base.await.unwrap();
            phone.sharing(&wire::cancel()).await.unwrap();
        };
        tokio::join!(daemon, peer);
    }

    #[tokio::test(start_paused = true)]
    async fn direct_request_refusal_and_silence_keep_base_payload_running() {
        for refused in [true, false] {
            let (mut wire, mut phone) = upgrade_pair();
            let request = direct_request();
            wire.direct_request = Some(DirectRequest::Checking(Box::pin(std::future::ready(
                Some(request),
            ))));
            let (received, payload_on_base) = oneshot::channel();
            let daemon = async {
                let Packet::File(_, chunk) = wire.packet(None).await.unwrap() else {
                    panic!("payload while Direct request is pending");
                };
                assert_eq!(chunk.body(), b"base channel");
                assert!(matches!(
                    wire.direct_request,
                    Some(DirectRequest::Pending(at)) if at == Instant::now() + DIRECT_REPLY_TIMEOUT
                ));
                received.send(()).unwrap();
                let Packet::File(_, chunk) = wire.packet(None).await.unwrap() else {
                    panic!("payload after Direct request ends");
                };
                assert_eq!(chunk.body(), b"still on base channel");
                assert!(wire.direct_request.is_none());
                assert!(wire.upgrade.is_none());
            };
            let peer = async {
                assert_eq!(
                    encrypted_frame(&mut phone).await,
                    request.frame().v1.unwrap()
                );
                phone
                    .send(&file_chunk(0, b"base channel", true))
                    .await
                    .unwrap();
                payload_on_base.await.unwrap();
                if refused {
                    phone
                        .send(&bwu::negotiation(EventType::UpgradeFailure, None))
                        .await
                        .unwrap();
                } else {
                    tokio::time::sleep(DIRECT_REPLY_TIMEOUT).await;
                }
                phone
                    .send(&file_chunk(0, b"still on base channel", true))
                    .await
                    .unwrap();
            };
            tokio::join!(daemon, peer);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn only_one_direct_reply_is_recognized_in_the_pending_window() {
        for (elapsed, other_upgrade) in [
            (Duration::from_secs(14), false),
            (DIRECT_REPLY_TIMEOUT, false),
            (Duration::ZERO, true),
        ] {
            let (mut wire, _) = upgrade_pair();
            wire.direct_request = Some(DirectRequest::Pending(
                Instant::now() + DIRECT_REPLY_TIMEOUT,
            ));
            if other_upgrade {
                wire.handle_upgrade_offer(lan_path(true)).unwrap();
                assert!(wire.upgrade.take().is_some());
                assert!(wire.direct_request.is_none());
            }
            tokio::time::advance(elapsed).await;
            assert_eq!(
                wire.take_direct_reply(),
                elapsed < DIRECT_REPLY_TIMEOUT && !other_upgrade
            );
            assert!(!wire.take_direct_reply());
            assert!(wire.direct_request.is_none());
        }
    }

    #[tokio::test]
    async fn disabled_direct_offer_keeps_the_4a_failure_wire_bytes() {
        use n::bandwidth_upgrade_negotiation_frame::{
            upgrade_path_info::{Medium, WifiDirectCredentials},
            EventType, UpgradePathInfo,
        };
        let (mut local, mut peer) = upgrade_pair();
        let mut legacy = UpgradePathInfo {
            medium: Some(Medium::WifiDirect.into()),
            wifi_direct_credentials: Some(WifiDirectCredentials {
                gateway: Some("192.168.49.1".into()),
                port: Some(1234),
                ..Default::default()
            }),
            ..Default::default()
        };
        let expected =
            bwu::negotiation(EventType::UpgradeFailure, Some(legacy.clone())).encode_to_vec();
        legacy.wifi_direct_credentials.as_mut().unwrap().device_name = Some(b"Phone".to_vec());
        peer.send(&bwu::negotiation(
            EventType::UpgradePathAvailable,
            Some(legacy),
        ))
        .await
        .unwrap();
        peer.send(&file_chunk(0, b"base channel", true))
            .await
            .unwrap();
        assert!(matches!(
            local.packet(None).await.unwrap(),
            Packet::File(_, _)
        ));
        assert!(local.upgrade.is_none());
        let reply = peer.raw().await.unwrap();
        assert_eq!(
            peer.channel.as_mut().unwrap().decrypt(&reply).unwrap(),
            expected
        );
    }

    fn direct_path() -> UpgradePathInfo {
        use n::bandwidth_upgrade_negotiation_frame::upgrade_path_info::WifiDirectCredentials;

        UpgradePathInfo {
            medium: Some(Medium::WifiDirect.into()),
            wifi_direct_credentials: Some(WifiDirectCredentials {
                ssid: Some("DIRECT-test".into()),
                password: Some("test-password".into()),
                gateway: Some("192.168.49.1".into()),
                port: Some(1024),
                frequency: Some(5200),
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn direct_offers_allow_two_started_joins_and_echo_refusals() {
        let (mut wire, mut peer) = upgrade_pair();
        let failure = bwu::negotiation(EventType::UpgradeFailure, Some(direct_path()));
        wire.direct_request = Some(DirectRequest::Eligible);
        wire.remaining = MIN_PROPOSAL_BYTES;
        assert!(wire.can_check_direct_request());
        wire.start_direct(failure.clone(), || None).unwrap();
        assert!(wire.direct_attempted && !wire.can_check_direct_request());
        assert_eq!(wire.direct_joins, 0);
        wire.flush().await.unwrap();
        assert_eq!(
            encrypted_frame(&mut peer).await,
            *failure.v1.as_ref().unwrap()
        );

        for count in 1..=2 {
            let (_lost, lease) = watch::channel(false);
            wire.start_direct(failure.clone(), || {
                Some((Box::pin(async { Err("join failed".into()) }), lease))
            })
            .unwrap();
            assert_eq!(wire.direct_joins, count);
            assert!(wire.upgrade.is_some() && wire.direct_lease.is_some());
            assert!(wire.drive(None, true).await.unwrap().is_none());
            assert_eq!(
                encrypted_frame(&mut peer).await,
                *failure.v1.as_ref().unwrap()
            );
            assert!(wire.upgrade.is_none() && wire.direct_lease.is_none());
            assert!(wire.deadlines.borrow().is_none() && wire.handshake_remaining.is_none());
            assert!(wire.deferred.is_empty() && wire.deferred_size == 0);
        }
        wire.start_direct(failure.clone(), || panic!("third join"))
            .unwrap();
        wire.flush().await.unwrap();
        assert_eq!(encrypted_frame(&mut peer).await, failure.v1.unwrap());
    }

    #[tokio::test]
    async fn encrypted_bwu_declines_once_ignores_other_events_and_keeps_transferring() {
        use n::bandwidth_upgrade_negotiation_frame::{
            upgrade_path_info::WifiHotspotCredentials, EventType as Bwu, UpgradePathInfo,
        };
        tokio::time::timeout(Duration::from_secs(5), async {
            for uploading in [false, true] {
                let (client, init) = qs::crypto::ClientHandshake::start().unwrap();
                let (server, reply) = ServerHandshake::start(&init).unwrap();
                let (keys, finish) = client.finish(&reply).unwrap();
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let mut local = Wire::new(local);
                local.allow_upgrades().unwrap();
                local.channel = Some(keys.channel(false));
                let mut peer = Wire::new(remote);
                peer.channel = Some(server.finish(&finish).unwrap().channel(true));
                let path = UpgradePathInfo {
                    wifi_hotspot_credentials: Some(WifiHotspotCredentials {
                        ssid: Some("private ssid".into()),
                        password: Some("private secret".into()),
                        port: Some(1234),
                        ..Default::default()
                    }),
                    ..Default::default()
                };
                for event in [
                    Bwu::UpgradePathAvailable,
                    Bwu::UpgradeFailure,
                    Bwu::LastWriteToPriorChannel,
                    Bwu::SafeToClosePriorChannel,
                ] {
                    peer.send(&wire::offline(n::V1Frame {
                        r#type: Some(n::v1_frame::FrameType::BandwidthUpgradeNegotiation.into()),
                        bandwidth_upgrade_negotiation: Some(n::BandwidthUpgradeNegotiationFrame {
                            event_type: Some(event.into()),
                            upgrade_path_info: Some(path.clone()),
                            ..Default::default()
                        }),
                        ..Default::default()
                    }))
                    .await
                    .unwrap();
                }
                let payload = file_chunk(0, b"still transferring", false);
                if uploading {
                    assert!(local.send_payload(&payload).await.unwrap());
                    assert!(matches!(
                        peer.packet(None).await.unwrap(),
                        Packet::File(_, _)
                    ));
                } else {
                    peer.send(&payload).await.unwrap();
                    assert!(matches!(
                        local.packet(None).await.unwrap(),
                        Packet::File(_, _)
                    ));
                }
                let encrypted = peer.raw().await.unwrap();
                let reply = peer.channel.as_mut().unwrap().decrypt(&encrypted).unwrap();
                let reply = wire::parse_offline(&reply).unwrap();
                assert_eq!(
                    reply.r#type,
                    Some(n::v1_frame::FrameType::BandwidthUpgradeNegotiation.into())
                );
                let reply = reply.bandwidth_upgrade_negotiation.unwrap();
                assert_eq!(reply.event_type, Some(Bwu::UpgradeFailure.into()));
                assert_eq!(reply.upgrade_path_info, Some(path));
                if uploading {
                    assert!(local.send_payload(&payload).await.unwrap());
                    assert!(matches!(
                        peer.packet(None).await.unwrap(),
                        Packet::File(_, _)
                    ));
                } else {
                    peer.send(&payload).await.unwrap();
                    assert!(matches!(
                        local.packet(None).await.unwrap(),
                        Packet::File(_, _)
                    ));
                }
                assert!(tokio::time::timeout(Duration::from_millis(20), peer.raw())
                    .await
                    .is_err());
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn wire_upload_preserves_partial_control_across_completed_writes() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for split in [1, 3, 4, 17] {
                let (client, init) = qs::crypto::ClientHandshake::start().unwrap();
                let (server, reply) = ServerHandshake::start(&init).unwrap();
                let (keys, finish) = client.finish(&reply).unwrap();
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let mut local = Wire::new(local);
                local.channel = Some(keys.channel(false));
                let mut peer = Wire::new(remote);
                peer.channel = Some(server.finish(&finish).unwrap().channel(true));
                let [body, last] = wire::bytes_frames(&wire::sharing(s::V1Frame {
                    r#type: Some(s::v1_frame::FrameType::Cancel.into()),
                    ..Default::default()
                }))
                .unwrap();
                let encrypted = peer
                    .channel
                    .as_mut()
                    .unwrap()
                    .encrypt(&body.encode_to_vec())
                    .unwrap();
                let encoded = qs::framing::encode(&encrypted).unwrap();
                peer.writer.write_all(&encoded[..split]).await.unwrap();
                let payload = file_chunk(0, b"abc", false);
                // Reader::next consumes a partial prefix/body, then loses the select
                // to the completed payload write. The next write must resume it.
                assert!(local.send_payload(&payload).await.unwrap());
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::File(_, _)
                ));
                peer.writer.write_all(&encoded[split..]).await.unwrap();
                assert!(local.send_payload(&payload).await.unwrap());
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::File(_, _)
                ));
                // The assembler must also retain the first BYTES chunk when the
                // read branch is dropped before the separate LAST arrives.
                peer.send(&last).await.unwrap();
                assert!(!local.send_payload(&payload).await.unwrap());
            }
        })
        .await
        .unwrap();
    }
    fn unknown_peer() -> Peer {
        let (sender, _) = mpsc::channel(1);
        Peer {
            controller: crate::dbus::Handle(sender),
            address: Some("10.99.0.1".parse().unwrap()),
        }
    }
    fn endpoint() -> Endpoint {
        Endpoint {
            name: "Phone".into(),
            kind: 1,
        }
    }
    fn file(id: i64, size: i64) -> s::FileMetadata {
        s::FileMetadata {
            name: Some("../escape.txt".into()),
            payload_id: Some(id),
            size: Some(size),
            ..Default::default()
        }
    }
    fn parse(intro: s::IntroductionFrame) -> Result<Offer> {
        Offer::parse(endpoint(), "1234".into(), intro)
    }
    #[test]
    fn introduction_limits_and_unsupported_offers() {
        assert!(parse(s::IntroductionFrame::default()).is_err());
        assert!(parse(s::IntroductionFrame {
            file_metadata: vec![file(1, -1)],
            ..Default::default()
        })
        .is_err());
        assert!(parse(s::IntroductionFrame {
            file_metadata: vec![file(1, 1), file(1, 1)],
            ..Default::default()
        })
        .is_err());
        assert!(parse(s::IntroductionFrame {
            file_metadata: (0..1001).map(|id| file(id, 0)).collect(),
            ..Default::default()
        })
        .is_err());
        assert!(parse(s::IntroductionFrame {
            file_metadata: (0..3).map(|id| file(id, i64::MAX)).collect(),
            ..Default::default()
        })
        .is_err());
        let offer = parse(s::IntroductionFrame {
            file_metadata: (0..1000).map(|id| file(id, 0)).collect(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(offer.total, 0);
        assert_eq!(offer.files.len(), 1000);
        let error = parse(s::IntroductionFrame {
            file_metadata: vec![file(1, 0)],
            wifi_credentials_metadata: vec![s::WifiCredentialsMetadata::default()],
            ..Default::default()
        })
        .err()
        .unwrap();
        assert_eq!(
            error.downcast_ref::<qs::Error>(),
            Some(&qs::Error("unsupported"))
        );
    }
    #[test]
    fn preview_is_sender_supplied_and_utf8_bounded() {
        let text = s::TextMetadata {
            payload_id: Some(9),
            size: Some(512),
            r#type: Some(s::text_metadata::Type::Url.into()),
            text_title: Some("🪐".repeat(200)),
            ..Default::default()
        };
        let offer = parse(s::IntroductionFrame {
            text_metadata: vec![text.clone()],
            ..Default::default()
        })
        .unwrap();
        assert_eq!(offer.kind, "url");
        let info = offer.info(vec![]).unwrap();
        assert_eq!(
            <&str>::try_from(&info["text-preview"]).unwrap(),
            "🪐".repeat(128)
        );
        assert_eq!(info["files"].value_signature().to_string(), "a(st)");
        assert_eq!(info["total-size"].value_signature().to_string(), "t");
        assert!(parse(s::IntroductionFrame {
            text_metadata: vec![s::TextMetadata {
                size: Some(MAX_BYTES as i64 + 1),
                ..text.clone()
            }],
            ..Default::default()
        })
        .is_err());
        assert!(parse(s::IntroductionFrame {
            file_metadata: vec![file(1, 1)],
            text_metadata: vec![text],
            ..Default::default()
        })
        .is_err());
    }
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "andromeda-qs-session-{}",
                crate::state::random_id().unwrap()
            ));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    async fn sender<S: AsyncRead + AsyncWrite + Unpin>(
        stream: S,
        intro: s::IntroductionFrame,
    ) -> (Wire<S>, String) {
        sender_with_early_frames(stream, intro, &[]).await
    }
    async fn sender_with_early_frames<S: AsyncRead + AsyncWrite + Unpin>(
        stream: S,
        intro: s::IntroductionFrame,
        early_frames: &[s::Frame],
    ) -> (Wire<S>, String) {
        let (mut wire, pin) = sender_with_paired_result(stream).await;
        wire.sharing(&wire::paired_result()).await.unwrap();
        for frame in early_frames {
            wire.sharing(frame).await.unwrap();
        }
        send_introduction(&mut wire, intro).await;
        (wire, pin)
    }
    async fn send_introduction<S: AsyncRead + AsyncWrite + Unpin>(
        wire: &mut Wire<S>,
        intro: s::IntroductionFrame,
    ) {
        wire.sharing(&wire::sharing(s::V1Frame {
            r#type: Some(s::v1_frame::FrameType::Introduction.into()),
            introduction: Some(intro),
            ..Default::default()
        }))
        .await
        .unwrap();
    }
    async fn sender_with_paired_result<S: AsyncRead + AsyncWrite + Unpin>(
        stream: S,
    ) -> (Wire<S>, String) {
        use qs::crypto::ClientHandshake;
        let mut wire = Wire::new(stream);
        wire.send(&wire::connection_request(&endpoint(), *b"Test").unwrap())
            .await
            .unwrap();
        let (client, init) = ClientHandshake::start().unwrap();
        wire.send_raw(&init).await.unwrap();
        let (keys, finish) = client.finish(&wire.raw().await.unwrap()).unwrap();
        let pin = keys.pin.clone();
        wire.send_raw(&finish).await.unwrap();
        wire.send(&wire::connection_response()).await.unwrap();
        let response = wire::parse_offline(&wire.raw().await.unwrap()).unwrap();
        assert_eq!(
            response.r#type,
            Some(n::v1_frame::FrameType::ConnectionResponse as i32)
        );
        wire.channel = Some(keys.channel(false));
        assert!(
            matches!(wire.packet(None).await.unwrap(), Packet::Sharing(f) if f.paired_key_encryption.is_some())
        );
        wire.sharing(&wire::paired_key().unwrap()).await.unwrap();
        assert!(
            matches!(wire.packet(None).await.unwrap(), Packet::Sharing(f) if f.paired_key_result.is_some())
        );
        (wire, pin)
    }
    #[tokio::test(start_paused = true)]
    async fn early_handoff_pauses_and_resumes_the_sharing_handshake_budget() {
        use n::bandwidth_upgrade_negotiation_frame::EventType;
        use tokio::time::advance;
        for send_introduction in [true, false] {
            let fixture = Fixture::new();
            let (local, remote) = tokio::io::duplex(1024);
            let (a, b) = tokio::io::duplex(1024);
            let (begin_upgrade, begin) = oneshot::channel();
            let mut receiver = Wire::new(local);
            start_upgrade(&mut receiver, lan_path(true));
            receiver.upgrade.as_mut().unwrap().preparation = Some(Box::pin(async move {
                begin.await?;
                super::super::upgrade::introduce(Box::new(a), true, *b"Ours", false).await
            }));
            let (commands, mut actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(8);
            let download = Worker::new();
            let began = Instant::now();
            let receive_file = tokio::spawn(async move {
                let mut publication = SessionEvents {
                    id: "id",
                    events: &events,
                    offered: false,
                    pending: None,
                };
                let result = receive(
                    &mut receiver,
                    &fixture.0.clone().into(),
                    &download,
                    &mut actions,
                    &unknown_peer(),
                    &mut publication,
                    Duration::from_secs(5),
                )
                .await
                .unwrap();
                (result.state, receiver.upgraded, began.elapsed())
            });
            let result = tokio::time::timeout(Duration::from_secs(25), async {
                let (mut peer, _) = sender_with_paired_result(remote).await;
                advance(Duration::from_secs(8)).await;
                begin_upgrade.send(()).unwrap();
                let mut next = Wire::new(b);
                next.raw().await.unwrap();
                advance(Duration::from_secs(4)).await;
                next.send(&bwu::negotiation(EventType::ClientIntroductionAck, None))
                    .await
                    .unwrap();
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(EventType::LastWriteToPriorChannel.into())
                );
                peer.send(&bwu::last_write()).await.unwrap();
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(EventType::SafeToClosePriorChannel.into())
                );
                advance(Duration::from_secs(4)).await;
                peer.send(&bwu::safe_to_close())
                    .await
                    .expect("the sharing deadline cut short the committed handoff");
                assert!(wire::parse_offline(&peer.raw().await.unwrap())
                    .unwrap()
                    .disconnection
                    .is_some());
                peer.send_raw(&bwu::disconnect().encode_to_vec())
                    .await
                    .expect("the sharing deadline cut short the committed handoff");
                next.channel = peer.channel.take();
                next.sharing(&wire::paired_result()).await.unwrap();
                keepalive_round_trip(&mut next).await;
                if send_introduction {
                    advance(Duration::from_secs(2)).await;
                    next.sharing(&wire::sharing(s::V1Frame {
                        r#type: Some(s::v1_frame::FrameType::Introduction.into()),
                        introduction: Some(s::IntroductionFrame {
                            file_metadata: vec![file(42, 3)],
                            ..Default::default()
                        }),
                        ..Default::default()
                    }))
                    .await
                    .unwrap();
                    let Some(Event::Offer(_, _, published)) = received.recv().await else {
                        panic!("expected consent offer after handoff");
                    };
                    published.send(()).unwrap();
                    commands.send(Action::Answer(false)).await.unwrap();
                } else {
                    advance(Duration::from_secs(3)).await;
                }
                let result = receive_file.await.unwrap();
                drop(next);
                result
            })
            .await
            .unwrap();
            if send_introduction {
                assert_eq!(result.0, "declined");
                assert!(result.1);
            } else {
                assert_eq!(result, ("timed-out", true, Duration::from_secs(19)));
            }
        }
    }
    fn file_chunk(offset: i64, body: &[u8], last: bool) -> n::OfflineFrame {
        wire::offline(n::V1Frame {
            r#type: Some(n::v1_frame::FrameType::PayloadTransfer.into()),
            payload_transfer: Some(n::PayloadTransferFrame {
                packet_type: Some(n::payload_transfer_frame::PacketType::Data.into()),
                payload_header: Some(PayloadHeader {
                    id: Some(42),
                    total_size: Some(3.max(offset + body.len() as i64)),
                    r#type: Some(PayloadType::File.into()),
                    ..Default::default()
                }),
                payload_chunk: Some(PayloadChunk {
                    offset: Some(offset),
                    flags: Some(i32::from(last)),
                    body: Some(body.to_vec()),
                }),
                ..Default::default()
            }),
            ..Default::default()
        })
    }
    async fn keepalive_round_trip(peer: &mut Wire<tokio::io::DuplexStream>) {
        peer.send(&wire::keepalive(false)).await.unwrap();
        let bytes = peer.raw().await.unwrap();
        assert!(matches!(
            peer.decode_packet(&bytes, None).unwrap(),
            Some(Packet::KeepAlive(true))
        ));
    }
    #[tokio::test]
    async fn early_upgrade_is_deferred_until_accept_and_discarded_on_decline_or_timeout() {
        check_deferred_upgrade([lan_path(false), lan_path(true)]).await;
    }
    #[tokio::test]
    async fn unsupported_upgrade_replies_only_after_acceptance() {
        use n::bandwidth_upgrade_negotiation_frame::upgrade_path_info::WifiHotspotCredentials;
        let hotspot = |port| UpgradePathInfo {
            medium: Some(Medium::WifiHotspot.into()),
            wifi_hotspot_credentials: Some(WifiHotspotCredentials {
                ssid: Some("phone hotspot".into()),
                port: Some(port),
                ..Default::default()
            }),
            ..Default::default()
        };
        check_deferred_upgrade([hotspot(1234), hotspot(1235)]).await;
    }
    async fn check_deferred_upgrade([early, latest]: [UpgradePathInfo; 2]) {
        tokio::time::timeout(
            Duration::from_secs(5),
            Box::pin(async {
                for (answer, status, state) in [
                    (Some(true), Status::Accept, "done"),
                    (Some(false), Status::Reject, "declined"),
                    (None, Status::TimedOut, "timed-out"),
                ] {
                    let fixture = Fixture::new();
                    let (local, remote) = tokio::io::duplex(64 * 1024);
                    let (commands, mut actions) = mpsc::channel(4);
                    let (events, mut received) = mpsc::channel(8);
                    let receiver = async {
                        let mut wire = Wire::new(local);
                        // The candidate in each offer is valid on the wire, but is not this peer.
                        wire.set_base_peer(Some("10.0.0.99".parse().unwrap()));
                        let download = Worker::new();
                        let mut publication = SessionEvents {
                            id: "id",
                            events: &events,
                            offered: false,
                            pending: None,
                        };
                        let result = receive(
                            &mut wire,
                            &fixture.0.clone().into(),
                            &download,
                            &mut actions,
                            &unknown_peer(),
                            &mut publication,
                            Duration::from_secs(1),
                        )
                        .await
                        .unwrap();
                        assert_eq!(result.state, state);
                        assert!(wire.upgrade.is_none());
                        assert!(matches!(
                            wire.upgrade_consent,
                            UpgradeConsent::Granted | UpgradeConsent::Pending(None)
                        ));
                        download.cleanup().await.unwrap();
                    };
                    let phone = async {
                        let (mut peer, _) = sender_with_paired_result(remote).await;
                        peer.send(&bwu::negotiation(
                            EventType::UpgradePathAvailable,
                            Some(early.clone()),
                        ))
                        .await
                        .unwrap();
                        // The sharing handshake proceeds on the old link while BWU waits.
                        keepalive_round_trip(&mut peer).await;
                        peer.sharing(&wire::paired_result()).await.unwrap();
                        send_introduction(
                            &mut peer,
                            s::IntroductionFrame {
                                file_metadata: vec![file(42, 3)],
                                ..Default::default()
                            },
                        )
                        .await;
                        let Some(Event::Offer(_, _, published)) = received.recv().await else {
                            panic!("expected consent offer");
                        };
                        published.send(()).unwrap();
                        peer.send(&bwu::negotiation(
                            EventType::UpgradePathAvailable,
                            Some(latest.clone()),
                        ))
                        .await
                        .unwrap();
                        keepalive_round_trip(&mut peer).await;
                        if let Some(answer) = answer {
                            commands.send(Action::Answer(answer)).await.unwrap();
                        }
                        assert!(
                            matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f)
                        if f.connection_response.unwrap().status == Some(status.into()))
                        );
                        if answer == Some(true) {
                            let reply = encrypted_frame(&mut peer)
                                .await
                                .bandwidth_upgrade_negotiation
                                .unwrap();
                            assert_eq!(reply.event_type, Some(EventType::UpgradeFailure.into()));
                            assert_eq!(reply.upgrade_path_info, Some(latest.clone()));
                            peer.send(&file_chunk(0, b"abc", true)).await.unwrap();
                            assert!(matches!(
                                peer.packet(None).await.unwrap(),
                                Packet::Disconnected
                            ));
                        } else {
                            assert_eq!(
                                peer.raw()
                                    .await
                                    .unwrap_err()
                                    .downcast_ref::<io::Error>()
                                    .unwrap()
                                    .kind(),
                                io::ErrorKind::UnexpectedEof
                            );
                        }
                    };
                    tokio::join!(receiver, phone);
                }
            }),
        )
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn receive_finishes_on_base_link_while_upgrade_waits_for_ack() {
        tokio::time::timeout(Duration::from_secs(5), Box::pin(async {
            let fixture = Fixture::new();
            let (local, remote) = tokio::io::duplex(1024);
            let (replacement, next) = tokio::io::duplex(1024);
            let (begin_upgrade, begin) = oneshot::channel();
            let (commands, mut actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(8);
            let mut receiver = Wire::new(local);
            start_upgrade(&mut receiver, lan_path(true));
            receiver.upgrade.as_mut().unwrap().preparation = Some(Box::pin(async move {
                begin.await?;
                super::super::upgrade::introduce(Box::new(replacement), true, *b"Ours", false).await
            }));
            let receive_file = async {
                let download = Worker::new();
                let mut publication = SessionEvents {
                    id: "id",
                    events: &events,
                    offered: false,
                    pending: None,
                };
                let result = receive(
                    &mut receiver,
                    &fixture.0.clone().into(),
                    &download,
                    &mut actions,
                    &unknown_peer(),
                    &mut publication,
                    Duration::from_secs(5),
                )
                .await
                .unwrap();
                assert_eq!(result.state, "done");
                assert!(!receiver.upgraded);
                assert!(receiver.upgrade.is_none());
                download.cleanup().await.unwrap();
            };
            let send_file = async {
                let (mut peer, _) = sender(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                )
                .await;
                let Some(Event::Offer(_, _, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                commands.send(Action::Answer(true)).await.unwrap();
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept.into())
                ));
                begin_upgrade.send(()).unwrap();
                let mut next = Wire::new(next);
                assert!(next.read_offline().await.unwrap().bandwidth_upgrade_negotiation.is_some());
                peer.send(&file_chunk(0, b"abc", true)).await.unwrap();
                drop(peer);
                assert!(next.raw().await.is_err());
            };
            tokio::join!(receive_file, send_file);
            assert_eq!(std::fs::read(fixture.0.join("escape.txt")).unwrap(), b"abc");
        }))
        .await
        .unwrap();
    }
    fn ignored_offline_frames() -> [n::OfflineFrame; 2] {
        [
            wire::offline(n::V1Frame {
                r#type: Some(12), // BandwidthUpgradeRetry in newer Nearby versions.
                ..Default::default()
            }),
            wire::offline(n::V1Frame {
                r#type: Some(n::v1_frame::FrameType::BandwidthUpgradeNegotiation.into()),
                bandwidth_upgrade_negotiation: Some(n::BandwidthUpgradeNegotiationFrame::default()),
                ..Default::default()
            }),
        ]
    }
    #[tokio::test]
    async fn rfcomm_receive_ignores_stray_frames_across_wifi_lan_handoff() {
        use n::bandwidth_upgrade_negotiation_frame::EventType;
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
            let mut receiver = Wire::new(super::super::rfcomm::Stream::new(a.into()).unwrap());
            let remote = super::super::rfcomm::Stream::new(b.into()).unwrap();
            let (a, b) = tokio::io::duplex(1024);
            let (begin_upgrade, begin) = oneshot::channel();
            // Use an in-memory replacement while exercising the real marker exchange.
            start_upgrade(&mut receiver, lan_path(false));
            receiver.upgrade.as_mut().unwrap().preparation = Some(Box::pin(async move {
                begin.await?;
                super::super::upgrade::introduce(Box::new(a), false, *b"Ours", false).await
            }));
            let (commands, mut actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(8);
            let download = Worker::new();
            let receive_file = async {
                let mut publication = SessionEvents {
                    id: "id",
                    events: &events,
                    offered: false,
                    pending: None,
                };
                let result = receive(
                    &mut receiver,
                    &fixture.0.clone().into(),
                    &download,
                    &mut actions,
                    &unknown_peer(),
                    &mut publication,
                    Duration::from_secs(5),
                )
                .await
                .unwrap();
                assert_eq!(result.state, "done");
                assert!(receiver.upgraded);
                assert_eq!(
                    receiver.ignored_offline_frames_left,
                    MAX_IGNORED_FRAMES - 2
                );
                assert_eq!(
                    receiver.ignored_sharing_frames_left,
                    MAX_IGNORED_FRAMES - 3
                );
                download.cleanup().await.unwrap();
            };
            let send_file = async {
                let response = wire::response(Status::Accept);
                let (mut peer, _) = sender_with_early_frames(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                    std::slice::from_ref(&response),
                )
                .await;
                let Some(Event::Offer(_, _, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                commands.send(Action::Answer(true)).await.unwrap();
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)
                ));
                peer.send(&file_chunk(0, b"ab", false)).await.unwrap();
                begin_upgrade.send(()).unwrap();
                let mut next = Wire::new(b);
                next.raw().await.unwrap(); // Plaintext ClientIntroduction.
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(EventType::LastWriteToPriorChannel.into())
                );
                let [unknown, _] = ignored_offline_frames();
                peer.sharing(&response).await.unwrap();
                peer.send(&unknown).await.unwrap();
                peer.send(&bwu::last_write()).await.unwrap();
                assert_eq!(
                    encrypted_frame(&mut peer)
                        .await
                        .bandwidth_upgrade_negotiation
                        .unwrap()
                        .event_type,
                    Some(EventType::SafeToClosePriorChannel.into())
                );
                peer.send(&bwu::safe_to_close()).await.unwrap();
                assert!(wire::parse_offline(&peer.raw().await.unwrap())
                    .unwrap()
                    .disconnection
                    .is_some());
                peer.send_raw(&bwu::disconnect().encode_to_vec())
                    .await
                    .unwrap();
                next.channel = peer.channel.take();
                next.send(&unknown).await.unwrap();
                next.sharing(&wire::sharing(s::V1Frame {
                    r#type: Some(7),
                    ..Default::default()
                }))
                .await
                .unwrap();
                next.send(&file_chunk(2, b"c", true)).await.unwrap();
                assert!(matches!(next.packet(None).await.unwrap(), Packet::Disconnected));
            };
            tokio::join!(receive_file, send_file);
            assert_eq!(std::fs::read(fixture.0.join("escape.txt")).unwrap(), b"abc");
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_ignores_offline_frames_during_consent_and_transfer_up_to_cap() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let frames = ignored_offline_frames();
            for (during, expected) in [(2, "done"), (3, "failed")] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let task = tokio::spawn(run_stream(
                    local,
                    "id".into(),
                    path.clone(),
                    actions,
                    events,
                    stopped,
                    unknown_peer(),
                ));
                let (mut peer, _) = sender(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                )
                .await;
                let Some(Event::Offer(_, _, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                for frame in frames.iter().cycle().take(MAX_IGNORED_FRAMES - 2) {
                    peer.send(frame).await.unwrap();
                }
                // The ack confirms the ignored frames were read before consent.
                keepalive_round_trip(&mut peer).await;
                commands.send(Action::Answer(true)).await.unwrap();
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)
                ));
                peer.send(&file_chunk(0, b"ab", false)).await.unwrap();
                for frame in frames.iter().cycle().take(during) {
                    peer.send(frame).await.unwrap();
                }
                if expected == "done" {
                    peer.send(&file_chunk(2, b"c", true)).await.unwrap();
                }
                task.await.unwrap();
                let mut state = None;
                while let Some(event) = received.recv().await {
                    if let Event::Changed(_, changed, _) = event {
                        state = Some(changed);
                    }
                }
                assert_eq!(state, Some(expected));
                if expected == "done" {
                    assert_eq!(std::fs::read(path.join("escape.txt")).unwrap(), b"abc");
                } else {
                    assert!(std::fs::read_dir(path).unwrap().next().is_none());
                }
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_ignored_offline_flood_does_not_renew_read_idle() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let frames = ignored_offline_frames();
            for upload in [false, true] {
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let mut wire = Wire::new(local);
                let ((mut peer, _), offer) = tokio::join!(
                    sender(
                        remote,
                        s::IntroductionFrame {
                            file_metadata: vec![file(42, 3)],
                            ..Default::default()
                        },
                    ),
                    handshake(&mut wire),
                );
                offer.unwrap();
                if !upload {
                    peer.send(&file_chunk(0, b"ab", false)).await.unwrap();
                    assert!(matches!(wire.packet(None).await.unwrap(), Packet::File(..)));
                }
                peer.send(&frames[0]).await.unwrap();
                let idle = Duration::from_millis(200);
                wire.set_read_idle(idle);
                let deadline = wire.reader.idle_deadline;
                let result = tokio::select! {
                    biased;
                    result = async {
                        if upload {
                            wire.watch_upload().await
                        } else {
                            wire.packet(None).await.map(|_| ())
                        }
                    } => result,
                    _ = async {
                        let mut tick = tokio::time::interval(idle / 5);
                        for frame in frames.iter().cycle().take(12) {
                            tick.tick().await;
                            peer.send(frame).await.unwrap();
                        }
                    } => panic!("ignored frames kept the transfer alive"),
                };
                let error = result.unwrap_err();
                assert_eq!(
                    error.downcast_ref::<qs::Error>(),
                    Some(&qs::Error("read-idle"))
                );
                assert!(wire.ignored_offline_frames_left < MAX_IGNORED_FRAMES);
                assert_eq!(wire.reader.idle_deadline, deadline);
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_ignores_sharing_responses_during_handshake_consent_and_transfer() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let limit = MAX_IGNORED_FRAMES;
            let response = wire::response(Status::Accept);
            for (early, before, during, expected) in [
                (1, 0, 0, "done"),
                (limit, 0, 0, "done"),
                (0, 1, 0, "done"),
                (0, 0, 1, "done"),
                (0, limit, 0, "done"),
                (0, limit, 1, "failed"),
                (limit - 1, 1, 1, "failed"),
                (0, limit + 1, 0, "failed"),
            ] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let task = tokio::spawn(run_stream(
                    local,
                    "id".into(),
                    path.clone(),
                    actions,
                    events,
                    stopped,
                    unknown_peer(),
                ));
                let (mut peer, _) = sender_with_early_frames(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                    &vec![response.clone(); early],
                )
                .await;
                let Some(Event::Offer(_, _, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                for _ in 0..before {
                    peer.sharing(&response).await.unwrap();
                }
                if before <= limit {
                    // Ensure the preceding responses are processed in the consent phase.
                    keepalive_round_trip(&mut peer).await;
                    commands.send(Action::Answer(true)).await.unwrap();
                    assert!(matches!(
                        peer.packet(None).await.unwrap(),
                        Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)
                    ));
                    peer.send(&file_chunk(0, b"ab", false)).await.unwrap();
                    for _ in 0..during {
                        peer.sharing(&response).await.unwrap();
                    }
                    if expected == "done" {
                        peer.send(&file_chunk(2, b"c", true)).await.unwrap();
                    }
                }
                task.await.unwrap();
                let mut terminal = Vec::new();
                while let Some(event) = received.recv().await {
                    if let Event::Changed(_, state, _) = event {
                        if state != "transferring" {
                            terminal.push(state);
                        }
                    }
                }
                assert_eq!(
                    terminal,
                    [expected],
                    "early={early}, before={before}, during={during}"
                );
                if expected == "done" {
                    assert_eq!(std::fs::read(path.join("escape.txt")).unwrap(), b"abc");
                } else {
                    assert!(std::fs::read_dir(path).unwrap().next().is_none());
                }
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_handshake_rejects_unexpected_or_excess_sharing_frames() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let cancel = wire::sharing(s::V1Frame {
                r#type: Some(s::v1_frame::FrameType::Cancel.into()),
                ..Default::default()
            });
            for frames in [
                vec![wire::response(Status::Accept); MAX_IGNORED_FRAMES + 1],
                vec![wire::paired_result()],
                vec![cancel],
            ] {
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let mut wire = Wire::new(local);
                let (_, offer) = tokio::join!(
                    sender_with_early_frames(
                        remote,
                        s::IntroductionFrame {
                            file_metadata: vec![file(42, 3)],
                            ..Default::default()
                        },
                        &frames,
                    ),
                    handshake(&mut wire),
                );
                let Err(error) = offer else {
                    panic!("unexpected offer");
                };
                assert_eq!(error.to_string(), "expected introduction");
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_sharing_response_keeps_the_original_consent_deadline() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let (local, remote) = tokio::io::duplex(64 * 1024);
            let (_commands, mut actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(32);
            let consent_timeout = Duration::from_secs(1);
            let limit = IncomingLimit::new(4);
            let key = PeerKey::Lan(std::net::Ipv4Addr::LOCALHOST);
            let (pending, _permit) = limit.try_acquire(key.clone()).unwrap();
            let receiver = async {
                let mut wire = Wire::new(local);
                let download = Worker::new();
                let mut publication = SessionEvents {
                    id: "id",
                    events: &events,
                    offered: false,
                    pending: Some(pending),
                };
                let result = receive(
                    &mut wire,
                    &fixture.0.clone().into(),
                    &download,
                    &mut actions,
                    &unknown_peer(),
                    &mut publication,
                    consent_timeout,
                )
                .await
                .unwrap();
                download.cleanup().await.unwrap();
                assert_eq!(result.state, "timed-out");
            };
            let phone = async {
                let (mut peer, _) = sender(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                )
                .await;
                let Some(Event::Offer(_, _, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                keepalive_round_trip(&mut peer).await;
                let started = Instant::now();
                tokio::time::sleep(Duration::from_millis(500)).await;
                peer.sharing(&wire::response(Status::Accept)).await.unwrap();
                keepalive_round_trip(&mut peer).await;
                let deadline = started + consent_timeout + Duration::from_millis(250);
                let packet = tokio::time::timeout_at(deadline, peer.packet(None))
                    .await
                    .expect("consent deadline was extended")
                    .unwrap();
                assert!(matches!(
                    packet,
                    Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::TimedOut as i32)
                ));
                assert!(limit.try_acquire(key).is_none());
            };
            tokio::join!(receiver, phone);
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_sharing_response_does_not_renew_read_idle() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let (local, remote) = tokio::io::duplex(64 * 1024);
            let mut wire = Wire::new(local);
            let ((mut peer, _), offer) = tokio::join!(
                sender(
                    remote,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    }
                ),
                handshake(&mut wire),
            );
            offer.unwrap();
            wire.set_read_idle(Duration::from_secs(30));
            let deadline = wire.reader.idle_deadline;
            let response = wire::response(Status::Accept);
            peer.sharing(&response).await.unwrap();
            assert!(matches!(
                wire.packet(None).await.unwrap(),
                Packet::Sharing(_)
            ));
            assert_eq!(wire.reader.idle_deadline, deadline);

            peer.send(&wire::keepalive(true)).await.unwrap();
            peer.sharing(&response).await.unwrap();
            assert!(matches!(
                wire.packet(None).await.unwrap(),
                Packet::Sharing(_)
            ));
            assert!(wire.reader.idle_deadline > deadline);
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn rfcomm_socketpair_receives_bytes_with_pin_and_requires_consent_without_ip() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let path = fixture.0.join("Downloads");
            let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
            let local = super::super::rfcomm::Stream::new(a.into()).unwrap();
            let remote = super::super::rfcomm::Stream::new(b.into()).unwrap();
            let (controller, mut queries) = mpsc::channel(4);
            let peer = Peer { controller: crate::dbus::Handle(controller), address: None };
            let (commands, actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(32);
            let (_stop, stopped) = watch::channel(false);
            let task = tokio::spawn(run_stream(local, "id".into(), path.clone(), actions, events, stopped, peer));
            let (mut remote, pin) = sender(remote, s::IntroductionFrame { file_metadata: vec![file(42, 3)], ..Default::default() }).await;
            let Some(Event::Offer(_, info, published)) = received.recv().await else { panic!("expected offer"); };
            assert_eq!(<&str>::try_from(&info["pin"]).unwrap(), pin);
            assert!(!bool::try_from(&info["trusted"]).unwrap());
            assert!(!info.contains_key("device-id"));
            published.send(()).unwrap();
            assert!(tokio::time::timeout(Duration::from_millis(20), remote.packet(None)).await.is_err());
            assert!(matches!(queries.try_recv(), Err(mpsc::error::TryRecvError::Empty)));
            assert!(std::fs::read_dir(&path).unwrap().next().is_none());
            commands.send(Action::Answer(true)).await.unwrap();
            assert!(matches!(remote.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)));
            remote.send(&file_chunk(0, b"abc", true)).await.unwrap();
            task.await.unwrap();
            assert_eq!(std::fs::read(path.join("escape.txt")).unwrap(), b"abc");
            let mut done = 0;
            while let Some(event) = received.recv().await {
                if let Event::Changed(_, "done", _) = event { done += 1; }
            }
            assert_eq!(done, 1);
            assert!(queries.recv().await.is_none());
        }).await.unwrap();
    }
    #[tokio::test]
    async fn pre_offer_drops_and_malformed_frames_only_finish_without_notifications() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for bytes in [vec![], vec![0xff, 0xff, 0xff, 0xff], vec![0, 0, 0, 1, 0]] {
                let fixture = Fixture::new();
                let (local, mut remote) = tokio::io::duplex(1024);
                let (_commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let task = tokio::spawn(run_stream(
                    local,
                    "id".into(),
                    fixture.0.join("Downloads"),
                    actions,
                    events,
                    stopped,
                    unknown_peer(),
                ));
                remote.write_all(&bytes).await.unwrap();
                drop(remote);
                task.await.unwrap();
                assert!(matches!(received.recv().await, Some(Event::Finished(_))));
                assert!(received.recv().await.is_none());
            }
        })
        .await
        .unwrap();
    }
    fn linked_peer(id: &str, name: &str, trusted: bool) -> crate::dbus::QuickSharePeer {
        crate::dbus::QuickSharePeer {
            id: id.into(),
            name: name.into(),
            trusted,
        }
    }

    fn phone_configuration() -> watch::Sender<crate::state::State> {
        watch::Sender::new(
            serde_json::from_value(serde_json::json!({
                "features": ["phone"], "deviceName": "Local", "deviceId": null
            }))
            .unwrap(),
        )
    }

    #[tokio::test]
    async fn trusted_auto_accept_caps_file_bytes_and_count() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for (file_count, total, auto_accept) in [
                (1, 3, true),
                (2, (1 << 30) + 1, false),
                (101, 101, false),
                (100, 1 << 30, true),
                (0, 3, true), // Text-only offer.
            ] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let destination = path.clone().into();
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (commands, mut actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(4);
                let (phone, mut queries) = mpsc::channel(1);
                let peer = Peer {
                    controller: crate::dbus::Handle(phone),
                    address: Some("10.99.0.1".parse().unwrap()),
                };
                let task = tokio::spawn(async move {
                    let mut wire = Wire::new(local);
                    let download = Worker::with_statvfs(|_| Ok(2 << 30));
                    let mut publication = SessionEvents {
                        id: "id",
                        events: &events,
                        offered: false,
                        pending: None,
                    };
                    let outcome = receive(
                        &mut wire,
                        &destination,
                        &download,
                        &mut actions,
                        &peer,
                        &mut publication,
                        Duration::from_secs(60),
                    )
                    .await
                    .unwrap();
                    download.cleanup().await.unwrap();
                    outcome.state
                });
                let mut intro = s::IntroductionFrame::default();
                if file_count == 0 {
                    intro.text_metadata.push(s::TextMetadata {
                        payload_id: Some(42),
                        size: Some(total),
                        r#type: Some(s::text_metadata::Type::Text.into()),
                        ..Default::default()
                    });
                } else {
                    intro.file_metadata = (0..file_count)
                        .map(|id| file(id, if id == 0 { total - file_count + 1 } else { 1 }))
                        .collect();
                }
                let (mut remote, _) = sender(remote, intro).await;
                for _ in 0..2 {
                    let Some(crate::dbus::Command::QuickSharePeer(_, reply)) = queries.recv().await
                    else {
                        panic!("expected peer query");
                    };
                    reply
                        .send(Some(linked_peer("paired-id", "Paired phone", true)))
                        .unwrap();
                }
                let Some(Event::Offer(_, info, published)) = received.recv().await else {
                    panic!("expected offer");
                };
                assert_eq!(
                    bool::try_from(&info["trusted"]).unwrap(),
                    auto_accept,
                    "{file_count} files, {total} bytes"
                );
                assert_eq!(<&str>::try_from(&info["device-id"]).unwrap(), "paired-id");
                assert_eq!(
                    <&str>::try_from(&info["device-name"]).unwrap(),
                    "Paired phone"
                );
                assert_eq!(u64::try_from(&info["total-size"]).unwrap(), total as u64);
                published.send(()).unwrap();

                let revocation = watch::Sender::new(());
                let configuration = phone_configuration();
                if auto_accept {
                    let Some(crate::dbus::Command::QuickShareTrust(_, id, reply)) =
                        queries.recv().await
                    else {
                        panic!("expected trust query");
                    };
                    assert_eq!(id, "paired-id");
                    let grant = crate::controller::QuickShareTrust::new(
                        &revocation,
                        &configuration.subscribe(),
                    );
                    assert!(reply.send(Some(grant)).is_ok());
                } else {
                    assert!(bool::try_from(&info["linked"]).unwrap());
                    assert!(
                        tokio::time::timeout(Duration::from_millis(20), remote.packet(None))
                            .await
                            .is_err()
                    );
                    assert!(std::fs::read_dir(&path).unwrap().next().is_none());
                    commands.send(Action::Answer(true)).await.unwrap();
                }
                assert!(
                    matches!(remote.packet(None).await.unwrap(), Packet::Sharing(frame)
                    if frame.connection_response.unwrap().status == Some(Status::Accept.into()))
                );
                remote.sharing(&wire::cancel()).await.unwrap();
                assert_eq!(task.await.unwrap(), "canceled");
                assert!(queries.recv().await.is_none());
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn trusted_publication_ack_failure_revocation_and_shutdown_never_accept() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mode in ["ack-failed", "revoked", "setup-failed", "cancel", "off"] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let (local, remote) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (stop, stopped) = watch::channel(false);
                let (phone, mut queries) = mpsc::channel(1);
                let peer = Peer { controller: crate::dbus::Handle(phone), address: Some("10.99.0.1".parse().unwrap()) };
                let limit = IncomingLimit::new(4);
                let key = PeerKey::Lan(std::net::Ipv4Addr::new(10, 99, 0, 1));
                let (pending, _permit) = limit.try_acquire(key.clone()).unwrap();
                let link = Link { id: *b"Test", disconnected: None, pending: Some(pending), coc_limit: None };
                let part = path.join(".escape.txt.id.andromeda-part");
                let controller = tokio::spawn(async move {
                    for _ in 0..2 {
                        let Some(crate::dbus::Command::QuickSharePeer(_, reply)) = queries.recv().await else { panic!("expected query"); };
                        reply.send(Some(linked_peer("paired-id", "Phone", true))).unwrap();
                    }
                    let revocation = watch::Sender::new(());
                    let configuration = phone_configuration();
                    if matches!(mode, "revoked" | "setup-failed") {
                        let Some(crate::dbus::Command::QuickShareTrust(address, id, reply)) = queries.recv().await else { panic!("expected post-ack trust query"); };
                        assert_eq!(address, "10.99.0.1".parse::<IpAddr>().unwrap());
                        assert_eq!(id, "paired-id");
                        let grant = (mode == "setup-failed").then(|| crate::controller::QuickShareTrust::new(&revocation, &configuration.subscribe()));
                        assert!(reply.send(grant).is_ok());
                    }
                    assert!(queries.recv().await.is_none());
                });
                let task = tokio::spawn(run_link((local, link, None), "id".into(), path.clone(), actions, events, stopped, peer));
                let (mut remote, _) = sender(remote, s::IntroductionFrame { file_metadata: vec![file(42, 3)], ..Default::default() }).await;
                let Some(Event::Offer(_, info, published)) = received.recv().await else { panic!("expected trusted offer"); };
                assert!(bool::try_from(&info["trusted"]).unwrap());
                assert!(!info.contains_key("linked"));
                assert!(limit.try_acquire(key.clone()).is_none());
                // Yield with the acknowledgement held, then poll the socket: queue
                // delivery alone must never authorize an Accept on the wire.
                tokio::task::yield_now().await;
                tokio::select! { biased; _ = remote.packet(None) => panic!("response before publish ack"), _ = std::future::ready(()) => {} }
                match mode {
                    "off" => { stop.send_replace(true); drop(published); },
                    "ack-failed" => drop(published),
                    "cancel" => { commands.send(Action::Cancel).await.unwrap(); published.send(()).unwrap(); },
                    "setup-failed" => { std::fs::write(&part, b"existing").unwrap(); published.send(()).unwrap(); },
                    _ => published.send(()).unwrap(),
                }
                if mode == "cancel" {
                    assert!(matches!(remote.packet(None).await.unwrap(), Packet::Disconnected));
                } else if mode != "off" {
                    assert!(matches!(remote.packet(None).await.unwrap(), Packet::Sharing(f)
                        if f.connection_response.unwrap().status == Some(Status::Reject as i32)));
                }
                task.await.unwrap();
                controller.await.unwrap();
                let Some(Event::Changed(_, state, _)) = received.recv().await else { panic!("expected terminal state"); };
                assert_eq!(state, match mode { "setup-failed" => "failed", "cancel" | "off" => "canceled", _ => "declined" });
                assert_eq!(limit.try_acquire(key).is_some(), state == "canceled");
                if mode == "setup-failed" {
                    assert_eq!(std::fs::read(&part).unwrap(), b"existing");
                    std::fs::remove_file(part).unwrap();
                }
                assert!(matches!(received.recv().await, Some(Event::Finished(_))));
                assert!(received.recv().await.is_none());
                assert!(std::fs::read_dir(&path).unwrap().next().is_none());
            }
        }).await.unwrap();
    }

    #[tokio::test]
    async fn trusted_offer_keeps_peer_slot_and_rechecks_grant_during_disk_setup() {
        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let path = fixture.0.join("Downloads");
            let destination = path.clone().into();
            let (setup_started, starting) = oneshot::channel();
            let (resume_setup, resume) = oneshot::channel();
            let calls = std::sync::atomic::AtomicUsize::new(0);
            let gate = std::sync::Mutex::new(Some((setup_started, resume)));
            let download = Worker::with_statvfs(move |_| {
                if calls.fetch_add(1, std::sync::atomic::Ordering::Relaxed) == 1 {
                    // The first check is preflight. Pause at the acceptance-time reservation.
                    let (setup_started, resume) = gate.lock().unwrap().take().unwrap();
                    setup_started.send(()).unwrap();
                    let _ = resume.blocking_recv();
                }
                Ok(1024 * 1024 * 1024)
            });
            let (local, remote) = tokio::io::duplex(64 * 1024);
            let (_answers, mut actions) = mpsc::channel(4);
            let (events, mut received) = mpsc::channel(4);
            let (phone, mut queries) = mpsc::channel(1);
            let address = std::net::Ipv4Addr::new(10, 99, 0, 1);
            let peer = Peer {
                controller: crate::dbus::Handle(phone),
                address: Some(address.into()),
            };
            let limit = IncomingLimit::new(4);
            let key = PeerKey::Lan(address);
            let (pending, _permit) = limit.try_acquire(key.clone()).unwrap();
            let task = tokio::spawn(async move {
                let mut wire = Wire::new(local);
                let mut publication = SessionEvents {
                    id: "id",
                    events: &events,
                    offered: false,
                    pending: Some(pending),
                };
                let outcome = receive(
                    &mut wire,
                    &destination,
                    &download,
                    &mut actions,
                    &peer,
                    &mut publication,
                    Duration::from_secs(60),
                )
                .await
                .unwrap();
                download.cleanup().await.unwrap();
                outcome.state
            });
            let (mut remote, _) = sender(
                remote,
                s::IntroductionFrame {
                    file_metadata: vec![file(42, 3)],
                    ..Default::default()
                },
            )
            .await;
            for _ in 0..2 {
                let Some(crate::dbus::Command::QuickSharePeer(_, reply)) = queries.recv().await
                else {
                    panic!("expected peer query");
                };
                reply
                    .send(Some(linked_peer("paired-id", "Phone", true)))
                    .unwrap();
            }
            let Some(Event::Offer(_, _, published)) = received.recv().await else {
                panic!("expected offer");
            };
            published.send(()).unwrap();
            let Some(crate::dbus::Command::QuickShareTrust(_, id, reply)) = queries.recv().await
            else {
                panic!("expected trust query");
            };
            assert_eq!(id, "paired-id");
            let revocation = watch::Sender::new(());
            let configuration = phone_configuration();
            let grant =
                crate::controller::QuickShareTrust::new(&revocation, &configuration.subscribe());
            assert!(reply.send(Some(grant)).is_ok());
            starting.await.unwrap();
            assert!(limit.try_acquire(key.clone()).is_none());
            revocation.send_replace(());
            resume_setup.send(()).unwrap();
            assert!(
                matches!(remote.packet(None).await.unwrap(), Packet::Sharing(f)
                if f.connection_response.unwrap().status == Some(Status::Reject as i32))
            );
            assert_eq!(task.await.unwrap(), "declined");
            assert!(
                queries.recv().await.is_none(),
                "trust was checked without another controller query"
            );
            assert!(limit.try_acquire(key).is_none());
            assert!(std::fs::read_dir(path).unwrap().next().is_none());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn duplex_folder_share_preserves_tree_and_pin() {
        use crate::quickshare::outbound::{self, Payload, Upload};

        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let download = fixture.0.join("Downloads");
            std::fs::create_dir_all(download.join("Photos")).unwrap();
            let source = fixture.0.join("Photos");
            std::fs::create_dir_all(source.join("2026")).unwrap();
            std::fs::write(source.join("photo.jpg"), b"abc").unwrap();
            std::fs::write(source.join("2026/photo.jpg"), b"").unwrap();
            let payload = Payload::files(
                crate::send_files::Files::open_share(
                    vec![source.to_str().unwrap().into()],
                    None,
                    || Ok(()),
                )
                .unwrap(),
            )
            .unwrap();
            let (sender, receiver) = tokio::io::duplex(64 * 1024);
            let (answer, receive_actions) = mpsc::channel(4);
            let (receive_events, mut received) = mpsc::channel(32);
            let (_receive_stop, receive_stopped) = watch::channel(false);
            let receiver = tokio::spawn(run_stream(
                receiver,
                "receive".into(),
                download.clone(),
                receive_actions,
                receive_events,
                receive_stopped,
                unknown_peer(),
            ));
            let (_send_control, send_actions) = mpsc::channel(4);
            let (send_events, mut sent) = mpsc::channel(32);
            let (_send_stop, send_stopped) = watch::channel(false);
            let sender = tokio::spawn(outbound::run_stream(
                sender,
                "send".into(),
                endpoint(),
                Upload::new(payload),
                send_actions,
                send_events,
                send_stopped,
            ));
            let Some(Event::Offer(_, offer, published)) = received.recv().await else {
                panic!("expected offer");
            };
            published.send(()).unwrap();
            answer.send(Action::Answer(true)).await.unwrap();
            receiver.await.unwrap();
            sender.await.unwrap();
            let mut states = Vec::new();
            while let Some(event) = sent.recv().await {
                if let Event::Changed(_, state, info) = event {
                    if state == "waiting" {
                        assert_eq!(
                            <&str>::try_from(&offer["pin"]).unwrap(),
                            <&str>::try_from(&info["pin"]).unwrap()
                        );
                    }
                    states.push(state);
                }
            }
            assert!(states.contains(&"waiting"));
            assert_eq!(states.last(), Some(&"done"));
            let renamed = download.join("Photos (1)");
            assert_eq!(std::fs::read(renamed.join("photo.jpg")).unwrap(), b"abc");
            assert!(std::fs::read(renamed.join("2026/photo.jpg"))
                .unwrap()
                .is_empty());
            assert!(std::fs::read_dir(download.join("Photos"))
                .unwrap()
                .next()
                .is_none());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn duplex_receiver_rename_failure_fails_the_sender() {
        use crate::quickshare::outbound::{self, Payload, Upload};

        tokio::time::timeout(Duration::from_secs(5), async {
            let fixture = Fixture::new();
            let path = fixture.0.join("Downloads");
            let source = fixture.0.join("sample.txt");
            std::fs::write(&source, b"abc").unwrap();
            let payload = Payload::files(
                crate::send_files::Files::open_share(
                    vec![source.to_str().unwrap().into()],
                    None,
                    || Ok(()),
                )
                .unwrap(),
            )
            .unwrap();
            let (sender, receiver) = tokio::io::duplex(64 * 1024);
            let (answer, receive_actions) = mpsc::channel(4);
            let (receive_events, mut received) = mpsc::channel(1);
            let (_receive_stop, receive_stopped) = watch::channel(false);
            let receiver = tokio::spawn(run_stream(
                receiver,
                "receive".into(),
                path.clone(),
                receive_actions,
                receive_events.clone(),
                receive_stopped,
                unknown_peer(),
            ));
            let (_send_control, send_actions) = mpsc::channel(4);
            let (send_events, mut sent) = mpsc::channel(32);
            let (_send_stop, send_stopped) = watch::channel(false);
            let sender = tokio::spawn(outbound::run_stream(
                sender,
                "send".into(),
                endpoint(),
                Upload::new(payload),
                send_actions,
                send_events,
                send_stopped,
            ));
            let Some(Event::Offer(_, _, published)) = received.recv().await else {
                panic!("expected offer");
            };
            // Hold the progress event so the receiver cannot process LAST yet.
            let permit = receive_events.reserve().await.unwrap();
            published.send(()).unwrap();
            answer.send(Action::Answer(true)).await.unwrap();
            let part = path.join(".sample.txt.receive.andromeda-part");
            while !part.exists() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            // Writes and fsync still work on the open fd. Publishing by name fails.
            std::fs::remove_file(part).unwrap();
            drop(permit);
            drop(receive_events);
            assert!(matches!(
                received.recv().await,
                Some(Event::Changed(_, "transferring", _))
            ));
            assert!(matches!(
                received.recv().await,
                Some(Event::Changed(_, "failed", _))
            ));
            assert!(matches!(received.recv().await, Some(Event::Finished(_))));
            receiver.await.unwrap();
            sender.await.unwrap();
            let mut terminal = None;
            while let Some(event) = sent.recv().await {
                if let Event::Changed(_, state, info) = event {
                    terminal = Some((state, info));
                }
            }
            let (state, info) = terminal.unwrap();
            assert_eq!(state, "failed");
            assert_eq!(<&str>::try_from(&info["error"]).unwrap(), "peer-canceled");
            assert!(std::fs::read_dir(path).unwrap().next().is_none());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn duplex_consent_files_decline_premature_data_and_feature_off() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mode in ["accept", "decline", "premature", "off"] {
                let fixture = Fixture::new(); let path = fixture.0.join("Downloads");
                let (local, peer) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4); let (events, mut received) = mpsc::channel(32);
                let (stop, stopped) = watch::channel(false);
                let limit = IncomingLimit::new(4);
                let key = PeerKey::Lan(std::net::Ipv4Addr::LOCALHOST);
                let (pending, _permit) = limit.try_acquire(key.clone()).unwrap();
                let link = Link { id: *b"Test", disconnected: None, pending: Some(pending), coc_limit: None };
                let task = tokio::spawn(run_link((local, link, None), "id".into(), path.clone(), actions, events, stopped, unknown_peer()));
                let (mut peer, pin) = sender(peer, s::IntroductionFrame { file_metadata: vec![file(42, 3)], ..Default::default() }).await;
                let Some(Event::Offer(_, info, published)) = received.recv().await else { panic!("expected consent") };
                published.send(()).unwrap();
                assert!(limit.try_acquire(key.clone()).is_none());
                assert!(!bool::try_from(&info["trusted"]).unwrap());
                assert!(!info.contains_key("device-id"));
                assert_eq!(<&str>::try_from(&info["device-name"]).unwrap(), "Phone");
                assert_eq!(<&str>::try_from(&info["pin"]).unwrap(), pin);
                assert!(std::fs::read_dir(&path).unwrap().next().is_none());
                match mode {
                    "accept" | "off" => {
                        commands.send(Action::Answer(true)).await.unwrap();
                        assert!(matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)));
                        assert!(limit.try_acquire(key.clone()).is_some());
                        peer.send(&file_chunk(0, b"ab", false)).await.unwrap();
                        if mode == "accept" {
                            peer.send(&file_chunk(2, b"c", true)).await.unwrap();
                            peer.send(&wire::keepalive(false)).await.unwrap();
                            assert!(matches!(peer.packet(None).await.unwrap(), Packet::Disconnected));
                            let error = peer.raw().await.unwrap_err();
                            assert_eq!(error.downcast_ref::<io::Error>().unwrap().kind(), io::ErrorKind::UnexpectedEof);
                            peer.send_raw(&vec![0; 96 * 1024]).await.unwrap();
                            drop(peer);
                        } else { stop.send_replace(true); }
                    },
                    "decline" => {
                        commands.send(Action::Answer(false)).await.unwrap();
                        assert!(matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Reject as i32)));
                    },
                    _ => { peer.send(&file_chunk(0, b"abc", true)).await.unwrap(); },
                }
                task.await.unwrap();
                assert_eq!(limit.try_acquire(key).is_some(), mode != "decline");
                let mut terminal = Vec::new();
                while let Some(event) = received.recv().await {
                    if let Event::Changed(_, state, info) = event {
                        if state != "transferring" { terminal.push((state, info)); }
                    }
                }
                assert_eq!(terminal.len(), 1);
                assert_eq!(terminal[0].0, match mode { "accept" => "done", "decline" => "declined", "off" => "canceled", _ => "failed" });
                assert!(!path.join(".escape.txt.id.andromeda-part").exists());
                if mode == "accept" {
                    assert_eq!(std::fs::read(path.join("escape.txt")).unwrap(), b"abc");
                    assert!(!fixture.0.join("escape.txt").exists());
                } else { assert!(std::fs::read_dir(path).unwrap().next().is_none()); }
            }
        }).await.unwrap();
    }
    #[tokio::test]
    async fn trusted_offers_share_acceptance_cancellation_space_and_wifi_rules() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mode in ["accept", "cancel", "space", "wifi"] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let (local, peer) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let (phone, mut queries) = mpsc::channel(1);
                let query = Peer { controller: crate::dbus::Handle(phone), address: Some("10.99.0.1".parse().unwrap()) };
                let controller = tokio::spawn(async move {
                    let count = match mode { "wifi" => 0, "space" => 1, _ => 2 };
                    for _ in 0..count {
                        let Some(crate::dbus::Command::QuickSharePeer(address, reply)) = queries.recv().await else { panic!("expected peer query"); };
                        assert_eq!(address, "10.99.0.1".parse::<IpAddr>().unwrap());
                        let _ = reply.send(Some(linked_peer("paired-id", " \u{202e}Paired\0 phone ", true)));
                    }
                    let revocation = watch::Sender::new(());
                    let configuration = phone_configuration();
                    if matches!(mode, "accept" | "cancel") {
                        let Some(crate::dbus::Command::QuickShareTrust(address, id, reply)) = queries.recv().await else { panic!("expected trust query"); };
                        assert_eq!(address, "10.99.0.1".parse::<IpAddr>().unwrap());
                        assert_eq!(id, "paired-id");
                        let grant = crate::controller::QuickShareTrust::new(&revocation, &configuration.subscribe());
                        assert!(reply.send(Some(grant)).is_ok());
                    }
                    assert!(queries.recv().await.is_none());
                });
                let task = tokio::spawn(run_stream(local, "id".into(), path.clone(), actions, events, stopped, query));
                let intro = if mode == "wifi" {
                    s::IntroductionFrame { wifi_credentials_metadata: vec![s::WifiCredentialsMetadata::default()], ..Default::default() }
                } else { s::IntroductionFrame { file_metadata: vec![file(42, if mode == "space" { i64::MAX } else { 3 })], ..Default::default() } };
                let (mut peer, pin) = if mode == "accept" {
                    let (mut peer, pin) = sender_with_paired_result(peer).await;
                    peer.send(&bwu::negotiation(EventType::UpgradePathAvailable, Some(lan_path(true)))).await.unwrap();
                    peer.sharing(&wire::paired_result()).await.unwrap();
                    send_introduction(&mut peer, intro).await;
                    (peer, pin)
                } else {
                    sender(peer, intro).await
                };
                if matches!(mode, "accept" | "cancel") {
                    let Some(Event::Offer(_, info, published)) = received.recv().await else { panic!("expected trusted offer"); };
                    // The socket must remain silent until publication is acknowledged.
                    tokio::select! { biased; _ = peer.packet(None) => panic!("Accept before IncomingTransfer"), _ = std::future::ready(()) => {} }
                    assert!(std::fs::read_dir(&path).unwrap().next().is_none());
                    published.send(()).unwrap();
                    assert!(bool::try_from(&info["trusted"]).unwrap());
                    assert_eq!(<&str>::try_from(&info["device-id"]).unwrap(), "paired-id");
                    assert_eq!(<&str>::try_from(&info["device-name"]).unwrap(), "Paired phone");
                    assert_eq!(<&str>::try_from(&info["pin"]).unwrap(), pin);
                }
                if matches!(mode, "accept" | "cancel") {
                    // No AnswerTransfer: the same accept response and writer run automatically.
                    assert!(matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)));
                    if mode == "accept" {
                        let reply = encrypted_frame(&mut peer).await.bandwidth_upgrade_negotiation.unwrap();
                        assert_eq!(reply.event_type, Some(EventType::UpgradeFailure.into()));
                        assert_eq!(reply.upgrade_path_info, Some(lan_path(true)));
                    }
                    peer.send(&file_chunk(0, b"ab", false)).await.unwrap();
                    if mode == "accept" { peer.send(&file_chunk(2, b"c", true)).await.unwrap(); }
                    else { commands.send(Action::Cancel).await.unwrap(); }
                } else {
                    let expected = if mode == "space" { Status::NotEnoughSpace } else { Status::UnsupportedAttachmentType };
                    assert!(matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(expected as i32)));
                }
                task.await.unwrap();
                controller.await.unwrap();
                let mut terminal = Vec::new();
                while let Some(event) = received.recv().await {
                    match event {
                        Event::Offer(_, _, _) => panic!("unexpected offer"),
                        Event::Changed(_, state, info) if state != "transferring" => terminal.push((state, info)),
                        _ => {},
                    }
                }
                let terminal: Vec<_> = terminal.into_iter().map(|(state, _)| state).collect();
                let expected: &[_] = match mode {
                    "wifi" | "space" => &[],
                    "accept" => &["done"],
                    _ => &["canceled"],
                };
                assert_eq!(terminal, expected);
                if mode == "accept" {
                    assert_eq!(std::fs::read(path.join("escape.txt")).unwrap(), b"abc");
                } else if mode != "wifi" { assert!(std::fs::read_dir(path).unwrap().next().is_none()); }
            }
        }).await.unwrap();
    }
    #[tokio::test]
    async fn duplex_linked_offers_require_consent_without_current_trust() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for (initially_trusted, replacement, still_linked) in [
                (false, None, true),
                (
                    true,
                    Some(linked_peer("paired-id", "Paired phone", false)),
                    true,
                ),
                (true, None, false),
                (
                    true,
                    Some(linked_peer("other-id", "Other phone", true)),
                    false,
                ),
            ] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let (local, peer) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let (phone, mut queries) = mpsc::channel(1);
                let query = Peer {
                    controller: crate::dbus::Handle(phone),
                    address: Some("10.99.0.1".parse().unwrap()),
                };
                let part = path.join(".escape.txt.id.andromeda-part");
                let controller = tokio::spawn(async move {
                    let mut answers = vec![Some(linked_peer(
                        "paired-id",
                        "Paired phone",
                        initially_trusted,
                    ))];
                    if initially_trusted {
                        answers.push(replacement);
                    }
                    for (index, answer) in answers.into_iter().enumerate() {
                        let Some(crate::dbus::Command::QuickSharePeer(address, reply)) =
                            queries.recv().await
                        else {
                            panic!("expected peer query");
                        };
                        assert_eq!(address, "10.99.0.1".parse::<IpAddr>().unwrap());
                        if index == 1 {
                            assert!(!part.exists(), "writer setup must wait for consent");
                        }
                        reply.send(answer).unwrap();
                    }
                    assert!(queries.recv().await.is_none());
                });
                let task = tokio::spawn(run_stream(
                    local,
                    "id".into(),
                    path.clone(),
                    actions,
                    events,
                    stopped,
                    query,
                ));
                let (mut peer, _) = sender(
                    peer,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, 3)],
                        ..Default::default()
                    },
                )
                .await;
                let Some(Event::Offer(_, info, published)) = received.recv().await else {
                    panic!("expected consent offer");
                };
                published.send(()).unwrap();
                assert!(!bool::try_from(&info["trusted"]).unwrap());
                if still_linked {
                    assert!(bool::try_from(&info["linked"]).unwrap());
                    assert_eq!(<&str>::try_from(&info["device-id"]).unwrap(), "paired-id");
                    assert_eq!(
                        <&str>::try_from(&info["device-name"]).unwrap(),
                        "Paired phone"
                    );
                } else {
                    assert!(!info.contains_key("linked"));
                    assert!(!info.contains_key("device-id"));
                    assert_eq!(<&str>::try_from(&info["device-name"]).unwrap(), "Phone");
                }
                assert!(matches!(
                    received.try_recv(),
                    Err(mpsc::error::TryRecvError::Empty)
                ));
                // Poll once, without a timing window: no response until AnswerTransfer.
                tokio::select! {
                    biased;
                    _ = peer.packet(None) => panic!("response before consent"),
                    _ = std::future::ready(()) => {},
                }
                commands.send(Action::Answer(true)).await.unwrap();
                assert!(
                    matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f)
                    if f.connection_response.unwrap().status == Some(Status::Accept as i32))
                );
                peer.send(&file_chunk(0, b"abc", true)).await.unwrap();
                task.await.unwrap();
                controller.await.unwrap();
                let mut terminal = Vec::new();
                while let Some(event) = received.recv().await {
                    match event {
                        Event::Offer(_, _, _) => panic!("duplicate offer"),
                        Event::Changed(_, state, _) if state != "transferring" => {
                            terminal.push(state)
                        }
                        _ => {}
                    }
                }
                assert_eq!(terminal, ["done"]);
                assert_eq!(std::fs::read(path.join("escape.txt")).unwrap(), b"abc");
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn duplex_text_url_and_wifi_rejection() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for kind in [s::text_metadata::Type::Text, s::text_metadata::Type::Url, s::text_metadata::Type::Unknown] {
                let fixture = Fixture::new(); let path = fixture.0.join("Downloads");
                let (local, peer) = tokio::io::duplex(64 * 1024);
                let (commands, actions) = mpsc::channel(4); let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let task = tokio::spawn(run_stream(local, "id".into(), path.clone(), actions, events, stopped, unknown_peer()));
                let intro = if kind == s::text_metadata::Type::Unknown {
                    s::IntroductionFrame { wifi_credentials_metadata: vec![s::WifiCredentialsMetadata::default()], ..Default::default() }
                } else { s::IntroductionFrame { text_metadata: vec![s::TextMetadata { payload_id: Some(42), size: Some(3), r#type: Some(kind.into()), ..Default::default() }], ..Default::default() } };
                let (mut peer, _) = sender(peer, intro).await;
                if kind != s::text_metadata::Type::Unknown {
                    let Some(Event::Offer(_, _, published)) = received.recv().await else { panic!("expected offer") };
                    published.send(()).unwrap();
                    commands.send(Action::Answer(true)).await.unwrap();
                    assert!(matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::Accept as i32)));
                    let mut frame = file_chunk(0, b"abc", true);
                    frame.v1.as_mut().unwrap().payload_transfer.as_mut().unwrap().payload_header.as_mut().unwrap().r#type = Some(PayloadType::Bytes.into());
                    peer.send(&frame).await.unwrap();
                } else {
                    assert!(matches!(peer.packet(None).await.unwrap(), Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::UnsupportedAttachmentType as i32)));
                }
                task.await.unwrap();
                let mut terminal = Vec::new();
                while let Some(event) = received.recv().await {
                    match event {
                        Event::Offer(_, _, _) => panic!("unexpected consent"),
                        Event::Changed(_, state, info) if state != "transferring" => terminal.push((state, info)),
                        _ => {},
                    }
                }
                if kind == s::text_metadata::Type::Unknown {
                    assert!(terminal.is_empty(), "unsupported pre-offer sessions stay silent");
                } else {
                    assert_eq!(terminal.len(), 1);
                    assert_eq!(terminal[0].0, "done"); assert_eq!(<&str>::try_from(&terminal[0].1["text"]).unwrap(), "abc");
                }
                assert!(!path.exists());
            }
        }).await.unwrap();
    }
    #[tokio::test]
    async fn duplex_no_space_is_reported_before_publishing_an_offer() {
        tokio::time::timeout(Duration::from_secs(5), async {
            for mkdir_fails in [false, true] {
                let fixture = Fixture::new();
                let path = fixture.0.join("Downloads");
                let destination = super::super::download::Destination::from(path.clone());
                let (destination, size) = if mkdir_fails {
                    (destination.with_mkdir_error(libc::ENOSPC), 3)
                } else {
                    (destination, i64::MAX)
                };
                let (local, peer) = tokio::io::duplex(64 * 1024);
                let (_commands, actions) = mpsc::channel(4);
                let (events, mut received) = mpsc::channel(32);
                let (_stop, stopped) = watch::channel(false);
                let task = tokio::spawn(run_stream(
                    local, "id".into(), destination, actions, events, stopped, unknown_peer(),
                ));
                let (mut peer, _) = sender(
                    peer,
                    s::IntroductionFrame {
                        file_metadata: vec![file(42, size)],
                        ..Default::default()
                    },
                )
                .await;
                assert!(matches!(
                    peer.packet(None).await.unwrap(),
                    Packet::Sharing(f) if f.connection_response.unwrap().status == Some(Status::NotEnoughSpace.into())
                ));
                task.await.unwrap();
                assert!(matches!(received.recv().await, Some(Event::Finished(_))));
                assert!(received.recv().await.is_none());
                if mkdir_fails {
                    assert!(!path.exists());
                } else {
                    assert!(std::fs::read_dir(path).unwrap().next().is_none());
                }
            }
        })
        .await
        .unwrap();
    }
}
