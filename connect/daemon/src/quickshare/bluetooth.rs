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

use super::{classic, deadline_after, now, receive, Result, State};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    error::Error,
    future::{poll_fn, Future},
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
    time::Instant,
};
use zbus::{
    export::futures_core::Stream, message::Type, proxy::CacheProperties, Connection, DBusError,
    MatchRule, MessageStream, OwnedObjectPath, OwnedVariant, Proxy,
};

const CALL_TIMEOUT: Duration = Duration::from_secs(2);
const BURST_LENGTH: Duration = Duration::from_secs(4);
const BURST_PAUSE: Duration = Duration::from_secs(8);
const WINDOW_SCAN_LEAD: u64 = 15;
const NAME: &str = "org.bluez";
pub(super) const ADAPTER: &str = "org.bluez.Adapter1";
pub(super) const ADVERTISING: &str = "org.bluez.LEAdvertisingManager1";
const DEVICE: &str = "org.bluez.Device1";
pub(super) const UUID: &str = "0000fe2c-0000-1000-8000-00805f9b34fb";
type Properties = HashMap<String, OwnedVariant>;
type Interfaces = HashMap<String, Properties>;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(super) enum Support {
    #[default]
    Unknown,
    Available,
    NoExtended,
    NoLe,
    Off,
    None,
}
impl Support {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "",
            Self::Available => "ok",
            Self::NoExtended => "no-extended",
            Self::NoLe => "no-le",
            Self::Off => "off",
            Self::None => "none",
        }
    }
    fn publish(self, sender: &watch::Sender<Self>) {
        sender.send_if_modified(|old| std::mem::replace(old, self) != self);
    }
}

struct Advertising {
    supported_instances: u8,
    active_instances: u8,
    secondary_1m: Option<bool>,
    max_adv_len: Option<u8>,
}
impl Advertising {
    fn from_properties(mut properties: Properties) -> Self {
        Self {
            supported_instances: properties
                .remove("SupportedInstances")
                .and_then(|value| u8::try_from(value).ok())
                .unwrap_or_default(),
            active_instances: properties
                .remove("ActiveInstances")
                .and_then(|value| u8::try_from(value).ok())
                .unwrap_or_default(),
            secondary_1m: properties
                .remove("SupportedSecondaryChannels")
                .map(|value| {
                    Vec::<String>::try_from(value)
                        .is_ok_and(|channels| channels.iter().any(|c| c == "1M"))
                }),
            max_adv_len: properties.remove("SupportedCapabilities").map(|value| {
                Properties::try_from(value)
                    .ok()
                    .and_then(|mut caps| caps.remove("MaxAdvLen"))
                    .and_then(|value| u8::try_from(value).ok())
                    .unwrap_or_default()
            }),
        }
    }
    fn supported(&self) -> bool {
        // BlueZ reports free slots as SupportedInstances. Any slot counts,
        // including one already occupied by our own advertisement.
        (self.supported_instances != 0 || self.active_instances != 0)
            && self.secondary_1m.unwrap_or(true)
            && self.max_adv_len.is_none_or(|len| len >= 96)
    }
    fn needs_probe(&self) -> bool {
        self.secondary_1m.is_none() || self.max_adv_len.is_none()
    }
}

struct Adapter {
    address: Option<[u8; 6]>,
    has_connectable: bool,
    powered: bool,
    public_address: bool,
    advertising: Option<Advertising>,
}

#[derive(Default)]
struct Capabilities {
    adapters: BTreeMap<String, Adapter>,
    // Drainers can discard a rejection even if a removal and re-add at the
    // same path are coalesced into one ObjectManager snapshot.
    rejected: watch::Sender<HashSet<String>>,
    support: watch::Sender<Support>,
    snapshot: watch::Sender<receive::Snapshot>,
    owner: Option<String>,
}
impl Capabilities {
    async fn refresh(
        &mut self,
        bus: &Connection,
        active: bool,
        owner_generation: u64,
        adapter_generation: u64,
    ) {
        self.adapters.clear();
        self.owner = None;
        let owner = match bluez_owner(bus).await {
            Ok(owner) => owner,
            Err(error) => {
                self.snapshot
                    .send_if_modified(|old| std::mem::take(old) != receive::Snapshot::default());
                self.publish(
                    if active
                        && matches!(
                            error.downcast_ref(),
                            Some(zbus::fdo::Error::NameHasNoOwner(_))
                        )
                    {
                        Support::None
                    } else {
                        Support::Unknown
                    },
                );
                return;
            }
        };
        self.owner = Some(owner.clone());
        let Ok(objects) = managed_objects(bus, &owner).await else {
            self.publish_snapshot(owner_generation, adapter_generation, false);
            self.publish(Support::Unknown);
            return;
        };
        for (path, mut interfaces) in objects {
            if let Some(mut properties) = interfaces.remove(ADAPTER) {
                self.adapters.insert(
                    path.to_string(),
                    Adapter {
                        address: properties
                            .remove("Address")
                            .and_then(|value| String::try_from(value).ok())
                            .and_then(|value| receive::parse_address(&value)),
                        has_connectable: properties.contains_key("Connectable"),
                        powered: properties
                            .remove("Powered")
                            .and_then(|value| bool::try_from(value).ok())
                            .unwrap_or_default(),
                        public_address: properties
                            .remove("AddressType")
                            .and_then(|value| String::try_from(value).ok())
                            .is_some_and(|value| value == "public"),
                        advertising: interfaces
                            .remove(ADVERTISING)
                            .map(Advertising::from_properties),
                    },
                );
            }
        }
        self.publish_snapshot(owner_generation, adapter_generation, true);
        self.publish(if active {
            self.evaluate()
        } else {
            Support::Unknown
        });
    }
    fn publish_snapshot(&self, owner_generation: u64, adapter_generation: u64, known: bool) {
        let snapshot = receive::Snapshot {
            owner: self.owner.clone(),
            powered_adapters: known.then(|| {
                self.adapters
                    .iter()
                    .filter(|(_, adapter)| adapter.powered)
                    .map(|(path, _)| path.clone())
                    .collect()
            }),
            owner_generation,
            adapter_generation,
            adapter: self.advertising_adapter().and_then(|(path, caps)| {
                let adapter = self.adapters.get(path)?;
                Some(receive::Adapter {
                    path: path.into(),
                    address: adapter.address,
                    has_connectable: adapter.has_connectable,
                    max_adv_len: caps.max_adv_len.unwrap_or(u8::MAX),
                    needs_probe: caps.needs_probe(),
                })
            }),
        };
        self.snapshot
            .send_if_modified(|old| std::mem::replace(old, snapshot.clone()) != snapshot);
    }
    async fn watch(
        &mut self,
        bus: &Connection,
        mut configuration: watch::Receiver<State>,
        changes: &Changes,
        store: Option<&crate::state::Store>,
    ) -> Result<()> {
        let mut owners = changes.owner.subscribe();
        let mut updates = changes.capabilities.subscribe();
        let mut rejected = self.rejected.subscribe();
        loop {
            let (active, scan, visibility, visible_until) = {
                let config = configuration.borrow_and_update();
                (
                    enabled(&config),
                    config.quick_share_bluetooth_scan,
                    config.quick_share_visibility.clone(),
                    config.quick_share_visible_until,
                )
            };
            if !active && !store.is_some_and(receive::has_records) {
                self.publish(Support::Unknown);
                configuration.changed().await?;
                continue;
            }
            let owner_generation = *owners.borrow_and_update();
            updates.borrow_and_update();
            rejected.borrow_and_update();
            let work = async {
                loop {
                    let adapter_generation = *changes.adapter.borrow();
                    self.refresh(bus, active, owner_generation, adapter_generation)
                        .await;
                    updates.changed().await?;
                }
            };
            tokio::select! {
                biased;
                changed = owners.changed() => {
                    changed?;
                    self.snapshot.send_replace(receive::Snapshot::default());
                    self.publish(Support::Unknown);
                },
                changed = rejected.changed() => {
                    changed?;
                    let (adapter_generation, known) = {
                        let snapshot = self.snapshot.borrow();
                        (snapshot.adapter_generation, snapshot.powered_adapters.is_some())
                    };
                    self.publish_snapshot(owner_generation, adapter_generation, known);
                    if active { self.publish(self.evaluate()); }
                },
                changed = configuration.wait_for(|state| {
                    enabled(state) != active || state.quick_share_bluetooth_scan != scan
                        || state.quick_share_visibility != visibility
                        || state.quick_share_visible_until != visible_until
                }) => { changed?; },
                result = work => return result,
            }
        }
    }
    fn advertising_adapter(&self) -> Option<(&str, &Advertising)> {
        let rejected = self.rejected.borrow();
        self.adapters.iter().find_map(|(path, adapter)| {
            adapter
                .advertising
                .as_ref()
                .filter(|cap| {
                    adapter.powered
                        && adapter.public_address
                        && cap.supported()
                        && !rejected.contains(path)
                })
                .map(|cap| (path.as_str(), cap))
        })
    }
    fn evaluate(&self) -> Support {
        if self.advertising_adapter().is_some() {
            Support::Available
        } else if self
            .adapters
            .values()
            .any(|a| a.powered && a.advertising.is_some())
        {
            Support::NoExtended
        } else if self.adapters.values().any(|a| a.powered) {
            Support::NoLe
        } else if self.adapters.is_empty() {
            Support::None
        } else {
            Support::Off
        }
    }
    fn publish(&self, support: Support) {
        support.publish(&self.support);
    }
    #[cfg(test)]
    fn registration_failed(&self, path: &str, error: &zbus::Error) {
        if let Some(caps) = self.adapters.get(path).and_then(|a| a.advertising.as_ref()) {
            reject_registration(&self.rejected, path, caps.needs_probe(), error);
            self.publish(self.evaluate());
        }
    }
}

