use crate::{
    app::{self, PhoneAction},
    callers::Callers,
    dbus::{Action, Command, Device, Handle, QuickSharePeer, View},
    devices::{Trusted, MAX_PAIRED},
    features::{self, battery::Battery, notifications::Notifications, sftp, telephony::Telephony},
    lan,
    link::{self, Credentials, Link},
    pairing::{self, Direction, Pairing, Received},
    quickshare::linked,
    state::{State, Store},
    tray::{Tray, APP_ID},
    Result,
};
use andromeda_connect_proto::Packet;
use std::{
    collections::{BTreeMap, BTreeSet},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::{
    io::BufReader,
    sync::{mpsc, watch},
    task::{AbortHandle, JoinSet},
    time::Instant,
};
use zbus::{fdo, object_server::SignalEmitter, Connection};

const MAX_UNPAIRED_LINKS: usize = 16;
// Only IPv4 identity through a current, certificate-pinned phone link can
// authorize an offer. Real IPv6 links do not authorize IPv4 Quick Share peers.
fn quick_share_match(
    phone_enabled: bool,
    trust: Option<&Trusted>,
    link_address: Option<SocketAddr>,
    peer: IpAddr,
) -> Option<QuickSharePeer> {
    fn ipv4(address: IpAddr) -> Option<Ipv4Addr> {
        match address {
            IpAddr::V4(v4) => Some(v4),
            IpAddr::V6(v6) => v6.to_ipv4_mapped(),
        }
    }
    if !phone_enabled {
        return None;
    }
    let trust = trust?;
    (ipv4(link_address?.ip())? == ipv4(peer)?).then(|| QuickSharePeer {
        id: trust.id.clone(),
        name: trust.name.clone(),
        trusted: trust.quick_share_trusted,
    })
}

pub struct QuickShareTrust {
    revocation: watch::Receiver<()>,
    configuration: watch::Receiver<State>,
}

impl QuickShareTrust {
    pub(crate) fn new(
        revocation: &watch::Sender<()>,
        configuration: &watch::Receiver<State>,
    ) -> Self {
        Self {
            revocation: revocation.subscribe(),
            configuration: configuration.clone(),
        }
    }

    pub fn is_valid(&self) -> bool {
        // The feature switch takes effect even before the controller handles the update.
        self.configuration
            .borrow()
            .features
            .iter()
            .any(|f| f == "phone")
            && matches!(self.revocation.has_changed(), Ok(false))
    }
}

struct Live {
    generation: u64,
    abort: AbortHandle,
    send: mpsc::Sender<Packet>,
    certificate: Vec<u8>,
    address: Option<std::net::SocketAddr>,
    local_address: Option<SocketAddr>,
    uploads: watch::Sender<()>,
    quick_share_trust: watch::Sender<()>,
    payloads: BTreeMap<String, (u64, AbortHandle)>,
}
struct Entry {
    device: Device,
    trust: Option<Trusted>,
    live: Option<Live>,
    pairing: Pairing,
    battery: Battery,
    notifications: Notifications,
    calls: Telephony,
    started: bool,
    pair_key: String,
    files: Option<sftp::Pending>,
}
impl Entry {
    fn revoke_quick_share_trust(&self) {
        if let Some(live) = &self.live {
            // Existing grants see a new version. Future grants subscribe at that version.
            live.quick_share_trust.send_replace(());
        }
    }

    fn mount_files(&mut self) -> fdo::Result<sftp::Receiver> {
        if self.trust.is_none() || self.live.is_none() {
            return Err(failed("not connected"));
        }
        if self
            .files
            .as_ref()
            .is_some_and(|pending| pending.deadline <= Instant::now())
        {
            self.files
                .take()
                .unwrap()
                .finish(Err("phone did not answer"));
        }
        if let Some(pending) = &self.files {
            return Ok(pending.subscribe());
        }
        self.live
            .as_ref()
            .unwrap()
            .send
            .try_send(features::packet(
                "sftp.request",
                serde_json::json!({"startBrowsing":true}),
            ))
            .map_err(|_| failed("not connected"))?;
        let pending = sftp::Pending::new();
        let receiver = pending.subscribe();
        self.files = Some(pending);
        Ok(receiver)
    }

    fn files_packet(&mut self, packet: &Packet) {
        if !sftp::is_answer(packet) {
            return;
        }
        if let Some(pending) = self.files.take() {
            let answer = if Instant::now() >= pending.deadline {
                Err("phone did not answer")
            } else {
                self.live
                    .as_ref()
                    .and_then(|live| live.address)
                    .ok_or("not connected")
                    .and_then(|address| sftp::validate(packet, address.ip()))
            };
            pending.finish(answer);
        }
    }

    fn verification_key(&self, credentials: Option<&Credentials>) -> Result<String> {
        match (&self.pairing.pending, &self.live, credentials) {
            (Some(request), Some(live), Some(ours)) => {
                pairing::verification_key(ours.cert.as_ref(), &live.certificate, request.timestamp)
            }
            _ => Ok(String::new()),
        }
    }

    fn request_pair(
        &mut self,
        credentials: Option<&Credentials>,
        timestamp: u64,
        time: Instant,
    ) -> fdo::Result<String> {
        self.pairing.expire(time);
        if self.trust.is_some() || self.live.is_none() {
            return Err(failed("pairing requires a linked unpaired device"));
        }
        let credentials = credentials.ok_or_else(|| failed("verification key unavailable"))?;
        self.pairing
            .request(timestamp, time)
            .map_err(|_| failed("pairing already pending"))?;
        let result = self
            .verification_key(Some(credentials))
            .map_err(|_| failed("verification key unavailable"))
            .and_then(|key| {
                self.send(true, timestamp)?;
                Ok(key)
            });
        if result.is_err() {
            self.pairing.pending = None;
        }
        result
    }

    fn reject_pair_key(&mut self, expected_key: &str) -> fdo::Result<()> {
        let current = self.device.view().verification_key;
        if self.pairing.pending.is_none() || current.is_empty() || current != expected_key {
            return Err(failed("request changed"));
        }
        self.reject_pair()
    }

    fn reject_pair(&mut self) -> fdo::Result<()> {
        if self.pairing.pending.is_none() {
            return Err(failed("no pending request"));
        }
        self.send(false, 0)?;
        self.pairing.pending = None;
        Ok(())
    }

    fn send(&self, pair: bool, timestamp: u64) -> fdo::Result<()> {
        self.live
            .as_ref()
            .ok_or_else(|| failed("device is offline"))?
            .send
            .try_send(pairing::pair_packet(pair, timestamp))
            .map_err(|_| failed("link is busy or closed"))
    }
    fn clear_link(&mut self) {
        self.files = None;
        if let Some(live) = self.live.take() {
            live.abort.abort();
            for (_, (_, abort)) in live.payloads {
                abort.abort();
            }
        }
        self.pairing.pending = None;
    }
}
fn failed(message: &str) -> fdo::Error {
    fdo::Error::Failed(message.into())
}
fn storage_error() -> fdo::Error {
    tracing::error!("could not persist device trust");
    failed("could not persist device trust")
}
struct Event {
    id: String,
    generation: u64,
    packet: Option<Packet>,
}
pub struct Controller {
    connection: Connection,
    callers: Callers,
    store: Store,
    handle: Handle,
    devices: BTreeMap<String, Entry>,
    last_outgoing_pair: BTreeMap<String, u64>,
    credentials: Option<Credentials>,
    tasks: JoinSet<()>,
    generation: u64,
    connected: watch::Sender<BTreeSet<String>>,
    paired: watch::Sender<BTreeSet<String>>,
    refresh: watch::Sender<u64>,
    events_tx: mpsc::Sender<Event>,
    events: mpsc::Receiver<Event>,
    links: mpsc::Receiver<Link>,
    recent_requests: BTreeMap<String, Instant>,
    tray: Tray,
    phone_enabled: bool,
    app_owned: bool,
    app_active: std::sync::Arc<std::sync::atomic::AtomicBool>,
    errors: std::sync::Arc<std::sync::RwLock<std::collections::HashMap<String, String>>>,
    icons_tx: mpsc::Sender<Icon>,
    icons: mpsc::Receiver<Icon>,
}
struct Icon {
    id: String,
    generation: u64,
    remote: String,
    revision: u64,
    bytes: Option<Vec<u8>>,
}
impl Controller {
    pub async fn new(
        connection: Connection,
        callers: Callers,
        store: Store,
        handle: Handle,
        errors: std::sync::Arc<std::sync::RwLock<std::collections::HashMap<String, String>>>,
    ) -> Result<Self> {
        let (connected, _) = watch::channel(BTreeSet::new());
        let (paired, _) = watch::channel(BTreeSet::new());
        let (refresh, _) = watch::channel(0);
        let (events_tx, events) = mpsc::channel(64);
        let (_, links) = mpsc::channel(16);
        let (icons_tx, icons) = mpsc::channel(64);
        let mut controller = Self {
            tray: Tray::new(connection.clone()),
            phone_enabled: false,
            app_owned: false,
            app_active: Default::default(),
            errors,
            icons_tx,
            icons,
            connection,
            callers,
            store,
            handle,
            devices: BTreeMap::new(),
            last_outgoing_pair: BTreeMap::new(),
            credentials: None,
            tasks: JoinSet::new(),
            generation: 0,
            connected,
            paired,
            refresh,
            events_tx,
            events,
            links,
            recent_requests: BTreeMap::new(),
        };
        for (_, trust) in controller.store.load_devices()? {
            controller.add_offline(trust).await?;
        }
        Ok(controller)
    }
    async fn app_error(&self, taken: bool) -> Result<()> {
        let errors = {
            let mut errors = self.errors.write().unwrap();
            let old = errors.clone();
            if taken {
                errors.insert("phone-app".into(), "name taken".into());
            } else {
                errors.remove("phone-app");
            }
            if old == *errors {
                return Ok(());
            }
            errors.clone()
        };
        fdo::Properties::properties_changed(
            &SignalEmitter::new(&self.connection, crate::ROOT)?,
            "org.gnome.Andromeda.Connect1".try_into()?,
            std::collections::HashMap::from([("Errors", zbus::Variant::from(errors))]),
            std::borrow::Cow::Borrowed(&[]),
        )
        .await?;
        Ok(())
    }
    async fn reconcile_app(&mut self) -> Result<()> {
        if !self.phone_enabled {
            self.app_active
                .store(false, std::sync::atomic::Ordering::Relaxed);
            self.tray.active = false;
            self.tray.clear().await;
            if self.app_owned {
                self.connection.release_name(APP_ID).await?;
                self.connection
                    .object_server()
                    .remove::<app::App, _>(app::PATH)
                    .await?;
                self.app_owned = false;
            }
            self.app_error(false).await?;
        } else if !self.app_owned {
            self.connection
                .object_server()
                .at(
                    app::PATH,
                    app::App {
                        handle: self.handle.clone(),
                        active: self.app_active.clone(),
                    },
                )
                .await?;
            match self
                .connection
                .request_name_with_flags(APP_ID, fdo::RequestNameFlags::DO_NOT_QUEUE)
                .await
            {
                Ok(fdo::RequestNameReply::PrimaryOwner | fdo::RequestNameReply::AlreadyOwner) => {
                    self.app_owned = true;
                    self.tray.active = true;
                    self.app_active
                        .store(true, std::sync::atomic::Ordering::Relaxed);
                    self.app_error(false).await?;
                    // Reclaiming the name after migration also restores current
                    // alerts that arrived while another daemon owned the app.
                    for (id, entry) in &self.devices {
                        if entry.live.is_some() && entry.trust.is_some() {
                            for record in &entry.notifications.live {
                                self.tray.queue(&record.notification);
                            }
                            if let Some(n) = entry
                                .battery
                                .notification(id, &entry.device.view().display_name())
                            {
                                self.tray.queue(&n);
                            }
                            if let Some(n) = entry.calls.notification(id) {
                                self.tray.queue(&n);
                            }
                        }
                        if !entry.pair_key.is_empty()
                            && entry.pairing.pending.as_ref().is_some_and(|r| {
                                r.direction == Direction::Incoming && r.deadline > Instant::now()
                            })
                        {
                            self.tray
                                .post(&app::pair_request(
                                    id,
                                    &entry.device.view().display_name(),
                                    &entry.pair_key,
                                ))
                                .await;
                        }
                    }
                }
                Ok(_) | Err(zbus::Error::NameTaken) => {
                    self.connection
                        .object_server()
                        .remove::<app::App, _>(app::PATH)
                        .await?;
                    self.app_error(true).await?;
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }
    fn start_features(&mut self, id: &str) {
        let entry = self.devices.get_mut(id).unwrap();
        if let Some(live) = &entry.live {
            for kind in ["notification.request", "battery.request"] {
                let _ = live
                    .send
                    .try_send(features::packet(kind, serde_json::json!({"request":true})));
            }
            // KDE Connect has no end-of-snapshot marker. Only the initial response
            // window accepts silent notifications; later unsolicited ones are ignored.
            entry.notifications.requested_until = Some(Instant::now() + Duration::from_secs(10));
            entry.started = true;
        }
    }
    async fn reset_features(&mut self, id: &str) -> Result<()> {
        let Some(entry) = self.devices.get_mut(id) else {
            return Ok(());
        };
        let had_call = entry.calls.current.is_some();
        if let Some(live) = &mut entry.live {
            for (_, (_, abort)) in std::mem::take(&mut live.payloads) {
                abort.abort();
            }
        }
        entry.files = None;
        entry.battery = Battery::default();
        for record in entry.notifications.live.drain(..) {
            self.tray.remove(&record.notification.id).await;
        }
        entry.notifications = Notifications::default();
        entry.calls = Telephony::default();
        entry.started = false;
        if had_call {
            let path = entry.device.path().try_into()?;
            if let Some(emitter) = self.callers.shell_emitter(&self.connection, path).await {
                Device::call_state(&emitter, "idle", "").await?;
            }
        }
        // Pair-request remains until its pending request resolves (including expiry).
        if !entry.pair_key.is_empty() && entry.pairing.pending.is_some() {
            // Only clear feature notifications here; publish handles the pairing alert.
            for remote in ["call", "battery-low"] {
                self.tray.remove(&format!("{id}|{remote}")).await;
            }
        } else {
            self.tray.clear_device(id).await;
            entry.pair_key.clear();
        }
        Ok(())
    }
    async fn phone_action(&mut self, id: &str, action: PhoneAction, app: bool) -> fdo::Result<()> {
        let reject = || {
            if app {
                app::invalid()
            } else {
                failed("device is not paired and linked")
            }
        };
        let entry = self.devices.get_mut(id).ok_or_else(reject)?;
        let live = entry
            .live
            .as_ref()
            .filter(|_| entry.trust.is_some() && self.phone_enabled)
            .ok_or_else(reject)?;
        let close = if let PhoneAction::Close(remote) = &action {
            Some(remote.clone())
        } else {
            None
        };
        let packet = match action {
            PhoneAction::Ring => features::findmyphone::ring(),
            PhoneAction::Mute => features::packet("telephony.request_mute", serde_json::json!({})),
            PhoneAction::Close(remote) => {
                if entry
                    .notifications
                    .live
                    .iter()
                    .any(|r| r.remote == remote && !r.clearable)
                {
                    return Err(app::invalid());
                }
                features::packet("notification.request", serde_json::json!({"cancel":remote}))
            }
            PhoneAction::Reply(reply, text) => {
                if !entry
                    .notifications
                    .live
                    .iter()
                    .any(|r| r.reply.as_deref() == Some(&reply))
                {
                    return Err(app::invalid());
                }
                features::packet(
                    "notification.reply",
                    serde_json::json!({"requestReplyId":reply,"message":text}),
                )
            }
            PhoneAction::Activate(remote, action) => {
                if !entry
                    .notifications
                    .live
                    .iter()
                    .any(|r| r.remote == remote && r.actions.contains(&action))
                {
                    return Err(app::invalid());
                }
                features::packet(
                    "notification.action",
                    serde_json::json!({"key":remote,"action":action}),
                )
            }
        };
        live.send
            .try_send(packet)
            .map_err(|_| failed("link is busy or closed"))?;
        if let Some(remote) = close {
            let notification = entry.notifications.remove(&remote);
            if let Some((_, abort)) = entry.live.as_mut().unwrap().payloads.remove(&remote) {
                abort.abort();
            }
            if let Some(record) = notification {
                self.tray.remove(&record.notification.id).await;
            } else {
                self.tray.remove(&format!("{id}|{remote}")).await;
            }
        }
        Ok(())
    }
    async fn feature_packet(&mut self, id: &str, packet: Packet) -> Result<()> {
        let entry = self.devices.get_mut(id).unwrap();
        match packet.packet_type.as_str() {
            "kdeconnect.sftp" => entry.files_packet(&packet),
            "kdeconnect.notification" => {
                if packet.body.get("isCancel").and_then(|v| v.as_bool()) == Some(true) {
                    if let Some(remote) = packet.body.get("id").and_then(|v| v.as_str()) {
                        if let Some(old) = entry.notifications.remove(remote) {
                            self.tray.remove(&old.notification.id).await;
                        }
                        if let Some((_, abort)) =
                            entry.live.as_mut().unwrap().payloads.remove(remote)
                        {
                            abort.abort();
                        }
                    }
                } else if let Some(update) =
                    entry.notifications.receive(&packet, id, Instant::now())
                {
                    let live = entry.live.as_mut().unwrap();
                    for old in update.removed {
                        if let Some((_, abort)) = live.payloads.remove(&old.remote) {
                            abort.abort();
                        }
                        if old.notification.id != update.record.notification.id {
                            self.tray.remove(&old.notification.id).await;
                        }
                    }
                    self.tray.queue(&update.record.notification);
                    if let Some(((size, port), mut address)) =
                        features::notifications::payload(&packet)
                            .zip(live.address)
                            .filter(|_| live.payloads.len() < 4 && self.tray.active)
                    {
                        address.set_port(port);
                        let credentials = self.credentials.as_ref().unwrap().clone();
                        let pin = live.certificate.clone();
                        let sender = self.icons_tx.clone();
                        let id = id.to_owned();
                        let remote = update.record.remote;
                        let revision = update.record.revision;
                        let generation = live.generation;
                        let task_remote = remote.clone();
                        let abort = self.tasks.spawn(async move {
                            let bytes =
                                link::download(address, &credentials, &pin, size).await.ok();
                            let _ = sender
                                .send(Icon {
                                    id,
                                    generation,
                                    remote: task_remote,
                                    revision,
                                    bytes,
                                })
                                .await;
                        });
                        live.payloads.insert(remote, (revision, abort));
                    }
                }
            }
            "kdeconnect.battery" => {
                if let Some(notification) =
                    entry
                        .battery
                        .receive(&packet, id, &entry.device.view().display_name())
                {
                    if let Some(n) = notification {
                        self.tray.queue(&n);
                    } else {
                        self.tray.remove(&format!("{id}|battery-low")).await;
                    }
                    self.publish(id).await?;
                }
            }
            "kdeconnect.telephony" => {
                if let Some(notification) = entry.calls.receive(&packet, id) {
                    if let Some(n) = notification {
                        self.tray.queue(&n);
                    } else {
                        self.tray.remove(&format!("{id}|call")).await;
                    }
                    let (state, contact) = entry.calls.state();
                    let path = entry.device.path().try_into()?;
                    if let Some(emitter) = self.callers.shell_emitter(&self.connection, path).await
                    {
                        Device::call_state(&emitter, state, contact).await?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
    fn icon(&mut self, icon: Icon) {
        let Some(entry) = self.devices.get_mut(&icon.id).filter(|e| e.trust.is_some()) else {
            return;
        };
        let Some(live) = entry
            .live
            .as_mut()
            .filter(|live| live.generation == icon.generation)
        else {
            return;
        };
        if !live
            .payloads
            .get(&icon.remote)
            .is_some_and(|(revision, _)| *revision == icon.revision)
        {
            return;
        }
        live.payloads.remove(&icon.remote);
        if let Some(record) = entry
            .notifications
            .live
            .iter_mut()
            .find(|r| r.remote == icon.remote && r.revision == icon.revision)
        {
            if let Some(bytes) = icon
                .bytes
                .filter(|_| self.tray.contains(&record.notification.id))
            {
                record.notification.icon(bytes);
                self.tray.queue(&record.notification);
            }
        }
    }
    fn publish_paired(&self) {
        self.paired.send_replace(
            self.devices
                .iter()
                .filter(|(_, entry)| entry.trust.is_some())
                .map(|(id, _)| id.clone())
                .collect(),
        );
    }
    async fn add_offline(&mut self, trust: Trusted) -> Result<()> {
        let view = View {
            id: trust.id.clone(),
            name: trust.name.clone(),
            kind: trust.kind.clone(),
            paired: true,
            quick_share_trusted: trust.quick_share_trusted,
            reachable: false,
            verification_key: String::new(),
            pair_state: String::new(),
            battery: features::battery::UNKNOWN,
        };
        let device = Device::new(view, self.handle.clone());
        self.connection
            .object_server()
            .at(device.path(), device.clone())
            .await?;
        self.devices.insert(
            trust.id.clone(),
            Entry {
                device,
                trust: Some(trust),
                live: None,
                pairing: Pairing::default(),
                battery: Battery::default(),
                notifications: Notifications::default(),
                calls: Telephony::default(),
                started: false,
                pair_key: String::new(),
                files: None,
            },
        );
        self.publish_paired();
        Ok(())
    }
    async fn publish(&mut self, id: &str) -> Result<()> {
        let connected = self
            .devices
            .get(id)
            .is_some_and(|e| e.live.is_some() && e.trust.is_some());
        if !connected {
            self.reset_features(id).await?;
        }
        if connected && !self.devices[id].started {
            self.start_features(id);
        }
        let Some(entry) = self.devices.get_mut(id) else {
            return Ok(());
        };
        let mut view = entry.device.view();
        view.battery = entry.battery.state;
        view.paired = entry.trust.is_some();
        view.quick_share_trusted = entry.trust.as_ref().is_some_and(|t| t.quick_share_trusted);
        view.reachable = entry.live.is_some();
        view.pair_state = entry.pairing.state().into();
        view.verification_key = entry.verification_key(self.credentials.as_ref())?;
        entry.device.publish(&self.connection, view.clone()).await?;
        let pair_key = if entry
            .pairing
            .pending
            .as_ref()
            .is_some_and(|r| r.direction == Direction::Incoming)
        {
            view.verification_key.clone()
        } else {
            String::new()
        };
        if pair_key != entry.pair_key {
            entry.pair_key = pair_key.clone();
            if pair_key.is_empty() {
                self.tray.remove(&format!("{id}|pair-request")).await;
            } else {
                self.tray
                    .post(&app::pair_request(id, &view.display_name(), &pair_key))
                    .await;
            }
        }
        if !view.paired && !view.reachable {
            self.connection
                .object_server()
                .remove::<Device, _>(entry.device.path())
                .await?;
            self.devices.remove(id);
        }
        self.connected.send_replace(
            self.devices
                .iter()
                .filter(|(_, entry)| entry.live.is_some())
                .map(|(id, _)| id.clone())
                .collect(),
        );
        Ok(())
    }
    async fn configure(&mut self, state: &State, kind: &str) -> Result<()> {
        self.phone_enabled = state.features.iter().any(|f| f == "phone");
        for entry in self.devices.values() {
            entry.revoke_quick_share_trust();
        }
        self.reconcile_app().await?;
        self.tasks.abort_all();
        while self.tasks.join_next().await.is_some() {}
        let ids: Vec<_> = self.devices.keys().cloned().collect();
        for id in ids {
            self.devices.get_mut(&id).unwrap().clear_link();
            self.publish(&id).await?;
        }
        while self.events.try_recv().is_ok() {}
        self.credentials = None;
        let (links_tx, links) = mpsc::channel(16);
        self.links = links;
        if state.features.iter().any(|feature| feature == "phone") {
            let credentials = self.store.credentials()?;
            self.credentials = Some(credentials.clone());
            let config = lan::Config {
                identity: lan::our_identity(
                    state.device_id.clone().ok_or("missing device id")?,
                    state.device_name.clone(),
                    kind.into(),
                ),
                credentials,
            };
            let connected = self.connected.subscribe();
            let paired = self.paired.subscribe();
            let refresh = self.refresh.subscribe();
            let refresh_tx = self.refresh.clone();
            self.tasks.spawn(async move {
                if lan::run(config, links_tx, connected, paired, refresh, refresh_tx)
                    .await
                    .is_err()
                {
                    tracing::warn!("Connect LAN service stopped");
                }
            });
        }
        Ok(())
    }
    async fn link_up(&mut self, link: Link) -> Result<()> {
        let id = link.identity.device_id.clone();
        let pin = self
            .devices
            .get(&id)
            .and_then(|entry| entry.trust.as_ref())
            .map(Trusted::der)
            .transpose()?;
        if link::check_peer(&link.identity, &link.certificate, pin.as_deref()).is_err() {
            return Ok(());
        }
        let paired = pin.is_some();
        if self.devices.get(&id).is_some_and(|entry| {
            entry.pairing.pending.is_some()
                && entry
                    .live
                    .as_ref()
                    .is_some_and(|live| live.certificate != link.certificate.as_ref())
        }) {
            return Ok(());
        }
        if !paired
            && !self
                .devices
                .get(&id)
                .is_some_and(|entry| entry.live.is_some())
            && self
                .devices
                .values()
                .filter(|entry| entry.trust.is_none() && entry.live.is_some())
                .count()
                >= MAX_UNPAIRED_LINKS
        {
            return Ok(());
        }
        let view = View {
            id: id.clone(),
            name: link.identity.device_name,
            kind: link.identity.device_type,
            paired,
            quick_share_trusted: self
                .devices
                .get(&id)
                .and_then(|e| e.trust.as_ref())
                .is_some_and(|t| t.quick_share_trusted),
            reachable: true,
            verification_key: String::new(),
            pair_state: String::new(),
            battery: features::battery::UNKNOWN,
        };
        if !self.devices.contains_key(&id) {
            let device = Device::new(view.clone(), self.handle.clone());
            self.connection
                .object_server()
                .at(device.path(), device.clone())
                .await?;
            self.devices.insert(
                id.clone(),
                Entry {
                    device,
                    trust: None,
                    live: None,
                    pairing: Pairing::default(),
                    battery: Battery::default(),
                    notifications: Notifications::default(),
                    calls: Telephony::default(),
                    started: false,
                    pair_key: String::new(),
                    files: None,
                },
            );
        }
        self.reset_features(&id).await?;
        self.tray.clear_device(&id).await;
        let entry = self.devices.get_mut(&id).unwrap();
        entry.pair_key.clear();
        entry.clear_link();
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        let events = self.events_tx.clone();
        let peer_id = id.clone();
        let (send, rx) = mpsc::channel(16);
        let abort = self.tasks.spawn(async move {
            run_link(link.stream, rx, events, peer_id, generation).await;
        });
        entry.live = Some(Live {
            generation,
            abort,
            send,
            certificate: link.certificate.as_ref().to_vec(),
            address: link.address,
            local_address: link.local_address,
            uploads: watch::Sender::new(()),
            quick_share_trust: watch::Sender::new(()),
            payloads: BTreeMap::new(),
        });
        entry.device.publish(&self.connection, view).await?;
        self.publish(&id).await
    }
    fn trust(&mut self, id: &str) -> fdo::Result<()> {
        if self
            .devices
            .values()
            .filter(|entry| entry.trust.is_some())
            .count()
            >= MAX_PAIRED
        {
            return Err(failed("paired device limit reached"));
        }
        let entry = self
            .devices
            .get_mut(id)
            .ok_or_else(|| failed("unknown device"))?;
        let live = entry
            .live
            .as_ref()
            .ok_or_else(|| failed("device is offline"))?;
        let view = entry.device.view();
        let trust = Trusted {
            id: id.into(),
            name: view.name,
            kind: view.kind,
            certificate: pem::encode(&pem::Pem::new("CERTIFICATE", live.certificate.clone())),
            quick_share_trusted: false,
        };
        self.store
            .save_device(&trust)
            .map_err(|_| storage_error())?;
        entry.trust = Some(trust);
        entry.pairing.pending = None;
        self.publish_paired();
        Ok(())
    }
    fn untrust(&mut self, id: &str) -> fdo::Result<()> {
        self.store.remove_device(id).map_err(|_| storage_error())?;
        if let Some(entry) = self.devices.get_mut(id) {
            entry.revoke_quick_share_trust();
            if let Some(live) = &entry.live {
                live.uploads.send_replace(());
            }
            entry.trust = None;
            entry.pairing.pending = None;
        }
        self.publish_paired();
        Ok(())
    }
    fn request_pair(&mut self, id: &str, now: u64, time: Instant) -> fdo::Result<String> {
        let entry = self
            .devices
            .get_mut(id)
            .ok_or_else(|| failed("unknown device"))?;
        // Keep the previous timestamp even when a disconnect removes the device entry.
        // Use the wall clock again if the previous timestamp has drifted too far ahead.
        let timestamp = self
            .last_outgoing_pair
            .get(id)
            .and_then(|last| last.checked_add(1))
            .filter(|next| (now..=now.saturating_add(60)).contains(next))
            .unwrap_or(now);
        let key = entry.request_pair(self.credentials.as_ref(), timestamp, time)?;
        self.last_outgoing_pair.insert(id.into(), timestamp);
        Ok(key)
    }
    async fn action(&mut self, id: &str, action: Action) -> fdo::Result<()> {
        let entry = self
            .devices
            .get_mut(id)
            .ok_or_else(|| failed("unknown device"))?;
        entry.pairing.expire(Instant::now());
        match action {
            Action::QuickShareTrust(trusted) => {
                let mut trust = entry
                    .trust
                    .clone()
                    .ok_or_else(|| fdo::Error::AccessDenied("device is not paired".into()))?;
                if trust.quick_share_trusted != trusted {
                    trust.quick_share_trusted = trusted;
                    self.store
                        .save_device(&trust)
                        .map_err(|_| storage_error())?;
                    if !trusted {
                        entry.revoke_quick_share_trust();
                    }
                    entry.trust = Some(trust);
                }
            }
            Action::Reject => entry.reject_pair()?,
            Action::RejectKey(key) => entry.reject_pair_key(&key)?,
            Action::Accept(key) => {
                let timestamp = entry
                    .pairing
                    .incoming_timestamp()
                    .map_err(|_| failed("no pending request"))?;
                // The key binds the approval to the certificate and timestamp the user saw.
                let current = entry.device.view().verification_key;
                if current.is_empty() || current != key {
                    return Err(failed("verification key changed"));
                }
                // Check the clocks again if the user waited before accepting.
                if pairing::unix_seconds().abs_diff(timestamp) > 1800 {
                    return Err(failed("device clocks are out of sync"));
                }
                self.trust(id)?;
                self.devices[id].send(true, timestamp)?;
            }
            Action::Ring => {
                return self.phone_action(id, PhoneAction::Ring, false).await;
            }
            Action::Phone(action) => return self.phone_action(id, action, true).await,
            Action::Unpair => {
                if entry.live.is_some() {
                    let _ = entry.send(false, 0);
                }
                self.untrust(id)?;
            }
        }
        Ok(())
    }
    async fn event(&mut self, event: Event) -> Result<()> {
        let Some(entry) = self.devices.get_mut(&event.id).filter(|entry| {
            entry
                .live
                .as_ref()
                .is_some_and(|live| live.generation == event.generation)
        }) else {
            return Ok(());
        };
        let Some(packet) = event.packet else {
            entry.clear_link();
            return self.publish(&event.id).await;
        };
        if packet.packet_type != "kdeconnect.pair" {
            if entry.trust.is_some() {
                self.feature_packet(&event.id, packet).await?;
            }
            return Ok(());
        }
        let time = Instant::now();
        self.recent_requests
            .retain(|_, last| time.duration_since(*last) < Duration::from_secs(5));
        let incoming_request = packet.body.get("pair").and_then(|v| v.as_bool()) == Some(true)
            && entry.trust.is_none()
            && !entry
                .pairing
                .pending
                .as_ref()
                .is_some_and(|r| r.direction == Direction::Outgoing);
        if incoming_request
            && !self.recent_requests.contains_key(&event.id)
            && self.recent_requests.len() >= 64
        {
            return Ok(());
        }
        entry.pairing.last_incoming = self.recent_requests.get(&event.id).copied();
        let received = entry.pairing.receive(
            &packet,
            entry.trust.is_some(),
            pairing::unix_seconds(),
            Instant::now(),
        );
        if let Some(last) = entry.pairing.last_incoming {
            self.recent_requests.insert(event.id.clone(), last);
        }
        match received {
            Received::Confirmed => {
                if self.trust(&event.id).is_err() {
                    let _ = self.devices[&event.id].send(false, 0);
                }
            }
            Received::Unpaired => {
                self.untrust(&event.id)?;
            }
            Received::Reject => {
                let _ = entry.send(false, 0);
                entry.pairing.pending = None;
            }
            Received::AlreadyPaired => {
                let _ = entry.send(true, pairing::unix_seconds());
            }
            Received::Ignore | Received::Requested => {}
        }
        self.publish(&event.id).await?;
        if received == Received::Requested {
            let device = &self.devices[&event.id].device;
            Device::pair_requested(
                &SignalEmitter::new(&self.connection, device.path())?,
                &device.view().verification_key,
            )
            .await?;
        }
        Ok(())
    }
    fn mount_files(&mut self, id: &str) -> fdo::Result<sftp::Receiver> {
        if !self.phone_enabled {
            return Err(failed("not connected"));
        }
        self.devices
            .get_mut(id)
            .ok_or_else(|| failed("not connected"))?
            .mount_files()
    }
    fn quick_share_peer(&self, peer: IpAddr, configuration: &State) -> Option<QuickSharePeer> {
        let enabled = self.phone_enabled && configuration.features.iter().any(|f| f == "phone");
        // A linked but untrusted match must not mask a trusted match.
        self.devices
            .values()
            .filter_map(|entry| {
                quick_share_match(
                    enabled,
                    entry.trust.as_ref(),
                    entry.live.as_ref().and_then(|link| link.address),
                    peer,
                )
            })
            .min_by_key(|peer| !peer.trusted)
    }

    fn quick_share_trust(
        &self,
        peer: IpAddr,
        id: &str,
        configuration: &watch::Receiver<State>,
    ) -> Option<QuickShareTrust> {
        self.quick_share_peer(peer, &configuration.borrow())
            .filter(|matched| matched.trusted && matched.id == id)?;
        let live = self.devices.get(id)?.live.as_ref()?;
        Some(QuickShareTrust::new(&live.quick_share_trust, configuration))
    }

    fn linked_target(&self, id: &str) -> Option<linked::Target> {
        let entry = self.devices.get(id)?;
        let trust = entry.trust.as_ref()?;
        let live = entry.live.as_ref()?;
        Some(linked::Target {
            name: trust.name.clone(),
            pin: trust.der().ok()?,
            credentials: self.credentials.clone()?,
            local_address: live.local_address?,
            packets: live.send.clone(),
            unlinked: live.uploads.subscribe(),
        })
    }
    async fn import(&mut self, entries: Vec<Trusted>) -> fdo::Result<()> {
        // Validate the entire batch before writing any entry, including duplicates.
        let entries = validate_import(
            entries,
            &self
                .devices
                .iter()
                .filter(|(_, e)| e.trust.is_some())
                .map(|(id, _)| id.clone())
                .collect(),
        )?;
        for trust in entries {
            let id = trust.id.clone();
            self.store
                .save_device(&trust)
                .map_err(|_| storage_error())?;
            if let Some(entry) = self.devices.get_mut(&id) {
                if entry
                    .live
                    .as_ref()
                    .is_some_and(|live| trust.der().map_or(true, |pin| pin != live.certificate))
                {
                    entry.clear_link();
                }
                entry.trust = Some(trust);
                entry.pairing.pending = None;
                self.publish_paired();
                self.publish(&id)
                    .await
                    .map_err(|_| failed("could not export device"))?;
            } else {
                self.add_offline(trust)
                    .await
                    .map_err(|_| failed("could not export device"))?;
            }
        }
        Ok(())
    }
    pub async fn run(
        mut self,
        mut configuration: watch::Receiver<State>,
        mut commands: mpsc::Receiver<Command>,
        kind: String,
        mut shutdown: watch::Receiver<bool>,
    ) -> Result<()> {
        let mut app_owner = owner_watch(&self.connection, APP_ID).await?;
        let mut tray_owner = owner_watch(&self.connection, "org.gtk.Notifications").await?;
        let mut current = configuration.borrow_and_update().clone();
        self.configure(&current, &kind).await?;
        loop {
            let expiry = self
                .devices
                .values()
                .flat_map(|entry| {
                    [
                        entry.pairing.pending.as_ref().map(|r| r.deadline),
                        entry.files.as_ref().map(|r| r.deadline),
                    ]
                    .into_iter()
                    .flatten()
                })
                .min();
            let tray_deadline = self.tray.deadline();
            tokio::select! {
                _ = shutdown.changed() => break,
                changed = app_owner.changed() => {
                    changed.map_err(|_| "session bus closed")?;
                    let next = app_owner.borrow_and_update().clone().unwrap_or_default();
                    if self.app_owned && next != self.connection.unique_name().unwrap().as_str() {
                        self.app_owned = false;
                        self.app_active.store(false,std::sync::atomic::Ordering::Relaxed);
                        self.tray.active = false;
                        self.tray.clear().await;
                        self.connection.object_server().remove::<app::App,_>(app::PATH).await?;
                        self.app_error(true).await?;
                    }
                    if next.is_empty() && self.phone_enabled { self.reconcile_app().await?; }
                }
                changed = tray_owner.changed() => {
                    changed.map_err(|_| "session bus closed")?;
                    if tray_owner.borrow_and_update().as_deref().is_some_and(|owner| !owner.is_empty()) {
                        self.tray.retry_withdrawals().await;
                    }
                }
                Some(icon) = self.icons.recv() => { self.icon(icon); }
                _ = async { match tray_deadline { Some(deadline) => tokio::time::sleep_until(deadline).await, None => std::future::pending().await } } => {
                    self.tray.post_due().await;
                }
                changed = configuration.changed() => {
                    if changed.is_err() { break; }
                    let next = configuration.borrow_and_update().clone();
                    let phone_enabled = |state: &State| state.features.iter().any(|f| f == "phone");
                    if phone_enabled(&current) != phone_enabled(&next) || current.device_name != next.device_name {
                        self.configure(&next,&kind).await?;
                    }
                    current = next;
                }
                Some(link) = self.links.recv() => { self.link_up(link).await?; }
                Some(event) = self.events.recv() => { self.event(event).await?; }
                Some(command) = commands.recv() => {
                    match command {
                        Command::QuickSharePeer(peer, reply) => {
                            let _ = reply.send(self.quick_share_peer(peer, &configuration.borrow()));
                        }
                        Command::QuickShareTrust(peer, id, reply) => {
                            let _ = reply.send(self.quick_share_trust(peer, &id, &configuration));
                        }
                        Command::LinkedTarget(id, reply) => {
                            let enabled = self.phone_enabled && configuration.borrow().features.iter().any(|f| f == "phone");
                            let target = enabled.then(|| self.linked_target(&id)).flatten();
                            let _ = reply.send(target.ok_or_else(|| failed("not connected")));
                        }
                        Command::Mount(id, reply) => { let _ = reply.send(self.mount_files(&id)); }
                        Command::App(id,action,reply) => {
                            let result = if self.app_owned && self.phone_enabled {
                                match self.devices.get(&id) {
                                    Some(entry) if app::eligible(&action,entry.trust.is_some(),entry.live.is_some(),entry.pairing.pending.as_ref().is_some_and(|r| r.direction == Direction::Incoming)) => self.action(&id,action).await.map_err(|_| app::invalid()),
                                    _ => Err(app::invalid()),
                                }
                            } else { Err(app::invalid()) };
                            self.publish(&id).await?;
                            let _ = reply.send(result);
                        }
                        Command::Device(id,action,reply) => { let result = self.action(&id,action).await; self.publish(&id).await?; let _ = reply.send(result); }
                        Command::RequestPair(id, reply) => {
                            let result = self.request_pair(&id, pairing::unix_seconds(), Instant::now());
                            self.publish(&id).await?;
                            let _ = reply.send(result);
                        }
                        Command::Import(entries,reply) => { let result = self.import(entries).await; let _ = reply.send(result); }
                        Command::Refresh(reply) => { self.refresh.send_modify(|generation| *generation = generation.wrapping_add(1)); let _ = reply.send(Ok(())); }
                    }
                }
                _ = async { match expiry { Some(deadline) => tokio::time::sleep_until(deadline).await, None => std::future::pending().await } } => {
                    let ids: Vec<_> = self.devices.keys().cloned().collect();
                    for id in ids {
                        let entry = self.devices.get_mut(&id).unwrap();
                        if entry.files.as_ref().is_some_and(|p| p.deadline <= Instant::now()) {
                            entry.files.take().unwrap().finish(Err("phone did not answer"));
                        }
                        if entry.pairing.expire(Instant::now()) { let _ = entry.send(false,0); self.publish(&id).await?; }
                    }
                }
                Some(_) = self.tasks.join_next() => {},
            }
        }
        self.phone_enabled = false;
        for entry in self.devices.values() {
            entry.revoke_quick_share_trust();
        }
        self.reconcile_app().await?;
        self.tasks.abort_all();
        while self.tasks.join_next().await.is_some() {}
        Ok(())
    }
}

/// NameOwnerChanged for `name`, drained on its own task: a burst of owner changes can't fill
/// zbus's bounded queue (which stalls the socket reader) while the controller awaits bus
/// calls. Only the latest owner matters, so changes coalesce.
async fn owner_watch(
    connection: &Connection,
    name: &'static str,
) -> Result<watch::Receiver<Option<String>>> {
    use zbus::{export::futures_core::Stream, MatchRule, MessageStream};
    let rule = MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .sender("org.freedesktop.DBus")
        .interface("org.freedesktop.DBus")
        .member("NameOwnerChanged")
        .add_arg(name)
        .build()?;
    let mut stream = MessageStream::for_match_rule(
        rule,
        connection,
        Some(std::num::NonZeroUsize::new(8).unwrap()),
    )
    .await?;
    let (owner, receiver) = watch::channel(None);
    tokio::spawn(async move {
        while let Some(Ok(message)) =
            std::future::poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
        {
            if let Ok((_, _, next)) = message.body().deserialize::<(String, String, String)>() {
                if owner.send(Some(next)).is_err() {
                    break;
                }
            }
        }
    });
    Ok(receiver)
}

pub fn validate_import(
    entries: Vec<Trusted>,
    existing: &BTreeSet<String>,
) -> fdo::Result<Vec<Trusted>> {
    if entries.len() > MAX_PAIRED {
        return Err(fdo::Error::InvalidArgs("too many devices".into()));
    }
    let mut validated = BTreeMap::new();
    for entry in entries {
        entry
            .validate()
            .map_err(|_| fdo::Error::InvalidArgs("invalid pairing".into()))?;
        if !existing.contains(&entry.id) {
            validated.entry(entry.id.clone()).or_insert(entry);
        }
    }
    if existing.len() + validated.len() > MAX_PAIRED {
        return Err(fdo::Error::InvalidArgs("too many paired devices".into()));
    }
    Ok(validated.into_values().collect())
}

async fn run_link(
    stream: BufReader<link::BoxIo>,
    mut outgoing: mpsc::Receiver<Packet>,
    events: mpsc::Sender<Event>,
    id: String,
    generation: u64,
) {
    let (reader, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(reader);
    let result: Result<()> = async {
        loop {
            let reading = link::read_packet(&mut reader); tokio::pin!(reading);
            loop {
                tokio::select! {
                    packet = &mut reading => {
                        let packet = packet?;
                        if matches!(packet.packet_type.as_str(), "kdeconnect.pair" | "kdeconnect.notification" | "kdeconnect.battery" | "kdeconnect.telephony" | "kdeconnect.sftp") {
                            events.send(Event {id:id.clone(),generation,packet:Some(packet)}).await?;
                        }
                        break;
                    }
                    packet = outgoing.recv() => {
                        let packet = packet.ok_or("link closed")?;
                        tokio::time::timeout(Duration::from_secs(10),link::send_packet(&mut writer,&packet)).await??;
                    }
                }
            }
        }
    }.await;
    if result.is_err() {
        let _ = events
            .send(Event {
                id,
                generation,
                packet: None,
            })
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::tests::pem_identity;
    #[test]
    fn quick_share_matches_paired_current_ipv4_links_with_or_without_trust() {
        let mut trust = trusted(&"a".repeat(32));
        trust.quick_share_trusted = true;
        let matched = |trusted| {
            Some(QuickSharePeer {
                id: trust.id.clone(),
                name: trust.name.clone(),
                trusted,
            })
        };
        for (link, peer) in [
            ("10.99.0.1:1716", "10.99.0.1"),
            ("[::ffff:10.99.0.1]:1716", "10.99.0.1"),
            ("10.99.0.1:1716", "::ffff:10.99.0.1"),
            ("[::ffff:10.99.0.1]:1716", "::ffff:10.99.0.1"),
        ] {
            assert_eq!(
                quick_share_match(
                    true,
                    Some(&trust),
                    Some(link.parse().unwrap()),
                    peer.parse().unwrap()
                ),
                matched(true)
            );
        }
        for (link, peer) in [
            ("10.99.0.1:1716", "127.0.0.1"),
            ("[2001:db8::1]:1716", "10.99.0.1"),
            ("[2001:db8::1]:1716", "2001:db8::1"),
            ("[::10.99.0.1]:1716", "10.99.0.1"), // IPv4-compatible is not mapped.
            ("10.99.0.1:1716", "2001:db8::1"),
        ] {
            assert_eq!(
                quick_share_match(
                    true,
                    Some(&trust),
                    Some(link.parse().unwrap()),
                    peer.parse().unwrap()
                ),
                None
            );
        }
        let link = Some("10.99.0.1:1716".parse().unwrap());
        let peer = "10.99.0.1".parse().unwrap();
        assert_eq!(quick_share_match(false, Some(&trust), link, peer), None);
        assert_eq!(quick_share_match(true, None, link, peer), None);
        assert_eq!(quick_share_match(true, Some(&trust), None, peer), None);
        let untrusted = Trusted {
            quick_share_trusted: false,
            ..trust.clone()
        };
        assert_eq!(
            quick_share_match(true, Some(&untrusted), link, peer),
            matched(false)
        );
    }
    fn pairing_entry(
        verification_key: String,
        certificate: Vec<u8>,
    ) -> (Entry, mpsc::Receiver<Packet>, tokio::task::JoinHandle<()>) {
        let task = tokio::spawn(std::future::pending::<()>());
        let (send, packets) = mpsc::channel(16);
        let (commands, _) = mpsc::channel(1);
        let entry = Entry {
            device: Device::new(
                View {
                    id: "a".repeat(32),
                    name: "Phone".into(),
                    kind: "phone".into(),
                    paired: false,
                    quick_share_trusted: false,
                    reachable: true,
                    verification_key,
                    pair_state: String::new(),
                    battery: features::battery::UNKNOWN,
                },
                Handle(commands),
            ),
            trust: None,
            live: Some(Live {
                generation: 1,
                abort: task.abort_handle(),
                send,
                certificate,
                address: None,
                local_address: None,
                uploads: watch::Sender::new(()),
                quick_share_trust: watch::Sender::new(()),
                payloads: BTreeMap::new(),
            }),
            pairing: Pairing::default(),
            battery: Battery::default(),
            notifications: Notifications::default(),
            calls: Telephony::default(),
            started: false,
            pair_key: String::new(),
            files: None,
        };
        (entry, packets, task)
    }
    #[tokio::test]
    async fn request_pair_returns_the_key_published_for_the_sent_timestamp() {
        let ours = crate::link::tests::credentials(&"a".repeat(32));
        let theirs = crate::link::tests::credentials(&"b".repeat(32));
        let (mut entry, mut packets, _) = pairing_entry(String::new(), theirs.cert.to_vec());
        let key = entry
            .request_pair(Some(&ours), 10_000, Instant::now())
            .unwrap();
        assert_eq!(entry.pairing.state(), "outgoing");
        assert_eq!(
            packets.try_recv().unwrap(),
            pairing::pair_packet(true, 10_000)
        );
        assert!(!key.is_empty());
        assert_eq!(key, entry.verification_key(Some(&ours)).unwrap());
        assert_eq!(
            key,
            pairing::verification_key(ours.cert.as_ref(), theirs.cert.as_ref(), 10_000).unwrap()
        );
        entry.clear_link();
    }
    async fn pairing_controller() -> (Controller, zbus::connection::socket::Channel) {
        let root = std::env::temp_dir().join(format!(
            "andromeda-pair-test-{}",
            crate::state::random_id().unwrap()
        ));
        crate::state::private_dir(&root).unwrap();
        let (socket, peer) = zbus::connection::socket::Channel::pair();
        let connection =
            zbus::connection::Builder::authenticated_socket(socket, zbus::Guid::generate())
                .p2p()
                .build()
                .await
                .unwrap();
        let (commands, _receiver) = mpsc::channel(1);
        let mut controller = Controller::new(
            connection,
            Callers::default(),
            Store::new(root.clone()),
            Handle(commands),
            Default::default(),
        )
        .await
        .unwrap();
        std::fs::remove_dir_all(root).unwrap();
        controller.credentials = Some(crate::link::tests::credentials(&"b".repeat(32)));
        (controller, peer)
    }
    #[tokio::test]
    async fn same_second_outgoing_requests_use_new_keys_even_after_reconnect() {
        let (mut controller, _peer) = pairing_controller().await;
        let id = "a".repeat(32);
        let theirs = crate::link::tests::credentials(&id);
        let (entry, mut packets, _) = pairing_entry(String::new(), theirs.cert.to_vec());
        controller
            .connection
            .object_server()
            .at(entry.device.path(), entry.device.clone())
            .await
            .unwrap();
        controller.devices.insert(id.clone(), entry);
        let now = 10_000;
        let first = controller.request_pair(&id, now, Instant::now()).unwrap();
        assert_eq!(packets.try_recv().unwrap(), pairing::pair_packet(true, now));
        controller.publish(&id).await.unwrap();
        controller
            .action(&id, Action::RejectKey(first.clone()))
            .await
            .unwrap();
        assert_eq!(packets.try_recv().unwrap(), pairing::pair_packet(false, 0));

        controller.devices.get_mut(&id).unwrap().clear_link();
        controller.publish(&id).await.unwrap();
        assert!(!controller.devices.contains_key(&id));
        let (entry, mut packets, _) = pairing_entry(String::new(), theirs.cert.to_vec());
        controller.devices.insert(id.clone(), entry);
        let second = controller.request_pair(&id, now, Instant::now()).unwrap();
        assert_eq!(
            packets.try_recv().unwrap(),
            pairing::pair_packet(true, now + 1)
        );
        assert_ne!(first, second);
        controller.publish(&id).await.unwrap();
        assert!(matches!(
            controller.action(&id, Action::RejectKey(first)).await,
            Err(fdo::Error::Failed(message)) if message == "request changed"
        ));
        assert_eq!(controller.devices[&id].pairing.state(), "outgoing");
        assert!(matches!(
            packets.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        controller.devices.get_mut(&id).unwrap().clear_link();
    }
    #[tokio::test]
    async fn outgoing_pair_timestamps_follow_a_large_backward_clock_step() {
        let (mut controller, _peer) = pairing_controller().await;
        let id = "a".repeat(32);
        let theirs = crate::link::tests::credentials(&id);
        let (entry, mut packets, _) = pairing_entry(String::new(), theirs.cert.to_vec());
        controller.devices.insert(id.clone(), entry);

        let before = 10_000;
        let now = before - 7_200;
        let time = Instant::now();
        for (clock, timestamp) in [(before, before), (now, now), (now, now + 1)] {
            controller.request_pair(&id, clock, time).unwrap();
            assert_eq!(
                packets.try_recv().unwrap(),
                pairing::pair_packet(true, timestamp)
            );
            controller.action(&id, Action::Reject).await.unwrap();
            assert_eq!(packets.try_recv().unwrap(), pairing::pair_packet(false, 0));
        }
        controller.devices.get_mut(&id).unwrap().clear_link();
    }
    #[tokio::test]
    async fn reject_pair_key_rejects_a_matching_request_in_either_direction() {
        let (mut entry, mut packets, _) = pairing_entry("current".into(), vec![]);
        let time = Instant::now();
        entry.pairing.request(10_000, time).unwrap();
        entry.reject_pair_key("current").unwrap();
        assert_eq!(entry.pairing.state(), "");
        assert_eq!(packets.try_recv().unwrap(), pairing::pair_packet(false, 0));
        assert_eq!(
            entry
                .pairing
                .receive(&pairing::pair_packet(true, 10_001), false, 10_001, time),
            Received::Requested
        );
        entry.reject_pair_key("current").unwrap();
        assert_eq!(entry.pairing.state(), "");
        assert_eq!(packets.try_recv().unwrap(), pairing::pair_packet(false, 0));
        entry.clear_link();
    }
    #[tokio::test]
    async fn reject_pair_key_refuses_a_stale_key_or_an_absent_request() {
        let (mut entry, mut packets, _) = pairing_entry("current".into(), vec![]);
        assert!(matches!(
            entry.reject_pair_key("current"),
            Err(fdo::Error::Failed(message)) if message == "request changed"
        ));
        entry.pairing.request(10_001, Instant::now()).unwrap();
        assert!(matches!(
            entry.reject_pair_key("stale"),
            Err(fdo::Error::Failed(message)) if message == "request changed"
        ));
        assert_eq!(entry.pairing.pending.as_ref().unwrap().timestamp, 10_001);
        assert!(matches!(
            packets.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        entry.clear_link();
    }
    #[tokio::test]
    async fn reject_pair_cancels_both_directions_and_allows_another_request() {
        let (mut entry, mut packets, task) = pairing_entry(String::new(), vec![]);
        assert!(entry.reject_pair().is_err());
        let time = Instant::now();
        for direction in [Direction::Outgoing, Direction::Incoming] {
            if direction == Direction::Outgoing {
                entry.pairing.request(10000, time).unwrap();
            } else {
                assert_eq!(
                    entry
                        .pairing
                        .receive(&pairing::pair_packet(true, 10000), false, 10000, time),
                    Received::Requested
                );
            }
            entry.reject_pair().unwrap();
            assert_eq!(
                packets.recv().await.unwrap(),
                pairing::pair_packet(false, 0)
            );
            assert!(entry.pairing.pending.is_none());
            assert_eq!(entry.pairing.state(), "");
            entry.pairing.request(10001, time).unwrap();
            entry.reject_pair().unwrap();
            assert_eq!(
                packets.recv().await.unwrap(),
                pairing::pair_packet(false, 0)
            );
        }
        entry.clear_link();
        assert!(task.await.unwrap_err().is_cancelled());
    }
    #[tokio::test]
    async fn files_requests_share_one_packet_and_are_cancelled_with_the_link() {
        let task = tokio::spawn(std::future::pending::<()>());
        let (send, mut packets) = mpsc::channel(16);
        let (commands, _) = mpsc::channel(1);
        let mut entry = Entry {
            device: Device::new(
                View {
                    id: "fixture".into(),
                    name: "Phone".into(),
                    kind: "phone".into(),
                    paired: true,
                    quick_share_trusted: false,
                    reachable: true,
                    verification_key: String::new(),
                    pair_state: String::new(),
                    battery: features::battery::UNKNOWN,
                },
                Handle(commands),
            ),
            trust: None,
            live: Some(Live {
                generation: 1,
                abort: task.abort_handle(),
                send,
                certificate: vec![],
                address: Some("10.99.0.1:1716".parse().unwrap()),
                local_address: None,
                uploads: watch::Sender::new(()),
                quick_share_trust: watch::Sender::new(()),
                payloads: BTreeMap::new(),
            }),
            pairing: Pairing::default(),
            battery: Battery::default(),
            notifications: Notifications::default(),
            calls: Telephony::default(),
            started: false,
            pair_key: String::new(),
            files: None,
        };
        assert!(
            matches!(entry.mount_files(), Err(fdo::Error::Failed(message)) if message == "not connected")
        );
        assert!(packets.try_recv().is_err());
        entry.trust = Some(trusted(&"a".repeat(32)));
        let (deadline, mut first) = entry.mount_files().unwrap();
        let (same_deadline, mut second) = entry.mount_files().unwrap();
        assert_eq!(deadline, same_deadline);
        assert!(deadline <= Instant::now() + Duration::from_secs(10));
        assert_eq!(
            packets.recv().await.unwrap(),
            features::packet("sftp.request", serde_json::json!({"startBrowsing":true}))
        );
        assert!(packets.try_recv().is_err());
        entry
            .files
            .take()
            .unwrap()
            .finish(Ok(("uri".into(), "password".into())));
        first.changed().await.unwrap();
        second.changed().await.unwrap();
        assert_eq!(*first.borrow(), *second.borrow());
        let (_, mut third) = entry.mount_files().unwrap();
        entry.clear_link();
        third.changed().await.unwrap();
        assert_eq!(*third.borrow(), Some(Err("not connected")));
        assert!(entry.mount_files().is_err());
        assert!(task.await.unwrap_err().is_cancelled());
    }
    #[tokio::test]
    async fn files_status_packets_wait_for_an_answer() {
        let task = tokio::spawn(std::future::pending::<()>());
        let (send, mut packets) = mpsc::channel(16);
        let (commands, _) = mpsc::channel(1);
        let mut entry = Entry {
            device: Device::new(
                View {
                    id: "fixture".into(),
                    name: "Phone".into(),
                    kind: "phone".into(),
                    paired: true,
                    quick_share_trusted: false,
                    reachable: true,
                    verification_key: String::new(),
                    pair_state: String::new(),
                    battery: features::battery::UNKNOWN,
                },
                Handle(commands),
            ),
            trust: Some(trusted(&"a".repeat(32))),
            live: Some(Live {
                generation: 1,
                abort: task.abort_handle(),
                send,
                certificate: vec![],
                address: Some("[2001:db8::1]:1716".parse().unwrap()),
                local_address: None,
                uploads: watch::Sender::new(()),
                quick_share_trust: watch::Sender::new(()),
                payloads: BTreeMap::new(),
            }),
            pairing: Pairing::default(),
            battery: Battery::default(),
            notifications: Notifications::default(),
            calls: Telephony::default(),
            started: false,
            pair_key: String::new(),
            files: None,
        };
        let (deadline, mut receiver) = entry.mount_files().unwrap();
        packets.recv().await.unwrap();
        for body in [
            serde_json::json!({"serverRunning":true}),
            serde_json::json!({}),
        ] {
            entry.files_packet(&features::packet("sftp", body));
            assert_eq!(entry.files.as_ref().unwrap().deadline, deadline);
            assert!(!receiver.has_changed().unwrap());
            assert!(receiver.borrow().is_none());
        }
        entry.files_packet(&features::packet(
            "sftp",
            serde_json::json!({
                "ip":"10.0.0.53", "port":1739, "user":"kdeconnect",
                "password":"one time!", "path":"/storage/emulated/0",
                "multiPaths":["/storage/emulated/0"], "pathNames":["Internal storage"]
            }),
        ));
        assert!(entry.files.is_none());
        receiver.changed().await.unwrap();
        assert_eq!(
            *receiver.borrow(),
            Some(Ok((
                "sftp://kdeconnect@[2001:db8::1]:1739/storage/emulated/0".into(),
                "one time!".into()
            )))
        );
        let (_, mut receiver) = entry.mount_files().unwrap();
        packets.recv().await.unwrap();
        entry.files_packet(&features::packet(
            "sftp",
            serde_json::json!({"errorMessage":"private details"}),
        ));
        assert!(entry.files.is_none());
        receiver.changed().await.unwrap();
        assert_eq!(
            *receiver.borrow(),
            Some(Err("phone refused to share files"))
        );
        entry.clear_link();
        assert!(task.await.unwrap_err().is_cancelled());
    }
    fn trusted(id: &str) -> Trusted {
        Trusted {
            id: id.into(),
            name: "Test".into(),
            kind: "phone".into(),
            certificate: pem_identity(id).0,
            quick_share_trusted: false,
        }
    }
    #[test]
    fn import_validates_whole_batch_and_keeps_existing_pairings() {
        let first = trusted(&"a".repeat(32));
        let second = trusted(&"b".repeat(32));
        let existing = BTreeSet::from([first.id.clone()]);
        let result = validate_import(vec![first.clone(), second.clone()], &existing).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].id, second.id);
        for invalid in [
            Trusted {
                id: "bad".into(),
                ..second.clone()
            },
            Trusted {
                name: "".into(),
                ..second.clone()
            },
            Trusted {
                kind: "unknown".into(),
                ..second.clone()
            },
            Trusted {
                certificate: first.certificate.clone(),
                ..second.clone()
            },
            Trusted {
                certificate: format!("{}{}", second.certificate, second.certificate),
                ..second.clone()
            },
        ] {
            assert!(matches!(
                validate_import(vec![first.clone(), invalid], &BTreeSet::new()),
                Err(fdo::Error::InvalidArgs(_))
            ));
        }
        assert!(validate_import(vec![first.clone(); 33], &BTreeSet::new()).is_err());
        let full = (0..32).map(|n| format!("{n:032x}")).collect();
        assert!(validate_import(vec![first], &full).is_err());
    }
    #[tokio::test]
    async fn tcp_timeout_closes_the_link() {
        use std::{
            io,
            pin::Pin,
            task::{Context, Poll},
        };
        use tokio::io::{self as tokio_io, AsyncRead, ReadBuf};

        struct ReadError(Option<io::Error>);
        impl AsyncRead for ReadError {
            fn poll_read(
                mut self: Pin<&mut Self>,
                _: &mut Context<'_>,
                _: &mut ReadBuf<'_>,
            ) -> Poll<io::Result<()>> {
                match self.0.take() {
                    Some(error) => Poll::Ready(Err(error)),
                    None => Poll::Pending,
                }
            }
        }

        let reader = ReadError(Some(io::Error::from_raw_os_error(libc::ETIMEDOUT)));
        let stream: link::BoxIo = Box::new(tokio_io::join(reader, tokio_io::sink()));
        let (_send, outgoing) = mpsc::channel(16);
        let (events, mut received) = mpsc::channel(4);
        tokio::time::timeout(
            Duration::from_secs(1),
            run_link(BufReader::new(stream), outgoing, events, "test".into(), 1),
        )
        .await
        .unwrap();
        let event = received.try_recv().unwrap();
        assert_eq!(event.id, "test");
        assert_eq!(event.generation, 1);
        assert!(event.packet.is_none());
    }
    #[tokio::test]
    async fn oversized_encrypted_line_closes_the_link() {
        use tokio::io::AsyncWriteExt;
        let (mut remote, local) = crate::link::tests::duplex_links().await;
        let (_send, outgoing) = mpsc::channel(16);
        let (events, mut received) = mpsc::channel(4);
        let task = tokio::spawn(run_link(local.stream, outgoing, events, "test".into(), 1));
        let writing = async {
            let _ = remote
                .stream
                .write_all(&vec![b'x'; andromeda_connect_proto::MAX_LINE_BYTES + 1])
                .await;
            let _ = remote.stream.flush().await;
        };
        let (_, event) = tokio::join!(writing, received.recv());
        assert!(event.unwrap().packet.is_none());
        task.await.unwrap();
    }
    #[tokio::test]
    async fn partial_read_survives_an_outgoing_pair_packet() {
        use tokio::io::AsyncWriteExt;
        let (mut remote, local) = crate::link::tests::duplex_links().await;
        let (send, outgoing) = mpsc::channel(16);
        let (events, mut received) = mpsc::channel(4);
        let id = "test".to_string();
        let task = tokio::spawn(run_link(local.stream, outgoing, events, id.clone(), 1));
        let packet = pairing::pair_packet(true, 123);
        let line = andromeda_connect_proto::encode_packet(&packet).unwrap();
        remote.stream.write_all(&line[..10]).await.unwrap();
        remote.stream.flush().await.unwrap();
        send.send(pairing::pair_packet(false, 0)).await.unwrap();
        assert_eq!(
            link::read_packet(&mut remote.stream).await.unwrap(),
            pairing::pair_packet(false, 0)
        );
        remote.stream.write_all(&line[10..]).await.unwrap();
        remote.stream.flush().await.unwrap();
        let event = received.recv().await.unwrap();
        assert_eq!(event.id, id);
        assert_eq!(event.packet.unwrap(), packet);
        drop(remote);
        assert!(received.recv().await.unwrap().packet.is_none());
        task.await.unwrap();
    }
    #[tokio::test]
    async fn link_cleanup_aborts_all_its_payload_tasks() {
        let link_task = tokio::spawn(std::future::pending::<()>());
        let payload_tasks: Vec<_> = (0..4)
            .map(|_| tokio::spawn(std::future::pending::<()>()))
            .collect();
        let (send, _) = mpsc::channel(16);
        let (commands, _) = mpsc::channel(1);
        let mut entry = Entry {
            device: Device::new(
                View {
                    id: "a".repeat(32),
                    name: "Phone".into(),
                    kind: "phone".into(),
                    paired: true,
                    quick_share_trusted: false,
                    reachable: true,
                    verification_key: String::new(),
                    pair_state: String::new(),
                    battery: features::battery::UNKNOWN,
                },
                Handle(commands),
            ),
            trust: None,
            live: Some(Live {
                generation: 1,
                abort: link_task.abort_handle(),
                send,
                certificate: vec![],
                address: None,
                local_address: None,
                uploads: watch::Sender::new(()),
                quick_share_trust: watch::Sender::new(()),
                payloads: payload_tasks
                    .iter()
                    .enumerate()
                    .map(|(n, task)| (n.to_string(), (n as u64, task.abort_handle())))
                    .collect(),
            }),
            pairing: Pairing::default(),
            battery: Battery::default(),
            notifications: Notifications::default(),
            calls: Telephony::default(),
            started: false,
            pair_key: String::new(),
            files: None,
        };
        let mut stopped = entry.live.as_ref().unwrap().uploads.subscribe();
        entry.clear_link();
        assert!(stopped.changed().await.is_err());
        assert!(entry.live.is_none());
        assert!(link_task.await.unwrap_err().is_cancelled());
        for task in payload_tasks {
            assert!(task.await.unwrap_err().is_cancelled());
        }
    }
}
