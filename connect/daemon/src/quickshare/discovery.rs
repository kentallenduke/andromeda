use super::{
    ble_discovery,
    bluetooth::{bounded, proxy},
    info::peer_string,
    property_changed,
    upgrade::{active_ipv4_interfaces, LanInterface},
    Errors, QuickShare, Result, State,
};
use andromeda_connect_quickshare::endpoint::{self, Endpoint, EndpointInfo};
use std::{
    collections::{btree_map::Entry, hash_map::RandomState, BTreeMap, HashMap, HashSet},
    future::{poll_fn, Future},
    hash::BuildHasher,
    net::{Ipv4Addr, SocketAddrV4},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, RwLock,
    },
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot, watch, Mutex},
    task::JoinSet,
    time::Instant,
};
use zbus::{
    export::futures_core::Stream, fdo, interface, message::Type, object_server::SignalEmitter,
    Connection, MatchRule, MessageStream, OwnedObjectPath,
};

const NAME: &str = "org.freedesktop.Avahi";
const INTERFACE: &str = "org.freedesktop.Avahi.ServiceBrowser";
pub(super) const MAX_NEARBY: usize = 32;
const ROW_UPDATE_INTERVAL: Duration = Duration::from_millis(500);
const MAX_SOURCE_TARGETS: usize = 128;
#[derive(Clone, PartialEq, Eq)]
#[cfg_attr(test, derive(Debug))]
pub(super) enum Target {
    Lan(SocketAddrV4),
    Bluetooth {
        local: [u8; 6],
        peer: [u8; 6],
    },
    LocalSend {
        address: SocketAddrV4,
        fingerprint: String,
    },
}
#[derive(Clone)]
pub(super) struct Targets {
    pub primary: Target,
    pub alternate: Option<Target>,
}
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Source {
    Lan(Key),
    Bluetooth([u8; 4]),
}
#[derive(Clone)]
pub(super) struct Candidate {
    pub endpoint_id: [u8; 4],
    pub endpoint: Endpoint,
    pub target: Target,
}
type Preferred = BTreeMap<[u8; 4], (Candidate, Option<Target>)>;
#[derive(PartialEq, Eq)]
pub(super) enum LocalSendDiscovery {
    Pending,
    Ready,
    Failed,
    Stopped,
}
// Only discovery tasks take this lock; never the Connect or QuickShare interface.
// Sources sort LAN first, so removing one medium immediately exposes the other.
pub(super) struct Registry {
    sources: BTreeMap<Source, Candidate>,
    first_seen: HashMap<[u8; 4], (Instant, Target)>,
    changes: watch::Sender<()>,
    exported: HashMap<[u8; 4], (String, Candidate)>,
    handle: Handle,
    hidden_lan: HiddenNearby,
    hidden_ble: HashSet<[u8; 4]>,
    localsend: BTreeMap<String, LocalSend>,
    localsend_exported: BTreeMap<String, (String, LocalSend)>,
    localsend_initial_targets: HashMap<String, Target>,
    quick_share_failed: bool,
    localsend_status: LocalSendDiscovery,
}
#[derive(Clone, PartialEq, Eq)]
pub(super) struct LocalSend {
    pub name: String,
    pub kind: &'static str,
    pub address: SocketAddrV4,
    pub fingerprint: String,
}

