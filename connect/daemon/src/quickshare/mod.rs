#![deny(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects
)]
#![cfg_attr(
    test,
    allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::indexing_slicing,
        clippy::arithmetic_side_effects
    )
)]
mod admission;
mod advertising;
mod avahi;
mod ble_discovery;
mod bluetooth;
mod bluetooth_dial;
mod classic;
mod classic_profile;
mod discovery;
mod download;
pub(crate) mod hotspot;
mod info;
mod l2cap;
mod lan_offer;
mod link_close;
pub(crate) mod linked;
#[path = "../localsend/mod.rs"]
mod localsend;
mod outbound;
mod receive;
mod rfcomm;
mod sdp;
mod session;
mod upgrade;
pub(crate) mod wifi_direct;
use admission::{IncomingLimit, PeerKey};
use info::Info;
pub(crate) use l2cap::init_mtu_override;

use crate::{
    home::Home,
    send_files::Files,
    state::{State, Store},
    ROOT,
};
use andromeda_connect_quickshare::{self as qs, endpoint::Endpoint};
use std::{
    collections::HashMap,
    io,
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
    sync::{Arc, OnceLock, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::{TcpListener, TcpSocket},
    sync::{mpsc, oneshot, watch, OwnedSemaphorePermit, Semaphore},
    task::JoinSet,
    time::Instant,
};
use zbus::{fdo, interface, object_server::SignalEmitter, Connection, OwnedVariant};
type Result<T> = crate::Result<T>;
static TRACE: OnceLock<bool> = OnceLock::new();
// Shell's D-Bus call times out after 15 seconds.
const FILE_PREPARATION: Duration = Duration::from_secs(10);
const START_GRACE: Duration = Duration::from_secs(5);
const CONTROL_WAIT: Duration = Duration::from_secs(5);
// Below the Shell's 15 s call timeout: an answer or cancel never applies after the Shell gave up on it.
const CONTROL_DEADLINE: Duration = Duration::from_secs(10);

fn bind_share_port<T>(
    port: Option<u16>,
    mut bind: impl FnMut(u16) -> io::Result<T>,
) -> io::Result<T> {
    if let Some(port) = port {
        return bind(port);
    }
    // The ufw application profile allows these ports for Quick Share.
    for port in 24860..=24867 {
        match bind(port) {
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => continue,
            result => return result,
        }
    }
    bind(0)
}

fn bind_main_listener(port: Option<u16>) -> io::Result<TcpListener> {
    bind_share_port(port, |port| {
        let socket = TcpSocket::new_v4()?;
        socket.set_reuseaddr(true)?;
        socket.bind((Ipv4Addr::UNSPECIFIED, port).into())?;
        socket.listen(128)
    })
}

pub fn init_trace() {
    TRACE.get_or_init(|| std::env::var_os("ANDROMEDA_CONNECT_QS_TRACE").is_some_and(|v| v == "1"));
}

fn trace_outcome(direction: &'static str, reason: &'static str) {
    if TRACE.get() == Some(&true) {
        tracing::info!(direction, reason, "Quick Share outcome");
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
fn unavailable() -> fdo::Error {
    fdo::Error::Failed("Quick Share unavailable".into())
}
#[derive(Clone, Copy)]
enum Action {
    Answer(bool),
    Cancel,
}
struct Control {
    id: String,
    action: Action,
    deadline: Instant,
    reply: oneshot::Sender<fdo::Result<()>>,
}
impl Control {
    fn check_deadline(&self, now: Instant) -> fdo::Result<()> {
        if now >= self.deadline {
            return Err(unavailable());
        }
        Ok(())
    }

    fn dispatch(self, transfers: &mut HashMap<String, Transfer>) {
        let transfer = transfers.get_mut(&self.id);
        let result = self.check_deadline(Instant::now()).and_then(|()| {
            let transfer =
                transfer.ok_or_else(|| fdo::Error::UnknownObject("unknown transfer".into()))?;
            if matches!(self.action, Action::Answer(_)) && !transfer.waiting {
                return Err(fdo::Error::InvalidArgs("transfer is not waiting".into()));
            }
            transfer
                .control
                .try_send(self.action)
                .map_err(|_| unavailable())?;
            transfer.waiting = false;
            transfer.local_action = Some(self.action);
            Ok(())
        });
        let _ = self.reply.send(result);
    }
}
struct SendRequest {
    deadline: Instant,
    owner: Option<String>,
    reply: oneshot::Sender<fdo::Result<String>>,
}
struct PreparedStart {
    owner: String,
    deadline: Instant,
    start: oneshot::Sender<()>,
}
impl SendRequest {
    fn ready(&self) -> bool {
        !self.reply.is_closed() && Instant::now() < self.deadline
    }
}
enum Command {
    Control(Control),
    StartPrepared {
        id: String,
        owner: String,
        reply: oneshot::Sender<fdo::Result<()>>,
    },
    Send {
        send: SendPayload,
        permit: Arc<SendPermit>,
        request: SendRequest,
    },
    SendLinked {
        target: linked::Target,
        files: Files,
        permit: Arc<OwnedSemaphorePermit>,
        request: SendRequest,
    },
}
enum SendPayload {
    Nearby(discovery::Targets, outbound::Payload),
    LocalSend(
        Arc<localsend::Sender>,
        (SocketAddrV4, String),
        localsend::Payload,
    ),
}
impl SendPayload {
    fn medium(&self) -> &'static str {
        match self {
            Self::LocalSend(..) => "localsend",
            Self::Nearby(
                discovery::Targets {
                    primary: discovery::Target::Bluetooth { .. },
                    ..
                },
                _,
            ) => "bluetooth",
            Self::Nearby(..) => "wifi-lan",
        }
    }
}
struct SendPermit {
    _outgoing: OwnedSemaphorePermit,
    _localsend: Option<OwnedSemaphorePermit>,
}
#[derive(PartialEq, Eq)]
enum TransferKind {
    Incoming,
    Outgoing,
    Linked,
}
struct Transfer {
    control: mpsc::Sender<Action>,
    local_action: Option<Action>,
    waiting: bool,
    kind: TransferKind,
    offered: bool,
    medium: Option<&'static str>,
    start: Option<PreparedStart>,
}
impl Transfer {
    fn has_properties(&self) -> bool {
        self.medium.is_some() && (self.kind == TransferKind::Outgoing || self.offered)
    }
}
struct TransferProperties {
    medium: &'static str,
}
#[interface(name = "org.gnome.Andromeda.Connect1.Transfer")]
impl TransferProperties {
    #[zbus(property)]
    fn medium(&self) -> &str {
        self.medium
    }
}
fn transfer_path(id: &str) -> String {
    format!("{ROOT}/transfer/{id}")
}
async fn export_transfer(connection: &Connection, id: &str, medium: &'static str) -> Result<()> {
    connection
        .object_server()
        .at(transfer_path(id), TransferProperties { medium })
        .await?;
    Ok(())
}
struct Service {
    download: download::Destination,
    phone: crate::dbus::Handle,
    store: Store,
    bluetooth_support: watch::Sender<bluetooth::Support>,
    profile: classic_profile::Handle,
    localsend: (
        Arc<tokio::sync::Mutex<discovery::Registry>>,
        watch::Receiver<bool>,
    ),
    localsend_sender: watch::Sender<Option<Arc<localsend::Sender>>>,
}
pub struct QuickShare {
    connection: Connection,
    configuration: watch::Receiver<State>,
    commands: mpsc::Sender<Command>,
    download: download::Destination,
    home: Home,
    discovery: discovery::Handle,
    bluetooth_support: watch::Receiver<bluetooth::Support>,
    bluetooth_links: watch::Receiver<u32>,
    outgoing: Arc<Semaphore>,
    localsend_outgoing: Arc<Semaphore>,
    localsend_sender: watch::Receiver<Option<Arc<localsend::Sender>>>,
    linked: Arc<Semaphore>,
}
pub async fn send_linked(
    connection: &Connection,
    target: linked::Target,
    paths: Vec<String>,
    deadline: Instant,
    owner: Option<String>,
) -> fdo::Result<String> {
    let iface = connection
        .object_server()
        .interface::<_, QuickShare>(ROOT)
        .await?;
    let (commands, home, permit) = {
        let iface = iface.get().await;
        let permit = iface
            .linked
            .clone()
            .try_acquire_owned()
            .map_err(|_| fdo::Error::LimitsExceeded("too many outgoing transfers".into()))?;
        (iface.commands.clone(), iface.home.clone(), Arc::new(permit))
    };
    let files = prepare_files(paths, home, deadline, permit.clone(), Ok).await?;
    let (reply, result) = oneshot::channel();
    commands
        .try_send(Command::SendLinked {
            target,
            files,
            permit,
            request: SendRequest {
                deadline,
                owner,
                reply,
            },
        })
        .map_err(|_| linked::unavailable())?;
    tokio::time::timeout_at(deadline, result)
        .await
        .map_err(|_| preparation_timeout())?
        .map_err(|_| linked::unavailable())?
}

pub(crate) fn file_deadline() -> Instant {
    deadline_after(FILE_PREPARATION)
}

fn deadline_after(duration: Duration) -> Instant {
    let now = Instant::now();
    now.checked_add(duration).unwrap_or(now)
}

pub(crate) fn preparation_timeout() -> fdo::Error {
    fdo::Error::TimedOut("Preparing files took too long".into())
}

async fn prepare_files<T: Send + 'static>(
    paths: Vec<String>,
    home: Home,
    deadline: Instant,
    permit: impl Send + 'static,
    build: impl FnOnce(Files) -> Result<T> + Send + 'static,
) -> fdo::Result<T> {
    let (reply, result) = oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let check = || {
            if !reply.is_closed() && Instant::now() < deadline {
                Ok(())
            } else {
                Err("file preparation canceled".into())
            }
        };
        let files = check().and_then(|()| Files::open_share(paths, Some(&home), check));
        let prepared = files.and_then(|files| {
            check()?;
            build(files)
        });
        let _ = reply.send(prepared);
        drop(permit);
    });
    let result = tokio::time::timeout_at(deadline, result)
        .await
        .map_err(|_| preparation_timeout())?
        .map_err(|_| unavailable())?;
    if Instant::now() >= deadline {
        return Err(preparation_timeout());
    }
    result.map_err(|error| {
        if crate::open_files::exhausted(error.as_ref()) {
            return fdo::Error::LimitsExceeded(crate::send_files::TOO_MANY_FILES.0.into());
        }
        let message = match error.downcast_ref::<qs::Error>() {
            Some(error) if *error == crate::send_files::TOO_MANY_FILES => error.0,
            Some(error) if *error == outbound::TOO_MUCH_METADATA => error.0,
            _ => "invalid files",
        };
        fdo::Error::InvalidArgs(message.into())
    })
}