pub(super) fn reject_registration(
    rejected: &watch::Sender<HashSet<String>>,
    path: &str,
    needs_probe: bool,
    error: &zbus::Error,
) {
    if needs_probe
        && matches!(
            error,
            zbus::Error::MethodError(name, _, _) if matches!(
                name.as_str(),
                "org.bluez.Error.InvalidArguments" | "org.bluez.Error.InvalidLength" | "org.bluez.Error.NotSupported"
            )
        )
    {
        rejected.send_if_modified(|paths| paths.insert(path.into()));
    }
}

pub(super) enum Sighting {
    Refresh,
    Nearby,
    Receive,
}
#[derive(Default)]
pub(super) struct RateLimits {
    last_sighting: Option<Instant>,
    last_nearby: Option<Instant>,
    last_receive: Option<Instant>,
}
impl RateLimits {
    fn receive(&mut self, now: Instant) -> bool {
        if self
            .last_receive
            .is_some_and(|last| now.saturating_duration_since(last) < Duration::from_secs(10))
        {
            return false;
        }
        self.last_receive = Some(now);
        true
    }

    pub fn sighting(&mut self, now: Instant, hidden: bool) -> Option<Sighting> {
        if self
            .last_sighting
            .is_some_and(|last| now.saturating_duration_since(last) < Duration::from_secs(10))
        {
            return None;
        }
        self.last_sighting = Some(now);
        if !hidden {
            return Some(Sighting::Refresh);
        }
        if self
            .last_nearby
            .is_some_and(|last| now.saturating_duration_since(last) < Duration::from_secs(30))
        {
            return None;
        }
        self.last_nearby = Some(now);
        Some(Sighting::Nearby)
    }
}
fn enabled(state: &State) -> bool {
    state.features.iter().any(|s| s == "quick-share")
}
fn wanted(state: &State) -> bool {
    state.quick_share_bluetooth_scan && enabled(state)
}
fn scan_resume_at(state: &State, sighting: u64, now: u64) -> Option<u64> {
    classic::window(state, sighting, now)
        .map(|until| {
            if state.quick_share_visibility == "everyone" {
                until.saturating_sub(WINDOW_SCAN_LEAD)
            } else {
                until
            }
        })
        .filter(|resume| *resume > now)
}
async fn scan_gate(
    mut configuration: watch::Receiver<State>,
    mut receive_sightings: watch::Receiver<u64>,
    open: bool,
) -> Result<()> {
    loop {
        let time = now();
        let sighting = *receive_sightings.borrow_and_update();
        let (wanted, resume) = {
            let config = configuration.borrow_and_update();
            (wanted(&config), scan_resume_at(&config, sighting, time))
        };
        if (wanted && resume.is_none()) == open {
            return Ok(());
        }
        tokio::select! {
            changed = configuration.changed() => { changed?; },
            changed = receive_sightings.changed() => { changed?; },
            _ = tokio::time::sleep(Duration::from_secs(resume.unwrap_or(time).saturating_sub(time))), if wanted && resume.is_some() => {},
        }
    }
}
fn sharing(properties: &mut Properties) -> Option<bool> {
    let data = properties.remove("ServiceData")?.try_into().ok()?;
    let mut quick_share = None;
    for (key, value) in HashMap::<String, OwnedVariant>::into_iter(data) {
        if key.eq_ignore_ascii_case(UUID) {
            if let Ok(bytes) = Vec::<u8>::try_from(value) {
                let matches = bytes.starts_with(&[0xfc, 0x12, 0x8e]);
                if matches {
                    return Some(true);
                }
                quick_share = Some(false);
            }
        }
    }
    quick_share
}

#[derive(Default)]
pub(super) struct ScanBackoff {
    adapter: Option<String>,
    power_offs: u64,
    delay: Option<Duration>,
    read_retry: bool,
    pub until: Option<Instant>,
}
impl ScanBackoff {
    pub fn reset(&mut self) {
        self.delay = None;
        self.read_retry = false;
        self.until = None;
    }
    pub fn adapter_changed(&mut self, powered_path: Option<&str>, changes: &ScanChanges) -> bool {
        let power_offs = powered_path
            .and_then(|path| changes.0.get(path))
            .copied()
            .unwrap_or(0);
        if self.adapter.as_deref() == powered_path && self.power_offs == power_offs {
            return false;
        }
        self.adapter = powered_path.map(str::to_owned);
        self.power_offs = power_offs;
        self.reset();
        true
    }
    pub fn failed(&mut self) {
        let delay = Duration::from_secs(match self.delay.map(|delay| delay.as_secs()) {
            None => 5,
            Some(5) => 15,
            _ => 60,
        });
        self.delay = Some(delay);
        self.read_retry = false;
        self.until = Some(deadline_after(delay));
    }
    pub fn read_failed(&mut self) {
        // Lifecycle signals can refresh the snapshot during a wait. Keep the
        // pending retry so a stream of failed reads cannot postpone it.
        if self.until.is_none() {
            self.failed();
            self.read_retry = true;
        }
    }
    fn read_recovered(&mut self) {
        if self.read_retry {
            self.read_retry = false;
            self.until = None;
        }
    }
}

// Keep explicit power-off edges even if the watch coalesces off and on into one snapshot.
#[derive(Clone, Default)]
pub(super) struct ScanChanges(HashMap<String, u64>);
impl ScanChanges {
    fn powered_off(&mut self, path: &str) {
        let generation = self.0.entry(path.to_owned()).or_default();
        *generation = generation.wrapping_add(1);
    }
    pub fn notify(sender: &watch::Sender<Self>, message: &zbus::Message, powered_off: bool) {
        sender.send_modify(|changes| {
            if let Some(path) = message.header().path().filter(|_| powered_off) {
                changes.powered_off(path.as_str());
            }
        });
    }
}

