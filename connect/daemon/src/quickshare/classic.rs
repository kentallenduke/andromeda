//! The receive-side RFCOMM registration and recovery of 3A adapter records.
use super::{
    admission::{IncomingLimit, PendingOffer},
    bluetooth::{bounded, proxy},
    classic_profile::{Handle, Lease, Profile, Ready, PATH},
    rfcomm, Result, State,
};
use crate::state::{BluetoothRestore, Store};
use andromeda_connect_quickshare::bluetooth::RFCOMM_UUID;
use std::{
    collections::{BTreeMap, HashMap},
    future::{poll_fn, Future},
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch, OwnedSemaphorePermit},
    task::JoinSet,
};
use zbus::{
    export::futures_core::Stream, fdo, message::Type, AsyncDrop, Connection, MatchRule,
    MessageStream, OwnedObjectPath, OwnedVariant, Proxy,
};
const ADAPTER: &str = "org.bluez.Adapter1";
const MANAGER: &str = "org.bluez.ProfileManager1";
pub(super) const CLEANUP_TIMEOUT: Duration = Duration::from_millis(1500);
const RETRY_MIN: Duration = Duration::from_secs(2);
const RETRY_MAX: Duration = Duration::from_secs(60);
type Interfaces = HashMap<String, HashMap<String, OwnedVariant>>;
pub(super) struct Incoming {
    pub stream: rfcomm::Stream,
    pub permit: OwnedSemaphorePermit,
    pub pending: PendingOffer,
    pub stopped: watch::Receiver<bool>,
    pub lease: Arc<Lease>,
}
pub(super) fn wanted(config: &State) -> bool {
    config.features.iter().any(|f| f == "quick-share") && config.quick_share_visibility != "hidden"
}
pub(super) fn window(config: &State, sighting: u64, now: u64) -> Option<u64> {
    if !wanted(config) {
        return None;
    }
    let until = if config.quick_share_visibility == "everyone-temporary" {
        config.quick_share_visible_until
    } else {
        sighting.checked_add(120)?
    };
    (until > now && (config.quick_share_visibility == "everyone-temporary" || sighting != 0))
        .then_some(until)
}
fn key(config: &State) -> (bool, String, u64, String) {
    (
        wanted(config),
        config.quick_share_visibility.clone(),
        config.quick_share_visible_until,
        config.device_name.clone(),
    )
}
async fn finish(cleanup: impl Future<Output = ()>) {
    if tokio::time::timeout(CLEANUP_TIMEOUT, cleanup)
        .await
        .is_err()
    {
        tracing::warn!("Quick Share Bluetooth cleanup deferred");
    }
}
async fn set<T: Into<zbus::Variant<'static>>>(
    adapter: &Proxy<'_>,
    name: &str,
    value: T,
) -> Result<()> {
    bounded(adapter.set_property(name, value.into())).await
}
fn restore_alias(saved: &BluetoothRestore, alias: &str) -> bool {
    alias == saved.encoded_alias || (saved.alias_accepted && alias == saved.alias)
}
fn restore_discoverable(saved: &BluetoothRestore) -> bool {
    !saved.discoverable && saved.discoverable_set
}
async fn restore(
    bus: &Connection,
    owner: &str,
    store: &Store,
    saved: &BluetoothRestore,
) -> Result<()> {
    let adapter = proxy(bus, owner, &saved.adapter, ADAPTER).await?;
    let alias = bounded(adapter.get_property::<String>("Alias")).await?;
    let restoring_alias = restore_alias(saved, &alias);
    // BlueZ acknowledges Set before the controller updates Alias. If the
    // advertising write is still queued, the original value is not yet proof
    // that our subsequent restoring write has completed.
    let changes = if restoring_alias {
        let properties = proxy(
            bus,
            owner,
            &saved.adapter,
            "org.freedesktop.DBus.Properties",
        )
        .await?;
        Some(
            bounded(properties.receive_signal_with_args("PropertiesChanged", &[(0, ADAPTER)]))
                .await?,
        )
    } else {
        None
    };
    if restoring_alias {
        set(&adapter, "Alias", saved.alias.clone()).await?;
    }
    if restore_discoverable(saved) {
        set(&adapter, "Discoverable", false).await?;
    }
    if restore_discoverable(saved) || saved.timeout_set {
        set(&adapter, "DiscoverableTimeout", saved.discoverable_timeout).await?;
    }
    if let Some(mut changes) = changes {
        if alias != saved.alias {
            let current = bounded(adapter.get_property::<String>("Alias")).await?;
            if current == saved.alias || !restore_alias(saved, &current) {
                return store.save_bluetooth_restore(&saved.adapter, None);
            }
        }
        let confirmed = bounded(async {
            while let Some(message) =
                poll_fn(|cx| std::pin::Pin::new(&mut changes).poll_next(cx)).await
            {
                let (_, properties, _) =
                    message
                        .body()
                        .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()?;
                if properties
                    .get("Alias")
                    .and_then(|v| <&str>::try_from(v).ok())
                    == Some(saved.alias.as_str())
                {
                    return Result::<()>::Ok(());
                }
            }
            Err("Bluetooth alias watch ended".into())
        })
        .await;
        if confirmed.is_err() {
            // Some no-op writes emit no signal. Check once after the bounded
            // wait. An unconfirmed recovery keeps its record for a later run.
            let alias = bounded(adapter.get_property::<String>("Alias")).await?;
            if alias != saved.alias && restore_alias(saved, &alias) {
                return confirmed;
            }
        }
    }
    store.save_bluetooth_restore(&saved.adapter, None)
}
fn options() -> HashMap<&'static str, zbus::Variant<'static>> {
    HashMap::from([
        ("Name", zbus::Variant::from("Quick Share")),
        // Zero requests BTD_PROFILE_CHAN_AUTO and an SDP channel. Omitting
        // Channel leaves an unknown UUID without a listener.
        ("Channel", zbus::Variant::from(0u16)),
        ("RequireAuthentication", zbus::Variant::from(false)),
        ("RequireAuthorization", zbus::Variant::from(false)),
        ("AutoConnect", zbus::Variant::from(false)),
    ])
}
struct Registration {
    owner: String,
    proxy: Proxy<'static>,
}
async fn unregister(registration: &mut Option<Registration>) -> Result<()> {
    if let Some(r) = registration.take() {
        bounded(
            r.proxy
                .call::<_, _, ()>("UnregisterProfile", &(zbus::ObjectPath::try_from(PATH)?,)),
        )
        .await?;
    }
    Ok(())
}
struct Receiver<'a> {
    bus: &'a Connection,
    store: &'a Store,
    configuration: watch::Receiver<State>,
    profile: Handle,
    registration: Option<Registration>,
    adapter: Option<String>,
}
impl Receiver<'_> {
    async fn registration(&mut self, owner: &str, receiving: bool) -> Result<()> {
        let needed = receiving || self.profile.busy();
        if let Some(old) = &self.registration {
            if old.owner != owner {
                self.profile.invalidate();
                self.registration = None;
            } else if needed || !self.profile.retire_if_idle() {
                return Ok(());
            } else {
                unregister(&mut self.registration).await?;
            }
        }
        if !needed {
            return Ok(());
        }
        let manager = proxy(self.bus, owner, "/org/bluez", MANAGER).await?;
        // Retain an unregister attempt even if the registration reply is lost.
        self.registration = Some(Registration {
            owner: owner.into(),
            proxy: manager.clone(),
        });
        let result = bounded(manager.call::<_, _, ()>(
            "RegisterProfile",
            &(zbus::ObjectPath::try_from(PATH)?, RFCOMM_UUID, options()),
        ))
        .await;
        if let Err(error) = result {
            self.profile.invalidate();
            let _ = unregister(&mut self.registration).await;
            return Err(error);
        }
        self.profile.ready(Ready {
            bus: self.bus.clone(),
            owner: owner.into(),
        });
        Ok(())
    }
    async fn restore_present(
        &self,
        owner: &str,
        objects: &BTreeMap<String, Interfaces>,
    ) -> Result<()> {
        // Missing and failing adapters keep their own records without blocking
        // a different powered adapter from receiving.
        let mut tasks = JoinSet::new();
        for (path, saved) in self.store.bluetooth_restore()? {
            if saved.is_legacy() && objects.get(&path).is_some_and(|i| i.contains_key(ADAPTER)) {
                let bus = self.bus.clone();
                let owner = owner.to_string();
                let store = self.store.clone();
                tasks.spawn(async move {
                    if restore(&bus, &owner, &store, &saved).await.is_err() {
                        tracing::warn!("Quick Share Bluetooth adapter restore deferred");
                    }
                });
            }
        }
        while tasks.join_next().await.is_some() {}
        Ok(())
    }
    async fn reconcile(&mut self, try_register: bool) -> Result<()> {
        let config = self.configuration.borrow().clone();
        let dbus = bounded(fdo::DBusProxy::new(self.bus)).await?;
        let owner = match bounded(dbus.get_name_owner("org.bluez".try_into()?)).await {
            Ok(owner) => owner.to_string(),
            Err(_) => {
                self.profile.invalidate();
                self.profile.adapter(None);
                self.registration = None;
                self.adapter = None;
                return Ok(());
            }
        };
        let manager = proxy(self.bus, &owner, "/", "org.freedesktop.DBus.ObjectManager").await?;
        let objects: HashMap<OwnedObjectPath, Interfaces> =
            bounded(manager.call("GetManagedObjects", &())).await?;
        let objects: BTreeMap<_, _> = objects
            .into_iter()
            .map(|(p, i)| (p.to_string(), i))
            .collect();
        let powered = |path: &String| {
            objects
                .get(path)
                .and_then(|i| i.get(ADAPTER))
                .and_then(|props| props.get("Powered"))
                .and_then(|v| bool::try_from(v).ok())
                == Some(true)
        };
        let next = if wanted(&config) {
            self.adapter
                .as_ref()
                .filter(|p| powered(p))
                .cloned()
                .or_else(|| objects.keys().find(|p| powered(p)).cloned())
        } else {
            None
        };
        self.adapter = next.clone();
        if try_register || self.registration.is_some() {
            self.registration(&owner, next.is_some()).await?;
        } else {
            self.profile.invalidate();
        }
        let listening = self.registration.is_some();
        self.profile
            .adapter(if listening { next.clone() } else { None });
        self.restore_present(&owner, &objects).await
    }
    async fn restore_all(&mut self) {
        if let Ok(dbus) = bounded(fdo::DBusProxy::new(self.bus)).await {
            if let Ok(name) = "org.bluez".try_into() {
                if let Ok(owner) = bounded(dbus.get_name_owner(name)).await {
                    if let Ok(saved) = self.store.bluetooth_restore() {
                        let mut tasks = JoinSet::new();
                        for saved in saved.into_values().filter(BluetoothRestore::is_legacy) {
                            let bus = self.bus.clone();
                            let owner = owner.to_string();
                            let store = self.store.clone();
                            tasks.spawn(async move {
                                let _ = restore(&bus, &owner, &store, &saved).await;
                            });
                        }
                        while tasks.join_next().await.is_some() {}
                    }
                }
            }
        }
    }
    async fn cleanup(&mut self) {
        self.profile.adapter(None);
        let mut registration = self.registration.take();
        tokio::join!(self.restore_all(), async {
            let _ = unregister(&mut registration).await;
        });
    }
}
// Drain narrow matches independently of all calls, coalescing adapter lifecycle.
async fn subscribe(
    bus: &Connection,
    tasks: &mut JoinSet<()>,
    refresh: &watch::Sender<u64>,
    stopped: watch::Receiver<bool>,
) -> Result<()> {
    for (sender, interface, member, arg) in [
        (
            "org.bluez",
            "org.freedesktop.DBus.ObjectManager",
            "InterfacesAdded",
            None,
        ),
        (
            "org.bluez",
            "org.freedesktop.DBus.ObjectManager",
            "InterfacesRemoved",
            None,
        ),
        (
            "org.bluez",
            "org.freedesktop.DBus.Properties",
            "PropertiesChanged",
            Some(ADAPTER),
        ),
        (
            "org.freedesktop.DBus",
            "org.freedesktop.DBus",
            "NameOwnerChanged",
            Some("org.bluez"),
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
        let mut stream = bounded(MessageStream::for_match_rule(
            rule.build()?,
            bus,
            std::num::NonZeroUsize::new(16),
        ))
        .await?;
        let refresh = refresh.clone();
        let mut stopped = stopped.clone();
        tasks.spawn(async move {
            while let Some(Ok(message)) = tokio::select! {
                biased;
                _ = stopped.changed() => None,
                message = poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)) => message,
            } {
                let relevant = match member {
                    "InterfacesAdded" => message
                        .body()
                        .deserialize::<(OwnedObjectPath, Interfaces)>()
                        .is_ok_and(|(_, i)| i.contains_key(ADAPTER)),
                    "InterfacesRemoved" => message
                        .body()
                        .deserialize::<(OwnedObjectPath, Vec<String>)>()
                        .is_ok_and(|(_, i)| i.iter().any(|i| i == ADAPTER)),
                    "PropertiesChanged" => message
                        .body()
                        .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()
                        .is_ok_and(|(_, p, i)| {
                            ["Powered", "Discoverable", "DiscoverableTimeout"]
                                .iter()
                                .any(|key| p.contains_key(*key) || i.iter().any(|i| i == key))
                        }),
                    _ => true,
                };
                let lifecycle = member != "PropertiesChanged"
                    || message
                        .body()
                        .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()
                        .is_ok_and(|(_, p, i)| {
                            p.contains_key("Powered") || i.iter().any(|p| p == "Powered")
                        });
                if relevant {
                    refresh.send_modify(|generation| {
                        if lifecycle {
                            *generation = generation.wrapping_add(1);
                        }
                    });
                }
            }
            stream.async_drop().await;
        });
    }
    Ok(())
}