impl Registry {
    pub fn new(handle: Handle) -> Self {
        Self {
            handle,
            sources: Default::default(),
            first_seen: Default::default(),
            changes: watch::channel(()).0,
            exported: Default::default(),
            hidden_lan: Default::default(),
            hidden_ble: Default::default(),
            localsend: Default::default(),
            localsend_exported: Default::default(),
            localsend_initial_targets: Default::default(),
            quick_share_failed: false,
            localsend_status: LocalSendDiscovery::Pending,
        }
    }
    pub async fn localsend_status(
        &mut self,
        session: &Connection,
        status: LocalSendDiscovery,
    ) -> Result<()> {
        self.localsend_status = status;
        self.publish_discovery_failure(session).await
    }
    async fn publish_discovery_failure(&self, session: &Connection) -> Result<()> {
        let failed = self.quick_share_failed
            && matches!(
                self.localsend_status,
                LocalSendDiscovery::Failed | LocalSendDiscovery::Stopped
            );
        if self.handle.discovery_failed.swap(failed, Ordering::Relaxed) != failed {
            property_changed(session, "DiscoveryFailed", failed.into()).await?;
        }
        Ok(())
    }
    pub async fn localsend(
        &mut self,
        session: &Connection,
        peers: BTreeMap<String, LocalSend>,
    ) -> Result<()> {
        if *self.handle.discovering.borrow() {
            self.localsend = peers;
            let allowed = MAX_NEARBY.saturating_sub(self.exported.len());
            self.reconcile_localsend(session, allowed).await?;
        }
        Ok(())
    }
    async fn clear(&mut self, session: &Connection) -> Result<()> {
        self.sources.clear();
        self.hidden_lan = HiddenNearby::default();
        self.hidden_ble.clear();
        self.localsend.clear();
        self.quick_share_failed = false;
        if self.localsend_status != LocalSendDiscovery::Stopped {
            self.localsend_status = LocalSendDiscovery::Pending;
        }
        self.publish_discovery_failure(session).await?;
        self.reconcile(session).await
    }
    async fn remove(&self, session: &Connection, id: &str) -> Result<()> {
        self.handle
            .targets
            .write()
            .map_err(|_| "nearby unavailable")?
            .insert(id.into(), None);
        match session.object_server().remove::<Nearby, _>(path(id)).await {
            Ok(_) | Err(zbus::Error::InterfaceNotFound) => {}
            Err(error) => return Err(error.into()),
        }
        self.handle
            .targets
            .write()
            .map_err(|_| "nearby unavailable")?
            .remove(id);
        Ok(())
    }
    fn preferred(&self) -> Preferred {
        let mut preferred = Preferred::new();
        for (source, candidate) in &self.sources {
            let (first, alternate) = preferred
                .entry(candidate.endpoint_id)
                .or_insert_with(|| (candidate.clone(), None));
            if matches!(source, Source::Bluetooth(_)) && matches!(first.target, Target::Lan(_)) {
                *alternate = Some(candidate.target.clone());
            }
        }
        preferred
    }
    fn observe(&mut self) -> Result<Preferred> {
        let preferred = self.preferred();
        let now = Instant::now();
        self.first_seen.retain(|id, _| preferred.contains_key(id));
        for (id, (candidate, _)) in &preferred {
            let seen = self
                .first_seen
                .entry(*id)
                .or_insert_with(|| (now, candidate.target.clone()));
            if seen.1 != candidate.target {
                *seen = (now, candidate.target.clone());
            }
        }
        let mut targets = self
            .handle
            .targets
            .write()
            .map_err(|_| "nearby unavailable")?;
        for (endpoint_id, (id, _)) in &self.exported {
            if let Some(target) = targets.get_mut(id) {
                let Some(current) = target else { continue };
                if let Some((_, alternate)) = preferred
                    .get(endpoint_id)
                    .filter(|(candidate, _)| candidate.target == current.primary)
                {
                    current.alternate.clone_from(alternate);
                } else {
                    // A queued click must fail even if the old target returns before publication.
                    *target = None;
                }
            }
        }
        Ok(preferred)
    }
    fn sources_changed(&mut self) -> Result<()> {
        self.observe()?;
        self.changes.send_replace(());
        Ok(())
    }
    async fn unexport(&mut self, session: &Connection, endpoint_id: &[u8; 4]) -> Result<()> {
        let (id, _) = self.exported.get(endpoint_id).ok_or("nearby unavailable")?;
        self.remove(session, id).await?;
        self.exported.remove(endpoint_id);
        Ok(())
    }
    pub(super) async fn reconcile(&mut self, session: &Connection) -> Result<()> {
        let mut preferred: Vec<_> = self.observe()?.into_iter().collect();
        preferred.sort_by_key(|(id, _)| (self.first_seen.get(id).map(|(seen, _)| *seen), *id));
        preferred.truncate(MAX_NEARBY);
        let eligible: HashSet<_> = preferred.iter().map(|(id, _)| *id).collect();
        let removed: Vec<_> = {
            let targets = self
                .handle
                .targets
                .read()
                .map_err(|_| "nearby unavailable")?;
            self.exported
                .iter()
                .filter(|(endpoint_id, (id, _))| {
                    !eligible.contains(*endpoint_id)
                        || !targets.get(id).is_some_and(Option::is_some)
                })
                .map(|(endpoint_id, _)| *endpoint_id)
                .collect()
        };
        for endpoint_id in removed {
            self.unexport(session, &endpoint_id).await?;
        }
        let allowed = MAX_NEARBY.saturating_sub(preferred.len());
        self.reconcile_localsend(session, allowed).await?;
        for (endpoint_id, (candidate, alternate)) in preferred {
            let targets = Targets {
                primary: candidate.target.clone(),
                alternate,
            };
            let id = match self.exported.get(&endpoint_id) {
                Some((id, current)) if current.endpoint != candidate.endpoint => {
                    let id = id.clone();
                    self.unexport(session, &endpoint_id).await?;
                    id
                }
                Some(_) => continue,
                None => crate::state::random_id()?,
            };
            // Track the id before exporting because zbus can fail after registering it.
            self.handle
                .targets
                .write()
                .map_err(|_| "nearby unavailable")?
                .insert(id.clone(), Some(targets));
            let endpoint_key = format!("{:016x}", self.handle.endpoint_keys.hash_one(endpoint_id));
            let nearby = Nearby {
                id: id.clone(),
                endpoint_key,
                kind: candidate.endpoint.kind_name(),
                name: candidate.endpoint.name.clone(),
                protocol: "quick-share",
            };
            self.exported.insert(endpoint_id, (id.clone(), candidate));
            session.object_server().at(path(&id), nearby).await?;
        }
        let hidden: HashSet<_> = self
            .hidden_lan
            .0
            .keys()
            .filter_map(|name| endpoint::parse_instance(name).ok())
            .chain(self.hidden_ble.iter().copied())
            .filter(|id| !self.exported.contains_key(id))
            .collect();
        self.handle
            .set_hidden_nearby(session, hidden.len().min(MAX_NEARBY) as u32)
            .await
    }
    async fn reconcile_localsend(&mut self, session: &Connection, allowed: usize) -> Result<()> {
        let eligible: HashSet<_> = self.localsend.keys().take(allowed).collect();
        let removed: Vec<_> = self
            .localsend_exported
            .keys()
            .filter(|id| !eligible.contains(id))
            .cloned()
            .collect();
        for source_id in removed {
            let (id, _) = self
                .localsend_exported
                .get(&source_id)
                .ok_or("nearby unavailable")?;
            self.remove(session, id).await?;
            self.localsend_exported.remove(&source_id);
        }
        for (source_id, peer) in self.localsend.iter().take(allowed) {
            let target = Target::LocalSend {
                address: peer.address,
                fingerprint: peer.fingerprint.clone(),
            };
            let current = self.localsend_exported.get(source_id);
            let id = match current {
                Some((_, old)) if old == peer => continue,
                Some((id, old))
                    if old.address == peer.address && old.fingerprint == peer.fingerprint =>
                {
                    id.clone()
                }
                Some(_) => format!("ls-{}", crate::state::random_id()?),
                None => {
                    // Keep the fingerprint-derived ID bound to its first dial target,
                    // even if the row expires or is evicted. Bound that history too.
                    if self.localsend_initial_targets.len() < MAX_NEARBY {
                        self.localsend_initial_targets
                            .entry(source_id.clone())
                            .or_insert_with(|| target.clone());
                    }
                    if self.localsend_initial_targets.get(source_id) == Some(&target) {
                        source_id.clone()
                    } else {
                        format!("ls-{}", crate::state::random_id()?)
                    }
                }
            };
            if let Some((old_id, _)) = current {
                self.remove(session, old_id).await?;
            }
            self.localsend_exported
                .insert(source_id.clone(), (id.clone(), peer.clone()));
            self.handle
                .targets
                .write()
                .map_err(|_| "nearby unavailable")?
                .insert(
                    id.clone(),
                    Some(Targets {
                        primary: target,
                        alternate: None,
                    }),
                );
            let endpoint_key = format!(
                "{:016x}",
                self.handle
                    .endpoint_keys
                    .hash_one(("localsend", peer.fingerprint.as_str()))
            );
            session
                .object_server()
                .at(
                    path(&id),
                    Nearby {
                        id,
                        endpoint_key,
                        name: peer.name.clone(),
                        kind: peer.kind,
                        protocol: "localsend",
                    },
                )
                .await?;
        }
        Ok(())
    }
    pub fn bluetooth(
        &mut self,
        mut found: BTreeMap<[u8; 4], Candidate>,
        hidden: HashSet<[u8; 4]>,
    ) -> Result<()> {
        let mut retained = 0usize;
        self.sources.retain(|source, previous| {
            let Source::Bluetooth(id) = source else {
                return true;
            };
            let Entry::Occupied(entry) = found.entry(*id) else {
                return false;
            };
            if entry.get().target != previous.target {
                return false;
            }
            *previous = entry.remove();
            retained = retained.saturating_add(1);
            true
        });
        self.sources.extend(
            found
                .into_iter()
                .take(MAX_SOURCE_TARGETS.saturating_sub(retained))
                .map(|(id, candidate)| (Source::Bluetooth(id), candidate)),
        );
        self.hidden_ble = hidden;
        self.sources_changed()
    }
    fn clear_lan(&mut self) -> Result<()> {
        self.sources
            .retain(|source, _| !matches!(source, Source::Lan(_)));
        self.hidden_lan = HiddenNearby::default();
        self.sources_changed()
    }
}
struct Nearby {
    id: String,
    endpoint_key: String,
    name: String,
    kind: &'static str,
    protocol: &'static str,
}
#[interface(name = "org.gnome.Andromeda.Connect1.Nearby")]
impl Nearby {
    #[zbus(property(emits_changed_signal = "const"))]
    fn id(&self) -> &str {
        &self.id
    }
    // Unlike the send ID, this can identify a reappearing endpoint while the daemon runs.
    #[zbus(property(emits_changed_signal = "const"))]
    fn endpoint_key(&self) -> &str {
        &self.endpoint_key
    }
    #[zbus(property(emits_changed_signal = "const"))]
    fn name(&self) -> String {
        peer_string("device-name", &self.name)
    }
    #[zbus(property(emits_changed_signal = "const"), name = "Type")]
    fn kind(&self) -> &str {
        self.kind
    }
    #[zbus(property(emits_changed_signal = "const"))]
    fn protocol(&self) -> &str {
        self.protocol
    }
}
pub(super) enum Command {
    Start(watch::Receiver<()>, oneshot::Sender<fdo::Result<()>>),
    Stop(oneshot::Sender<fdo::Result<()>>),
}
#[derive(Clone)]
pub(super) struct Handle {
    commands: mpsc::Sender<Command>,
    targets: Arc<RwLock<HashMap<String, Option<Targets>>>>,
    endpoint_keys: RandomState,
    hidden_nearby: Arc<AtomicU32>,
    discovery_failed: Arc<AtomicBool>,
    pub discovering: watch::Receiver<bool>,
}
impl Handle {
    pub async fn start(&self, owner: watch::Receiver<()>) -> fdo::Result<()> {
        let (reply, result) = oneshot::channel();
        self.commands
            .try_send(Command::Start(owner, reply))
            .map_err(|_| super::unavailable())?;
        result.await.map_err(|_| super::unavailable())?
    }
    pub async fn stop(&self) -> fdo::Result<()> {
        let (reply, result) = oneshot::channel();
        self.commands
            .try_send(Command::Stop(reply))
            .map_err(|_| super::unavailable())?;
        result.await.map_err(|_| super::unavailable())?
    }
    pub fn targets(&self, id: &str) -> fdo::Result<Targets> {
        self.targets
            .read()
            .map_err(|_| super::unavailable())?
            .get(id)
            .cloned()
            .flatten()
            .ok_or_else(|| fdo::Error::UnknownObject("unknown nearby device".into()))
    }
    #[cfg(test)]
    fn target(&self, id: &str) -> fdo::Result<Target> {
        Ok(self.targets(id)?.primary)
    }
    pub fn hidden_nearby(&self) -> u32 {
        self.hidden_nearby.load(Ordering::Relaxed)
    }
    pub fn discovery_failed(&self) -> bool {
        self.discovery_failed.load(Ordering::Relaxed)
    }
    async fn set_hidden_nearby(&self, connection: &Connection, count: u32) -> Result<()> {
        if self.hidden_nearby.swap(count, Ordering::Relaxed) != count {
            let iface = connection
                .object_server()
                .interface::<_, QuickShare>(crate::ROOT)
                .await?;
            iface
                .get()
                .await
                .hidden_nearby_changed(&SignalEmitter::new(connection, crate::ROOT)?)
                .await?;
        }
        Ok(())
    }
}
fn seconds() -> u64 {
    std::env::var("ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|v| (1..=120).contains(v))
        .unwrap_or(120)
}
fn path(id: &str) -> String {
    format!("{}/nearby/{}", crate::ROOT, id.replace('-', "_"))
}
type Item = (i32, i32, String, String, String, u32);
type Key = (i32, i32, String, String, String);
fn key(item: &Item) -> Key {
    (
        item.0,
        item.1,
        item.2.clone(),
        item.3.clone(),
        item.4.clone(),
    )
}
#[derive(Default)]
struct HiddenNearby(HashMap<String, HashSet<Key>>);
impl HiddenNearby {
    fn count(&self) -> usize {
        self.0.len()
    }
    fn contains_name(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }
    fn contains(&self, key: &Key) -> bool {
        self.0.get(&key.2).is_some_and(|keys| keys.contains(key))
    }
    fn add(&mut self, key: Key) -> bool {
        let count = self.count();
        if count < MAX_NEARBY || self.contains_name(&key.2) {
            self.0.entry(key.2.clone()).or_default().insert(key);
        }
        self.count() != count
    }
    fn remove(&mut self, key: &Key) -> bool {
        if let Some(keys) = self.0.get_mut(&key.2) {
            keys.remove(key);
            if keys.is_empty() {
                self.0.remove(&key.2);
                return true;
            }
        }
        false
    }
}
fn decode_txt(txt: Vec<Vec<u8>>) -> Option<EndpointInfo> {
    // Bound both the aggregate and individual records before decoding `n`.
    if txt.len() > 32 || txt.iter().any(|v| v.len() > 1024) {
        return None;
    }
    let mut records = txt.iter().filter_map(|v| v.strip_prefix(b"n="));
    let value = std::str::from_utf8(records.next()?).ok()?;
    if records.next().is_some() {
        return None;
    }
    EndpointInfo::from_txt(value).ok()
}
fn lan_address_allowed(address: Ipv4Addr, interfaces: &[LanInterface]) -> bool {
    !address.is_loopback()
        && !address.is_unspecified()
        && !address.is_multicast()
        && !address.is_broadcast()
        && interfaces.iter().any(|nic| nic.contains(address))
}

pub(super) fn on_local_subnet(address: Ipv4Addr) -> bool {
    active_ipv4_interfaces().is_ok_and(|nics| lan_address_allowed(address, &nics))
}

struct LanDiscovery {
    registry: Arc<Mutex<Registry>>,
    failed: watch::Sender<bool>,
}
impl LanDiscovery {
    async fn clear(&self) -> Result<()> {
        self.registry.lock().await.clear_lan()
    }
}
async fn browse(
    bus: &Connection,
    own: watch::Receiver<Option<String>>,
    lan: &LanDiscovery,
    owner: &str,
    cleanup: &mut Option<zbus::Proxy<'static>>,
) -> Result<()> {
    let mut tasks = JoinSet::new();
    let server = proxy(bus, owner, "/", "org.freedesktop.Avahi.Server2").await?;
    let browser_path: OwnedObjectPath = bounded(server.call(
        "ServiceBrowserPrepare",
        &(-1i32, 0i32, endpoint::SERVICE, "local", 0u32),
    ))
    .await?;
    let browser = proxy(bus, owner, browser_path.as_str(), INTERFACE).await?;
    *cleanup = Some(browser.clone());
    let rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender(owner)
        .path(browser_path)
        .interface(INTERFACE)
        .build()?;
    let mut stream = bounded(MessageStream::for_match_rule(
        rule,
        bus,
        std::num::NonZeroUsize::new(64),
    ))
    .await?;
    let (items, mut incoming) = mpsc::channel(128);
    let (overflow, mut failed) = watch::channel(false);
    tasks.spawn(async move {
        while let Some(Ok(message)) =
            poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
        {
            // Never block this bus connection's reply handling on our resolver.
            if items.try_send(message).is_err() {
                break;
            }
        }
        overflow.send_replace(true);
    });
    let work = async {
        bounded(browser.call::<_, _, ()>("Start", &())).await?;
        lan.failed.send_replace(false);
        let mut found = HashSet::<Key>::new();
        loop {
            let message = incoming.recv().await.ok_or("browser ended")?;
            let header = message.header();
            let member = header.member().map(|m| m.as_str()).unwrap_or("");
            if member == "Failure" {
                return Err("browser failed".into());
            }
            if !matches!(member, "ItemNew" | "ItemRemove") {
                continue;
            }
            let Ok(item) = message.body().deserialize::<Item>() else {
                continue;
            };
            if item.1 != 0
                || item.3 != endpoint::SERVICE
                || own.borrow().as_deref() == Some(item.2.as_str())
                || endpoint::parse_instance(&item.2).is_err()
            {
                continue;
            }
            let key = key(&item);
            if member == "ItemRemove" {
                let mut registry = lan.registry.lock().await;
                let hidden_changed = registry.hidden_lan.remove(&key);
                if found.remove(&key) {
                    registry.sources.remove(&Source::Lan(key));
                    registry.sources_changed()?;
                } else if hidden_changed {
                    registry.sources_changed()?;
                }
                continue;
            }
            if found.contains(&key) || lan.registry.lock().await.hidden_lan.contains(&key) {
                continue;
            }
            type Resolved = (
                i32,
                i32,
                String,
                String,
                String,
                String,
                i32,
                String,
                u16,
                Vec<Vec<u8>>,
                u32,
            );
            let answer: Result<Resolved> = bounded(server.call(
                "ResolveService",
                &(item.0, item.1, &item.2, &item.3, &item.4, 0i32, 0u32),
            ))
            .await;
            let Ok((
                interface,
                protocol,
                name,
                kind,
                domain,
                _,
                address_protocol,
                address,
                port,
                txt,
                _,
            )) = answer
            else {
                continue;
            };
            if (interface, protocol, &name, &kind, &domain)
                != (item.0, item.1, &item.2, &item.3, &item.4)
                || address_protocol != 0
                || port == 0
            {
                continue;
            }
            let (Ok(address), Some(endpoint)) = (address.parse::<Ipv4Addr>(), decode_txt(txt))
            else {
                continue;
            };
            if !on_local_subnet(address) {
                continue;
            }
            let EndpointInfo::Named(endpoint) = endpoint else {
                let mut registry = lan.registry.lock().await;
                if registry.hidden_lan.add(key) {
                    registry.sources_changed()?;
                }
                continue;
            };
            if found.len() >= MAX_SOURCE_TARGETS {
                continue;
            }
            let candidate = Candidate {
                endpoint_id: endpoint::parse_instance(&name)?,
                endpoint,
                target: Target::Lan(SocketAddrV4::new(address, port)),
            };
            let mut registry = lan.registry.lock().await;
            registry.sources.insert(Source::Lan(key.clone()), candidate);
            registry.sources_changed()?;
            found.insert(key);
        }
    };
    let result = tokio::select! {
        biased;
        _ = async { if !*failed.borrow() { let _ = failed.changed().await; } } => Err("browser stream unavailable".into()),
        result = work => result,
    };
    result
}
// Owner loss waits for a bus signal. Browser/bus failures use one bounded
// backoff timer; StartDiscovery can interrupt it without touching the BLE scan.
async fn lan_on_bus(
    bus: &Connection,
    lan: &LanDiscovery,
    own: watch::Receiver<Option<String>>,
    restart: &mut watch::Receiver<()>,
) -> Result<()> {
    let rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender("org.freedesktop.DBus")
        .interface("org.freedesktop.DBus")
        .member("NameOwnerChanged")
        .add_arg(NAME)
        .build()?;
    let mut owners = bounded(MessageStream::for_match_rule(
        rule,
        bus,
        std::num::NonZeroUsize::new(8),
    ))
    .await?;
    let (refresh, mut refreshed) = watch::channel(());
    let mut tasks = JoinSet::new();
    tasks.spawn(async move {
        while let Some(Ok(_)) = poll_fn(|cx| std::pin::Pin::new(&mut owners).poll_next(cx)).await {
            refresh.send_replace(());
        }
    });
    let dbus = bounded(fdo::DBusProxy::new(bus)).await?;
    let mut delay = Duration::from_secs(2);
    loop {
        refreshed.borrow_and_update();
        restart.borrow_and_update();
        // Subscribe before lookup: an initially absent Avahi is signal driven.
        let owner = match bounded(dbus.get_name_owner(NAME.try_into()?)).await {
            Ok(owner) => owner,
            Err(_) => {
                lan.failed.send_replace(true);
                tokio::select! {
                    result = refreshed.changed() => { result?; },
                    result = restart.changed() => { result?; },
                    _ = tasks.join_next() => return Err("Avahi watch ended".into()),
                }
                delay = Duration::from_secs(2);
                continue;
            }
        };
        let mut browser = None;
        let started = tokio::time::Instant::now();
        let retry = tokio::select! {
            biased;
            result = refreshed.changed() => { result?; false },
            _ = tasks.join_next() => return Err("Avahi watch ended".into()),
            _ = browse(bus, own.clone(), lan, owner.as_str(), &mut browser) => true,
        };
        lan.failed.send_replace(true);
        lan.clear().await?;
        if let Some(browser) = browser {
            let _ = bounded(browser.call::<_, _, ()>("Free", &())).await;
        }
        if !retry {
            delay = Duration::from_secs(2);
            continue;
        }
        if started.elapsed() >= Duration::from_secs(60) {
            delay = Duration::from_secs(2);
        }
        tokio::select! {
            result = refreshed.changed() => { result?; delay = Duration::from_secs(2); },
            result = restart.changed() => { result?; delay = Duration::from_secs(2); },
            _ = tokio::time::sleep(delay) => { delay = delay.saturating_mul(2).min(Duration::from_secs(60)); },
            _ = tasks.join_next() => return Err("Avahi watch ended".into()),
        }
    }
}
async fn lan_discovery(
    lan: LanDiscovery,
    own: watch::Receiver<Option<String>>,
    mut stopped: watch::Receiver<bool>,
    mut restart: watch::Receiver<()>,
) {
    let mut bus = None;
    let operation = async {
        let mut delay = Duration::from_secs(2);
        loop {
            let connected = bounded(
                zbus::connection::Builder::system()
                    .method_timeout(Duration::from_secs(2))
                    .build(),
            )
            .await;
            if let Ok(connection) = connected {
                bus = Some(connection.clone());
                let _ = lan_on_bus(&connection, &lan, own.clone(), &mut restart).await;
                lan.failed.send_replace(true);
                let _ = lan.clear().await;
                if let Some(connection) = bus.take() {
                    let _ = bounded(connection.close()).await;
                }
            } else {
                lan.failed.send_replace(true);
            }
            tokio::select! {
                _ = restart.changed() => {},
                _ = tokio::time::sleep(delay) => {},
            }
            delay = delay.saturating_mul(2).min(Duration::from_secs(60));
        }
    };
    tokio::select! {
        biased;
        _ = async { if !*stopped.borrow() { let _ = stopped.changed().await; } } => {},
        _ = operation => {},
    }
    let _ = lan.clear().await;
    // Closing the dedicated client also frees a browser whose setup was canceled.
    if let Some(bus) = bus {
        let _ = bounded(bus.close()).await;
    }
}
async fn changed(connection: &Connection, state: &watch::Sender<bool>, value: bool) -> Result<()> {
    state.send_if_modified(|old| {
        if *old == value {
            false
        } else {
            *old = value;
            true
        }
    });
    let iface = connection
        .object_server()
        .interface::<_, QuickShare>(crate::ROOT)
        .await?;
    iface
        .get()
        .await
        .discovering_changed(&SignalEmitter::new(connection, crate::ROOT)?)
        .await?;
    Ok(())
}
pub(super) fn prepare() -> (Handle, mpsc::Receiver<Command>, watch::Sender<bool>) {
    let (commands, receiver) = mpsc::channel(8);
    let (state, discovering) = watch::channel(false);
    (
        Handle {
            commands,
            targets: Default::default(),
            endpoint_keys: RandomState::new(),
            hidden_nearby: Default::default(),
            discovery_failed: Default::default(),
            discovering,
        },
        receiver,
        state,
    )
}
struct ActiveDiscovery {
    owner: watch::Receiver<()>,
    stop: watch::Sender<bool>,
    restart: watch::Sender<()>,
    task: tokio::task::JoinHandle<()>,
}
async fn publish_rows(
    session: &Connection,
    registry: &Mutex<Registry>,
    mut changes: watch::Receiver<()>,
    stopping: impl Future<Output = ()>,
) -> Result<()> {
    tokio::pin!(stopping);
    loop {
        let next_batch = async {
            changes.changed().await?;
            tokio::time::sleep(ROW_UPDATE_INTERVAL).await;
            Ok::<_, watch::error::RecvError>(registry.lock().await)
        };
        let mut registry = tokio::select! {
            biased;
            _ = &mut stopping => return Ok(()),
            result = next_batch => result?,
        };
        changes.borrow_and_update();
        // zbus changes the object tree before emitting its ObjectManager signals.
        registry.reconcile(session).await?;
    }
}
async fn discover(
    errors: Errors,
    registry: Arc<Mutex<Registry>>,
    (own, ids): (watch::Receiver<Option<String>>, watch::Receiver<[u8; 4]>),
    mut owner: watch::Receiver<()>,
    mut stopped: watch::Receiver<bool>,
    restarted: watch::Receiver<()>,
) {
    let session = &errors.connection;
    let changes = registry.lock().await.changes.subscribe();
    let (workers_stop, workers_stopped) = watch::channel(false);
    let (bluetooth_ready, mut bluetooth) = watch::channel(None);
    let (lan_error, mut mdns) = watch::channel(false);
    let ble = tokio::spawn(ble_discovery::run(
        registry.clone(),
        ids,
        workers_stopped.clone(),
        bluetooth_ready.clone(),
    ));
    let lan = tokio::spawn(lan_discovery(
        LanDiscovery {
            registry: registry.clone(),
            failed: lan_error.clone(),
        },
        own,
        workers_stopped,
        restarted,
    ));
    let expiry = tokio::time::sleep(Duration::from_secs(seconds()));
    let status = async {
        loop {
            tokio::select! {
                _ = mdns.changed() => {},
                _ = bluetooth.changed() => {},
            }
            let lan_failed = *mdns.borrow_and_update();
            let ble_ready = *bluetooth.borrow_and_update();
            // Keep the mDNS diagnostic separate from the result across all transports.
            let _ = errors.update(|status| status.browse = lan_failed).await;
            let mut registry = registry.lock().await;
            registry.quick_share_failed = lan_failed && ble_ready == Some(false);
            let _ = registry.publish_discovery_failure(session).await;
        }
    };
    let stopping = async {
        tokio::select! {
            biased;
            _ = stopped.wait_for(|&stopped| stopped) => {},
            _ = expiry => {},
            _ = owner.changed() => {},
            _ = status => {},
        }
    };
    let _ = publish_rows(session, &registry, changes, stopping).await;
    workers_stop.send_replace(true);
    let _ = tokio::join!(ble, lan);
}
pub(super) async fn run(
    registry: Arc<Mutex<Registry>>,
    mut commands: mpsc::Receiver<Command>,
    state: watch::Sender<bool>,
    mut configuration: watch::Receiver<State>,
    identity: (watch::Receiver<Option<String>>, watch::Receiver<[u8; 4]>),
    mut shutdown: watch::Receiver<bool>,
    errors: Errors,
) -> Result<()> {
    let connection = &errors.connection;
    let mut active: Option<ActiveDiscovery> = None;
    loop {
        let enabled = configuration
            .borrow_and_update()
            .features
            .iter()
            .any(|s| s == "quick-share");
        if !enabled || *shutdown.borrow() {
            if let Some(active) = &active {
                active.stop.send_replace(true);
            }
        }
        if *shutdown.borrow() && active.is_none() {
            return Ok(());
        }
        let mut reply = None;
        let mut finish = false;
        tokio::select! {
            biased;
            _ = shutdown.changed(), if !*shutdown.borrow() => {},
            _ = configuration.changed() => {},
            _ = async { match &mut active { Some(active) => { let _ = (&mut active.task).await; }, None => std::future::pending().await } } => { finish = true; },
            Some(command) = commands.recv(), if !*shutdown.borrow() => match command {
                Command::Start(owner, response) => {
                    let result = if !enabled || owner.has_changed().is_err() { Err(super::unavailable()) }
                    else if let Some(active) = &active { if active.owner.same_channel(&owner) { active.restart.send_replace(()); Ok(()) } else { Err(fdo::Error::Failed("discovery already in use".into())) } }
                    else {
                        let (stop, stopped) = watch::channel(false);
                        let (restart, restarted) = watch::channel(());
                        let task = tokio::spawn(discover(
                            errors.clone(), registry.clone(), identity.clone(), owner.clone(), stopped, restarted,
                        ));
                        active = Some(ActiveDiscovery { owner, stop, restart, task });
                        changed(connection, &state, true).await?;
                        Ok(())
                    };
                    let _ = response.send(result);
                },
                Command::Stop(response) => {
                    if let Some(active) = &mut active { active.stop.send_replace(true); let _ = (&mut active.task).await; }
                    finish = true; reply = Some(response);
                },
            },
            else => {},
        }
        if finish {
            active = None;
            state.send_replace(false);
            registry.lock().await.clear(connection).await?;
            changed(connection, &state, false).await?;
            errors.update(|status| status.browse = false).await?;
            if let Some(reply) = reply {
                let _ = reply.send(Ok(()));
            }
        }
        if *shutdown.borrow() && active.is_none() {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zbus::connection::socket::{channel, BoxedSplit, Socket, Split, WriteHalf};
    use LocalSendDiscovery::{Failed, Ready, Stopped};

    #[tokio::test]
    async fn discovery_failure_waits_for_localsend_and_clears_on_recovery() {
        let (server, client) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let session = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .build()
            .await
            .unwrap();
        let peer = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let rule = MatchRule::builder()
            .msg_type(Type::Signal)
            .interface("org.freedesktop.DBus.Properties")
            .member("PropertiesChanged")
            .build()
            .unwrap();
        let mut changes = MessageStream::for_match_rule(rule, &peer, None)
            .await
            .unwrap();
        let (handle, _, _) = prepare();
        let mut registry = Registry::new(handle.clone());

        registry.quick_share_failed = true;
        registry.publish_discovery_failure(&session).await.unwrap();
        assert!(!handle.discovery_failed(), "LocalSend is still starting");
        registry.localsend_status(&session, Ready).await.unwrap();
        assert!(!handle.discovery_failed());
        registry.quick_share_failed = false;
        registry.localsend_status(&session, Failed).await.unwrap();
        assert!(!handle.discovery_failed(), "Quick Share can still discover");
        registry.quick_share_failed = true;
        registry.publish_discovery_failure(&session).await.unwrap();
        assert!(handle.discovery_failed());
        registry.localsend_status(&session, Ready).await.unwrap();
        assert!(!handle.discovery_failed());
        registry.localsend_status(&session, Failed).await.unwrap();
        registry.clear(&session).await.unwrap();
        registry.quick_share_failed = true;
        registry.publish_discovery_failure(&session).await.unwrap();
        assert!(!handle.discovery_failed(), "a new browse starts pending");
        registry.localsend_status(&session, Stopped).await.unwrap();
        assert!(handle.discovery_failed());
        registry.clear(&session).await.unwrap();
        registry.quick_share_failed = true;
        registry.publish_discovery_failure(&session).await.unwrap();
        assert!(handle.discovery_failed(), "a stopped worker cannot start");

        for expected in [true, false, true, false, true, false, true] {
            let message = tokio::time::timeout(
                Duration::from_secs(1),
                poll_fn(|cx| std::pin::Pin::new(&mut changes).poll_next(cx)),
            )
            .await
            .unwrap()
            .unwrap()
            .unwrap();
            let body = message.body();
            let (_, changed, _): (&str, HashMap<&str, zbus::Variant<'_>>, Vec<&str>) =
                body.deserialize().unwrap();
            assert_eq!(
                changed,
                HashMap::from([("DiscoveryFailed", expected.into())])
            );
        }
    }

    #[test]
    fn hidden_count_waits_for_the_last_resolved_advertisement() {
        let mut hidden = HiddenNearby::default();
        let first = (
            1,
            0,
            "phone".into(),
            endpoint::SERVICE.into(),
            "local".into(),
        );
        let mut second = first.clone();
        second.0 = 2;
        let mut unknown = first.clone();
        unknown.0 = 3;
        assert!(hidden.add(first.clone()));
        assert!(!hidden.add(first.clone()));
        assert!(!hidden.add(second.clone()));
        assert_eq!(hidden.count(), 1);
        assert!(!hidden.remove(&unknown));
        assert!(!hidden.remove(&first));
        assert_eq!(hidden.count(), 1);
        assert!(hidden.contains(&second));
        assert!(hidden.remove(&second));
        assert_eq!(hidden.count(), 0);
    }

    struct LanFixture {
        available: AtomicBool,
        queries: watch::Sender<usize>,
        started: watch::Sender<usize>,
        freed: watch::Sender<usize>,
    }
    struct Bus(Arc<LanFixture>);
    #[interface(name = "org.freedesktop.DBus")]
    impl Bus {
        fn get_name_owner(&self, _name: &str) -> fdo::Result<&str> {
            self.0.queries.send_modify(|n| *n += 1);
            if self.0.available.load(Ordering::Relaxed) {
                Ok(":1.1")
            } else {
                Err(fdo::Error::NameHasNoOwner("Avahi absent".into()))
            }
        }
    }
    struct Avahi;
    #[interface(name = "org.freedesktop.Avahi.Server2")]
    impl Avahi {
        fn service_browser_prepare(
            &self,
            _interface: i32,
            _protocol: i32,
            _kind: &str,
            _domain: &str,
            _flags: u32,
        ) -> OwnedObjectPath {
            "/browser".try_into().unwrap()
        }
    }
    struct Browser(Arc<LanFixture>);
    #[interface(name = "org.freedesktop.Avahi.ServiceBrowser")]
    impl Browser {
        fn start(&self) {
            self.0.started.send_modify(|n| *n += 1);
        }
        fn free(&self) {
            self.0.freed.send_modify(|n| *n += 1);
        }
    }
    async fn owner_signal(bus: &Connection, present: bool) {
        let message = zbus::Message::signal(
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "NameOwnerChanged",
        )
        .sender("org.freedesktop.DBus")
        .build(&(
            NAME,
            if present { "" } else { ":1.1" },
            if present { ":1.1" } else { "" },
        ))
        .unwrap();
        bus.send(&message).await.unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn lan_recovers_from_absence_owner_loss_and_browser_failure_without_losing_bluetooth() {
        let fixture = Arc::new(LanFixture {
            available: AtomicBool::new(false),
            queries: watch::channel(0).0,
            started: watch::channel(0).0,
            freed: watch::channel(0).0,
        });
        let (a, b) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(a, guid.clone())
            .p2p()
            .serve_at("/org/freedesktop/DBus", Bus(fixture.clone()))
            .serve_at("/", Avahi)
            .serve_at("/browser", Browser(fixture.clone()))
            .serve_at(crate::ROOT, fdo::ObjectManager)
            .build()
            .await
            .unwrap();
        let bus = zbus::connection::Builder::authenticated_socket(b, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let registry = Arc::new(Mutex::new(Registry::new(prepare().0)));
        registry
            .lock()
            .await
            .bluetooth(
                BTreeMap::from([(
                    *b"Blue",
                    Candidate {
                        endpoint_id: *b"Blue",
                        endpoint: Endpoint {
                            name: "Bluetooth".into(),
                            kind: 1,
                        },
                        target: Target::Bluetooth {
                            local: [1; 6],
                            peer: [2; 6],
                        },
                    },
                )]),
                HashSet::new(),
            )
            .unwrap();
        registry.lock().await.reconcile(&server).await.unwrap();
        let id = registry.lock().await.exported[b"Blue"].0.clone();
        let (restart, mut restarted) = watch::channel(());
        let (own, own_rx) = watch::channel(None);
        let lan = LanDiscovery {
            registry: registry.clone(),
            failed: watch::channel(false).0,
        };
        let worker =
            tokio::spawn(async move { lan_on_bus(&bus, &lan, own_rx, &mut restarted).await });
        fixture
            .queries
            .subscribe()
            .wait_for(|n| *n == 1)
            .await
            .unwrap();
        tokio::time::advance(Duration::from_secs(120)).await;
        assert_eq!(
            *fixture.queries.borrow(),
            1,
            "no polling while Avahi is absent"
        );
        fixture.available.store(true, Ordering::Relaxed);
        owner_signal(&server, true).await;
        fixture
            .started
            .subscribe()
            .wait_for(|n| *n == 1)
            .await
            .unwrap();
        // Seed a LAN result; browser retirement must remove only that source.
        {
            let mut registry = registry.lock().await;
            registry.sources.insert(
                Source::Lan((
                    1,
                    0,
                    "instance".into(),
                    endpoint::SERVICE.into(),
                    "local".into(),
                )),
                Candidate {
                    endpoint_id: *b"Lan1",
                    endpoint: Endpoint {
                        name: "LAN".into(),
                        kind: 3,
                    },
                    target: Target::Lan(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9999)),
                },
            );
            registry.reconcile(&server).await.unwrap();
        }
        for n in 1..=3 {
            let failure = zbus::Message::signal("/browser", INTERFACE, "Failure")
                .sender(":1.1")
                .build(&("failed",))
                .unwrap();
            server.send(&failure).await.unwrap();
            fixture
                .freed
                .subscribe()
                .wait_for(|v| *v == n)
                .await
                .unwrap();
            registry.lock().await.reconcile(&server).await.unwrap();
            assert_eq!(registry.lock().await.exported.len(), 1);
            assert_eq!(registry.lock().await.exported[b"Blue"].0, id);
            if n == 1 {
                restart.send_replace(()); // repeated StartDiscovery bypasses backoff
            } else {
                let delay = if n == 2 { 2 } else { 4 };
                tokio::time::advance(Duration::from_secs(delay - 1)).await;
                tokio::task::yield_now().await;
                assert_eq!(*fixture.started.borrow(), n, "browser failures back off");
                tokio::time::advance(Duration::from_secs(1)).await;
            }
            fixture
                .started
                .subscribe()
                .wait_for(|v| *v == n + 1)
                .await
                .unwrap();
        }
        let before_loss = *fixture.queries.borrow();
        fixture.available.store(false, Ordering::Relaxed);
        owner_signal(&server, false).await;
        fixture
            .freed
            .subscribe()
            .wait_for(|v| *v == 4)
            .await
            .unwrap();
        // Wait until the missing owner was observed before advancing the clock.
        fixture
            .queries
            .subscribe()
            .wait_for(|n| *n > before_loss)
            .await
            .unwrap();
        let queries = *fixture.queries.borrow();
        tokio::time::advance(Duration::from_secs(120)).await;
        assert_eq!(*fixture.queries.borrow(), queries);
        fixture.available.store(true, Ordering::Relaxed);
        owner_signal(&server, true).await;
        fixture
            .started
            .subscribe()
            .wait_for(|v| *v == 5)
            .await
            .unwrap();
        assert_eq!(registry.lock().await.exported[b"Blue"].0, id);
        drop(own);
        worker.abort();
        let _ = worker.await;
    }
    #[tokio::test(start_paused = true)]
    async fn discovery_coalesces_updates_and_keeps_established_targets_at_capacity() {
        let (server, client) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let session = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at(crate::ROOT, fdo::ObjectManager)
            .build()
            .await
            .unwrap();
        let _peer = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let (handle, _, _) = prepare();
        let mut registry = Registry::new(handle);
        let changes = registry.changes.subscribe();
        let candidate = Candidate {
            endpoint_id: *b"ZZZZ",
            endpoint: Endpoint {
                name: "Established".into(),
                kind: 1,
            },
            target: Target::Bluetooth {
                local: [1; 6],
                peer: [2; 6],
            },
        };
        registry
            .bluetooth(
                BTreeMap::from([(candidate.endpoint_id, candidate.clone())]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        let established = registry.exported[b"ZZZZ"].0.clone();
        let registry = Arc::new(Mutex::new(registry));
        let (stop, stopped) = oneshot::channel();
        let task = tokio::spawn({
            let registry = registry.clone();
            async move {
                publish_rows(&session, &registry, changes, async {
                    let _ = stopped.await;
                })
                .await
            }
        });
        tokio::time::advance(Duration::from_millis(10)).await;
        let mut candidates: BTreeMap<_, _> = (0..MAX_SOURCE_TARGETS as u32)
            .map(|index| {
                let endpoint_id = index.to_be_bytes();
                (
                    endpoint_id,
                    Candidate {
                        endpoint_id,
                        ..candidate.clone()
                    },
                )
            })
            .collect();
        for name in ["Intermediate", "Final"] {
            candidates.insert(
                candidate.endpoint_id,
                Candidate {
                    endpoint: Endpoint {
                        name: name.into(),
                        ..candidate.endpoint.clone()
                    },
                    ..candidate.clone()
                },
            );
            let mut registry = registry.lock().await;
            registry
                .bluetooth(candidates.clone(), HashSet::new())
                .unwrap();
            assert_eq!(registry.exported[b"ZZZZ"].1.endpoint.name, "Established");
            assert_eq!(registry.exported.len(), 1);
        }
        tokio::time::sleep(ROW_UPDATE_INTERVAL + Duration::from_millis(10)).await;
        let registry = registry.lock().await;
        assert_eq!(registry.exported.len(), MAX_NEARBY);
        assert_eq!(registry.exported[b"ZZZZ"].0, established);
        assert_eq!(registry.exported[b"ZZZZ"].1.endpoint.name, "Final");
        stop.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }

    #[derive(Debug)]
    struct PauseRemoval {
        writer: channel::Writer,
        paused: Option<oneshot::Sender<()>>,
        resume: oneshot::Receiver<()>,
    }

    #[zbus::export::async_trait::async_trait]
    impl WriteHalf for PauseRemoval {
        async fn send_message(&mut self, message: &zbus::Message) -> zbus::Result<()> {
            let removal = message
                .header()
                .member()
                .is_some_and(|member| member.as_str() == "InterfacesRemoved");
            if let Some(paused) = self.paused.take_if(|_| removal) {
                paused.send(()).unwrap();
                (&mut self.resume).await.unwrap();
            }
            self.writer.send_message(message).await
        }

        async fn close(&mut self) -> std::io::Result<()> {
            self.writer.close().await
        }
    }

    #[tokio::test(start_paused = true)]
    async fn stopping_discovery_finishes_the_in_flight_nearby_removal() {
        let (server, client) = channel::Channel::pair();
        let (reader, writer) = server.split().take();
        let (paused, removing) = oneshot::channel();
        let (release, resume) = oneshot::channel();
        let socket: BoxedSplit = Split::new(
            Box::new(reader),
            Box::new(PauseRemoval {
                writer,
                paused: Some(paused),
                resume,
            }),
        );
        let guid = zbus::Guid::generate();
        let session = zbus::connection::Builder::authenticated_socket(socket, guid.clone())
            .p2p()
            .serve_at(crate::ROOT, fdo::ObjectManager)
            .build()
            .await
            .unwrap();
        let peer = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let rule = MatchRule::builder()
            .msg_type(Type::Signal)
            .interface("org.freedesktop.DBus.ObjectManager")
            .member("InterfacesRemoved")
            .build()
            .unwrap();
        let mut removed = MessageStream::for_match_rule(rule, &peer, None)
            .await
            .unwrap();
        let mut registry = Registry::new(prepare().0);
        let candidate = Candidate {
            endpoint_id: *b"ABCD",
            endpoint: Endpoint {
                name: "Phone".into(),
                kind: 1,
            },
            target: Target::Bluetooth {
                local: [1; 6],
                peer: [2; 6],
            },
        };
        registry
            .bluetooth(
                BTreeMap::from([(candidate.endpoint_id, candidate)]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        let id = registry.exported[b"ABCD"].0.clone();
        let changes = registry.changes.subscribe();
        registry.bluetooth(BTreeMap::new(), HashSet::new()).unwrap();
        let registry = Mutex::new(registry);
        let (stop, stopped) = oneshot::channel();
        let publisher = publish_rows(&session, &registry, changes, async {
            stopped.await.unwrap();
        });
        tokio::pin!(publisher);

        let timeout = Duration::from_secs(2);
        tokio::select! {
            result = &mut publisher => panic!("publisher ended before removal: {result:?}"),
            result = tokio::time::timeout(timeout, removing) => result.unwrap().unwrap(),
        }
        stop.send(()).unwrap();
        assert!(
            poll_fn(|cx| std::task::Poll::Ready(publisher.as_mut().poll(cx).is_pending())).await,
            "publisher stopped before sending InterfacesRemoved"
        );
        release.send(()).unwrap();
        tokio::time::timeout(timeout, publisher)
            .await
            .unwrap()
            .unwrap();
        registry.lock().await.clear(&session).await.unwrap();

        let message = tokio::time::timeout(
            timeout,
            poll_fn(|cx| std::pin::Pin::new(&mut removed).poll_next(cx)),
        )
        .await
        .unwrap()
        .unwrap()
        .unwrap();
        let (object, interfaces): (OwnedObjectPath, Vec<String>) =
            message.body().deserialize().unwrap();
        assert_eq!(object.as_str(), path(&id));
        assert_eq!(interfaces, ["org.gnome.Andromeda.Connect1.Nearby"]);
    }

    #[tokio::test]
    async fn target_changes_replace_the_send_id_and_nearby_object() {
        let (server, client) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let session = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at(crate::ROOT, fdo::ObjectManager)
            .build()
            .await
            .unwrap();
        let peer = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let (handle, _, state) = prepare();
        let mut registry = Registry::new(handle);
        state.send_replace(true);
        let candidate = Candidate {
            endpoint_id: *b"ABCD",
            endpoint: Endpoint {
                name: "Bluetooth".into(),
                kind: 1,
            },
            target: Target::Bluetooth {
                local: [1; 6],
                peer: [2; 6],
            },
        };
        registry
            .bluetooth(
                BTreeMap::from([(candidate.endpoint_id, candidate.clone())]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        let id = registry.exported[b"ABCD"].0.clone();
        let key = (
            1,
            0,
            "instance".into(),
            endpoint::SERVICE.into(),
            "local".into(),
        );
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9999);
        registry.sources.insert(
            Source::Lan(key.clone()),
            Candidate {
                target: Target::Lan(address),
                ..candidate.clone()
            },
        );
        registry.reconcile(&session).await.unwrap();
        assert_eq!(registry.exported.len(), 1);
        let lan_id = registry.exported[b"ABCD"].0.clone();
        assert_ne!(lan_id, id);
        assert!(matches!(
            registry.handle.target(&id),
            Err(fdo::Error::UnknownObject(_))
        ));
        assert!(matches!(
            session
                .object_server()
                .interface::<_, Nearby>(path(&id))
                .await,
            Err(zbus::Error::InterfaceNotFound)
        ));
        assert_eq!(
            registry.handle.target(&lan_id).unwrap(),
            Target::Lan(address)
        );
        assert_eq!(
            registry.handle.targets(&lan_id).unwrap().alternate,
            Some(candidate.target.clone())
        );
        registry.bluetooth(BTreeMap::new(), HashSet::new()).unwrap();
        registry.reconcile(&session).await.unwrap();
        assert_eq!(registry.exported[b"ABCD"].0, lan_id);
        assert!(registry
            .handle
            .targets(&lan_id)
            .unwrap()
            .alternate
            .is_none());
        let moved = SocketAddrV4::new(*address.ip(), 10000);
        let source = Source::Lan(key);
        registry.sources.get_mut(&source).unwrap().target = Target::Lan(moved);
        registry.sources_changed().unwrap();
        assert!(registry.handle.target(&lan_id).is_err());
        registry.sources.get_mut(&source).unwrap().target = Target::Lan(address);
        registry.sources_changed().unwrap();
        assert!(
            registry.handle.target(&lan_id).is_err(),
            "a moved ID stays invalid if the target returns"
        );
        registry.sources.get_mut(&source).unwrap().target = Target::Lan(moved);
        registry.reconcile(&session).await.unwrap();
        let moved_id = registry.exported[b"ABCD"].0.clone();
        assert_ne!(moved_id, lan_id);
        assert!(registry.handle.target(&lan_id).is_err());
        assert_eq!(
            registry.handle.target(&moved_id).unwrap(),
            Target::Lan(moved)
        );
        registry
            .bluetooth(
                BTreeMap::from([(candidate.endpoint_id, candidate.clone())]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        registry.clear_lan().unwrap();
        registry.reconcile(&session).await.unwrap();
        let id = registry.exported[b"ABCD"].0.clone();
        assert_ne!(id, moved_id);
        assert!(registry.handle.target(&moved_id).is_err());
        assert_eq!(registry.handle.target(&id).unwrap(), candidate.target);
        let changed = Candidate {
            endpoint: Endpoint {
                name: "Renamed".into(),
                kind: 2,
            },
            ..candidate
        };
        registry
            .bluetooth(
                BTreeMap::from([(changed.endpoint_id, changed.clone())]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        let proxy = zbus::Proxy::new(
            &peer,
            "org.test.Nearby",
            crate::ROOT,
            "org.freedesktop.DBus.ObjectManager",
        )
        .await
        .unwrap();
        let objects: HashMap<
            OwnedObjectPath,
            HashMap<String, HashMap<String, zbus::OwnedVariant>>,
        > = proxy.call("GetManagedObjects", &()).await.unwrap();
        assert_eq!(
            objects
                .values()
                .filter(|i| i.contains_key("org.gnome.Andromeda.Connect1.Nearby"))
                .count(),
            1
        );
        let values = &objects[&OwnedObjectPath::try_from(path(&id)).unwrap()]
            ["org.gnome.Andromeda.Connect1.Nearby"];
        assert_eq!(values.len(), 5);
        assert_eq!(
            <&str>::try_from(&values["Protocol"]).unwrap(),
            "quick-share"
        );
        assert_eq!(<&str>::try_from(&values["Id"]).unwrap(), id);
        assert_eq!(<&str>::try_from(&values["Name"]).unwrap(), "Renamed");
        assert_eq!(<&str>::try_from(&values["Type"]).unwrap(), "tablet");
        let endpoint_key = <&str>::try_from(&values["EndpointKey"]).unwrap();
        registry.bluetooth(BTreeMap::new(), HashSet::new()).unwrap();
        registry.reconcile(&session).await.unwrap();
        assert!(registry.exported.is_empty());
        assert!(registry.handle.targets.read().unwrap().is_empty());
        registry
            .bluetooth(
                BTreeMap::from([(changed.endpoint_id, changed)]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        let new_id = &registry.exported[b"ABCD"].0;
        assert_ne!(new_id, &id);
        let nearby = zbus::Proxy::new(
            &peer,
            "org.test.Nearby",
            path(new_id),
            "org.gnome.Andromeda.Connect1.Nearby",
        )
        .await
        .unwrap();
        assert_eq!(
            nearby.get_property::<String>("EndpointKey").await.unwrap(),
            endpoint_key
        );
        registry.bluetooth(BTreeMap::new(), HashSet::new()).unwrap();
        registry.reconcile(&session).await.unwrap();
        let localsend: BTreeMap<_, _> = (0..MAX_NEARBY)
            .map(|n| {
                (
                    format!("ls-{n:016X}"),
                    LocalSend {
                        name: "LocalSend".into(),
                        kind: "desktop",
                        address,
                        fingerprint: format!("{n:064X}"),
                    },
                )
            })
            .collect();
        registry.localsend(&session, localsend).await.unwrap();
        assert_eq!(registry.handle.targets.read().unwrap().len(), MAX_NEARBY);
        let localsend_id = format!("ls-{:016X}", MAX_NEARBY - 1);
        let localsend_path = path(&localsend_id);
        let local_endpoint_key = session
            .object_server()
            .interface::<_, Nearby>(localsend_path.as_str())
            .await
            .unwrap()
            .get()
            .await
            .endpoint_key()
            .to_owned();
        registry
            .bluetooth(
                BTreeMap::from([(
                    *b"ABCD",
                    Candidate {
                        endpoint_id: *b"ABCD",
                        endpoint: Endpoint {
                            name: "Different target".into(),
                            kind: 3,
                        },
                        target: Target::Lan(address),
                    },
                )]),
                HashSet::new(),
            )
            .unwrap();
        registry.reconcile(&session).await.unwrap();
        assert_eq!(registry.handle.targets.read().unwrap().len(), MAX_NEARBY);
        assert_eq!(registry.localsend_exported.len(), MAX_NEARBY - 1);
        assert!(path("ls-0000000000000000").ends_with("/ls_0000000000000000"));
        assert!(!registry.localsend_exported.contains_key(&localsend_id));
        registry.bluetooth(BTreeMap::new(), HashSet::new()).unwrap();
        registry.reconcile(&session).await.unwrap();
        let nearby = session
            .object_server()
            .interface::<_, Nearby>(localsend_path.as_str())
            .await
            .unwrap();
        assert_eq!(nearby.get().await.endpoint_key(), local_endpoint_key);
        registry.clear(&session).await.unwrap();
        assert!(registry.exported.is_empty());
        assert!(registry.handle.targets.read().unwrap().is_empty());
    }
    #[tokio::test]
    async fn localsend_target_changes_replace_the_send_id_and_nearby_object() {
        let (server, client) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let session = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at(crate::ROOT, fdo::ObjectManager)
            .build()
            .await
            .unwrap();
        let _peer = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        let (handle, _, state) = prepare();
        let mut registry = Registry::new(handle);
        state.send_replace(true);
        let source_id = "ls-AAAAAAAAAAAAAAAA".to_owned();
        let initial = LocalSend {
            name: "LocalSend".into(),
            kind: "desktop",
            address: "192.168.1.20:53317".parse().unwrap(),
            fingerprint: "A".repeat(64),
        };
        registry
            .localsend(
                &session,
                BTreeMap::from([(source_id.clone(), initial.clone())]),
            )
            .await
            .unwrap();
        let mut old_id = registry.localsend_exported[&source_id].0.clone();
        assert_eq!(old_id, source_id);

        let moved = LocalSend {
            address: "192.168.1.21:53318".parse().unwrap(),
            ..initial
        };
        let replaced = LocalSend {
            fingerprint: format!("{}B", "A".repeat(63)),
            ..moved.clone()
        };
        for peer in [moved, replaced.clone()] {
            registry
                .localsend(
                    &session,
                    BTreeMap::from([(source_id.clone(), peer.clone())]),
                )
                .await
                .unwrap();
            let id = &registry.localsend_exported[&source_id].0;
            assert_ne!(id, &old_id);
            assert!(id.starts_with("ls-"));
            assert!(registry.handle.target(&old_id).is_err());
            assert!(matches!(
                session
                    .object_server()
                    .interface::<_, Nearby>(path(&old_id))
                    .await,
                Err(zbus::Error::InterfaceNotFound)
            ));
            assert_eq!(
                registry.handle.target(id).unwrap(),
                Target::LocalSend {
                    address: peer.address,
                    fingerprint: peer.fingerprint,
                }
            );
            old_id = id.clone();
        }

        registry.clear(&session).await.unwrap();
        registry
            .localsend(&session, BTreeMap::from([(source_id.clone(), replaced)]))
            .await
            .unwrap();
        assert_ne!(registry.localsend_exported[&source_id].0, source_id);
        assert!(registry.handle.target(&source_id).is_err());
    }
    #[test]
    fn mdns_addresses_must_be_on_a_local_subnet() {
        let nic =
            LanInterface::from_prefix("wlan0".into(), Ipv4Addr::new(192, 168, 1, 10), 24).unwrap();
        let nics = [nic];
        let on_subnet = Ipv4Addr::new(192, 168, 1, 20);
        assert!(lan_address_allowed(on_subnet, &nics));
        assert!(!lan_address_allowed(on_subnet, &[]));
        assert!(!lan_address_allowed(Ipv4Addr::new(192, 168, 2, 20), &nics));
        assert!(!lan_address_allowed(Ipv4Addr::LOCALHOST, &nics));
        assert!(!lan_address_allowed(Ipv4Addr::new(192, 168, 1, 255), &nics));
    }
    #[test]
    fn txt_is_bounded_and_uses_the_endpoint_decoder() {
        let endpoint = Endpoint {
            name: " \u{202e}Phone\0 ".into(),
            kind: 1,
        };
        let txt = format!("n={}", endpoint.txt().unwrap()).into_bytes();
        let Some(EndpointInfo::Named(decoded)) = decode_txt(vec![txt.clone()]) else {
            panic!("expected a named endpoint");
        };
        assert_eq!(peer_string("device-name", &decoded.name), "Phone");
        assert_eq!(decoded.kind_name(), "phone");
        assert_eq!(
            decode_txt(vec![b"n=MgAAAAAAAAAAAAAAAAAAAAA".to_vec()]),
            Some(EndpointInfo::Hidden)
        );
        assert!(decode_txt(vec![txt.clone(), txt.clone()]).is_none());
        assert!(decode_txt(vec![b"n=!".to_vec()]).is_none());
        assert!(decode_txt(vec![txt; 33]).is_none());
        assert!(decode_txt(vec![vec![0; 1025]]).is_none());
    }
}