fn method_error_name<'a>(error: &'a (dyn Error + 'static)) -> Option<&'a str> {
    match error.downcast_ref::<zbus::Error>() {
        Some(zbus::Error::MethodError(name, _, _)) => Some(name.as_str()),
        _ => None,
    }
}
pub(super) struct StartError {
    pub error: Box<dyn Error + Send + Sync>,
    pub may_be_discovering: bool,
}

pub(super) async fn start_discovery(
    adapter: &Proxy<'_>,
) -> std::result::Result<Instant, StartError> {
    let start = || async {
        let started = Instant::now();
        bounded(adapter.call::<_, _, ()>("StartDiscovery", &())).await?;
        Ok::<_, Box<dyn Error + Send + Sync>>(started)
    };
    let mut stop_failed = false;
    let result = match start().await {
        Err(error) if method_error_name(error.as_ref()) == Some("org.bluez.Error.InProgress") => {
            stop_failed = bounded(adapter.call::<_, _, ()>("StopDiscovery", &()))
                .await
                .is_err();
            tokio::time::sleep(Duration::from_secs(1)).await;
            start().await
        }
        result => result,
    };
    result.map_err(|error| StartError {
        // BlueZ checks readiness before adding a client, but can return Failed
        // after adding it. A failed recovery stop also leaves ownership uncertain.
        may_be_discovering: stop_failed
            || !matches!(
                method_error_name(error.as_ref()),
                Some(
                    "org.bluez.Error.NotReady"
                        | "org.bluez.Error.InvalidArguments"
                        | "org.bluez.Error.NotSupported"
                )
            ),
        error,
    })
}

#[derive(Default)]
pub(super) struct Warnings {
    seen: HashSet<(&'static str, String)>,
    failures: u64,
}
impl Warnings {
    pub fn once(
        &mut self,
        scanner: &'static str,
        kind: &'static str,
        error: &(dyn Error + 'static),
    ) {
        let fdo = match error.downcast_ref::<zbus::Error>() {
            Some(zbus::Error::FDO(error)) => Some(error.as_ref()),
            _ => error.downcast_ref::<zbus::fdo::Error>(),
        }
        .map(DBusError::name);
        let name = method_error_name(error)
            .or_else(|| fdo.as_ref().map(|name| name.as_str()))
            .unwrap_or("local error");
        self.failures = self.failures.saturating_add(1);
        if self.seen.insert((kind, name.into())) {
            tracing::warn!(scanner, operation = kind, error_name = name, %error, "Quick Share Bluetooth scan failed");
        }
    }
    pub fn recovered(&mut self, scanner: &'static str) {
        if self.failures != 0 {
            tracing::info!(
                scanner,
                "Quick Share Bluetooth scan recovered after {} failures",
                self.failures
            );
            *self = Self::default();
        }
    }
}
struct Discovery {
    path: String,
    proxy: Proxy<'static>,
    until: Instant,
}
#[derive(Clone, Copy)]
struct ScanPower {
    powered: bool,
    confirmed: bool,
}
struct Scanner<'a, C> {
    bus: &'a Connection,
    connect: C,
    session: Option<Connection>,
    owner: Option<String>,
    adapters: BTreeMap<String, ScanPower>,
    discovery: Option<Discovery>,
    configuration: watch::Receiver<State>,
    receive_sightings: watch::Receiver<u64>,
    sightings: &'a mpsc::Sender<Sighting>,
    limits: &'a mut RateLimits,
    warnings: &'a mut Warnings,
}
// Explicit deadlines also cover proxy construction/property access: zbus's
// connection method timeout does not bound property-cache initialization.
pub(super) async fn bounded<T, E: Into<Box<dyn std::error::Error + Send + Sync>>>(
    call: impl Future<Output = std::result::Result<T, E>>,
) -> Result<T> {
    tokio::time::timeout(CALL_TIMEOUT, call)
        .await?
        .map_err(Into::into)
}
pub(super) async fn proxy(
    bus: &Connection,
    owner: &str,
    path: &str,
    interface: &str,
) -> Result<Proxy<'static>> {
    bounded(
        zbus::proxy::Builder::new(bus)
            .destination(owner.to_string())
            .path(path.to_string())
            .interface(interface.to_string())
            .cache_properties(CacheProperties::No)
            .build(),
    )
    .await
}
async fn bluez_owner(bus: &Connection) -> Result<String> {
    let dbus = bounded(zbus::fdo::DBusProxy::new(bus)).await?;
    Ok(bounded(dbus.get_name_owner(NAME.try_into()?))
        .await?
        .to_string())
}
pub(super) async fn scan_owner(bus: &Connection) -> Result<Option<String>> {
    match bluez_owner(bus).await {
        Ok(owner) => Ok(Some(owner)),
        Err(error)
            if matches!(
                error.downcast_ref(),
                Some(zbus::fdo::Error::NameHasNoOwner(_))
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}
pub(super) async fn managed_objects(
    bus: &Connection,
    owner: &str,
) -> Result<HashMap<OwnedObjectPath, Interfaces>> {
    let manager = proxy(bus, owner, "/", "org.freedesktop.DBus.ObjectManager").await?;
    bounded(manager.call("GetManagedObjects", &())).await
}
impl<C, B> Scanner<'_, C>
where
    C: Fn() -> B,
    B: Future<Output = zbus::Result<Connection>>,
{
    async fn run(
        &mut self,
        changes: &Changes,
        mut messages: mpsc::Receiver<zbus::Message>,
    ) -> Result<()> {
        let mut owners = changes.owner.subscribe();
        let mut rescans = changes.scan.subscribe();
        loop {
            let configuration = self.configuration.clone();
            let sightings = self.receive_sightings.clone();
            scan_gate(configuration.clone(), sightings.clone(), true).await?;
            owners.borrow_and_update();
            rescans.borrow_and_update();
            let owner_changed = tokio::select! {
                biased;
                changed = owners.changed() => { changed?; true },
                result = scan_gate(configuration, sightings, false) => { result?; false },
                result = self.bursts(&mut rescans, &mut messages) => return result,
            };
            if owner_changed {
                // Discovery belonged to the old unique owner.
                self.discovery = None;
                self.owner = None;
                self.adapters.clear();
            } else {
                self.stop().await;
            }
        }
    }
    async fn bursts(
        &mut self,
        rescans: &mut watch::Receiver<ScanChanges>,
        messages: &mut mpsc::Receiver<zbus::Message>,
    ) -> Result<()> {
        let mut refresh = true;
        let mut pause_until = None;
        let mut backoff = ScanBackoff::default();
        loop {
            let changes = refresh.then(|| rescans.borrow().clone());
            let burst_until = self.discovery.as_ref().map(|d| d.until);
            let retry = backoff.until;
            let deadline = burst_until.or(pause_until);
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline.unwrap_or_else(Instant::now)), if deadline.is_some() => {
                    if burst_until.is_some() {
                        self.stop().await;
                        pause_until = Instant::now().checked_add(BURST_PAUSE);
                    } else {
                        pause_until = None;
                        if !refresh && retry.is_none() {
                            pause_until = self.reconcile(messages, &mut backoff).await;
                        }
                    }
                },
                _ = tokio::time::sleep_until(retry.unwrap_or_else(Instant::now)), if retry.is_some() => {
                    backoff.until = None;
                    refresh = true;
                },
                changed = rescans.changed() => { changed?; refresh = true; },
                confirmed = self.rescan(&mut backoff), if refresh => {
                    refresh = false;
                    let path = self.powered_path();
                    if confirmed && changes.is_some_and(|changes| backoff.adapter_changed(path, &changes)) {
                        pause_until = None;
                        if self.discovery.as_ref().is_some_and(|active| Some(active.path.as_str()) == path) {
                            self.discovery = None;
                        }
                    }
                    if pause_until.is_none() && backoff.until.is_none() {
                        pause_until = self.reconcile(messages, &mut backoff).await;
                    }
                },
                Some(message) = messages.recv(), if !refresh => self.sighting(message),
            }
        }
    }
    async fn stop(&mut self) {
        if let Some(discovery) = &self.discovery {
            if let Err(error) =
                bounded(discovery.proxy.call::<_, _, ()>("StopDiscovery", &())).await
            {
                self.warnings.once("receive", "stop", error.as_ref());
                // Closing only the scan session releases discovery without
                // forcing the receiver to withdraw its advertisement.
                if let Some(session) = &self.session {
                    let _ = bounded(session.clone().close()).await;
                }
                self.session = None;
            }
        }
        // Retain ownership until the await finishes: cancellation during a
        // reconcile must still leave outer cleanup able to attempt StopDiscovery.
        self.discovery = None;
    }
    fn powered_path(&self) -> Option<&str> {
        self.adapters
            .iter()
            .find(|(_, power)| power.confirmed && power.powered)
            .map(|(path, _)| path.as_str())
    }
    async fn reconcile(
        &mut self,
        messages: &mut mpsc::Receiver<zbus::Message>,
        backoff: &mut ScanBackoff,
    ) -> Option<Instant> {
        let next = self
            .powered_path()
            .filter(|_| wanted(&self.configuration.borrow()))
            .map(str::to_owned);
        if self.discovery.as_ref().map(|d| &d.path) == next.as_ref() {
            return None;
        }
        self.stop().await;
        let (Some(path), Some(owner)) = (next, &self.owner) else {
            return None;
        };
        let retry = || Instant::now().checked_add(BURST_PAUSE);
        let session = match &self.session {
            Some(session) => session,
            None => match bounded((self.connect)()).await {
                Ok(session) => self.session.insert(session),
                Err(error) => {
                    self.warnings.once("receive", "scan bus", error.as_ref());
                    return retry();
                }
            },
        };
        let proxy = match proxy(session, owner, &path, ADAPTER).await {
            Ok(proxy) => proxy,
            Err(error) => {
                self.warnings
                    .once("receive", "scan adapter", error.as_ref());
                return retry();
            }
        };
        // BlueZ UUID filters match advertised UUID lists, not ServiceData keys.
        let filter = HashMap::from([
            ("Transport", zbus::Variant::from("le")),
            ("DuplicateData", zbus::Variant::from(true)),
        ]);
        if let Err(error) = bounded(proxy.call::<_, _, ()>("SetDiscoveryFilter", &(filter,))).await
        {
            self.warnings.once("receive", "filter", error.as_ref());
            backoff.failed();
            return None;
        }
        if !wanted(&self.configuration.borrow()) {
            return None;
        }
        // Discard signals queued while our discovery session was paused.
        for _ in 0..messages.len() {
            let _ = messages.try_recv();
        }
        // Keep ownership before awaiting StartDiscovery, including cancellation
        // and lost replies: the daemon may already have started discovery.
        self.discovery = Some(Discovery {
            path,
            proxy,
            until: deadline_after(BURST_LENGTH),
        });
        if let Some(discovery) = &mut self.discovery {
            match start_discovery(&discovery.proxy).await {
                Ok(started) => {
                    discovery.until = started.checked_add(BURST_LENGTH).unwrap_or(started);
                    backoff.reset();
                    self.warnings.recovered("receive");
                }
                Err(StartError {
                    error,
                    may_be_discovering,
                }) => {
                    self.warnings.once("receive", "start", error.as_ref());
                    if !may_be_discovering {
                        self.discovery = None;
                    }
                    self.stop().await;
                    backoff.failed();
                }
            }
        }
        None
    }
    async fn rescan(&mut self, backoff: &mut ScanBackoff) -> bool {
        let owner = match scan_owner(self.bus).await {
            Ok(owner) => owner,
            Err(error) => {
                self.warnings.once("receive", "unavailable", error.as_ref());
                backoff.read_failed();
                return false;
            }
        };
        if self.owner != owner {
            // Never send an old owner's cleanup to its replacement.
            self.discovery = None;
            self.owner.clone_from(&owner);
            self.adapters.clear();
            backoff.reset();
        }
        let Some(owner) = owner else { return true };
        let objects = match managed_objects(self.bus, &owner).await {
            Ok(objects) => objects,
            Err(error) => {
                self.warnings.once("receive", "objects", error.as_ref());
                backoff.read_failed();
                return false;
            }
        };
        let mut adapters = BTreeMap::new();
        let mut read_failed = false;
        for (path, interfaces) in objects {
            if !interfaces.contains_key(ADAPTER) {
                continue;
            }
            // Read current Powered explicitly, including invalidations.
            // No property cache/GetAll and no cached Device1 sightings.
            let powered = async {
                let adapter = proxy(self.bus, &owner, path.as_str(), ADAPTER).await?;
                bounded(adapter.get_property::<bool>("Powered")).await
            };
            let power = match powered.await {
                Ok(powered) => ScanPower {
                    powered,
                    confirmed: true,
                },
                Err(error) => {
                    self.warnings.once("receive", "property", error.as_ref());
                    read_failed = true;
                    let Some(previous) = self.adapters.get(path.as_str()) else {
                        continue;
                    };
                    ScanPower {
                        confirmed: false,
                        ..*previous
                    }
                }
            };
            adapters.insert(path.to_string(), power);
        }
        self.adapters = adapters;
        if self.powered_path().is_some() {
            backoff.read_recovered();
        } else if read_failed {
            backoff.read_failed();
            return false;
        }
        true
    }
    fn sighting(&mut self, message: zbus::Message) {
        if self.discovery.is_none() {
            return;
        }
        let header = message.header();
        if header.sender().map(|s| s.as_str()) != self.owner.as_deref() {
            return;
        }
        let properties = if header
            .member()
            .is_some_and(|m| m.as_str() == "InterfacesAdded")
        {
            message
                .body()
                .deserialize::<(OwnedObjectPath, Interfaces)>()
                .ok()
                .and_then(|(_, mut interfaces)| interfaces.remove(DEVICE))
        } else {
            message
                .body()
                .deserialize::<(String, Properties, Vec<String>)>()
                .ok()
                .and_then(|(interface, properties, _)| (interface == DEVICE).then_some(properties))
        };
        let Some(mut properties) = properties else {
            return;
        };
        let config = self.configuration.borrow();
        if wanted(&config) {
            let Some(quick_share) = sharing(&mut properties) else {
                return;
            };
            if quick_share
                && config.quick_share_visibility == "everyone"
                && self.limits.receive(Instant::now())
            {
                let _ = self.sightings.try_send(Sighting::Receive);
            }
            if let Some(action) = self
                .limits
                .sighting(Instant::now(), config.quick_share_visibility == "hidden")
            {
                let _ = self.sightings.try_send(action);
            }
        }
    }
}
#[derive(Clone, Default)]
pub(super) struct Changes {
    pub owner: watch::Sender<u64>,
    scan: watch::Sender<ScanChanges>,
    capabilities: watch::Sender<()>,
    adapter: watch::Sender<u64>,
    pub discoverable: watch::Sender<()>,
    pub slots: watch::Sender<()>,
}

// Each stream is drained independently, even during subscription/snapshot/calls.
// Sightings may be dropped; lifecycle transitions always invalidate the snapshot
// through a watch flag, so an overflowing channel cannot lose an adapter/owner.
async fn subscribe(
    bus: &Connection,
    tasks: &mut JoinSet<()>,
    events: &mpsc::Sender<zbus::Message>,
    changes: &Changes,
    rejected: &watch::Sender<HashSet<String>>,
) -> Result<()> {
    for (sender, interface, member, arg) in [
        (
            NAME,
            "org.freedesktop.DBus.ObjectManager",
            "InterfacesAdded",
            None,
        ),
        (
            NAME,
            "org.freedesktop.DBus.ObjectManager",
            "InterfacesRemoved",
            None,
        ),
        (
            NAME,
            "org.freedesktop.DBus.Properties",
            "PropertiesChanged",
            Some(DEVICE),
        ),
        (
            NAME,
            "org.freedesktop.DBus.Properties",
            "PropertiesChanged",
            Some(ADAPTER),
        ),
        (
            NAME,
            "org.freedesktop.DBus.Properties",
            "PropertiesChanged",
            Some(ADVERTISING),
        ),
        (
            "org.freedesktop.DBus",
            "org.freedesktop.DBus",
            "NameOwnerChanged",
            Some(NAME),
        ),
    ] {
        let mut rule = MatchRule::builder()
            .msg_type(Type::Signal)
            .sender(sender)
            .interface(interface)
            .member(member);
        if let Some(arg) = arg {
            rule = rule.add_arg(arg);
        }
        if interface == "org.freedesktop.DBus.ObjectManager" {
            rule = rule.path("/");
        }
        let mut stream = bounded(MessageStream::for_match_rule(
            rule.build()?,
            bus,
            std::num::NonZeroUsize::new(64),
        ))
        .await?;
        let events = events.clone();
        let changes = changes.clone();
        let rejected = rejected.clone();
        tasks.spawn(async move {
            while let Some(Ok(message)) =
                poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
            {
                let mut powered_off = false;
                let (scan, capabilities) = match member {
                    "InterfacesAdded" => message
                        .body()
                        .deserialize::<(OwnedObjectPath, Interfaces)>()
                        .map_or((false, false), |(_, interfaces)| {
                            let adapter = interfaces.contains_key(ADAPTER);
                            let relevant = adapter || interfaces.contains_key(ADVERTISING);
                            if relevant {
                                changes.adapter.send_modify(|generation| {
                                    *generation = generation.wrapping_add(1)
                                });
                            }
                            (adapter, relevant)
                        }),
                    "InterfacesRemoved" => message
                        .body()
                        .deserialize::<(OwnedObjectPath, Vec<String>)>()
                        .map_or((false, false), |(path, interfaces)| {
                            let adapter_removed = interfaces.iter().any(|i| i == ADAPTER);
                            if adapter_removed {
                                rejected.send_if_modified(|paths| paths.remove(path.as_str()));
                            }
                            let relevant =
                                adapter_removed || interfaces.iter().any(|i| i == ADVERTISING);
                            if relevant {
                                changes.adapter.send_modify(|generation| {
                                    *generation = generation.wrapping_add(1)
                                });
                            }
                            (adapter_removed, relevant)
                        }),
                    "PropertiesChanged" if arg != Some(DEVICE) => message
                        .body()
                        .deserialize::<(String, Properties, Vec<String>)>()
                        .map_or((false, false), |(_, properties, invalidated)| {
                            let changed = |key: &str| {
                                properties.contains_key(key)
                                    || invalidated.iter().any(|name| name == key)
                            };
                            if arg == Some(ADAPTER) {
                                let powered = changed("Powered");
                                powered_off = properties
                                    .get("Powered")
                                    .and_then(|value| bool::try_from(value).ok())
                                    == Some(false);
                                let adapter =
                                    powered || changed("AddressType") || changed("Address");
                                if adapter {
                                    changes.adapter.send_modify(|generation| {
                                        *generation = generation.wrapping_add(1)
                                    });
                                }
                                if invalidated.iter().any(|name| name == "Discoverable")
                                    || properties
                                        .get("Discoverable")
                                        .and_then(|v| bool::try_from(v).ok())
                                        == Some(false)
                                {
                                    changes.discoverable.send_replace(());
                                }
                                return (powered, adapter);
                            }
                            let advertising = [
                                "SupportedInstances",
                                "ActiveInstances",
                                "SupportedSecondaryChannels",
                                "SupportedCapabilities",
                            ]
                            .into_iter()
                            .any(changed);
                            if changed("SupportedSecondaryChannels")
                                || changed("SupportedCapabilities")
                            {
                                changes.adapter.send_modify(|generation| {
                                    *generation = generation.wrapping_add(1)
                                });
                            }
                            if invalidated.iter().any(|name| name == "SupportedInstances")
                                || properties
                                    .get("SupportedInstances")
                                    .and_then(|value| u8::try_from(value).ok())
                                    .is_some_and(|free| free > 0)
                            {
                                changes.slots.send_replace(());
                            }
                            (false, advertising)
                        }),
                    "NameOwnerChanged" => {
                        rejected.send_modify(HashSet::clear);
                        changes
                            .owner
                            .send_modify(|generation| *generation = generation.wrapping_add(1));
                        (false, false)
                    }
                    _ => (false, false),
                };
                if scan {
                    ScanChanges::notify(&changes.scan, &message, powered_off);
                }
                if capabilities {
                    changes.capabilities.send_replace(());
                }
                if member == "InterfacesAdded" || arg == Some(DEVICE) {
                    let _ = events.try_send(message);
                }
            }
            // Connection/stream failure is handled by the scanner, never by a
            // drainer awaiting a bus call on the connection it must keep reading.
        });
    }
    Ok(())
}
async fn cancelled(
    configuration: &mut watch::Receiver<State>,
    shutdown: &mut watch::Receiver<bool>,
    keep_watching: impl Fn(&State) -> bool,
) {
    loop {
        if *shutdown.borrow() || !keep_watching(&configuration.borrow_and_update()) {
            return;
        }
        tokio::select! {
            _ = shutdown.changed() => return,
            result = configuration.changed() => { if result.is_err() { return; } },
        }
    }
}
struct ScanInput<'a> {
    sightings: &'a mpsc::Sender<Sighting>,
    warnings: &'a mut Warnings,
    limits: &'a mut RateLimits,
}