pub(super) struct Input {
    pub store: Store,
    pub configuration: watch::Receiver<State>,
    pub incoming: mpsc::Sender<Incoming>,
    pub limit: IncomingLimit,
    pub shutdown: watch::Receiver<bool>,
    pub profile: Handle,
}
fn has_legacy_records(store: &Store) -> bool {
    store
        .bluetooth_restore()
        .is_ok_and(|records| records.values().any(BluetoothRestore::is_legacy))
}

pub(super) async fn run(input: Input) {
    run_with_bus(input, || {
        bounded(
            zbus::connection::Builder::system()
                .method_timeout(Duration::from_secs(3))
                .build(),
        )
    })
    .await;
}
async fn run_with_bus<F, B>(mut input: Input, connect: F)
where
    F: Fn() -> B,
    B: Future<Output = Result<Connection>>,
{
    let mut retry_delay = RETRY_MIN;
    loop {
        if *input.shutdown.borrow() {
            input.profile.invalidate();
            return;
        }
        let config = input.configuration.borrow_and_update().clone();
        let mut retry = false;
        if wanted(&config) || has_legacy_records(&input.store) {
            let bus = tokio::select! {
                biased;
                _ = input.shutdown.changed() => { input.profile.invalidate(); return; },
                result = input.configuration.changed() => { if result.is_err() { return; } continue; },
                result = connect() => result,
            };
            if let Ok(bus) = bus {
                retry = connected(&bus, &mut input, &mut retry_delay).await.is_err();
                if retry {
                    tracing::warn!("Quick Share Bluetooth profile unavailable");
                }
                if *input.shutdown.borrow() || input.configuration.has_changed().is_err() {
                    return;
                }
                if !retry && has_legacy_records(&input.store) {
                    // Keep watching for adapters with absent crash records.
                    continue;
                }
            } else {
                input.profile.invalidate();
                retry = true;
            }
        }
        let delay = retry_delay;
        if retry {
            retry_delay = retry_delay.saturating_mul(2).min(RETRY_MAX);
        }
        tokio::select! {
            _ = input.shutdown.changed() => { input.profile.invalidate(); return; },
            result = input.configuration.changed() => { if result.is_err() { return; } },
            _ = tokio::time::sleep(delay), if retry => {},
        }
    }
}
async fn connected(bus: &Connection, input: &mut Input, retry_delay: &mut Duration) -> Result<()> {
    let (released, mut releases) = watch::channel(());
    let gate = input.configuration.clone();
    let mut receiver = Receiver {
        bus,
        store: &input.store,
        configuration: input.configuration.clone(),
        profile: input.profile.clone(),
        registration: None,
        adapter: None,
    };
    let (refresh, mut refreshes) = watch::channel(0u64);
    let mut connections = input.profile.connections.subscribe();
    let mut tasks = JoinSet::new();
    let (stop_watches, watches_stopped) = watch::channel(false);
    let mut configuration = input.configuration.clone();
    let (reconciled, mut reconciliations) = watch::channel(());
    let work = async {
        bus.object_server()
            .at(
                PATH,
                Profile::new(
                    input.profile.clone(),
                    move || wanted(&gate.borrow()),
                    input.incoming.clone(),
                    input.limit.clone(),
                    released,
                ),
            )
            .await?;
        subscribe(bus, &mut tasks, &refresh, watches_stopped).await?;
        let mut previous = key(&input.configuration.borrow());
        let mut failed = false;
        let mut refresh_generation = *refreshes.borrow_and_update();
        loop {
            connections.borrow_and_update();
            if receiver.reconcile(!failed).await.is_err() {
                tracing::warn!("Quick Share Bluetooth operation unavailable");
                // Recovery must not tear down active sessions.
                finish(receiver.restore_all()).await;
                failed = true;
            } else {
                *retry_delay = RETRY_MIN;
            }
            reconciled.send_replace(());
            loop {
                tokio::select! {
                    biased;
                    result = input.configuration.changed() => {
                        result?; let next = key(&input.configuration.borrow_and_update());
                        if previous != next { previous = next; failed = false; break; }
                    },
                    result = refreshes.changed() => {
                        result?;
                        let next = *refreshes.borrow_and_update();
                        // A legacy restore may emit a discoverability signal.
                        // Retry a failed profile only on an adapter lifecycle change.
                        if next != refresh_generation { failed = false; refresh_generation = next; }
                        break;
                    },
                    result = connections.changed() => { result?; break; },
                    result = releases.changed() => { result?; receiver.registration = None; break; },
                    _ = tasks.join_next() => return Err("Bluetooth watch ended".into()),
                }
            }
        }
    };
    // Active receives keep their registration. Otherwise cancellation
    // interrupts even a hung adapter call so cleanup has one bounded deadline.
    let canceled = async {
        let mut connections = input.profile.connections.subscribe();
        let mut armed = wanted(&configuration.borrow()) || input.profile.busy();
        loop {
            connections.borrow_and_update();
            let needed = wanted(&configuration.borrow_and_update()) || input.profile.busy();
            armed |= needed;
            // Recovery can be the only reason this connection was opened. A
            // completed restore must wake this check; absent records keep the
            // lifecycle watches without polling or reopening the connection.
            let recovered = !has_legacy_records(&input.store);
            if (armed || recovered)
                && !wanted(&configuration.borrow())
                && input.profile.retire_if_idle()
            {
                return;
            }
            tokio::select! {
                _ = connections.changed() => {},
                _ = reconciliations.changed() => {},
                result = configuration.changed() => { if result.is_err() { return; } },
            }
        }
    };
    let result = tokio::select! {
        biased;
        _ = async { if !*input.shutdown.borrow() { let _ = input.shutdown.changed().await; } } => Ok(()),
        _ = canceled => Ok(()),
        result = work => result,
    };
    input.profile.invalidate();
    finish(async {
        receiver.cleanup().await;
        stop_watches.send_replace(true);
        while tasks.join_next().await.is_some() {}
        let _ = bus.object_server().remove::<Profile, _>(PATH).await;
        let _ = bus.clone().close().await;
    })
    .await;
    tasks.abort_all();
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    use andromeda_connect_quickshare::{bluetooth::BluetoothDeviceName, endpoint::Endpoint};
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Mutex,
    };
    use zbus::interface;

    struct Fixture {
        store: Store,
        alias: Mutex<String>,
        defer_alias: AtomicBool,
        pending_aliases: Mutex<Vec<String>>,
        alias_sets: watch::Sender<usize>,
        suppress_alias_signal: AtomicBool,
        discoverable: watch::Sender<bool>,
        timeout: Mutex<u32>,
        other_discoverable: Mutex<bool>,
        other_timeout: Mutex<u32>,
        discoverability_writes: AtomicUsize,
        hang: AtomicBool,
        registered: AtomicBool,
        registering: watch::Sender<bool>,
        hang_register: AtomicBool,
        hang_unregister: AtomicBool,
        unregistering: watch::Sender<bool>,
        unregister_gate: watch::Sender<bool>,
        registrations: AtomicUsize,
        unregisters: AtomicUsize,
        present: Mutex<Vec<&'static str>>,
        other_alias: Mutex<String>,
        subscriptions: watch::Sender<usize>,
        accept_matches: AtomicBool,
        matches: Mutex<Vec<String>>,
    }
    impl Fixture {
        fn new() -> Arc<Self> {
            let root = std::env::temp_dir().join(format!(
                "andromeda-classic-test-{}",
                crate::state::random_id().unwrap()
            ));
            crate::state::private_dir(&root).unwrap();
            let store = Store::new(root);
            let mut state = store.load("Test".into()).unwrap();
            state.features = vec!["quick-share".into()];
            state.quick_share_visibility = "everyone-temporary".into();
            state.quick_share_visible_until = super::super::now() + 600;
            store.save(&state).unwrap();
            Arc::new(Self {
                store,
                alias: Mutex::new("Original".into()),
                defer_alias: AtomicBool::new(false),
                pending_aliases: Mutex::new(Vec::new()),
                alias_sets: watch::channel(0).0,
                suppress_alias_signal: AtomicBool::new(false),
                discoverable: watch::channel(false).0,
                timeout: Mutex::new(180),
                other_discoverable: Mutex::new(false),
                other_timeout: Mutex::new(180),
                discoverability_writes: AtomicUsize::new(0),
                hang: AtomicBool::new(false),
                registered: AtomicBool::new(false),
                registering: watch::channel(false).0,
                hang_register: AtomicBool::new(false),
                hang_unregister: AtomicBool::new(false),
                unregistering: watch::channel(false).0,
                unregister_gate: watch::channel(true).0,
                registrations: AtomicUsize::new(0),
                unregisters: AtomicUsize::new(0),
                present: Mutex::new(vec!["/org/bluez/hci0"]),
                other_alias: Mutex::new("Other original".into()),
                subscriptions: watch::channel(0).0,
                accept_matches: AtomicBool::new(false),
                matches: Mutex::new(Vec::new()),
            })
        }
        fn seed_legacy(&self, path: &str, discoverable: bool, timeout: u32) -> BluetoothRestore {
            let saved = BluetoothRestore {
                adapter: path.into(),
                alias: if path.ends_with("hci0") {
                    "Original"
                } else {
                    "Other original"
                }
                .into(),
                discoverable,
                discoverable_timeout: timeout,
                encoded_alias: BluetoothDeviceName::for_endpoint(
                    *b"Test",
                    &Endpoint {
                        name: "Test".into(),
                        kind: 3,
                    },
                )
                .unwrap()
                .encode()
                .unwrap(),
                alias_accepted: true,
                discoverable_set: !discoverable,
                timeout_set: timeout != 0,
                connectable_set: false,
            };
            self.store
                .save_bluetooth_restore(path, Some(saved.clone()))
                .unwrap();
            saved
        }

        async fn apply_alias(&self, bus: &Connection, path: &str, alias: String) {
            if path == "/org/bluez/hci0" {
                *self.alias.lock().unwrap() = alias.clone();
            } else {
                *self.other_alias.lock().unwrap() = alias.clone();
            }
            if !self.suppress_alias_signal.load(Ordering::Relaxed) {
                bus.emit_signal(
                    None::<&str>,
                    path,
                    "org.freedesktop.DBus.Properties",
                    "PropertiesChanged",
                    &(
                        ADAPTER,
                        HashMap::from([("Alias", zbus::Variant::from(alias))]),
                        Vec::<String>::new(),
                    ),
                )
                .await
                .unwrap();
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.store.root).unwrap();
        }
    }
    struct Bus(Arc<Fixture>);
    #[interface(name = "org.freedesktop.DBus")]
    impl Bus {
        fn get_name_owner(&self, name: &str) -> fdo::Result<&str> {
            if name == "org.gnome.Shell" {
                Err(fdo::Error::NameHasNoOwner("Shell absent".into()))
            } else {
                Ok(":1.1")
            }
        }
        fn add_match(&self, rule: &str) -> fdo::Result<()> {
            self.0.subscriptions.send_modify(|n| *n += 1);
            if self.0.accept_matches.load(Ordering::Relaxed) {
                self.0.matches.lock().unwrap().push(rule.into());
                Ok(())
            } else {
                Err(fdo::Error::AccessDenied("AddMatch refused".into()))
            }
        }
        fn remove_match(&self, rule: &str) {
            self.0.matches.lock().unwrap().retain(|r| r != rule);
        }
    }
    struct Objects(Arc<Fixture>);
    #[interface(name = "org.freedesktop.DBus.ObjectManager")]
    impl Objects {
        fn get_managed_objects(&self) -> HashMap<OwnedObjectPath, Interfaces> {
            self.0
                .present
                .lock()
                .unwrap()
                .iter()
                .map(|p| {
                    (
                        (*p).try_into().unwrap(),
                        HashMap::from([(
                            ADAPTER.into(),
                            HashMap::from([("Powered".into(), true.into())]),
                        )]),
                    )
                })
                .collect()
        }
    }
    struct Manager(Arc<Fixture>);
    #[interface(name = "org.bluez.ProfileManager1")]
    impl Manager {
        async fn register_profile(
            &self,
            path: OwnedObjectPath,
            uuid: &str,
            options: HashMap<String, OwnedVariant>,
        ) {
            assert_eq!(path.as_str(), PATH);
            assert_eq!(uuid, RFCOMM_UUID);
            assert!(
                !self.0.registered.swap(true, Ordering::Relaxed),
                "duplicate UUID"
            );
            assert!(!options.contains_key("Role"));
            assert_eq!(u16::try_from(&options["Channel"]).unwrap(), 0);
            self.0.registrations.fetch_add(1, Ordering::Relaxed);
            self.0.registering.send_replace(true);
            if self.0.hang_register.load(Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
        }
        async fn unregister_profile(&self, path: OwnedObjectPath) {
            assert_eq!(path.as_str(), PATH);
            self.0.registered.store(false, Ordering::Relaxed);
            self.0.unregisters.fetch_add(1, Ordering::Relaxed);
            self.0.unregistering.send_replace(true);
            let _ = self.0.unregister_gate.subscribe().wait_for(|v| *v).await;
            if self.0.hang_unregister.load(Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
        }
    }
    struct Adapter(Arc<Fixture>, &'static str);
    #[interface(name = "org.bluez.Adapter1")]
    impl Adapter {
        #[zbus(property)]
        fn powered(&self) -> bool {
            true
        }
        #[zbus(property(emits_changed_signal = "false"))]
        async fn alias(&self) -> String {
            if self.0.hang.load(Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
            if self.1 == "/org/bluez/hci0" {
                self.0.alias.lock().unwrap().clone()
            } else {
                self.0.other_alias.lock().unwrap().clone()
            }
        }
        #[zbus(property)]
        async fn set_alias(&self, alias: String, #[zbus(connection)] bus: &Connection) {
            // Check disk, not the store cache: ownership must be durable before
            // a restoring Set reaches BlueZ.
            assert!(Store::new(self.0.store.root.clone())
                .load("ignored".into())
                .unwrap()
                .quick_share_bluetooth_restore
                .get(self.1)
                .is_some_and(|saved| saved.alias_accepted));
            if self.0.defer_alias.load(Ordering::Relaxed) {
                assert_eq!(self.1, "/org/bluez/hci0");
                self.0.pending_aliases.lock().unwrap().push(alias);
            } else {
                self.0.apply_alias(bus, self.1, alias).await;
            }
            self.0.alias_sets.send_modify(|n| *n += 1);
        }
        #[zbus(property)]
        fn discoverable(&self) -> bool {
            if self.1 == "/org/bluez/hci0" {
                *self.0.discoverable.borrow()
            } else {
                *self.0.other_discoverable.lock().unwrap()
            }
        }
        #[zbus(property)]
        fn set_discoverable(&self, value: bool) {
            self.0
                .discoverability_writes
                .fetch_add(1, Ordering::Relaxed);
            if self.1 == "/org/bluez/hci0" {
                self.0.discoverable.send_replace(value);
            } else {
                *self.0.other_discoverable.lock().unwrap() = value;
            }
        }
        #[zbus(property)]
        fn discoverable_timeout(&self) -> u32 {
            if self.1 == "/org/bluez/hci0" {
                *self.0.timeout.lock().unwrap()
            } else {
                *self.0.other_timeout.lock().unwrap()
            }
        }
        #[zbus(property)]
        fn set_discoverable_timeout(&self, value: u32) {
            self.0
                .discoverability_writes
                .fetch_add(1, Ordering::Relaxed);
            if self.1 == "/org/bluez/hci0" {
                *self.0.timeout.lock().unwrap() = value;
            } else {
                *self.0.other_timeout.lock().unwrap() = value;
            }
        }
    }
    async fn bus(fixture: &Arc<Fixture>) -> (Connection, Connection) {
        test_bus(fixture, true).await
    }
    async fn test_bus(fixture: &Arc<Fixture>, p2p: bool) -> (Connection, Connection) {
        // In-process channels need neither a bus daemon nor sandbox sockets.
        let (client, server) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at("/org/freedesktop/DBus", Bus(fixture.clone()))
            .serve_at("/", Objects(fixture.clone()))
            .serve_at("/org/bluez", Manager(fixture.clone()))
            .serve_at(
                "/org/bluez/hci0",
                Adapter(fixture.clone(), "/org/bluez/hci0"),
            )
            .serve_at(
                "/org/bluez/hci1",
                Adapter(fixture.clone(), "/org/bluez/hci1"),
            )
            .build()
            .await
            .unwrap();
        let client = zbus::connection::Builder::authenticated_socket(client, guid);
        let client = if p2p { client.p2p() } else { client };
        let client = client.build().await.unwrap();
        (client, server)
    }
    fn input(fixture: &Fixture) -> (Input, watch::Sender<State>, watch::Sender<bool>) {
        let config = fixture.store.load("ignored".into()).unwrap();
        let (configuration, configured) = watch::channel(config);
        let (shutdown, stopped) = watch::channel(false);
        let input = Input {
            store: fixture.store.clone(),
            configuration: configured,
            incoming: mpsc::channel(4).0,
            limit: IncomingLimit::new(4),
            shutdown: stopped,
            profile: Handle::default(),
        };
        (input, configuration, shutdown)
    }

    #[tokio::test]
    async fn session_bus_loss_waits_for_quick_share_cleanup() {
        tokio::time::timeout(Duration::from_secs(2), async {
            let fixture = Fixture::new();
            let (system, _bluez) = bus(&fixture).await;
            let (session, peer) = zbus::connection::socket::Channel::pair();
            let guid = zbus::Guid::generate();
            let session = zbus::connection::Builder::authenticated_socket(session, guid.clone())
                .p2p()
                .build()
                .await
                .unwrap();
            let peer = zbus::connection::Builder::authenticated_socket(peer, guid)
                .p2p()
                .serve_at("/org/freedesktop/DBus", Bus(fixture.clone()))
                .build()
                .await
                .unwrap();
            let caller_watch = crate::callers::Callers::default().watch(&session).await.unwrap();
            let terminate =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            let (_enabled, enabled_rx) = watch::channel(true);
            let (input, _configuration, shutdown) = input(&fixture);
            let mut phone_stop = shutdown.subscribe();
            let phone = tokio::spawn(async move {
                phone_stop.wait_for(|stop| *stop).await?;
                Ok(())
            });
            let quickshare = tokio::spawn(async move {
                run_with_bus(input, || async { Ok(system.clone()) }).await;
                Ok(())
            });
            tokio::time::timeout(
                Duration::from_secs(1),
                fixture.registering.subscribe().wait_for(|set| *set),
            )
            .await
            .expect("the profile must be registered")
            .unwrap();
            assert_eq!(*fixture.alias.lock().unwrap(), "Original");
            fixture.unregister_gate.send_replace(false);
            let daemon = crate::serve(
                session,
                terminate,
                enabled_rx,
                shutdown,
                caller_watch,
                phone,
                (quickshare, tokio::spawn(async {})),
            );
            tokio::pin!(daemon);
            tokio::select! {
                biased;
                result = &mut daemon => panic!("daemon exited with a live bus: {result:?}"),
                _ = std::future::ready(()) => {}
            }
            peer.close().await.unwrap();
            let mut unregistering = fixture.unregistering.subscribe();
            tokio::select! {
                biased;
                result = &mut daemon => panic!("daemon returned before Quick Share cleanup: {result:?}"),
                result = unregistering.wait_for(|v| *v) => { result.unwrap(); }
            }
            tokio::select! {
                biased;
                result = &mut daemon => panic!("daemon returned before BlueZ replied: {result:?}"),
                _ = std::future::ready(()) => {}
            }
            fixture.unregister_gate.send_replace(true);
            assert!(matches!(
                daemon.await.unwrap_err().to_string().as_str(),
                "caller credential watch stopped" | "session bus disconnected"
            ));
            assert_eq!(*fixture.alias.lock().unwrap(), "Original");
            assert!(!*fixture.discoverable.borrow());
            assert_eq!(*fixture.timeout.lock().unwrap(), 180);
            assert!(fixture.store.bluetooth_restore().unwrap().is_empty());
        })
        .await
        .unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn startup_restore_without_quick_share_retires_bus_only_after_records_resolve() {
        for absent in [false, true] {
            let fixture = Fixture::new();
            fixture.accept_matches.store(true, Ordering::Relaxed);
            let encoded_alias = BluetoothDeviceName::for_endpoint(
                *b"Test",
                &Endpoint {
                    name: "Test".into(),
                    kind: 3,
                },
            )
            .unwrap()
            .encode()
            .unwrap();
            fixture
                .store
                .save_bluetooth_restore(
                    "/org/bluez/hci0",
                    Some(BluetoothRestore {
                        adapter: "/org/bluez/hci0".into(),
                        alias: "Original".into(),
                        discoverable: false,
                        discoverable_timeout: 180,
                        encoded_alias: encoded_alias.clone(),
                        alias_accepted: true,
                        discoverable_set: true,
                        timeout_set: true,
                        connectable_set: false,
                    }),
                )
                .unwrap();
            *fixture.alias.lock().unwrap() = encoded_alias;
            fixture.discoverable.send_replace(true);
            *fixture.timeout.lock().unwrap() = 600;
            if absent {
                fixture.present.lock().unwrap().clear();
            }
            let (mut input, configuration, shutdown) = input(&fixture);
            configuration.send_modify(|s| s.features = vec!["phone-link".into()]);
            let (bus, server) = test_bus(&fixture, false).await;
            let worker_bus = bus.clone();
            let worker = tokio::spawn(async move {
                let mut retry_delay = RETRY_MIN;
                connected(&worker_bus, &mut input, &mut retry_delay).await
            });
            if absent {
                tokio::time::sleep(Duration::from_secs(120)).await;
                assert!(!worker.is_finished());
                assert!(!bus.is_closed());
                assert!(!fixture.store.bluetooth_restore().unwrap().is_empty());
                assert_eq!(*fixture.subscriptions.borrow(), 4);
                assert_eq!(fixture.matches.lock().unwrap().len(), 4);
                assert!(bus
                    .object_server()
                    .interface::<_, Profile>(PATH)
                    .await
                    .is_ok());
                fixture.present.lock().unwrap().push("/org/bluez/hci0");
                server
                    .emit_signal(
                        None::<&str>,
                        "/",
                        "org.freedesktop.DBus.ObjectManager",
                        "InterfacesAdded",
                        &(
                            OwnedObjectPath::try_from("/org/bluez/hci0").unwrap(),
                            Interfaces::from([(ADAPTER.into(), HashMap::new())]),
                        ),
                    )
                    .await
                    .unwrap();
            }
            tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .expect("recovered idle profile must retire without another event")
                .unwrap()
                .unwrap();
            assert!(fixture.store.bluetooth_restore().unwrap().is_empty());
            assert_eq!(*fixture.alias.lock().unwrap(), "Original");
            assert!(!*fixture.discoverable.borrow());
            assert_eq!(*fixture.timeout.lock().unwrap(), 180);
            assert!(bus
                .object_server()
                .interface::<_, Profile>(PATH)
                .await
                .is_err());
            assert!(bus.is_closed());
            assert!(fixture.matches.lock().unwrap().is_empty());
            // Four lifecycle matches plus the temporary Alias confirmation.
            assert_eq!(*fixture.subscriptions.borrow(), 5);
            assert_eq!(fixture.registrations.load(Ordering::Relaxed), 0);
            drop(shutdown);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn refused_subscriptions_back_off_and_configuration_wakes_retry() {
        for restore_pending in [false, true] {
            let fixture = Fixture::new();
            let (input, configuration, shutdown) = input(&fixture);
            if restore_pending {
                fixture
                    .store
                    .save_bluetooth_restore(
                        "/org/bluez/hci9",
                        Some(BluetoothRestore {
                            adapter: "/org/bluez/hci9".into(),
                            alias: "Original".into(),
                            discoverable: false,
                            discoverable_timeout: 180,
                            encoded_alias: "encoded".into(),
                            alias_accepted: false,
                            discoverable_set: false,
                            timeout_set: false,
                            connectable_set: false,
                        }),
                    )
                    .unwrap();
            }
            let attempts = Arc::new(Mutex::new(Vec::new()));
            let connections = attempts.clone();
            let servers = Arc::new(Mutex::new(Vec::new()));
            let keep_servers = servers.clone();
            let service = fixture.clone();
            let start = tokio::time::Instant::now();
            let worker = tokio::spawn(run_with_bus(input, move || {
                let service = service.clone();
                let connections = connections.clone();
                let keep_servers = keep_servers.clone();
                async move {
                    {
                        let mut connections = connections.lock().unwrap();
                        connections.push(start.elapsed().as_secs());
                        assert!(connections.len() <= 8, "retry loop must be bounded");
                    }
                    // Exercise subscribe()'s real AddMatch error, without a bus daemon.
                    let (bus, server) = test_bus(&service, false).await;
                    keep_servers.lock().unwrap().push(server);
                    Ok(bus)
                }
            }));
            tokio::time::sleep(Duration::from_secs(60)).await;
            assert_eq!(*attempts.lock().unwrap(), [0, 2, 6, 14, 30]);
            assert_eq!(*fixture.subscriptions.borrow(), 5);
            tokio::time::sleep(Duration::from_secs(90)).await;
            assert_eq!(*attempts.lock().unwrap(), [0, 2, 6, 14, 30, 62, 122]);

            configuration.send_modify(|s| s.device_name = "Renamed".into());
            tokio::time::timeout(
                Duration::from_millis(1),
                fixture.subscriptions.subscribe().wait_for(|n| *n == 8),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(attempts.lock().unwrap().last(), Some(&150));
            shutdown.send_replace(true);
            tokio::time::timeout(CLEANUP_TIMEOUT, worker)
                .await
                .unwrap()
                .unwrap();
        }
    }

    #[tokio::test(start_paused = true)]
    async fn shutdown_restores_while_connect_write_locked_and_exits_after_one_notification() {
        let fixture = Fixture::new();
        let (bus, _server) = bus(&fixture).await;
        let (input, configuration, shutdown) = input(&fixture);
        // everyone needs a recent sighting; this also covers the manager's
        // daemon-expired -> hidden -> everyone shutdown case.
        configuration.send_modify(|s| {
            s.quick_share_visibility = "everyone".into();
            s.quick_share_visible_until = 0;
        });
        let (enabled, _) = watch::channel(true);
        let (commands, _) = mpsc::channel(1);
        let state = configuration.borrow().clone();
        bus.object_server()
            .at(
                crate::ROOT,
                crate::Connect {
                    callers: Default::default(),
                    state,
                    store: fixture.store.clone(),
                    enabled,
                    configuration,
                    phone: crate::dbus::Handle(commands),
                    phone_errors: Default::default(),
                },
            )
            .await
            .unwrap();
        let root = bus
            .object_server()
            .interface::<_, crate::Connect>(crate::ROOT)
            .await
            .unwrap();
        let _locked = root.get_mut().await;
        let mut ready = fixture.registering.subscribe();
        let worker = tokio::spawn(run_with_bus(input, move || {
            let bus = bus.clone();
            async { Ok(bus) }
        }));
        tokio::time::timeout(Duration::from_secs(1), ready.wait_for(|v| *v))
            .await
            .unwrap()
            .unwrap();
        let saved = fixture.seed_legacy("/org/bluez/hci0", false, 180);
        *fixture.alias.lock().unwrap() = saved.encoded_alias;
        fixture.discoverable.send_replace(true);
        *fixture.timeout.lock().unwrap() = 600;
        shutdown.send_replace(true);
        tokio::time::timeout(Duration::from_millis(500), worker)
            .await
            .unwrap()
            .unwrap();
        assert!(fixture.store.bluetooth_restore().unwrap().is_empty());
        assert_eq!(*fixture.alias.lock().unwrap(), "Original");
        assert!(!*fixture.discoverable.borrow());
        assert_eq!(*fixture.timeout.lock().unwrap(), 180);
    }

    #[tokio::test(start_paused = true)]
    async fn unresponsive_bluez_cleanup_has_one_deadline_and_keeps_crash_record() {
        for cancel in ["shutdown", "hidden", "feature-off"] {
            let fixture = Fixture::new();
            let (bus, _server) = bus(&fixture).await;
            let (mut input, configuration, shutdown) = input(&fixture);
            let mut ready = fixture.registering.subscribe();
            let worker = tokio::spawn(async move {
                let mut retry_delay = RETRY_MAX;
                connected(&bus, &mut input, &mut retry_delay).await.unwrap();
                retry_delay
            });
            tokio::time::timeout(Duration::from_secs(1), ready.wait_for(|v| *v))
                .await
                .unwrap()
                .unwrap();
            let saved = fixture.seed_legacy("/org/bluez/hci0", false, 180);
            *fixture.alias.lock().unwrap() = saved.encoded_alias;
            fixture.hang.store(true, Ordering::Relaxed);
            let start = tokio::time::Instant::now();
            match cancel {
                "shutdown" => {
                    shutdown.send_replace(true);
                }
                "hidden" => {
                    configuration.send_modify(|s| s.quick_share_visibility = "hidden".into())
                }
                _ => configuration.send_modify(|s| s.features.clear()),
            }
            let retry_delay =
                tokio::time::timeout(CLEANUP_TIMEOUT + Duration::from_millis(1), worker)
                    .await
                    .unwrap()
                    .unwrap();
            assert_eq!(retry_delay, RETRY_MIN);
            assert_eq!(start.elapsed(), CLEANUP_TIMEOUT);
            assert!(Store::new(fixture.store.root.clone())
                .load("ignored".into())
                .unwrap()
                .quick_share_bluetooth_restore
                .contains_key("/org/bluez/hci0"));
        }
    }

    #[tokio::test(start_paused = true)]
    async fn canceled_registration_has_one_cleanup_deadline() {
        for hang_cleanup in [false, true] {
            let fixture = Fixture::new();
            fixture.hang_register.store(true, Ordering::Relaxed);
            fixture
                .hang_unregister
                .store(hang_cleanup, Ordering::Relaxed);
            let (bus, _server) = bus(&fixture).await;
            let (mut input, _configuration, shutdown) = input(&fixture);
            let mut registering = fixture.registering.subscribe();
            let worker = tokio::spawn(async move {
                let mut retry_delay = RETRY_MIN;
                connected(&bus, &mut input, &mut retry_delay).await
            });
            tokio::time::timeout(Duration::from_secs(1), registering.wait_for(|v| *v))
                .await
                .unwrap()
                .unwrap();
            let start = tokio::time::Instant::now();
            shutdown.send_replace(true);
            tokio::time::timeout(CLEANUP_TIMEOUT + Duration::from_millis(1), worker)
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(fixture.unregisters.load(Ordering::Relaxed), 1);
            assert!(start.elapsed() <= CLEANUP_TIMEOUT);
            if hang_cleanup {
                assert_eq!(start.elapsed(), CLEANUP_TIMEOUT);
            }
        }
    }
    #[tokio::test]
    async fn missing_adapter_record_does_not_block_receive_and_recovers_when_returned() {
        let fixture = Fixture::new();
        let saved = fixture.seed_legacy("/org/bluez/hci0", false, 180);
        *fixture.alias.lock().unwrap() = saved.encoded_alias.clone();
        *fixture.present.lock().unwrap() = vec!["/org/bluez/hci1"];
        let (bus, _server) = bus(&fixture).await;
        let (_, configuration, _) = input(&fixture);
        let mut receiver = Receiver {
            bus: &bus,
            store: &fixture.store,
            configuration: configuration.subscribe(),
            profile: Handle::default(),
            registration: None,
            adapter: None,
        };
        receiver.reconcile(true).await.unwrap();
        assert_eq!(receiver.adapter.as_deref(), Some("/org/bluez/hci1"));
        assert!(fixture.store.bluetooth_restore().unwrap()["/org/bluez/hci0"] == saved);
        assert_eq!(*fixture.other_alias.lock().unwrap(), "Other original");
        fixture.present.lock().unwrap().push("/org/bluez/hci0");
        receiver.reconcile(true).await.unwrap();
        assert_eq!(*fixture.alias.lock().unwrap(), "Original");
        assert!(fixture.store.bluetooth_restore().unwrap().is_empty());
        assert_eq!(fixture.registrations.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn startup_preserves_unlimited_preexisting_discoverability() {
        let fixture = Fixture::new();
        let saved = fixture.seed_legacy("/org/bluez/hci0", true, 0);
        *fixture.alias.lock().unwrap() = saved.encoded_alias;
        fixture.discoverable.send_replace(true);
        *fixture.timeout.lock().unwrap() = 0;
        let store = Store::new(fixture.store.root.clone());
        let state = store.load("ignored".into()).unwrap();
        let saved = &state.quick_share_bluetooth_restore["/org/bluez/hci0"];
        let (bus, _server) = bus(&fixture).await;
        restore(&bus, ":1.1", &store, saved).await.unwrap();
        assert_eq!(*fixture.alias.lock().unwrap(), "Original");
        assert!(*fixture.discoverable.borrow());
        assert_eq!(*fixture.timeout.lock().unwrap(), 0);
        assert_eq!(fixture.discoverability_writes.load(Ordering::Relaxed), 0);
        assert!(store.bluetooth_restore().unwrap().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn rejected_alias_record_does_not_write_properties() {
        for discoverable in [false, true] {
            let fixture = Fixture::new();
            fixture.discoverable.send_replace(discoverable);
            let mut saved = fixture.seed_legacy("/org/bluez/hci0", discoverable, 180);
            saved.alias_accepted = false;
            saved.discoverable_set = false;
            saved.timeout_set = false;
            fixture
                .store
                .save_bluetooth_restore(&saved.adapter, Some(saved.clone()))
                .unwrap();
            let recovered = Store::new(fixture.store.root.clone());
            let state = recovered.load("ignored".into()).unwrap();
            let (bus, _server) = bus(&fixture).await;
            restore(
                &bus,
                ":1.1",
                &recovered,
                &state.quick_share_bluetooth_restore[&saved.adapter],
            )
            .await
            .unwrap();
            assert_eq!(*fixture.alias_sets.borrow(), 0);
            assert_eq!(fixture.discoverability_writes.load(Ordering::Relaxed), 0);
            assert_eq!(*fixture.discoverable.borrow(), discoverable);
            assert_eq!(*fixture.timeout.lock().unwrap(), 180);
            assert!(recovered.bluetooth_restore().unwrap().is_empty());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn startup_restores_when_legacy_alias_write_is_still_queued() {
        let fixture = Fixture::new();
        let saved = fixture.seed_legacy("/org/bluez/hci0", true, 0);
        fixture.discoverable.send_replace(true);
        *fixture.timeout.lock().unwrap() = 0;
        fixture.defer_alias.store(true, Ordering::Relaxed);
        fixture
            .pending_aliases
            .lock()
            .unwrap()
            .push(saved.encoded_alias);
        let recovered = Store::new(fixture.store.root.clone());
        let state = recovered.load("ignored".into()).unwrap();
        let saved = &state.quick_share_bluetooth_restore["/org/bluez/hci0"];
        let (bus, server) = bus(&fixture).await;
        let controller = async {
            fixture
                .alias_sets
                .subscribe()
                .wait_for(|sets| *sets == 1)
                .await
                .unwrap();
            let queued = fixture.pending_aliases.lock().unwrap().clone();
            assert_eq!(queued, [saved.encoded_alias.clone(), saved.alias.clone()]);
            fixture
                .apply_alias(&server, &saved.adapter, queued[0].clone())
                .await;
            assert!(recovered
                .bluetooth_restore()
                .unwrap()
                .contains_key(&saved.adapter));
            fixture
                .apply_alias(&server, &saved.adapter, queued[1].clone())
                .await;
        };
        let (result, ()) = tokio::join!(restore(&bus, ":1.1", &recovered, saved), controller);
        result.unwrap();
        assert_eq!(*fixture.alias.lock().unwrap(), "Original");
        assert!(*fixture.discoverable.borrow());
        assert_eq!(*fixture.timeout.lock().unwrap(), 0);
        assert!(recovered.bluetooth_restore().unwrap().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn unconfirmed_alias_restore_keeps_record_until_startup_recovery() {
        let fixture = Fixture::new();
        let saved = BluetoothRestore {
            adapter: "/org/bluez/hci0".into(),
            alias: "Original".into(),
            encoded_alias: BluetoothDeviceName::for_endpoint(
                *b"Test",
                &Endpoint {
                    name: "Test".into(),
                    kind: 3,
                },
            )
            .unwrap()
            .encode()
            .unwrap(),
            discoverable: true,
            discoverable_timeout: 0,
            alias_accepted: true,
            discoverable_set: false,
            timeout_set: false,
            connectable_set: false,
        };
        fixture
            .store
            .save_bluetooth_restore(&saved.adapter, Some(saved.clone()))
            .unwrap();
        *fixture.alias.lock().unwrap() = saved.encoded_alias.clone();
        fixture.defer_alias.store(true, Ordering::Relaxed);
        let (bus, server) = bus(&fixture).await;
        let began = tokio::time::Instant::now();
        assert!(restore(&bus, ":1.1", &fixture.store, &saved).await.is_err());
        assert!(began.elapsed() <= Duration::from_secs(3));
        assert!(fixture
            .store
            .bluetooth_restore()
            .unwrap()
            .contains_key(&saved.adapter));
        assert_eq!(*fixture.alias.lock().unwrap(), saved.encoded_alias);
        fixture
            .apply_alias(&server, &saved.adapter, saved.alias.clone())
            .await;
        fixture.defer_alias.store(false, Ordering::Relaxed);
        // No-op Alias writes need not emit a signal; the bounded re-read
        // still clears a recovered record once the original is visible.
        fixture.suppress_alias_signal.store(true, Ordering::Relaxed);
        let recovered = Store::new(fixture.store.root.clone());
        recovered.load("ignored".into()).unwrap();
        let began = tokio::time::Instant::now();
        restore(&bus, ":1.1", &recovered, &saved).await.unwrap();
        assert!(began.elapsed() <= Duration::from_secs(3));
        assert!(recovered.bluetooth_restore().unwrap().is_empty());
    }
    #[tokio::test]
    async fn hide_and_startup_preserve_a_third_alias_without_writing_it() {
        for startup in [false, true] {
            let fixture = Fixture::new();
            let saved = BluetoothRestore {
                adapter: "/org/bluez/hci0".into(),
                alias: "Original".into(),
                encoded_alias: BluetoothDeviceName::for_endpoint(
                    *b"Test",
                    &Endpoint {
                        name: "Test".into(),
                        kind: 3,
                    },
                )
                .unwrap()
                .encode()
                .unwrap(),
                discoverable: true,
                discoverable_timeout: 0,
                alias_accepted: true,
                discoverable_set: false,
                timeout_set: false,
                connectable_set: false,
            };
            fixture
                .store
                .save_bluetooth_restore(&saved.adapter, Some(saved.clone()))
                .unwrap();
            *fixture.alias.lock().unwrap() = "User renamed".into();
            let recovered = Store::new(fixture.store.root.clone());
            recovered.load("ignored".into()).unwrap();
            let store = if startup { &recovered } else { &fixture.store };
            let (bus, _server) = bus(&fixture).await;
            restore(&bus, ":1.1", store, &saved).await.unwrap();
            assert_eq!(*fixture.alias.lock().unwrap(), "User renamed");
            assert_eq!(*fixture.alias_sets.borrow(), 0);
            assert!(store.bluetooth_restore().unwrap().is_empty());
        }
    }
    #[tokio::test]
    async fn legacy_timeout_only_record_restores_preexisting_timeout() {
        for still_discoverable in [false, true] {
            let fixture = Fixture::new();
            let saved = fixture.seed_legacy("/org/bluez/hci0", true, 180);
            fixture.discoverable.send_replace(still_discoverable);
            *fixture.timeout.lock().unwrap() = 600;
            *fixture.alias.lock().unwrap() = saved.encoded_alias;
            let (bus, _server) = bus(&fixture).await;
            let store = Store::new(fixture.store.root.clone());
            let state = store.load("ignored".into()).unwrap();
            restore(
                &bus,
                ":1.1",
                &store,
                &state.quick_share_bluetooth_restore["/org/bluez/hci0"],
            )
            .await
            .unwrap();
            assert_eq!(*fixture.alias.lock().unwrap(), "Original");
            assert_eq!(*fixture.timeout.lock().unwrap(), 180);
            assert_eq!(*fixture.discoverable.borrow(), still_discoverable);
            assert!(store.bluetooth_restore().unwrap().is_empty());
        }
    }

    #[test]
    fn windows_and_crash_restore_preserve_user_choices() {
        let mut state: State = serde_json::from_value(serde_json::json!({
            "features": ["quick-share"], "deviceName": "Test", "deviceId": null,
            "quickShareVisibility": "everyone"
        }))
        .unwrap();
        assert_eq!(window(&state, 0, 100), None);
        assert_eq!(window(&state, 100, 100), Some(220));
        assert_eq!(window(&state, 110, 219), Some(230));
        assert_eq!(window(&state, 110, 230), None);
        state.quick_share_visibility = "everyone-temporary".into();
        state.quick_share_visible_until = 700;
        assert_eq!(window(&state, 0, 100), Some(700));
        assert_eq!(window(&state, 600, 700), None);
        state.quick_share_visibility = "hidden".into();
        assert_eq!(window(&state, 600, 610), None);
        state.features.clear();
        state.quick_share_visibility = "everyone".into();
        assert_eq!(window(&state, 600, 610), None);
        for originally_discoverable in [false, true] {
            for set in [false, true] {
                let saved = BluetoothRestore {
                    adapter: "/org/bluez/hci0".into(),
                    alias: "Original".into(),
                    discoverable: originally_discoverable,
                    discoverable_timeout: 180,
                    encoded_alias: "encoded".into(),
                    alias_accepted: set,
                    discoverable_set: set,
                    timeout_set: false,
                    connectable_set: false,
                };
                // Same durable record/decisions after an unclean daemon exit.
                let saved: BluetoothRestore =
                    serde_json::from_slice(&serde_json::to_vec(&saved).unwrap()).unwrap();
                assert!(restore_alias(&saved, "encoded"));
                assert_eq!(restore_alias(&saved, "Original"), set);
                assert!(!restore_alias(&saved, "User renamed"));
                assert_eq!(
                    restore_discoverable(&saved),
                    !originally_discoverable && set
                );
                assert_eq!(saved.discoverable_timeout, 180);
            }
        }
    }
}