fn prepare_start(
    owner: Option<String>,
    deadline: Instant,
) -> (Option<PreparedStart>, Option<oneshot::Receiver<()>>) {
    if let Some(owner) = owner {
        let (start, started) = oneshot::channel();
        (
            Some(PreparedStart {
                owner,
                deadline,
                start,
            }),
            Some(started),
        )
    } else {
        (None, None)
    }
}

async fn wait_to_start(
    started: Option<oneshot::Receiver<()>>,
    deadline: Instant,
    actions: &mut mpsc::Receiver<Action>,
    stop: &mut watch::Receiver<bool>,
) -> bool {
    let Some(started) = started else { return true };
    tokio::select! {
        biased;
        _ = stop.changed() => false,
        _ = actions.recv() => false,
        result = started => result.is_ok(),
        _ = tokio::time::sleep_until(deadline) => false,
    }
}
impl QuickShare {
    // `deadline` starts when the handler is entered, before authorization.
    async fn command(&self, id: String, action: Action, deadline: Instant) -> fdo::Result<()> {
        let (reply, result) = oneshot::channel();
        // Wait for room: a busy daemon must not reject an answer or a cancel the Shell sends once.
        // A command that times out here was never queued; the loop drops a queued one past its deadline,
        // and answers the rest without awaiting, so the reply always comes before the wait below ends.
        tokio::time::timeout_at(
            deadline.min(deadline_after(CONTROL_WAIT)),
            self.commands.send(Command::Control(Control {
                id,
                action,
                deadline,
                reply,
            })),
        )
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
        tokio::time::timeout_at(
            deadline
                .checked_add(Duration::from_secs(1))
                .unwrap_or(deadline),
            result,
        )
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?
    }
    fn send_target(&self, id: &str) -> fdo::Result<(discovery::Targets, Arc<SendPermit>)> {
        if !self
            .configuration
            .borrow()
            .features
            .iter()
            .any(|s| s == "quick-share")
        {
            return Err(unavailable());
        }
        let targets = self.discovery.targets(id)?;
        let outgoing = self
            .outgoing
            .clone()
            .try_acquire_owned()
            .map_err(|_| fdo::Error::LimitsExceeded("too many outgoing transfers".into()))?;
        let localsend = if matches!(targets.primary, discovery::Target::LocalSend { .. }) {
            Some(
                self.localsend_outgoing
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| {
                        fdo::Error::LimitsExceeded("LocalSend transfer already active".into())
                    })?,
            )
        } else {
            None
        };
        Ok((
            targets,
            Arc::new(SendPermit {
                _outgoing: outgoing,
                _localsend: localsend,
            }),
        ))
    }
    async fn send_payload(
        &self,
        send: SendPayload,
        permit: Arc<SendPermit>,
        deadline: Instant,
        owner: Option<String>,
    ) -> fdo::Result<String> {
        let (reply, result) = oneshot::channel();
        self.commands
            .try_send(Command::Send {
                send,
                permit,
                request: SendRequest {
                    deadline,
                    owner,
                    reply,
                },
            })
            .map_err(|_| unavailable())?;
        tokio::time::timeout_at(deadline, result)
            .await
            .map_err(|_| preparation_timeout())?
            .map_err(|_| unavailable())?
    }
    fn localsend_sender(&self) -> fdo::Result<Arc<localsend::Sender>> {
        self.localsend_sender
            .borrow()
            .clone()
            .ok_or_else(|| fdo::Error::Failed("connect-failed".into()))
    }
    async fn prepare_send_files(
        &self,
        nearby_id: &str,
        paths: Vec<String>,
        header: &zbus::message::Header<'_>,
        wait_for_start: bool,
    ) -> fdo::Result<String> {
        let deadline = file_deadline();
        let owner = tokio::time::timeout_at(deadline, async {
            crate::callers::authorize_shell(&self.connection, Some(header)).await?;
            if wait_for_start {
                Ok(Some(header.sender().ok_or_else(unavailable)?.to_string()))
            } else {
                Ok::<_, fdo::Error>(None)
            }
        })
        .await
        .map_err(|_| preparation_timeout())??;
        let (targets, permit) = self.send_target(nearby_id)?;
        let sender = if matches!(targets.primary, discovery::Target::LocalSend { .. }) {
            Some(self.localsend_sender()?)
        } else {
            None
        };
        let send = prepare_files(
            paths,
            self.home.clone(),
            deadline,
            permit.clone(),
            move |files| match targets.primary {
                discovery::Target::LocalSend {
                    address,
                    fingerprint,
                } => Ok(SendPayload::LocalSend(
                    sender.ok_or("missing LocalSend sender")?,
                    (address, fingerprint),
                    localsend::Payload::files(files)?,
                )),
                _ => Ok(SendPayload::Nearby(
                    targets,
                    outbound::Payload::files(files)?,
                )),
            },
        )
        .await?;
        self.send_payload(send, permit, deadline, owner).await
    }
    async fn persist_visibility(&self, visibility: String) -> fdo::Result<()> {
        if !matches!(
            visibility.as_str(),
            "hidden" | "everyone" | "everyone-temporary"
        ) {
            return Err(fdo::Error::InvalidArgs("invalid visibility".into()));
        }
        let root = self
            .connection
            .object_server()
            .interface::<_, crate::Connect>(ROOT)
            .await?;
        let mut root = root.get_mut().await;
        let mut next = root.state.clone();
        next.quick_share_visible_until = if visibility == "everyone-temporary" {
            now().checked_add(600).ok_or_else(unavailable)?
        } else {
            0
        };
        next.quick_share_visibility = visibility;
        let next = root.store.save(&next).map_err(|_| crate::storage_error())?;
        root.state = next.clone();
        root.configuration.send_replace(next);
        drop(root);
        self.visible_until_changed(&SignalEmitter::new(&self.connection, ROOT)?)
            .await?;
        Ok(())
    }
}
#[interface(name = "org.gnome.Andromeda.Connect1.QuickShare")]
impl QuickShare {
    #[zbus(property)]
    fn bluetooth_support(&self) -> &str {
        self.bluetooth_support.borrow().as_str()
    }
    #[zbus(property)]
    fn bluetooth_links(&self) -> u32 {
        *self.bluetooth_links.borrow()
    }
    #[zbus(property)]
    fn discovering(&self) -> bool {
        *self.discovery.discovering.borrow()
    }
    #[zbus(property)]
    fn discovery_failed(&self) -> bool {
        self.discovery.discovery_failed()
    }
    #[zbus(property)]
    fn hidden_nearby(&self) -> u32 {
        self.discovery.hidden_nearby()
    }
    async fn start_discovery(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<()> {
        let owner = crate::callers::authorize_shell(&self.connection, Some(&header)).await?;
        self.discovery.start(owner).await
    }
    async fn stop_discovery(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<()> {
        crate::callers::authorize_shell(&self.connection, Some(&header)).await?;
        self.discovery.stop().await
    }
    async fn send_files(
        &self,
        nearby_id: String,
        paths: Vec<String>,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<String> {
        self.prepare_send_files(&nearby_id, paths, &header, false)
            .await
    }
    async fn prepare_files(
        &self,
        nearby_id: String,
        paths: Vec<String>,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<String> {
        self.prepare_send_files(&nearby_id, paths, &header, true)
            .await
    }
    async fn start_transfer(
        &self,
        id: String,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<()> {
        crate::callers::authorize_shell(&self.connection, Some(&header)).await?;
        let owner = header.sender().ok_or_else(unavailable)?.to_string();
        let (reply, result) = oneshot::channel();
        self.commands
            .try_send(Command::StartPrepared { id, owner, reply })
            .map_err(|_| unavailable())?;
        result.await.map_err(|_| unavailable())?
    }
    async fn send_text(
        &self,
        nearby_id: String,
        text: String,
        is_url: bool,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<String> {
        crate::callers::authorize_shell(&self.connection, Some(&header)).await?;
        let (targets, permit) = self.send_target(&nearby_id)?;
        let send = match targets.primary {
            discovery::Target::LocalSend {
                address,
                fingerprint,
            } => {
                let sender = self.localsend_sender()?;
                let payload = sender.text(text).map_err(|error| {
                    let reason =
                        if error.downcast_ref::<qs::Error>() == Some(&localsend::TEXT_TOO_LONG) {
                            localsend::TEXT_TOO_LONG.0
                        } else {
                            "invalid text"
                        };
                    fdo::Error::InvalidArgs(reason.into())
                })?;
                SendPayload::LocalSend(sender, (address, fingerprint), payload)
            }
            _ => outbound::Payload::text(text, is_url)
                .map(|payload| SendPayload::Nearby(targets, payload))
                .map_err(|_| fdo::Error::InvalidArgs("invalid text".into()))?,
        };
        self.send_payload(send, permit, file_deadline(), None).await
    }
    #[zbus(property)]
    fn visibility(&self) -> String {
        self.configuration.borrow().quick_share_visibility.clone()
    }
    #[zbus(property)]
    async fn set_visibility(
        &mut self,
        visibility: String,
        #[zbus(header)] header: Option<zbus::message::Header<'_>>,
    ) -> fdo::Result<()> {
        crate::callers::authorize_shell(&self.connection, header.as_ref()).await?;
        self.persist_visibility(visibility).await
    }
    #[zbus(property)]
    fn bluetooth_scan(&self) -> bool {
        self.configuration.borrow().quick_share_bluetooth_scan
    }
    #[zbus(property)]
    async fn set_bluetooth_scan(
        &mut self,
        enabled: bool,
        #[zbus(header)] header: Option<zbus::message::Header<'_>>,
    ) -> fdo::Result<()> {
        crate::callers::authorize(&self.connection, header.as_ref()).await?;
        let root = self
            .connection
            .object_server()
            .interface::<_, crate::Connect>(ROOT)
            .await?;
        let mut root = root.get_mut().await;
        let mut next = root.state.clone();
        next.quick_share_bluetooth_scan = enabled;
        let next = root.store.save(&next).map_err(|_| crate::storage_error())?;
        root.state = next.clone();
        root.configuration.send_replace(next);
        Ok(())
    }
    #[zbus(property)]
    fn visible_until(&self) -> u64 {
        self.configuration.borrow().quick_share_visible_until
    }
    #[zbus(property(emits_changed_signal = "const"))]
    fn download_dir(&self) -> String {
        self.download.path.to_string_lossy().into_owned()
    }
    async fn answer_transfer(
        &self,
        id: String,
        accept: bool,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<()> {
        let deadline = deadline_after(CONTROL_DEADLINE);
        if accept {
            crate::callers::authorize_shell(&self.connection, Some(&header)).await?;
        } else {
            crate::callers::authorize(&self.connection, Some(&header)).await?;
        }
        self.command(id, Action::Answer(accept), deadline).await
    }
    async fn cancel_transfer(
        &self,
        id: String,
        #[zbus(header)] header: zbus::message::Header<'_>,
    ) -> fdo::Result<()> {
        let deadline = deadline_after(CONTROL_DEADLINE);
        crate::callers::authorize(&self.connection, Some(&header)).await?;
        self.command(id, Action::Cancel, deadline).await
    }
    #[zbus(signal)]
    async fn incoming_transfer(
        emitter: &SignalEmitter<'_>,
        id: &str,
        info: HashMap<String, OwnedVariant>,
    ) -> zbus::Result<()>;
    #[zbus(signal)]
    async fn transfer_changed(
        emitter: &SignalEmitter<'_>,
        id: &str,
        state: &str,
        info: HashMap<String, OwnedVariant>,
    ) -> zbus::Result<()>;
    #[zbus(signal)]
    async fn nearby_sharing(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;
}
#[derive(Default)]
struct Status {
    listen: bool,
    publish: bool,
    browse: bool,
    localsend: Option<&'static str>,
}
#[derive(Clone)]
struct Errors {
    connection: Connection,
    shared: Arc<RwLock<HashMap<String, String>>>,
    status: Arc<tokio::sync::Mutex<Status>>,
}
impl Errors {
    async fn update(&self, update: impl FnOnce(&mut Status)) -> Result<()> {
        let mut status = self.status.lock().await;
        update(&mut status);
        let reason = if status.listen {
            Some("listen-failed")
        } else if status.publish || status.browse {
            Some("mdns-unavailable")
        } else {
            None
        };
        let errors = {
            let mut errors = self.shared.write().map_err(|_| "errors unavailable")?;
            let mut changed = false;
            for (protocol, reason) in [("quick-share", reason), ("localsend", status.localsend)] {
                if errors.get(protocol).map(String::as_str) == reason {
                    continue;
                }
                changed = true;
                match reason {
                    Some(reason) => {
                        errors.insert(protocol.into(), reason.into());
                    }
                    None => {
                        errors.remove(protocol);
                    }
                }
            }
            if !changed {
                return Ok(());
            }
            errors.clone()
        };
        fdo::Properties::properties_changed(
            &SignalEmitter::new(&self.connection, ROOT)?,
            "org.gnome.Andromeda.Connect1".try_into()?,
            HashMap::from([("Errors", zbus::Variant::from(errors))]),
            std::borrow::Cow::Borrowed(&[]),
        )
        .await?;
        Ok(())
    }
}
enum Event {
    LocalSendOffer {
        id: String,
        info: Info,
        control: mpsc::Sender<Action>,
        published: oneshot::Sender<()>,
    },
    Offer(String, Info, oneshot::Sender<()>),
    Changed(String, &'static str, Info),
    Finished(String),
    Medium(String, &'static str),
}
async fn publish_event(
    connection: &Connection,
    event: Event,
    transfers: &mut HashMap<String, Transfer>,
    stops: &mut HashMap<String, watch::Sender<bool>>,
) -> Result<()> {
    let event = if let Event::LocalSendOffer {
        id,
        info,
        control,
        published,
    } = event
    {
        if published.is_closed() {
            return Ok(());
        }
        transfers.insert(
            id.clone(),
            Transfer {
                control,
                local_action: None,
                waiting: false,
                kind: TransferKind::Incoming,
                offered: false,
                medium: Some("localsend"),
                start: None,
            },
        );
        Event::Offer(id, info, published)
    } else {
        event
    };
    match event {
        Event::LocalSendOffer { .. } => return Err("unhandled LocalSend offer".into()),
        Event::Offer(id, info, published) => {
            if let Some(medium) = transfers.get(&id).and_then(|t| t.medium) {
                export_transfer(connection, &id, medium).await?;
            }
            if let Some(transfer) = transfers.get_mut(&id) {
                transfer.waiting = !info
                    .get("trusted")
                    .and_then(|v| bool::try_from(v).ok())
                    .unwrap_or(false);
            }
            if let Some(emitter) = crate::callers::shell_emitter(connection, ROOT.try_into()?).await
            {
                QuickShare::incoming_transfer(&emitter, &id, info.into_values()).await?;
            }
            if let Some(transfer) = transfers.get_mut(&id) {
                transfer.offered = true;
            }
            // Preserve consent timeouts and trusted auto-accept when Shell is absent.
            let _ = published.send(());
        }
        Event::Medium(id, medium) => {
            if let Some(transfer) = transfers.get_mut(&id).filter(|t| t.medium.is_some()) {
                transfer.medium = Some(medium);
                if transfer.has_properties() {
                    let interface = connection
                        .object_server()
                        .interface::<_, TransferProperties>(transfer_path(&id))
                        .await?;
                    let mut properties = interface.get_mut().await;
                    properties.medium = medium;
                    properties
                        .medium_changed(interface.signal_emitter())
                        .await?;
                }
            }
        }
        Event::Changed(id, state, mut info) => {
            let transfer = transfers.get(&id);
            let report = transfer.is_some_and(|t| t.kind != TransferKind::Incoming || t.offered);
            if !matches!(state, "connecting" | "waiting" | "transferring") {
                let reason = match (state, transfer.and_then(|t| t.local_action)) {
                    ("canceled", Some(Action::Cancel)) => Some("local-canceled"),
                    ("declined", Some(Action::Answer(false))) => Some("local-declined"),
                    _ => None,
                };
                if let Some(reason) = reason {
                    info.string("error", reason)?;
                }
                if transfers.remove(&id).is_some_and(|t| t.has_properties()) {
                    connection
                        .object_server()
                        .remove::<TransferProperties, _>(transfer_path(&id))
                        .await?;
                }
            }
            if !report {
                return Ok(());
            }
            if let Some(emitter) = crate::callers::shell_emitter(connection, ROOT.try_into()?).await
            {
                QuickShare::transfer_changed(&emitter, &id, state, info.into_values()).await?;
            }
        }
        Event::Finished(id) => {
            if transfers.remove(&id).is_some_and(|t| t.has_properties()) {
                connection
                    .object_server()
                    .remove::<TransferProperties, _>(transfer_path(&id))
                    .await?;
            }
            stops.remove(&id);
        }
    }
    Ok(())
}
async fn property_changed(
    connection: &Connection,
    name: &str,
    value: zbus::Variant<'_>,
) -> Result<()> {
    fdo::Properties::properties_changed(
        &SignalEmitter::new(connection, ROOT)?,
        "org.gnome.Andromeda.Connect1.QuickShare".try_into()?,
        HashMap::from([(name, value)]),
        std::borrow::Cow::Borrowed(&[]),
    )
    .await?;
    Ok(())
}
pub async fn start(
    connection: Connection,
    configuration: watch::Receiver<State>,
    errors: Arc<RwLock<HashMap<String, String>>>,
    shutdown: watch::Receiver<bool>,
    phone: crate::dbus::Handle,
    store: Store,
) -> Result<tokio::task::JoinHandle<Result<()>>> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME").ok_or("HOME unset")?);
    let (finish_inbox, inbox_stop) = oneshot::channel();
    let (inbox, inbox_task) = crate::received::Inbox::start(&home, inbox_stop);
    let (home, download) = tokio::task::spawn_blocking(move || -> Result<_> {
        let home = Home::open(home)?;
        let download = download::Destination::new(home.clone(), inbox);
        download.ensure_directory();
        Ok((home, download))
    })
    .await??;
    let (commands, rx) = mpsc::channel(32);
    let (discovery, browse_commands, discovering) = discovery::prepare();
    let (own, instance) = watch::channel(None);
    let (ids, discovery_ids) = watch::channel(qs::endpoint::endpoint_id()?);
    let (children_stop, children_shutdown) = watch::channel(false);
    let (bluetooth_support, bluetooth_status) = watch::channel(bluetooth::Support::default());
    let (sender, localsend_sender) = watch::channel(None);
    let profile = classic_profile::Handle::default();
    connection
        .object_server()
        .at(
            ROOT,
            QuickShare {
                connection: connection.clone(),
                configuration: configuration.clone(),
                commands,
                download: download.clone(),
                home,
                discovery: discovery.clone(),
                bluetooth_support: bluetooth_status,
                bluetooth_links: profile.live_links.subscribe(),
                outgoing: Arc::new(Semaphore::new(4)),
                localsend_outgoing: Arc::new(Semaphore::new(1)),
                localsend_sender,
                linked: Arc::new(Semaphore::new(4)),
            },
        )
        .await?;
    let errors = Errors {
        connection: connection.clone(),
        shared: errors,
        status: Default::default(),
    };
    let registry = Arc::new(tokio::sync::Mutex::new(discovery::Registry::new(
        discovery.clone(),
    )));
    let localsend = (registry.clone(), discovery.discovering.clone());
    let browser = tokio::spawn(discovery::run(
        registry,
        browse_commands,
        discovering,
        configuration.clone(),
        (instance, discovery_ids),
        children_shutdown.clone(),
        errors.clone(),
    ));
    let service_shutdown = children_shutdown.clone();
    let wake = tokio::spawn(advertising::run(discovery.discovering, children_shutdown));
    Ok(tokio::spawn(async move {
        let mut shutdown = shutdown;
        let mut bluetooth = JoinSet::new();
        let result = {
            let service = run(
                connection,
                configuration,
                rx,
                errors,
                Service {
                    download,
                    phone,
                    store,
                    bluetooth_support,
                    profile,
                    localsend,
                    localsend_sender: sender,
                },
                (service_shutdown, &mut bluetooth),
                (own, ids),
            );
            tokio::pin!(service);
            tokio::select! {
                biased;
                _ = async { if !*shutdown.borrow() { let _ = shutdown.changed().await; } } => {
                    children_stop.send_replace(true);
                    service.await
                },
                result = &mut service => result,
            }
        };
        children_stop.send_replace(true);
        // Session bus errors can also interrupt transfer publication inside run().
        while bluetooth.join_next().await.is_some() {}
        let _ = browser.await;
        let _ = wake.await;
        let _ = finish_inbox.send(());
        let _ = inbox_task.await;
        result
    }))
}
// Expiry runs inside the command loop, so it never takes the QuickShare interface lock: a Shell
// Accept or Cancel holds that lock while it waits for this loop to answer.
async fn expire(connection: &Connection, expected: u64) -> Result<()> {
    if expected == 0 {
        return Ok(());
    }
    let root = connection
        .object_server()
        .interface::<_, crate::Connect>(ROOT)
        .await?;
    let mut root = root.get_mut().await;
    if root.state.quick_share_visibility != "everyone-temporary"
        || root.state.quick_share_visible_until != expected
    {
        return Ok(());
    }
    let mut next = root.state.clone();
    next.quick_share_visibility = "hidden".into();
    next.quick_share_visible_until = 0;
    let next = root.store.save(&next).map_err(|_| crate::storage_error())?;
    root.state = next.clone();
    root.configuration.send_replace(next);
    // Announce before releasing the lock, so a Visibility change saved after this one is always announced after it.
    property_changed(connection, "VisibleUntil", 0u64.into()).await?;
    property_changed(connection, "Visibility", "hidden".into()).await?;
    drop(root);
    Ok(())
}
async fn wait_until(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}
async fn run(
    connection: Connection,
    mut configuration: watch::Receiver<State>,
    mut commands: mpsc::Receiver<Command>,
    errors: Errors,
    service: Service,
    (mut shutdown, bluetooth): (watch::Receiver<bool>, &mut JoinSet<()>),
    (own, ids): (watch::Sender<Option<String>>, watch::Sender<[u8; 4]>),
) -> Result<()> {
    let (events, mut incoming) = mpsc::channel(32);
    let (advertise, ads) = watch::channel(None);
    let (refresh, refreshes) = mpsc::channel(1);
    let id = *ids.borrow();
    let salt = qs::random()?;
    let token = qs::random()?;
    let bluetooth_ids = ids.subscribe();
    let mut publisher = tokio::spawn(avahi::run(ads, refreshes, errors.clone(), own, ids.clone()));
    // Upgrade sockets are opened by their existing session.
    let limit = IncomingLimit::new(4);
    let (bluetooth_incoming, mut bluetooth_connections) = mpsc::channel(4);
    let (l2cap_incoming, mut l2cap_connections) = mpsc::channel(4);
    let (bluetooth_sighting, bluetooth_sightings) = watch::channel(0);
    let profile = service.profile;
    let mut bluetooth_support = service.bluetooth_support.subscribe();
    let mut bluetooth_links = profile.live_links.subscribe();
    bluetooth.spawn(classic::run(classic::Input {
        store: service.store.clone(),
        configuration: configuration.clone(),
        incoming: bluetooth_incoming,
        limit: limit.clone(),
        shutdown: shutdown.clone(),
        profile: profile.clone(),
    }));
    let (sightings, mut sighted) = mpsc::channel(2);
    bluetooth.spawn(bluetooth::run(
        configuration.clone(),
        sightings,
        shutdown.clone(),
        service.bluetooth_support,
        receive::Input {
            store: service.store.clone(),
            ids: bluetooth_ids,
            sightings: bluetooth_sightings,
            salt,
            token,
            token_id: id,
            profile: profile.clone(),
            incoming: l2cap_incoming,
            limit: limit.clone(),
        },
    ));
    let mut bluetooth_visibility = String::new();
    let mut listener = None;
    let mut retry_listen: Option<Instant> = None;
    let mut temporary = None;
    let mut tasks = JoinSet::new();
    tasks.spawn(localsend::run(localsend::Input {
        store: service.store.clone(),
        destination: service.download.clone(),
        errors: errors.clone(),
        events: events.clone(),
        registry: service.localsend.0,
        configuration: configuration.clone(),
        discovering: service.localsend.1,
        shutdown: shutdown.clone(),
        sender: service.localsend_sender,
    }));
    let mut transfers: HashMap<String, Transfer> = HashMap::new();
    let mut stops: HashMap<String, watch::Sender<bool>> = HashMap::new();
    loop {
        let config = configuration.borrow_and_update().clone();
        let until = config.quick_share_visible_until;
        if config.quick_share_visibility != "everyone-temporary" || until == 0 {
            temporary = None;
        } else {
            let remaining = until.saturating_sub(now());
            if remaining == 0 {
                temporary = None;
                expire(&connection, until).await?;
                continue;
            }
            if temporary.is_none_or(|(expected, _)| expected != until) {
                // Keep the armed timer monotonic even if the wall clock moves back.
                let deadline = Instant::now()
                    .checked_add(Duration::from_secs(remaining))
                    .ok_or("invalid expiry")?;
                temporary = Some((until, deadline));
            }
        }
        let enabled = config.features.iter().any(|s| s == "quick-share");
        let phone_enabled = config.features.iter().any(|s| s == "phone");
        let visible = enabled && config.quick_share_visibility != "hidden";
        if bluetooth_visibility != config.quick_share_visibility
            || !enabled
            || !config.quick_share_bluetooth_scan
        {
            bluetooth_visibility = config.quick_share_visibility.clone();
            bluetooth_sighting.send_if_modified(|last| std::mem::take(last) != 0);
        }
        for (id, stop) in &stops {
            let active = match transfers.get(id).map(|t| &t.kind) {
                Some(TransferKind::Linked) => phone_enabled,
                _ => enabled,
            };
            if !active {
                stop.send_replace(true);
            }
        }
        if visible
            && listener.is_none()
            && retry_listen.is_none_or(|deadline| deadline <= Instant::now())
        {
            let port = std::env::var("ANDROMEDA_CONNECT_QS_PORT")
                .ok()
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|p| *p > 0);
            match bind_main_listener(port) {
                Ok(socket) => {
                    listener = Some(socket);
                    retry_listen = None;
                    errors.update(|status| status.listen = false).await?;
                }
                Err(_) => {
                    errors.update(|status| status.listen = true).await?;
                    retry_listen = Instant::now().checked_add(Duration::from_secs(5));
                }
            }
        } else if !visible {
            listener = None;
            retry_listen = None;
            errors
                .update(|status| {
                    status.listen = false;
                    status.publish = false;
                })
                .await?;
        }
        let ad = if let Some(listener) = &listener {
            Some(avahi::Advertisement {
                port: listener.local_addr()?.port(),
                salt,
                endpoint: Endpoint {
                    name: config.device_name.clone(),
                    kind: 3,
                },
            })
        } else {
            None
        };
        advertise.send_if_modified(|old| {
            if *old == ad {
                false
            } else {
                *old = ad;
                true
            }
        });
        tokio::select! {
            biased;
            _ = shutdown.changed() => break,
            _ = &mut publisher => return Err("Quick Share publisher stopped".into()),
            _ = configuration.changed() => {},
            Ok(()) = bluetooth_support.changed() => {
                let support = bluetooth_support.borrow_and_update().as_str();
                property_changed(&connection, "BluetoothSupport", support.into()).await?;
            },
            Ok(()) = bluetooth_links.changed() => {
                let links = *bluetooth_links.borrow_and_update();
                property_changed(&connection, "BluetoothLinks", links.into()).await?;
            },
            Some(sighting) = sighted.recv() => {
                if enabled && config.quick_share_bluetooth_scan {
                    match sighting {
                        bluetooth::Sighting::Nearby if !visible => {
                            QuickShare::nearby_sharing(&SignalEmitter::new(&connection, ROOT)?).await?;
                        },
                        bluetooth::Sighting::Receive if config.quick_share_visibility == "everyone" => {
                            bluetooth_sighting.send_replace(now());
                        },
                        bluetooth::Sighting::Refresh if visible => {
                            let _ = refresh.try_send(());
                        },
                        _ => {},
                    }
                }
            },
            _ = wait_until(temporary.map(|(_, deadline)| deadline)) => {
                temporary = None;
                expire(&connection, until).await?;
            },
            _ = wait_until(retry_listen) => { retry_listen = None; },
            Some(command) = commands.recv() => {
                let command = match command {
                    Command::Send { send, permit, request } => {
                        if !enabled { let _ = request.reply.send(Err(unavailable())); continue; }
                        if !request.ready() { continue; }
                        let id = crate::state::random_id()?;
                        let medium = send.medium();
                        export_transfer(&connection, &id, medium).await?;
                        if !request.ready() || request.reply.send(Ok(id.clone())).is_err() {
                            connection.object_server().remove::<TransferProperties, _>(transfer_path(&id)).await?;
                            continue;
                        }
                        let (control, mut actions) = mpsc::channel(4); let (stop, mut stopped) = watch::channel(false);
                        let deadline = deadline_after(START_GRACE);
                        let (start, started) = prepare_start(request.owner, deadline);
                        transfers.insert(id.clone(), Transfer { control, local_action: None, waiting: false, kind: TransferKind::Outgoing, offered: false, medium: Some(medium), start }); stops.insert(id.clone(), stop);
                        let endpoint = Endpoint { name: config.device_name.clone(), kind: 3 };
                        let events = events.clone(); let links = profile.live_links.clone();
                        tasks.spawn(async move {
                            if wait_to_start(started, deadline, &mut actions, &mut stopped).await {
                                match send {
                                    SendPayload::Nearby(targets, payload) => outbound::run((targets, links), id, endpoint, payload, actions, events, stopped).await,
                                    SendPayload::LocalSend(sender, peer, payload) => sender.run(peer, id, payload, actions, events, stopped).await,
                                }
                            } else {
                                let _ = events.send(Event::Finished(id)).await;
                            }
                            drop(permit);
                        });
                        continue;
                    },
                    Command::SendLinked { target, files, permit, request } => {
                        if !phone_enabled || !target.is_current() {
                            let _ = request.reply.send(Err(linked::unavailable()));
                            continue;
                        }
                        if !request.ready() { continue; }
                        let id = crate::state::random_id()?;
                        if request.reply.send(Ok(id.clone())).is_ok() {
                            let (control, mut actions) = mpsc::channel(4); let (stop, mut stopped) = watch::channel(false);
                            let deadline = deadline_after(START_GRACE);
                            let (start, started) = prepare_start(request.owner, deadline);
                            transfers.insert(id.clone(), Transfer { control, local_action: None, waiting: false, kind: TransferKind::Linked, offered: false, medium: None, start }); stops.insert(id.clone(), stop);
                            let events = events.clone();
                            tasks.spawn(async move {
                                if wait_to_start(started, deadline, &mut actions, &mut stopped).await {
                                    linked::run(target, id, files, actions, events, stopped).await;
                                } else {
                                    let _ = events.send(Event::Finished(id)).await;
                                }
                                drop(permit);
                            });
                        }
                        continue;
                    },
                    Command::StartPrepared { id, owner, reply } => {
                        if reply.is_closed() { continue; }
                        let result = transfers.get_mut(&id)
                            .and_then(|transfer| transfer.start.take_if(|start| start.owner == owner))
                            .ok_or_else(|| fdo::Error::UnknownObject("unknown prepared transfer".into()))
                            .and_then(|start| {
                                if Instant::now() >= start.deadline {
                                    return Err(preparation_timeout());
                                }
                                start.start.send(()).map_err(|_| preparation_timeout())
                            });
                        let _ = reply.send(result);
                        continue;
                    },
                    Command::Control(command) => command,
                };
                command.dispatch(&mut transfers);
            },
            Some(event) = incoming.recv() => {
                if !visible && matches!(event, Event::LocalSendOffer { .. }) { continue; }
                publish_event(&connection, event, &mut transfers, &mut stops).await?;
            },
            Some(_) = tasks.join_next(), if !tasks.is_empty() => {},
            Some(inbound) = bluetooth_connections.recv() => {
                if !visible || *inbound.stopped.borrow() { continue; }
                let id = crate::state::random_id()?;
                let (control, actions) = mpsc::channel(4);
                let (stop, stopped) = watch::channel(false);
                transfers.insert(id.clone(), Transfer { control, local_action: None, waiting: false, kind: TransferKind::Incoming, offered: false, medium: Some("bluetooth"), start: None });
                stops.insert(id.clone(), stop);
                let link = session::Link { id: *ids.borrow(), disconnected: Some(inbound.stopped), pending: Some(inbound.pending), coc_limit: None };
                let peer = session::Peer { address: None, controller: service.phone.clone() };
                let path = service.download.clone(); let events = events.clone();
                tasks.spawn(async move {
                    let cause = inbound.stream.close_cause();
                    session::run_link((inbound.stream, link, Some(cause)), id, path, actions, events, stopped, peer).await;
                    drop(inbound.permit);
                    drop(inbound.lease);
                });
            },
            Some(l2cap::Incoming { accepted, pending, permit, link, id: endpoint_id }) = l2cap_connections.recv() => {
                if !visible { continue; }
                let id = crate::state::random_id()?;
                let (control, actions) = mpsc::channel(4);
                let (stop, mut stopped) = watch::channel(false);
                transfers.insert(id.clone(), Transfer { control, local_action: None, waiting: false, kind: TransferKind::Incoming, offered: false, medium: Some("bluetooth"), start: None });
                stops.insert(id.clone(), stop);
                let peer = session::Peer { address: None, controller: service.phone.clone() };
                let path = service.download.clone(); let events = events.clone();
                tasks.spawn(async move {
                    let stream = tokio::select! {
                        biased;
                        _ = stopped.wait_for(|stopped| *stopped) => None,
                        result = accepted.setup(link) => result.ok(),
                    };
                    if let Some(stream) = stream {
                        let link = session::Link { id: endpoint_id, disconnected: None, pending: Some(pending), coc_limit: Some(stream.frame_limit()) };
                        let cause = stream.close_cause();
                        session::run_link((stream, link, Some(cause)), id, path, actions, events, stopped, peer).await;
                    } else {
                        drop(pending);
                        let _ = events.send(Event::Finished(id)).await;
                    }
                    drop(permit);
                });
            },
            accepted = async { match &listener { Some(l) => l.accept().await, None => std::future::pending().await } } => {
                if let Ok((socket, SocketAddr::V4(address))) = accepted {
                    let Some((pending, permit)) = limit.try_acquire(PeerKey::Lan(*address.ip())) else { continue; };
                    let id = crate::state::random_id()?;
                    let (control, actions) = mpsc::channel(4); let (stop, stopped) = watch::channel(false);
                    transfers.insert(id.clone(), Transfer { control, local_action: None, waiting: false, kind: TransferKind::Incoming, offered: false, medium: Some("wifi-lan"), start: None }); stops.insert(id.clone(), stop);
                    let path = service.download.clone(); let events = events.clone();
                    let link = session::Link { id: *ids.borrow(), disconnected: None, pending: Some(pending), coc_limit: None };
                    let peer = session::Peer { address: Some((*address.ip()).into()), controller: service.phone.clone() };
                    tasks.spawn(async move {
                        session::run_link((socket, link, None), id, path, actions, events, stopped, peer).await;
                        drop(permit);
                    });
                }
            },
        }
    }
    listener.take();
    advertise.send_replace(None);
    for stop in stops.values() {
        stop.send_replace(true);
    }
    while !tasks.is_empty() {
        tokio::select! {
            _ = tasks.join_next() => {},
            Some(event) = incoming.recv() => {
                if !matches!(event, Event::LocalSendOffer { .. }) { publish_event(&connection, event, &mut transfers, &mut stops).await?; }
            },
        }
    }
    while let Ok(event) = incoming.try_recv() {
        if !matches!(event, Event::LocalSendOffer { .. }) {
            publish_event(&connection, event, &mut transfers, &mut stops).await?;
        }
    }
    drop(advertise);
    let _ = publisher.await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        future::{poll_fn, Future},
        pin::Pin,
        sync::atomic::{AtomicUsize, Ordering},
        task::{Context, Waker},
    };
    use zbus::{export::futures_core::Stream, message::Type, MatchRule, MessageStream};

    #[test]
    fn file_preparation_budgets_active_transfers_under_low_nofile() {
        use std::{fs, path::PathBuf};
        if std::env::var_os("ANDROMEDA_TEST_NOFILE_CHILD").is_none() {
            crate::open_files::test_subprocess(
                "quickshare::tests::file_preparation_budgets_active_transfers_under_low_nofile",
                1024,
                1024,
            );
            return;
        }
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }
        let path = std::env::temp_dir().join(format!("andromeda-fd-test-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        let fixture = Fixture(path);
        let folder = fixture.0.join("folder");
        let leaf =
            (1..crate::send_files::MAX_FOLDER_DEPTH).fold(folder.clone(), |path, _| path.join("d"));
        fs::create_dir_all(&leaf).unwrap();
        let sources: Vec<_> = (0..1000)
            .map(|index| {
                let path = leaf.join(index.to_string());
                fs::write(&path, b"").unwrap();
                path.to_str().unwrap().to_owned()
            })
            .collect();
        let home = Home::open(fixture.0.clone()).unwrap();
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let prepare = |paths| prepare_files(paths, home.clone(), file_deadline(), (), Ok);
                assert!(
                    matches!(prepare(vec![folder.to_str().unwrap().into()]).await,
                Err(fdo::Error::LimitsExceeded(message)) if message == "Too many files")
                );
                let active = prepare(sources[..400].to_vec()).await.unwrap();
                let reader = crate::send_files::Reader::new(active.sources);
                let second = prepare(sources[400..800].to_vec()).await.unwrap();
                assert_eq!(second.sources.files.len(), 400);
                drop(second);
                let receive = |count| {
                    let worker = download::Worker::with_statvfs(|_| Ok(u64::MAX));
                    let directory = fixture.0.join("downloads");
                    async move {
                        let files = (0..count)
                            .map(|id: i64| download::OfferedFile {
                                id,
                                name: id.to_string(),
                                size: 0,
                                parent_folder: None,
                            })
                            .collect();
                        worker
                            .prepare(directory, "pending".into(), files)
                            .await
                            .unwrap();
                        let result = worker.start(0).await;
                        (worker, result)
                    }
                };
                let (too_large, error) = receive(500).await;
                assert!(crate::open_files::exhausted(error.unwrap_err().as_ref()));
                assert_eq!(
                    fs::read_dir(fixture.0.join("downloads")).unwrap().count(),
                    0
                );
                too_large.cleanup().await.unwrap();
                let (incoming, started) = receive(200).await;
                assert!(started.unwrap());
                assert!(prepare(sources[..200].to_vec()).await.is_ok());
                assert!(matches!(
                    prepare(sources[..300].to_vec()).await,
                    Err(fdo::Error::LimitsExceeded(_))
                ));
                reader.close().await.unwrap();
                assert!(prepare(sources[..200].to_vec()).await.is_ok());
                incoming.cleanup().await.unwrap();
                assert!(prepare(sources[..700].to_vec()).await.is_ok());
            });
    }

    #[test]
    fn share_listeners_try_the_firewall_range_before_an_ephemeral_port() {
        let mut occupied = Vec::new();
        for next in 24860..=24867 {
            let mut attempts = Vec::new();
            let selected = bind_share_port(None, |port| {
                attempts.push(port);
                if occupied.contains(&port) {
                    Err(io::ErrorKind::AddrInUse.into())
                } else {
                    Ok(port)
                }
            })
            .unwrap();
            assert_eq!(selected, next);
            occupied.push(next);
            assert_eq!(attempts, occupied);
        }
        let mut attempts = Vec::new();
        let fallback = bind_share_port(None, |port| {
            attempts.push(port);
            if port == 0 {
                Ok(43210)
            } else {
                Err(io::ErrorKind::AddrInUse.into())
            }
        })
        .unwrap();
        assert_eq!(fallback, 43210);
        occupied.push(0);
        assert_eq!(attempts, occupied);

        let selected = bind_share_port(Some(1234), Ok).unwrap();
        assert_eq!(selected, 1234);
        let error = bind_share_port::<()>(Some(24862), |port| {
            assert_eq!(port, 24862);
            Err(io::ErrorKind::AddrInUse.into())
        });
        assert_eq!(error.unwrap_err().kind(), io::ErrorKind::AddrInUse);

        let error = bind_share_port::<()>(None, |port| {
            assert_eq!(port, 24860);
            Err(io::ErrorKind::PermissionDenied.into())
        });
        assert_eq!(error.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
    }

    #[tokio::test(start_paused = true)]
    async fn temporary_visibility_expires_once_and_the_loop_blocks() {
        struct Fixture(Store);
        impl Drop for Fixture {
            fn drop(&mut self) {
                std::fs::remove_dir_all(&self.0.root).unwrap();
            }
        }
        let root = std::env::temp_dir().join(format!(
            "andromeda-qs-expiry-test-{}",
            crate::state::random_id().unwrap()
        ));
        crate::state::private_dir(&root).unwrap();
        let fixture = Fixture(Store::for_test(root));
        let store = &fixture.0;
        let mut config = store.load("Test".into()).unwrap();
        // The window still expires with the feature off, without opening sockets.
        let window = Duration::from_secs(600);
        config.quick_share_visibility = "everyone-temporary".into();
        config.quick_share_visible_until = now() + window.as_secs();
        let until = config.quick_share_visible_until;
        let config = store.save(&config).unwrap();
        let initial_writes = store.state_writes();
        let (configuration, settings) = watch::channel(config.clone());
        let (phone_commands, _phone_rx) = mpsc::channel(1);
        let phone = crate::dbus::Handle(phone_commands);
        let (a, b) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let connection = zbus::connection::Builder::authenticated_socket(a, guid.clone())
            .p2p()
            .serve_at(
                ROOT,
                crate::Connect {
                    callers: Default::default(),
                    state: config,
                    store: store.clone(),
                    enabled: watch::channel(false).0,
                    configuration,
                    phone: phone.clone(),
                    phone_errors: Default::default(),
                },
            )
            .build()
            .await
            .unwrap();
        let peer = zbus::connection::Builder::authenticated_socket(b, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let rule = MatchRule::builder()
            .msg_type(Type::Signal)
            .path(ROOT)
            .interface("org.freedesktop.DBus.Properties")
            .member("PropertiesChanged")
            .add_arg("org.gnome.Andromeda.Connect1.QuickShare")
            .build()
            .unwrap();
        let mut changes = MessageStream::for_match_rule(rule, &peer, None)
            .await
            .unwrap();
        let (commands, rx) = mpsc::channel(1);
        let (discovery, _browse, _discovering) = discovery::prepare();
        let (bluetooth_support, support) = watch::channel(bluetooth::Support::default());
        let (sender, localsend_sender) = watch::channel(None);
        let profile = classic_profile::Handle::default();
        let home = Home::open(store.root.clone()).unwrap();
        let download = download::Destination::from(store.root.join("Downloads"));
        connection
            .object_server()
            .at(
                ROOT,
                QuickShare {
                    connection: connection.clone(),
                    configuration: settings.clone(),
                    commands,
                    download: download.clone(),
                    home,
                    discovery,
                    bluetooth_support: support,
                    bluetooth_links: profile.live_links.subscribe(),
                    outgoing: Arc::new(Semaphore::new(4)),
                    localsend_outgoing: Arc::new(Semaphore::new(1)),
                    localsend_sender,
                    linked: Arc::new(Semaphore::new(4)),
                },
            )
            .await
            .unwrap();
        let errors = Errors {
            connection: connection.clone(),
            status: Default::default(),
            shared: Default::default(),
        };
        let (stop, shutdown) = watch::channel(false);
        let (own, _instance) = watch::channel(None);
        let service = Service {
            download,
            phone,
            store: store.clone(),
            bluetooth_support,
            profile,
            localsend: {
                let (handle, _, _) = discovery::prepare();
                let watching = handle.discovering.clone();
                (
                    Arc::new(tokio::sync::Mutex::new(discovery::Registry::new(handle))),
                    watching,
                )
            },
            localsend_sender: sender,
        };
        let (started, ready) = oneshot::channel();
        let polls = Arc::new(AtomicUsize::new(0));
        let task_polls = polls.clone();
        let task_connection = connection.clone();
        let task = tokio::spawn(async move {
            let mut bluetooth = JoinSet::new();
            let run = run(
                task_connection,
                settings,
                rx,
                errors,
                service,
                (shutdown, &mut bluetooth),
                (own, watch::channel(*b"Test").0),
            );
            tokio::pin!(run);
            let mut started = Some(started);
            poll_fn(|cx| {
                task_polls.fetch_add(1, Ordering::Relaxed);
                let result = run.as_mut().poll(cx);
                if let Some(started) = started.take() {
                    started.send(()).unwrap();
                }
                result
            })
            .await
        });
        ready.await.unwrap();
        assert_eq!(store.state_writes(), initial_writes);
        // An Accept or Cancel holds the QuickShare interface while it waits for the loop: expiry must not need it.
        let quick_share = connection
            .object_server()
            .interface::<_, QuickShare>(ROOT)
            .await
            .unwrap();
        let held = quick_share.get().await;
        tokio::time::advance(window).await;

        for (property, value) in [
            ("VisibleUntil", zbus::Variant::from(0u64)),
            ("Visibility", zbus::Variant::from("hidden")),
        ] {
            let message = tokio::time::timeout(
                Duration::from_secs(1),
                poll_fn(|cx| Pin::new(&mut changes).poll_next(cx)),
            )
            .await
            .unwrap()
            .unwrap()
            .unwrap();
            let body = message.body();
            let (_, changed, _): (&str, HashMap<&str, zbus::Variant<'_>>, Vec<&str>) =
                body.deserialize().unwrap();
            assert_eq!(changed, HashMap::from([(property, value)]));
        }
        drop(held);
        let saved = store.load("Test".into()).unwrap();
        assert_eq!(saved.quick_share_visibility, "hidden");
        assert_eq!(saved.quick_share_visible_until, 0);
        assert_eq!(store.state_writes(), initial_writes + 1);

        let idle_polls = polls.load(Ordering::Relaxed);
        expire(&connection, 0).await.unwrap();
        expire(&connection, until).await.unwrap();
        tokio::time::advance(window).await;
        tokio::task::yield_now().await;
        assert_eq!(store.state_writes(), initial_writes + 1);
        assert_eq!(polls.load(Ordering::Relaxed), idle_polls);
        assert!(Pin::new(&mut changes)
            .poll_next(&mut Context::from_waker(Waker::noop()))
            .is_pending());
        stop.send_replace(true);
        task.await.unwrap().unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn file_preparation_times_out_while_the_blocking_worker_is_busy() {
        let directory = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let home = Home::open(directory.clone()).unwrap();
        let slots = Arc::new(Semaphore::new(1));
        let permit = Arc::new(slots.clone().try_acquire_owned().unwrap());
        let (entered, working) = oneshot::channel();
        let (release, blocked) = std::sync::mpsc::channel::<()>();
        let job = tokio::spawn(prepare_files(
            vec![directory.join("Cargo.toml").to_str().unwrap().into()],
            home,
            file_deadline(),
            permit,
            move |files| {
                entered.send(()).unwrap();
                blocked.recv()?;
                Ok(files)
            },
        ));
        working.await.unwrap();
        tokio::time::advance(FILE_PREPARATION).await;
        assert!(matches!(job.await.unwrap(), Err(fdo::Error::TimedOut(_))));
        assert_eq!(slots.available_permits(), 0);
        release.send(()).unwrap();
        assert!(slots.acquire().await.is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn preparation_requires_confirmation_and_discards_canceled_or_expired_ids() {
        for (confirm, cancel, disable) in [
            (false, false, false),
            (true, false, false),
            (true, true, false),
            (true, false, true),
        ] {
            let deadline = deadline_after(START_GRACE);
            let (start, started) = prepare_start(Some(":1.2".into()), deadline);
            let mut start = start.map(|start| start.start);
            let (control, mut actions) = mpsc::channel(1);
            let (stop, mut stopped) = watch::channel(false);
            if confirm {
                start.take().unwrap().send(()).unwrap();
            }
            if cancel {
                control.send(Action::Cancel).await.unwrap();
            }
            if disable {
                stop.send_replace(true);
            }
            assert_eq!(
                wait_to_start(started, deadline, &mut actions, &mut stopped).await,
                confirm && !cancel && !disable
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn expired_or_abandoned_command_is_never_ready_to_start() {
        let (reply, result) = oneshot::channel();
        let mut request = SendRequest {
            deadline: file_deadline(),
            owner: None,
            reply,
        };
        assert!(request.ready());
        request.deadline = Instant::now();
        assert!(!request.ready());
        request.deadline = file_deadline();
        drop(result);
        assert!(!request.ready());
    }

    #[tokio::test(start_paused = true)]
    async fn expired_queued_control_does_not_reach_a_waiting_transfer() {
        let id = "waiting".to_string();
        let (control, mut actions) = mpsc::channel(1);
        let mut transfers = HashMap::from([(
            id.clone(),
            Transfer {
                control,
                local_action: None,
                waiting: true,
                kind: TransferKind::Incoming,
                offered: true,
                medium: Some("wifi-lan"),
                start: None,
            },
        )]);
        let (commands, mut queue) = mpsc::channel(1);
        let (reply, result) = oneshot::channel();
        commands
            .try_send(Command::Control(Control {
                id: id.clone(),
                action: Action::Answer(true),
                deadline: deadline_after(CONTROL_DEADLINE),
                reply,
            }))
            .unwrap();
        tokio::time::advance(CONTROL_DEADLINE + Duration::from_secs(1)).await;

        let Command::Control(command) = queue.try_recv().unwrap() else {
            unreachable!();
        };
        command.dispatch(&mut transfers);

        assert_eq!(result.await.unwrap(), Err(unavailable()));
        assert!(matches!(
            actions.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        assert!(transfers[&id].waiting && transfers[&id].local_action.is_none());
    }

    #[tokio::test]
    async fn transfer_medium_is_read_only_updates_and_retires_with_transfer() {
        let (a, b) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let connection = zbus::connection::Builder::authenticated_socket(a, guid.clone())
            .p2p()
            .serve_at(ROOT, fdo::ObjectManager)
            .build()
            .await
            .unwrap();
        let peer = zbus::connection::Builder::authenticated_socket(b, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let (control, _) = mpsc::channel(1);
        let mut transfers = HashMap::from([(
            "test".into(),
            Transfer {
                control,
                local_action: None,
                waiting: false,
                kind: TransferKind::Outgoing,
                offered: false,
                medium: Some("bluetooth"),
                start: None,
            },
        )]);
        let mut stops = HashMap::new();
        export_transfer(&connection, "test", "bluetooth")
            .await
            .unwrap();
        let properties = zbus::Proxy::new(
            &peer,
            "org.gnome.Andromeda.Connect",
            transfer_path("test"),
            "org.gnome.Andromeda.Connect1.Transfer",
        )
        .await
        .unwrap();
        assert_eq!(
            properties.get_property::<String>("Medium").await.unwrap(),
            "bluetooth"
        );
        assert!(properties.set_property("Medium", "wifi-lan").await.is_err());
        publish_event(
            &connection,
            Event::Medium("test".into(), "wifi-lan"),
            &mut transfers,
            &mut stops,
        )
        .await
        .unwrap();
        // A fresh proxy avoids reading the previous proxy's cached property.
        let properties = zbus::Proxy::new(
            &peer,
            "org.gnome.Andromeda.Connect",
            transfer_path("test"),
            "org.gnome.Andromeda.Connect1.Transfer",
        )
        .await
        .unwrap();
        assert_eq!(
            properties.get_property::<String>("Medium").await.unwrap(),
            "wifi-lan"
        );
        publish_event(
            &connection,
            Event::Changed("test".into(), "done", Info::new()),
            &mut transfers,
            &mut stops,
        )
        .await
        .unwrap();
        assert!(connection
            .object_server()
            .interface::<_, TransferProperties>(transfer_path("test"))
            .await
            .is_err());
    }
}