async fn connected<B: Future<Output = zbus::Result<Connection>>>(
    bus: &Connection,
    configuration: &mut watch::Receiver<State>,
    shutdown: &mut watch::Receiver<bool>,
    support: &watch::Sender<Support>,
    scan: ScanInput<'_>,
    advertise: Option<&mut receive::Input>,
    connect_scan: impl Fn() -> B,
) -> Result<()> {
    let mut tasks = JoinSet::new();
    let (events, messages) = mpsc::channel(32);
    let changes = Changes::default();
    let mut capabilities = Capabilities {
        support: support.clone(),
        ..Default::default()
    };
    let rejected = capabilities.rejected.clone();
    let (_no_sightings, default_sightings) = watch::channel(0);
    let mut scanner = Scanner {
        bus,
        connect: connect_scan,
        session: None,
        owner: None,
        adapters: BTreeMap::new(),
        discovery: None,
        configuration: configuration.clone(),
        receive_sightings: advertise
            .as_ref()
            .map_or(default_sightings, |input| input.sightings.clone()),
        sightings: scan.sightings,
        warnings: scan.warnings,
        limits: scan.limits,
    };
    let capability_configuration = configuration.clone();
    let mut records_changed = advertise
        .as_ref()
        .map(|input| input.store.bluetooth_records_changed());
    let recovery_store = advertise.as_ref().map(|input| input.store.clone());
    let mut receiver = advertise.map(|input| receive::Receiver::new(input, bus));
    let receive_configuration = configuration.clone();
    let capabilities_snapshot = capabilities.snapshot.subscribe();
    let work = async {
        subscribe(bus, &mut tasks, &events, &changes, &rejected).await?;
        // Scan, capability evaluation and advertising can each make progress
        // while another watcher has an outstanding BlueZ call.
        tokio::select! {
            result = scanner.run(&changes, messages) => result,
            result = capabilities.watch(bus, capability_configuration, &changes, recovery_store.as_ref()) => result,
            result = async {
                match receiver.as_mut() {
                    Some(receiver) => receiver.run(receive_configuration, capabilities_snapshot, &changes, &rejected, Connection::system).await,
                    None => std::future::pending().await,
                }
            } => result,
            _ = tasks.join_next() => Err("BlueZ signal stream ended".into()),
        }
    };
    let keep_connected = async {
        loop {
            if *shutdown.borrow()
                || (!enabled(&configuration.borrow_and_update())
                    && rejected.borrow().is_empty()
                    && !recovery_store.as_ref().is_some_and(receive::has_records))
            {
                break;
            }
            tokio::select! {
                _ = shutdown.changed() => break,
                result = configuration.changed() => { if result.is_err() { break; } },
                _ = async { match records_changed.as_mut() {
                    Some(records) => { let _ = records.changed().await; },
                    None => std::future::pending().await,
                }} => {},
            }
        }
    };
    let result = tokio::select! {
        biased;
        // A registration rejection survives a feature toggle. Keep receiving
        // adapter removals and owner changes while there is a rejection to clear.
        _ = keep_connected => Ok(()),
        result = work => result,
    };
    // Cancellation drops only the operation future, then always cleans up with
    // its own deadline while the drainers continue to make replies readable.
    tokio::join!(scanner.stop(), async {
        if let Some(receiver) = receiver.as_mut() {
            receiver.cleanup().await;
        }
    });
    tasks.abort_all();
    while tasks.join_next().await.is_some() {}
    result
}
pub(super) async fn run(
    mut configuration: watch::Receiver<State>,
    sightings: mpsc::Sender<Sighting>,
    mut shutdown: watch::Receiver<bool>,
    support: watch::Sender<Support>,
    mut advertise: receive::Input,
) {
    let mut warnings = Warnings::default();
    let mut limits = RateLimits::default();
    loop {
        if *shutdown.borrow() {
            return;
        }
        if enabled(&configuration.borrow_and_update()) || receive::has_records(&advertise.store) {
            // Capability stays live while FE2C scanning is turned off.
            match tokio::select! {
                biased;
                _ = cancelled(&mut configuration, &mut shutdown, |state| enabled(state) || receive::has_records(&advertise.store)) => continue,
                result = bounded(async { zbus::connection::Builder::system().method_timeout(CALL_TIMEOUT).build().await }) => result,
            } {
                Ok(bus) => {
                    let result = connected(
                        &bus,
                        &mut configuration,
                        &mut shutdown,
                        &support,
                        ScanInput {
                            sightings: &sightings,
                            warnings: &mut warnings,
                            limits: &mut limits,
                        },
                        Some(&mut advertise),
                        Connection::system,
                    )
                    .await;
                    if result.is_err() || !enabled(&configuration.borrow()) {
                        Support::Unknown.publish(&support);
                    }
                    let _ = tokio::time::timeout(CALL_TIMEOUT, bus.close()).await;
                    match result {
                        Ok(()) => continue,
                        Err(error) => warnings.once("receive", "watch", error.as_ref()),
                    }
                }
                Err(error) => warnings.once("receive", "bus", error.as_ref()),
            }
            // No retry tick. A configuration event can retry a failed bus/watch;
            // bluetoothd availability itself is handled by NameOwnerChanged.
        }
        tokio::select! {
            _ = shutdown.changed() => return,
            changed = configuration.changed() => { if changed.is_err() { return; } },
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    pub(in crate::quickshare) const PATH: &str = "/org/bluez/hci0";
    const OTHER_PATH: &str = "/org/bluez/hci1";

    struct Bus(Arc<ScanFixture>);
    #[zbus::interface(name = "org.freedesktop.DBus")]
    impl Bus {
        fn get_name_owner(&self, name: &str) -> &str {
            assert_eq!(name, NAME);
            if self.0.new_owner.load(Ordering::Relaxed) {
                ":1.2"
            } else {
                ":1.1"
            }
        }
    }

    #[derive(Debug, DBusError)]
    #[zbus(prefix = "org.bluez.Error")]
    enum BluezError {
        Failed(String),
        InProgress(String),
    }

    #[derive(Default)]
    pub(in crate::quickshare) struct ScanFixture {
        new_owner: AtomicBool,
        other_adapter: AtomicBool,
        both_adapters: AtomicBool,
        unpowered: AtomicBool,
        pub(in crate::quickshare) sighting: Mutex<Option<Properties>>,
        pub(in crate::quickshare) hang_snapshot: AtomicBool,
        snapshot_hung: watch::Sender<usize>,
        hang_powered: AtomicBool,
        powered_hung: watch::Sender<usize>,
        fail_other_powered: AtomicBool,
        filter_received: watch::Sender<bool>,
        pub(in crate::quickshare) filter_ready: watch::Sender<bool>,
        pub(in crate::quickshare) fail_start: AtomicBool,
        in_progress: Mutex<usize>,
        pub(in crate::quickshare) attempts: watch::Sender<usize>,
        started: watch::Sender<usize>,
        started_path: watch::Sender<Option<&'static str>>,
        stopped: watch::Sender<usize>,
    }
    struct Objects(Arc<ScanFixture>);
    #[zbus::interface(name = "org.freedesktop.DBus.ObjectManager")]
    impl Objects {
        async fn get_managed_objects(&self) -> HashMap<OwnedObjectPath, Interfaces> {
            if self.0.hang_snapshot.swap(false, Ordering::Relaxed) {
                self.0.snapshot_hung.send_modify(|count| *count += 1);
                std::future::pending::<()>().await;
            }
            let path = if self.0.other_adapter.load(Ordering::Relaxed) {
                OTHER_PATH
            } else {
                PATH
            };
            let adapter = HashMap::from([(
                ADAPTER.into(),
                HashMap::from([
                    (
                        "Powered".into(),
                        (!self.0.unpowered.load(Ordering::Relaxed)).into(),
                    ),
                    (
                        "Address".into(),
                        OwnedVariant::try_from(zbus::Variant::from("00:11:22:33:44:55")).unwrap(),
                    ),
                ]),
            )]);
            let mut objects = HashMap::from([(path.try_into().unwrap(), adapter.clone())]);
            if self.0.both_adapters.load(Ordering::Relaxed) {
                objects.insert(OTHER_PATH.try_into().unwrap(), adapter);
            }
            if let Some(sighting) = self.0.sighting.lock().unwrap().clone() {
                objects.insert(
                    "/org/bluez/hci0/dev_Peer".try_into().unwrap(),
                    HashMap::from([(DEVICE.into(), sighting)]),
                );
            }
            objects
        }
    }
    struct ScanAdapter(Arc<ScanFixture>, &'static str);
    #[zbus::interface(name = "org.bluez.Adapter1")]
    impl ScanAdapter {
        #[zbus(property)]
        async fn powered(&self) -> zbus::fdo::Result<bool> {
            if self.1 == OTHER_PATH && self.0.fail_other_powered.load(Ordering::Relaxed) {
                return Err(zbus::fdo::Error::Failed("Fixture failure".into()));
            }
            if self.0.hang_powered.swap(false, Ordering::Relaxed) {
                self.0.powered_hung.send_modify(|count| *count += 1);
                std::future::pending::<()>().await;
            }
            Ok(!self.0.unpowered.load(Ordering::Relaxed))
        }
        async fn set_discovery_filter(&self, mut filter: Properties) {
            assert_eq!(
                String::try_from(filter.remove("Transport").unwrap()).unwrap(),
                "le"
            );
            assert!(bool::try_from(filter.remove("DuplicateData").unwrap()).unwrap());
            assert!(filter.is_empty());
            self.0.filter_received.send_replace(true);
            self.0
                .filter_ready
                .subscribe()
                .wait_for(|ready| *ready)
                .await
                .unwrap();
        }
        fn start_discovery(&self) -> std::result::Result<(), BluezError> {
            self.0.attempts.send_modify(|count| *count += 1);
            let mut remaining = self.0.in_progress.lock().unwrap();
            if *remaining > 0 {
                *remaining -= 1;
                return Err(BluezError::InProgress(
                    "Operation already in progress".into(),
                ));
            }
            if self.0.fail_start.load(Ordering::Relaxed) {
                return Err(BluezError::Failed("Fixture failure".into()));
            }
            self.0.started_path.send_replace(Some(self.1));
            self.0.started.send_modify(|count| *count += 1);
            Ok(())
        }
        fn stop_discovery(&self) {
            self.0.stopped.send_modify(|count| *count += 1);
        }
    }

    async fn invalidate(server: &Connection, interface: &str, property: &str) {
        let signal =
            zbus::Message::signal(PATH, "org.freedesktop.DBus.Properties", "PropertiesChanged")
                .sender(":1.1")
                .build(&(interface, Properties::new(), vec![property]))
                .unwrap();
        server.send(&signal).await.unwrap();
    }

    pub(in crate::quickshare) async fn scan_fixture(
        fixture: Arc<ScanFixture>,
    ) -> (Connection, Connection) {
        let (client, server) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at("/org/freedesktop/DBus", Bus(fixture.clone()))
            .serve_at("/", Objects(fixture.clone()))
            .serve_at(PATH, ScanAdapter(fixture.clone(), PATH))
            .serve_at(OTHER_PATH, ScanAdapter(fixture, OTHER_PATH))
            .build()
            .await
            .unwrap();
        let bus = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        (bus, server)
    }

    async fn exercise_bursts(
        fixture: &Arc<ScanFixture>,
        changes: &Changes,
        exercise: impl Future<Output = ()>,
    ) -> Warnings {
        fixture.filter_ready.send_replace(true);
        let (bus, _server) = scan_fixture(fixture.clone()).await;
        let config = serde_json::from_value(serde_json::json!({
            "features": ["quick-share"], "deviceName": "Test",
        }))
        .unwrap();
        let (_configuration, configured) = watch::channel(config);
        let (_sightings, receive_sightings) = watch::channel(0);
        let mut warnings = Warnings::default();
        let mut scanner = Scanner {
            bus: &bus,
            connect: || async { Ok(bus.clone()) },
            session: None,
            owner: None,
            adapters: BTreeMap::new(),
            discovery: None,
            configuration: configured,
            receive_sightings,
            sightings: &mpsc::channel(1).0,
            limits: &mut RateLimits::default(),
            warnings: &mut warnings,
        };
        let (_events, messages) = mpsc::channel(1);
        tokio::time::timeout(Duration::from_secs(30), async {
            tokio::select! {
                result = scanner.run(changes, messages) => panic!("scanner ended: {result:?}"),
                _ = exercise => {},
            }
        })
        .await
        .unwrap();
        warnings
    }

    #[tokio::test(start_paused = true)]
    async fn discovery_stops_after_four_seconds_and_restarts_eight_seconds_later() {
        let fixture = Arc::new(ScanFixture::default());
        let exercise = async {
            let mut started = fixture.started.subscribe();
            let mut stopped = fixture.stopped.subscribe();
            started.wait_for(|count| *count == 1).await.unwrap();
            let start = Instant::now();
            stopped.wait_for(|count| *count == 1).await.unwrap();
            assert_eq!(start.elapsed(), Duration::from_secs(4));
            let stop = Instant::now();
            started.wait_for(|count| *count == 2).await.unwrap();
            assert_eq!(stop.elapsed(), Duration::from_secs(8));
        };
        exercise_bursts(&fixture, &Changes::default(), exercise).await;
    }

    #[tokio::test(start_paused = true)]
    async fn in_progress_stops_once_and_can_recover_without_a_failure() {
        let fixture = Arc::new(ScanFixture::default());
        *fixture.in_progress.lock().unwrap() = 1;
        let exercise = async {
            let mut stopped = fixture.stopped.subscribe();
            let mut started = fixture.started.subscribe();
            stopped.wait_for(|count| *count == 1).await.unwrap();
            assert_eq!(*fixture.attempts.borrow(), 1);
            let stopped_at = Instant::now();
            started.wait_for(|count| *count == 1).await.unwrap();
            assert_eq!(stopped_at.elapsed(), Duration::from_secs(1));
            assert_eq!(*fixture.attempts.borrow(), 2);
            assert_eq!(*stopped.borrow(), 1);
            tokio::time::sleep(Duration::from_millis(1)).await;
        };
        let warnings = exercise_bursts(&fixture, &Changes::default(), exercise).await;
        assert_eq!(warnings.failures, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn repeated_in_progress_backs_off_despite_scan_changes() {
        let fixture = Arc::new(ScanFixture::default());
        *fixture.in_progress.lock().unwrap() = 2;
        let changes = Changes::default();
        let exercise = async {
            let mut attempts = fixture.attempts.subscribe();
            let mut stopped = fixture.stopped.subscribe();
            let mut started = fixture.started.subscribe();
            attempts.wait_for(|count| *count == 2).await.unwrap();
            stopped.wait_for(|count| *count == 2).await.unwrap();
            let failed_at = Instant::now();
            for _ in 0..4 {
                changes.scan.send_modify(|_| {});
                tokio::time::sleep(Duration::from_secs(1)).await;
                assert_eq!(*attempts.borrow(), 2);
            }
            assert_eq!(*stopped.borrow(), 2);
            attempts.wait_for(|count| *count == 3).await.unwrap();
            assert_eq!(failed_at.elapsed(), Duration::from_secs(5));
            started.wait_for(|count| *count == 1).await.unwrap();
            fixture.fail_start.store(true, Ordering::Relaxed);
            attempts.wait_for(|count| *count == 4).await.unwrap();
            let failed_at = Instant::now();
            fixture.fail_start.store(false, Ordering::Relaxed);
            attempts.wait_for(|count| *count == 5).await.unwrap();
            assert_eq!(failed_at.elapsed(), Duration::from_secs(5));
        };
        exercise_bursts(&fixture, &changes, exercise).await;
    }

    #[tokio::test(start_paused = true)]
    async fn read_failure_at_retry_arms_the_next_receive_scan_attempt() {
        for powered in [false, true] {
            let fixture = Arc::new(ScanFixture::default());
            fixture.fail_start.store(true, Ordering::Relaxed);
            let exercise = async {
                let mut attempts = fixture.attempts.subscribe();
                attempts.wait_for(|count| *count == 1).await.unwrap();
                let failed_at = Instant::now();
                fixture.fail_start.store(false, Ordering::Relaxed);
                let (hang, hung) = if powered {
                    (&fixture.hang_powered, &fixture.powered_hung)
                } else {
                    (&fixture.hang_snapshot, &fixture.snapshot_hung)
                };
                hang.store(true, Ordering::Relaxed);
                hung.subscribe()
                    .wait_for(|count| *count == 1)
                    .await
                    .unwrap();
                assert_eq!(failed_at.elapsed(), Duration::from_secs(5));
                assert_eq!(*attempts.borrow(), 1);
                fixture
                    .started
                    .subscribe()
                    .wait_for(|count| *count == 1)
                    .await
                    .unwrap();
                assert_eq!(failed_at.elapsed(), Duration::from_secs(20) + CALL_TIMEOUT);
                assert_eq!(*attempts.borrow(), 2);
            };
            exercise_bursts(&fixture, &Changes::default(), exercise).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn powered_read_failure_does_not_block_another_receive_adapter() {
        let fixture = Arc::new(ScanFixture::default());
        fixture.both_adapters.store(true, Ordering::Relaxed);
        fixture.fail_other_powered.store(true, Ordering::Relaxed);
        let exercise = async {
            let started_at = Instant::now();
            fixture
                .started
                .subscribe()
                .wait_for(|count| *count == 1)
                .await
                .unwrap();
            assert_eq!(*fixture.started_path.borrow(), Some(PATH));
            assert_eq!(started_at.elapsed(), Duration::ZERO);
        };
        exercise_bursts(&fixture, &Changes::default(), exercise).await;
    }

    #[tokio::test(start_paused = true)]
    async fn owner_adapter_and_power_changes_bypass_backoff() {
        for change in ["owner", "adapter", "power", "coalesced power"] {
            let fixture = Arc::new(ScanFixture::default());
            fixture.fail_start.store(true, Ordering::Relaxed);
            let changes = Changes::default();
            let exercise = async {
                let mut attempts = fixture.attempts.subscribe();
                attempts.wait_for(|count| *count == 1).await.unwrap();
                let failed_at = Instant::now();
                tokio::time::sleep(Duration::from_secs(1)).await;
                fixture.fail_start.store(false, Ordering::Relaxed);
                match change {
                    "owner" => {
                        fixture.new_owner.store(true, Ordering::Relaxed);
                        changes.owner.send_replace(1);
                    }
                    "adapter" => {
                        fixture.other_adapter.store(true, Ordering::Relaxed);
                        changes.scan.send_modify(|_| {});
                    }
                    "power" => {
                        fixture.unpowered.store(true, Ordering::Relaxed);
                        changes.scan.send_modify(|_| {});
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        assert_eq!(*attempts.borrow(), 1);
                        fixture.unpowered.store(false, Ordering::Relaxed);
                        changes.scan.send_modify(|_| {});
                    }
                    _ => changes
                        .scan
                        .send_modify(|changes| changes.powered_off(PATH)),
                }
                attempts.wait_for(|count| *count == 2).await.unwrap();
                assert!(failed_at.elapsed() < Duration::from_secs(5), "{change}");
                if change == "coalesced power" {
                    let mut started = fixture.started.subscribe();
                    started.wait_for(|count| *count == 1).await.unwrap();
                    let powered_at = Instant::now();
                    changes
                        .scan
                        .send_modify(|changes| changes.powered_off(PATH));
                    started.wait_for(|count| *count == 2).await.unwrap();
                    assert!(powered_at.elapsed() < BURST_LENGTH);
                }
            };
            exercise_bursts(&fixture, &changes, exercise).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn backoff_repeats_the_last_delay_and_resets() {
        let mut backoff = ScanBackoff::default();
        for seconds in [5, 15, 60, 60] {
            backoff.failed();
            assert_eq!(
                backoff.until,
                Some(Instant::now() + Duration::from_secs(seconds))
            );
        }
        backoff.reset();
        assert_eq!(backoff.until, None);
        backoff.failed();
        assert_eq!(backoff.until, Some(Instant::now() + Duration::from_secs(5)));
    }

    #[tokio::test]
    async fn scan_warnings_deduplicate_by_operation_and_error_name_until_recovery() {
        let fixture = Arc::new(ScanFixture::default());
        let (client, _server) = scan_fixture(fixture.clone()).await;
        let adapter = proxy(&client, ":1.1", PATH, ADAPTER).await.unwrap();
        *fixture.in_progress.lock().unwrap() = 1;
        let call = || bounded(adapter.call::<_, _, ()>("StartDiscovery", &()));
        let in_progress = call().await.unwrap_err();
        assert_eq!(
            in_progress.to_string(),
            "org.bluez.Error.InProgress: Operation already in progress"
        );
        fixture.fail_start.store(true, Ordering::Relaxed);
        let failed = call().await.unwrap_err();
        let mut warnings = Warnings::default();
        warnings.once("receive", "start", in_progress.as_ref());
        warnings.once("receive", "start", in_progress.as_ref());
        warnings.once("receive", "stop", in_progress.as_ref());
        warnings.once("receive", "start", failed.as_ref());
        assert_eq!(warnings.seen.len(), 3);
        assert_eq!(warnings.failures, 4);
        warnings.recovered("receive");
        assert!(warnings.seen.is_empty());
        assert_eq!(warnings.failures, 0);
        warnings.once("receive", "start", in_progress.as_ref());
        assert_eq!(warnings.seen.len(), 1);
    }

    #[test]
    fn scan_resumes_in_the_last_fifteen_seconds_of_a_permanent_window() {
        let mut config: State = serde_json::from_value(serde_json::json!({
            "features": ["quick-share"], "deviceName": "Test", "quickShareVisibility": "everyone",
        }))
        .unwrap();
        assert_eq!(scan_resume_at(&config, 0, 100), None);
        assert_eq!(scan_resume_at(&config, 100, 204), Some(205));
        assert_eq!(scan_resume_at(&config, 100, 205), None);
        assert_eq!(scan_resume_at(&config, 205, 206), Some(310));
        config.quick_share_visibility = "everyone-temporary".into();
        config.quick_share_visible_until = 700;
        assert_eq!(scan_resume_at(&config, 0, 699), Some(700));
        assert_eq!(scan_resume_at(&config, 0, 700), None);
        config.quick_share_visibility = "hidden".into();
        assert_eq!(scan_resume_at(&config, 650, 700), None);
    }

    #[tokio::test(start_paused = true)]
    async fn hung_capability_snapshot_does_not_block_scan_lifecycle() {
        let fixture = Arc::new(ScanFixture::default());
        fixture.hang_snapshot.store(true, Ordering::Relaxed);
        let (bus, server) = scan_fixture(fixture.clone()).await;
        let config = serde_json::from_value(serde_json::json!({
            "features": ["quick-share"], "deviceName": "Test", "quickShareBluetoothScan": false,
        }))
        .unwrap();
        let (configuration, mut configured) = watch::channel(config);
        let (shutdown, mut stopped) = watch::channel(false);
        let (support, mut status) = watch::channel(Support::Unknown);
        let work = tokio::spawn(async move {
            connected(
                &bus,
                &mut configured,
                &mut stopped,
                &support,
                ScanInput {
                    sightings: &mpsc::channel(1).0,
                    warnings: &mut Warnings::default(),
                    limits: &mut RateLimits::default(),
                },
                None,
                || async { Ok(bus.clone()) },
            )
            .await
            .unwrap();
        });

        // These operations must finish before any of the hung calls can time out.
        tokio::time::timeout(CALL_TIMEOUT / 2, async {
            let mut hung = fixture.snapshot_hung.subscribe();
            hung.wait_for(|count| *count == 1).await.unwrap();
            configuration.send_modify(|state| state.quick_share_bluetooth_scan = true);
            status
                .wait_for(|support| *support == Support::NoLe)
                .await
                .unwrap();
            fixture
                .filter_received
                .subscribe()
                .wait_for(|received| *received)
                .await
                .unwrap();

            // An advertising-only invalidation leaves a new capability call
            // pending just as the scanner is about to send StartDiscovery.
            fixture.hang_snapshot.store(true, Ordering::Relaxed);
            invalidate(&server, ADVERTISING, "SupportedCapabilities").await;
            hung.wait_for(|count| *count == 2).await.unwrap();
            fixture.filter_ready.send_replace(true);
            let mut started = fixture.started.subscribe();
            started.wait_for(|count| *count == 1).await.unwrap();

            fixture.hang_powered.store(true, Ordering::Relaxed);
            invalidate(&server, ADAPTER, "Powered").await;
            let mut powered_hung = fixture.powered_hung.subscribe();
            powered_hung.wait_for(|count| *count == 1).await.unwrap();
            configuration.send_modify(|state| state.quick_share_bluetooth_scan = false);
            fixture
                .stopped
                .subscribe()
                .wait_for(|count| *count == 1)
                .await
                .unwrap();
            configuration.send_modify(|state| state.quick_share_bluetooth_scan = true);
            started.wait_for(|count| *count == 2).await.unwrap();

            fixture.hang_powered.store(true, Ordering::Relaxed);
            invalidate(&server, ADAPTER, "Powered").await;
            powered_hung.wait_for(|count| *count == 2).await.unwrap();
            shutdown.send_replace(true);
            work.await.unwrap();
            assert_eq!(*fixture.stopped.borrow(), 2);
        })
        .await
        .unwrap();
    }

    fn advertising(
        instances: u8,
        active_instances: Option<u8>,
        channels: Option<Vec<&str>>,
        len: Option<u8>,
    ) -> Advertising {
        let mut properties = Properties::from([("SupportedInstances".into(), instances.into())]);
        if let Some(active_instances) = active_instances {
            properties.insert("ActiveInstances".into(), active_instances.into());
        }
        if let Some(channels) = channels {
            properties.insert(
                "SupportedSecondaryChannels".into(),
                OwnedVariant::try_from(zbus::Variant::from(channels)).unwrap(),
            );
        }
        if let Some(len) = len {
            properties.insert(
                "SupportedCapabilities".into(),
                Properties::from([("MaxAdvLen".into(), len.into())]).into(),
            );
        }
        Advertising::from_properties(properties)
    }

    fn registration_error(code: &str) -> zbus::Error {
        zbus::Error::MethodError(
            format!("org.bluez.Error.{code}").try_into().unwrap(),
            None,
            zbus::Message::signal("/", ADVERTISING, "Unused")
                .build(&())
                .unwrap(),
        )
    }

    #[test]
    fn support_uses_only_powered_adapters_and_picks_first_eligible_path() {
        let mut caps = Capabilities::default();
        assert_eq!(caps.support.borrow().as_str(), "");
        assert_eq!(caps.evaluate().as_str(), "none");
        let path = "/org/bluez/hci0";
        caps.adapters.insert(
            path.into(),
            Adapter {
                address: None,
                has_connectable: false,
                powered: false,
                public_address: true,
                advertising: None,
            },
        );
        assert_eq!(caps.evaluate().as_str(), "off");
        caps.adapters.get_mut(path).unwrap().powered = true;
        assert_eq!(caps.evaluate().as_str(), "no-le");
        for (public_address, instances, channels, len) in [
            (false, 1, vec!["1M"], 96),
            (true, 0, vec!["1M"], 96),
            (true, 1, vec!["2M", "Coded"], 96),
            (true, 1, vec!["1M"], 95),
        ] {
            let adapter = caps.adapters.get_mut(path).unwrap();
            adapter.public_address = public_address;
            adapter.advertising = Some(advertising(instances, None, Some(channels), Some(len)));
            assert_eq!(caps.evaluate().as_str(), "no-extended");
        }

        let second = "/org/bluez/hci1";
        caps.adapters.insert(
            second.into(),
            Adapter {
                address: None,
                has_connectable: false,
                powered: true,
                public_address: true,
                advertising: Some(advertising(1, None, Some(vec!["1M"]), Some(251))),
            },
        );
        assert_eq!(caps.evaluate().as_str(), "ok");
        assert_eq!(caps.advertising_adapter().unwrap().0, second);
        caps.adapters.get_mut(path).unwrap().advertising =
            Some(advertising(1, None, Some(vec!["1M"]), Some(96)));
        assert_eq!(caps.advertising_adapter().unwrap().0, path);
        assert_eq!(caps.advertising_adapter().unwrap().1.max_adv_len, Some(96));
    }

    #[test]
    fn occupied_advertising_slot_still_counts_toward_capability() {
        let mut caps = Capabilities::default();
        let path = "/org/bluez/hci0";
        caps.adapters.insert(
            path.into(),
            Adapter {
                address: None,
                has_connectable: false,
                powered: true,
                public_address: true,
                advertising: Some(advertising(0, Some(1), Some(vec!["1M"]), Some(96))),
            },
        );
        assert_eq!(caps.evaluate().as_str(), "ok");
        assert_eq!(caps.advertising_adapter().unwrap().0, path);
    }

    #[test]
    fn missing_capabilities_are_optimistic_until_a_capability_registration_error() {
        let path = "/org/bluez/hci0";
        for (channels, len) in [(None, Some(96)), (Some(vec!["1M"]), None), (None, None)] {
            let mut caps = Capabilities::default();
            caps.adapters.insert(
                path.into(),
                Adapter {
                    address: None,
                    has_connectable: false,
                    powered: true,
                    public_address: true,
                    advertising: Some(advertising(1, None, channels, len)),
                },
            );
            caps.publish(caps.evaluate());
            assert_eq!(*caps.support.borrow(), Support::Available);
            caps.registration_failed(path, &registration_error("NotPermitted"));
            caps.registration_failed(path, &zbus::Error::Failure("timed out".into()));
            assert_eq!(*caps.support.borrow(), Support::Available);
            for error in ["InvalidArguments", "InvalidLength", "NotSupported"] {
                caps.registration_failed(path, &registration_error(error));
                assert_eq!(*caps.support.borrow(), Support::NoExtended);
                // The rejection survives powered/manager property refreshes.
                caps.adapters.get_mut(path).unwrap().powered = false;
                assert_eq!(caps.evaluate(), Support::Off);
                caps.adapters.get_mut(path).unwrap().powered = true;
                assert_eq!(caps.evaluate(), Support::NoExtended);
                caps.rejected.send_modify(HashSet::clear);
                caps.publish(caps.evaluate());
                assert_eq!(*caps.support.borrow(), Support::Available);
            }
        }
        assert!(!advertising(1, None, None, Some(95)).supported());
        assert!(!advertising(1, None, Some(vec!["2M"]), None).supported());
    }

    #[test]
    fn service_data_requires_full_uuid_case_insensitive_and_byte_array() {
        for (key, value, expected) in [
            (UUID, zbus::Variant::from(vec![1u8, 2]), Some(false)),
            (
                UUID,
                zbus::Variant::from(vec![0xfcu8, 0x12, 0x8e, 0]),
                Some(true),
            ),
            (UUID, zbus::Variant::from(vec![0xfcu8, 0x12]), Some(false)),
            (
                "0000FE2C-0000-1000-8000-00805F9B34FB",
                zbus::Variant::from(Vec::<u8>::new()),
                Some(false),
            ),
            ("fe2c", zbus::Variant::from(vec![1u8]), None),
            (
                "00001234-0000-1000-8000-00805f9b34fb",
                zbus::Variant::from(vec![1u8]),
                None,
            ),
            (UUID, zbus::Variant::from("wrong type"), None),
        ] {
            let data = HashMap::from([(key.to_string(), OwnedVariant::try_from(value).unwrap())]);
            assert_eq!(
                sharing(&mut HashMap::from([("ServiceData".into(), data.into())])),
                expected
            );
        }
        assert_eq!(sharing(&mut HashMap::new()), None);
        assert_eq!(
            sharing(&mut HashMap::from([("ServiceData".into(), true.into())])),
            None
        );
    }
    #[test]
    fn sightings_and_hidden_notifications_have_independent_last_fired_limits() {
        let mut limits = RateLimits::default();
        let start = Instant::now();
        assert!(matches!(
            limits.sighting(start, true),
            Some(Sighting::Nearby)
        ));
        assert!(limits
            .sighting(start + Duration::from_millis(9999), false)
            .is_none());
        assert!(matches!(
            limits.sighting(start + Duration::from_secs(10), false),
            Some(Sighting::Refresh)
        ));
        assert!(limits
            .sighting(start + Duration::from_secs(20), true)
            .is_none());
        assert!(limits
            .sighting(start + Duration::from_millis(29999), true)
            .is_none());
        assert!(matches!(
            limits.sighting(start + Duration::from_secs(30), true),
            Some(Sighting::Nearby)
        ));
        assert!(matches!(
            limits.sighting(start + Duration::from_secs(40), false),
            Some(Sighting::Refresh)
        ));
    }
}
