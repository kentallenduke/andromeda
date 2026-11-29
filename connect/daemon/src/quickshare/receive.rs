//! FEF3 discovery and BLE CoC for the Quick Share receive window.
use super::{
    admission::{IncomingLimit, PeerKey},
    bluetooth::{bounded, proxy, reject_registration, Changes, ADAPTER, ADVERTISING},
    classic, classic_profile, l2cap, now, Result, State,
};
use crate::state::{BluetoothRestore, Store};
use andromeda_connect_quickshare::{self as qs, ble, endpoint::Endpoint};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch},
    task::JoinSet,
};
use zbus::{interface, message::Header, Connection, ObjectPath, OwnedVariant, Proxy};

const PATH: &str = "/org/gnome/Andromeda/Connect/advertisement/receive";
pub(super) const UUID: &str = "0000fef3-0000-1000-8000-00805f9b34fb";
const CONNECTABLE_GRACE: u64 = 30;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Adapter {
    pub path: String,
    pub address: Option<[u8; 6]>,
    pub has_connectable: bool,
    pub max_adv_len: u8,
    pub needs_probe: bool,
}

#[derive(Clone, Default, PartialEq, Eq)]
pub(super) struct Snapshot {
    pub owner: Option<String>,
    pub adapter: Option<Adapter>,
    // A failed snapshot leaves adapter power unknown and preserves existing holds.
    pub powered_adapters: Option<HashSet<String>>,
    pub owner_generation: u64,
    pub adapter_generation: u64,
}

pub(super) fn parse_address(address: &str) -> Option<[u8; 6]> {
    let mut octets = address.split(':');
    let mut bytes = [0; 6];
    for byte in &mut bytes {
        let octet = octets.next()?;
        if octet.len() != 2 || !octet.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        *byte = u8::from_str_radix(octet, 16).ok()?;
    }
    (octets.next().is_none() && bytes != [0; 6]).then_some(bytes)
}

struct Advertisement {
    bytes: Vec<u8>,
    owner: String,
    released: watch::Sender<bool>,
}

#[interface(name = "org.bluez.LEAdvertisement1")]
impl Advertisement {
    #[zbus(property(emits_changed_signal = "const"), name = "Type")]
    fn kind(&self) -> &str {
        "peripheral"
    }

    #[zbus(property(emits_changed_signal = "const"), name = "ServiceUUIDs")]
    fn service_uuids(&self) -> Vec<&str> {
        vec![UUID]
    }

    #[zbus(property(emits_changed_signal = "const"))]
    fn service_data(&self) -> HashMap<String, zbus::Variant<'static>> {
        HashMap::from([(UUID.into(), zbus::Variant::from(self.bytes.clone()))])
    }

    #[zbus(property(emits_changed_signal = "const"))]
    fn secondary_channel(&self) -> &str {
        "1M"
    }

    #[zbus(property(emits_changed_signal = "const"))]
    fn min_interval(&self) -> u32 {
        100
    }

    #[zbus(property(emits_changed_signal = "const"))]
    fn max_interval(&self) -> u32 {
        150
    }

    fn release(&self, #[zbus(header)] header: Header<'_>) {
        if header
            .sender()
            .is_some_and(|sender| sender.as_str() == self.owner)
        {
            self.released.send_replace(true);
        }
    }
}

pub(super) struct Input {
    pub store: Store,
    pub ids: watch::Receiver<[u8; 4]>,
    pub sightings: watch::Receiver<u64>,
    pub salt: [u8; 16],
    pub token: [u8; 2],
    pub token_id: [u8; 4],
    pub profile: classic_profile::Handle,
    pub incoming: mpsc::Sender<l2cap::Incoming>,
    pub limit: IncomingLimit,
}
pub(super) fn has_records(store: &Store) -> bool {
    store
        .bluetooth_restore()
        .is_ok_and(|records| records.values().any(|r| r.connectable_set))
}

fn definite_rejection(error: &zbus::fdo::Error) -> bool {
    match error {
        zbus::fdo::Error::ZBus(error) => matches!(
            error, zbus::Error::MethodError(name, _, _)
                if !matches!(name.as_str(), "org.freedesktop.DBus.Error.NoReply" | "org.freedesktop.DBus.Error.Timeout" | "org.freedesktop.DBus.Error.TimedOut")
        ),
        zbus::fdo::Error::NoReply(_)
        | zbus::fdo::Error::Timeout(_)
        | zbus::fdo::Error::TimedOut(_) => false,
        _ => true,
    }
}

async fn prepare_connectable(store: &Store, adapter: &Proxy<'_>, path: &str) -> Result<()> {
    if !bounded(adapter.get_property::<bool>("Connectable")).await? {
        // The Set can reach BlueZ even if its reply is lost or canceled.
        let owned = store.bluetooth_restore()?.contains_key(path);
        store.save_bluetooth_restore(path, Some(BluetoothRestore::connectable(path.into())))?;
        if let Err(error) = bounded(adapter.set_property("Connectable", true)).await {
            if !owned
                && error
                    .downcast_ref::<zbus::fdo::Error>()
                    .is_some_and(definite_rejection)
            {
                store.save_bluetooth_restore(path, None)?;
            }
            return Err(error);
        }
    }
    Ok(())
}

async fn restore_connectable(store: &Store, adapter: &Proxy<'_>, path: &str) -> Result<()> {
    if !bounded(adapter.get_property::<bool>("Discoverable")).await? {
        bounded(adapter.set_property("Connectable", false)).await?;
        store.save_bluetooth_restore(path, None)?;
    }
    Ok(())
}

#[derive(Clone, PartialEq, Eq)]
struct Target {
    owner: String,
    adapter: Adapter,
    id: [u8; 4],
    name: String,
    visibility: String,
    temporary_until: u64,
}

impl Target {
    fn same_adapter(&self, other: &Self) -> bool {
        self.owner == other.owner
            && self.adapter.path == other.adapter.path
            && self.adapter.address == other.adapter.address
    }

    fn same_window(&self, other: &Self) -> bool {
        self.owner == other.owner
            && self.adapter == other.adapter
            && self.visibility == other.visibility
            && self.temporary_until == other.temporary_until
    }
}

#[derive(Default)]
struct Connectable {
    window_until: Option<u64>,
    restore_at: Option<u64>,
    // Track attempts as well as successes: a canceled Set may have taken
    // effect, and its durable record belongs to the current visible period.
    held: HashSet<String>,
}

impl Connectable {
    fn update(&mut self, visible: bool, until: Option<u64>, time: u64) -> bool {
        let previous = std::mem::replace(&mut self.window_until, until);
        if !visible || until.is_some() {
            self.restore_at = None;
        } else if let Some(previous) = previous {
            self.restore_at = Some(previous.min(time).saturating_add(CONNECTABLE_GRACE));
        }
        if !visible || self.restore_at.is_some_and(|deadline| deadline <= time) {
            self.restore_at = None;
            return !std::mem::take(&mut self.held).is_empty();
        }
        false
    }

    async fn prepare(&mut self, bus: &Connection, store: &Store, target: &Target) -> Result<()> {
        let path = &target.adapter.path;
        if target.adapter.has_connectable {
            self.held.insert(path.clone());
            let adapter = proxy(bus, &target.owner, path, ADAPTER).await?;
            prepare_connectable(store, &adapter, path).await?;
        }
        Ok(())
    }
}

struct Registration {
    target: Target,
    psm: Option<u16>,
    manager: Proxy<'static>,
    released: watch::Receiver<bool>,
    registered: bool,
    unregister_reason: Option<&'static str>,
    // A dedicated connection lets us drop an advertisement if Unregister
    // times out, without disturbing discovery or the RFCOMM listener.
    _bus: Connection,
    profile: classic_profile::Handle,
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.profile.advertised_adapter(None);
        if let Some(reason) = self.unregister_reason {
            tracing::info!("quick share: ble advert unregistered ({reason})");
        }
    }
}

async fn unregister(registration: &mut Option<Registration>, reason: &'static str) {
    if let Some(active) = registration.as_mut() {
        active.unregister_reason = Some(reason);
        if !*active.released.borrow() {
            if let Ok(path) = ObjectPath::try_from(PATH) {
                let _ = bounded(
                    active
                        .manager
                        .call::<_, _, ()>("UnregisterAdvertisement", &(path,)),
                )
                .await;
            }
        }
    }
    *registration = None;
}

pub(super) struct Receiver<'a> {
    input: &'a mut Input,
    bus: &'a Connection,
    registration: Option<Registration>,
    owner: Option<String>,
    connectable: Connectable,
}
impl<'a> Receiver<'a> {
    pub fn new(input: &'a mut Input, bus: &'a Connection) -> Self {
        Self {
            input,
            bus,
            registration: None,
            owner: None,
            connectable: Connectable::default(),
        }
    }

    async fn restore(&self) {
        let (Some(owner), Ok(records)) = (&self.owner, self.input.store.bluetooth_restore()) else {
            return;
        };
        let mut tasks = JoinSet::new();
        for (path, saved) in records {
            if saved.connectable_set && !self.connectable.held.contains(&path) {
                let (bus, owner, store) =
                    (self.bus.clone(), owner.clone(), self.input.store.clone());
                tasks.spawn(async move {
                    if let Ok(adapter) = proxy(&bus, &owner, &path, ADAPTER).await {
                        let _ = restore_connectable(&store, &adapter, &path).await;
                    }
                });
            }
        }
        while tasks.join_next().await.is_some() {}
    }

    async fn register(
        &mut self,
        target: &Target,
        psm: Option<u16>,
        connect: impl Future<Output = zbus::Result<Connection>>,
    ) -> std::result::Result<(), (&'static str, Option<zbus::Error>)> {
        let address = target.adapter.address.ok_or(("address", None))?;
        let endpoint = Endpoint {
            name: ble::truncate_name_with_psm(
                &target.name,
                target.adapter.max_adv_len,
                psm.is_some(),
            )
            .into(),
            kind: 3,
        };
        if self.input.token_id != target.id {
            self.input.token = qs::random().map_err(|_| ("identity", None))?;
            self.input.token_id = target.id;
        }
        let info = endpoint
            .encode_with_salt(&self.input.salt)
            .map_err(|_| ("identity", None))?;
        let bytes = ble::encode_with_psm(target.id, &info, address, self.input.token, psm)
            .map_err(|_| ("identity", None))?;
        let bus = bounded(connect).await.map_err(|_| ("bus", None))?;
        let (released, releases) = watch::channel(false);
        bounded(bus.object_server().at(
            PATH,
            Advertisement {
                bytes,
                owner: target.owner.clone(),
                released,
            },
        ))
        .await
        .map_err(|_| ("export", None))?;
        let manager = proxy(&bus, &target.owner, &target.adapter.path, ADVERTISING)
            .await
            .map_err(|_| ("manager", None))?;
        self.connectable
            .prepare(self.bus, &self.input.store, target)
            .await
            .map_err(|_| ("connectable", None))?;
        let path = ObjectPath::try_from(PATH).map_err(|_| ("export", None))?;
        self.input
            .profile
            .advertised_adapter(Some((target.owner.clone(), target.adapter.path.clone())));
        let mut release = releases.clone();
        self.registration = Some(Registration {
            target: target.clone(),
            psm,
            manager: manager.clone(),
            released: releases,
            registered: false,
            unregister_reason: None,
            _bus: bus,
            profile: self.input.profile.clone(),
        });
        let args = (path, HashMap::<String, OwnedVariant>::new());
        let result = tokio::select! {
            biased;
            Ok(_) = release.wait_for(|released| *released) => return Ok(()),
            result = bounded(manager.call::<_, _, ()>("RegisterAdvertisement", &args)) => result,
        };
        if let Err(error) = result {
            // A method error is a reply. On a timeout retain the registration
            // until cleanup, since BlueZ may already have registered it.
            let error = error.downcast::<zbus::Error>().ok().map(|e| *e);
            if matches!(error, Some(zbus::Error::MethodError(..)))
                && !matches!(
                    &error, Some(zbus::Error::MethodError(name, _, _))
                        if matches!(name.as_str(), "org.freedesktop.DBus.Error.NoReply" | "org.freedesktop.DBus.Error.Timeout" | "org.freedesktop.DBus.Error.TimedOut")
                )
            {
                self.registration = None;
            }
            return Err(("registration", error));
        }
        if let Some(registration) = &mut self.registration {
            registration.registered = true;
        }
        tracing::info!("quick share: ble advert registered");
        Ok(())
    }

    pub async fn run<B: Future<Output = zbus::Result<Connection>>>(
        &mut self,
        mut configuration: watch::Receiver<State>,
        mut selection: watch::Receiver<Snapshot>,
        changes: &Changes,
        rejected: &watch::Sender<HashSet<String>>,
        connect: impl Fn() -> B,
    ) -> Result<()> {
        let mut ids = self.input.ids.clone();
        let mut sightings = self.input.sightings.clone();
        let mut owners = changes.owner.subscribe();
        let mut discoverable = changes.discoverable.subscribe();
        let mut records = self.input.store.bluetooth_records_changed();
        let mut slots = changes.slots.subscribe();
        let mut waiting_for_slot = false;
        let mut failed: Option<Target> = None;
        let mut generation = 0;
        let mut restore = true;
        let mut reconcile = true;
        let mut l2cap = None::<(Target, Option<l2cap::Listener>)>;
        let incoming = self.input.incoming.clone();
        let limit = self.input.limit.clone();
        let links = self.input.profile.live_links.clone();
        loop {
            let config = configuration.borrow_and_update().clone();
            let id = *ids.borrow_and_update();
            let sighting = *sightings.borrow_and_update();
            let owner_generation = *owners.borrow_and_update();
            let snapshot = selection.borrow_and_update().clone();
            if let Some(powered) = snapshot.powered_adapters {
                self.connectable.held.retain(|path| powered.contains(path));
            }
            if snapshot.adapter_generation != generation
                || (waiting_for_slot && slots.has_changed()?)
            {
                generation = snapshot.adapter_generation;
                failed = None;
            }
            slots.borrow_and_update();
            self.owner = if snapshot.owner_generation == owner_generation {
                snapshot.owner
            } else {
                None
            };
            if self
                .registration
                .as_ref()
                .is_some_and(|r| Some(&r.target.owner) != self.owner.as_ref())
            {
                // Never send cleanup for the old owner to its replacement.
                if let Some(mut old) = self.registration.take() {
                    old.unregister_reason = Some("failed");
                }
            }
            let sighting = if config.quick_share_bluetooth_scan {
                sighting
            } else {
                0
            };
            let time = now();
            let until = classic::window(&config, sighting, time);
            if until.is_none()
                || self.connectable.window_until.is_some_and(|old| {
                    config.quick_share_visibility == "everyone" && sighting >= old
                })
            {
                failed = None;
            }
            if self
                .connectable
                .update(classic::wanted(&config), until, time)
            {
                restore = true;
                reconcile = true;
            }
            let restore_at = self.connectable.restore_at;
            let target = self
                .owner
                .as_ref()
                .zip(snapshot.adapter)
                .filter(|_| until.is_some())
                .map(|(owner, adapter)| Target {
                    owner: owner.clone(),
                    adapter,
                    id,
                    name: config.device_name.clone(),
                    visibility: config.quick_share_visibility.clone(),
                    temporary_until: config.quick_share_visible_until,
                });
            // Keep the PSM through re-registrations and remember a failed
            // bind for this adapter and open window.
            if !l2cap
                .as_ref()
                .zip(target.as_ref())
                .is_some_and(|((previous, _), next)| previous.same_adapter(next))
            {
                l2cap = None;
                if let Some(target) = &target {
                    let listener = target
                        .adapter
                        .address
                        .ok_or("address")
                        .and_then(l2cap::Listener::bind);
                    let listener = match listener {
                        Ok(listener) => Some(listener),
                        Err(reason) => {
                            tracing::info!("quick share: l2cap unavailable ({reason})");
                            None
                        }
                    };
                    l2cap = Some((target.clone(), listener));
                }
            }
            let listener = l2cap.as_ref().and_then(|(_, listener)| listener.as_ref());
            let psm = listener.map(l2cap::Listener::psm);
            if !failed
                .as_ref()
                .zip(target.as_ref())
                .is_some_and(|(old, next)| old.same_window(next))
            {
                failed = None;
            }
            waiting_for_slot &= failed.is_some();
            reconcile |= self
                .registration
                .as_ref()
                .is_some_and(|r| *r.released.borrow());
            let mut releases = self
                .registration
                .as_ref()
                .filter(|r| !*r.released.borrow())
                .map(|r| r.released.clone());
            let watch_release = releases.is_some();
            let watch_slots = waiting_for_slot;
            let accept_id = self
                .registration
                .as_ref()
                .filter(|r| {
                    r.registered && r.psm.is_some() && r.psm == psm && !*r.released.borrow()
                })
                .map(|r| r.target.id);
            let work = async {
                let keep = self.registration.as_ref().is_some_and(|r| {
                    r.registered
                        && r.psm == psm
                        && Some(&r.target) == target.as_ref()
                        && !*r.released.borrow()
                });
                if let Some(active) = self.registration.as_ref().filter(|_| !keep) {
                    let expired = active.target.visibility == "everyone-temporary"
                        && active.target.temporary_until <= time;
                    let reason = if *active.released.borrow() {
                        tracing::info!("quick share: ble advert released");
                        failed = Some(active.target.clone());
                        "released"
                    } else if !classic::wanted(&config) && config.quick_share_visibility != "hidden"
                    {
                        "stopping"
                    } else if !expired
                        && (active.target.visibility != config.quick_share_visibility
                            || active.target.temporary_until != config.quick_share_visible_until)
                    {
                        "visibility"
                    } else if until.is_none() {
                        "window closed"
                    } else if active.target.name != config.device_name {
                        "rename"
                    } else {
                        "failed"
                    };
                    unregister(&mut self.registration, reason).await;
                }
                if restore {
                    self.restore().await;
                    restore = false;
                }
                if let Some(target) = target.as_ref().filter(|_| !keep && failed.is_none()) {
                    // Legacy 3A recovery owns this record until it has finished.
                    let legacy = self
                        .input
                        .store
                        .bluetooth_restore()?
                        .get(&target.adapter.path)
                        .is_some_and(BluetoothRestore::is_legacy);
                    if !legacy {
                        if let Err((reason, error)) = self.register(target, psm, connect()).await {
                            tracing::info!("quick share: ble advert failed ({reason})");
                            waiting_for_slot = matches!(
                                &error, Some(zbus::Error::MethodError(name, _, _))
                                    if name.as_str() == "org.bluez.Error.NotPermitted"
                            );
                            if let Some(error) = error {
                                reject_registration(
                                    rejected,
                                    &target.adapter.path,
                                    target.adapter.needs_probe,
                                    &error,
                                );
                            }
                            failed = Some(target.clone());
                            unregister(&mut self.registration, "failed").await;
                        }
                    }
                }
                Result::<()>::Ok(())
            };
            tokio::select! {
                biased;
                changed = owners.changed() => { changed?; restore = true; reconcile = true; },
                changed = configuration.wait_for(|state| {
                    classic::wanted(state) != classic::wanted(&config)
                        || state.quick_share_visibility != config.quick_share_visibility
                        || state.quick_share_visible_until != config.quick_share_visible_until
                        || state.quick_share_bluetooth_scan != config.quick_share_bluetooth_scan
                        || state.device_name != config.device_name
                }) => { changed?; reconcile = true; restore = true; },
                changed = slots.changed(), if watch_slots => { changed?; failed = None; waiting_for_slot = false; reconcile = true; },
                changed = ids.changed() => { changed?; reconcile = true; restore = true; },
                changed = selection.changed() => { changed?; restore = true; reconcile = true; },
                changed = sightings.changed() => { changed?; reconcile = true; restore |= target.is_none(); },
                changed = discoverable.changed() => { changed?; restore = true; reconcile = true; },
                changed = records.changed(), if !reconcile => { changed?; reconcile = true; },
                _ = async {
                    if let Some(releases) = &mut releases {
                        let _ = releases.wait_for(|released| *released).await;
                    }
                }, if watch_release => { reconcile = true; },
                _ = tokio::time::sleep(Duration::from_secs(until.unwrap_or(0).saturating_sub(now()))), if until.is_some() => {
                    reconcile = true;
                },
                _ = tokio::time::sleep(Duration::from_secs(restore_at.unwrap_or(0).saturating_sub(now()))), if restore_at.is_some() => {
                    reconcile = true;
                },
                result = work, if reconcile => { result?; reconcile = false; },
                accepted = async {
                    match listener.zip(accept_id) {
                        Some((listener, id)) => listener.accept().await.map(|accepted| (accepted, id)),
                        None => std::future::pending().await,
                    }
                }, if !reconcile => {
                    match accepted {
                        Ok((accepted, id)) => {
                            if let Some((pending, permit)) = limit.try_acquire(PeerKey::BleL2cap(accepted.address)) {
                                let _ = incoming.try_send(l2cap::Incoming { accepted, pending, permit, link: links.opened(), id });
                            }
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::ConnectionAborted => {}
                        Err(_) => {
                            tracing::info!("quick share: l2cap unavailable (accept)");
                            if let Some((_, listener)) = &mut l2cap {
                                *listener = None;
                            }
                            reconcile = true;
                        }
                    }
                },
            }
        }
    }

    pub async fn cleanup(&mut self) {
        // Match the existing Bluetooth cleanup budget. If BlueZ is gone, a
        // durable record is enough for the next startup or adapter return.
        let mut registration = self.registration.take();
        self.connectable.held.clear();
        let _ = tokio::time::timeout(classic::CLEANUP_TIMEOUT, async {
            tokio::join!(unregister(&mut registration, "stopping"), self.restore());
        })
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    const ADAPTER_PATH: &str = "/org/bluez/hci0";

    fn target() -> Target {
        Target {
            owner: ":1.1".into(),
            adapter: Adapter {
                path: ADAPTER_PATH.into(),
                address: Some([2, 1, 2, 3, 4, 5]),
                has_connectable: true,
                max_adv_len: 96,
                needs_probe: false,
            },
            id: *b"Test",
            name: "Test".into(),
            visibility: "everyone-temporary".into(),
            temporary_until: now() + 600,
        }
    }

    struct Controller {
        store: Store,
        connectable: watch::Sender<bool>,
        discoverable: watch::Sender<bool>,
        writes: Mutex<Vec<bool>>,
    }
    impl Drop for Controller {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.store.root).unwrap();
        }
    }

    struct AdapterFixture(Arc<Controller>);
    #[interface(name = "org.bluez.Adapter1")]
    impl AdapterFixture {
        #[zbus(property)]
        fn connectable(&self) -> bool {
            *self.0.connectable.borrow()
        }

        #[zbus(property)]
        fn set_connectable(&self, connectable: bool) {
            let reopened = Store::new(self.0.store.root.clone());
            reopened.load("ignored".into()).unwrap();
            assert!(
                has_records(&reopened),
                "Connectable was written without a durable record"
            );
            self.0.writes.lock().unwrap().push(connectable);
            self.0.connectable.send_replace(connectable);
            if !connectable {
                self.0.discoverable.send_replace(false);
            }
        }

        #[zbus(property)]
        fn discoverable(&self) -> bool {
            *self.0.discoverable.borrow()
        }
    }

    async fn fixture(connectable: bool) -> (Arc<Controller>, Connection, Connection) {
        let root = std::env::temp_dir().join(format!(
            "andromeda-receive-test-{}",
            crate::state::random_id().unwrap()
        ));
        crate::state::private_dir(&root).unwrap();
        let store = Store::new(root);
        store.load("Test".into()).unwrap();
        let controller = Arc::new(Controller {
            store,
            connectable: watch::channel(connectable).0,
            discoverable: Default::default(),
            writes: Default::default(),
        });
        let (client, server) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at(ADAPTER_PATH, AdapterFixture(controller.clone()))
            .build()
            .await
            .unwrap();
        let client = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        (controller, client, server)
    }

    #[tokio::test]
    async fn connectable_is_recorded_before_set_and_recovered_after_crash() {
        let (controller, client, _server) = fixture(false).await;
        let adapter = proxy(&client, ":1.1", ADAPTER_PATH, ADAPTER).await.unwrap();
        prepare_connectable(&controller.store, &adapter, ADAPTER_PATH)
            .await
            .unwrap();
        assert!(*controller.connectable.borrow());
        assert_eq!(*controller.writes.lock().unwrap(), [true]);

        let reopened = Store::new(controller.store.root.clone());
        reopened.load("ignored".into()).unwrap();
        assert!(has_records(&reopened));
        controller.discoverable.send_replace(true);
        restore_connectable(&reopened, &adapter, ADAPTER_PATH)
            .await
            .unwrap();
        assert!(*controller.discoverable.borrow());
        assert!(*controller.connectable.borrow());
        assert!(has_records(&reopened));
        assert_eq!(*controller.writes.lock().unwrap(), [true]);

        controller.discoverable.send_replace(false);
        restore_connectable(&reopened, &adapter, ADAPTER_PATH)
            .await
            .unwrap();
        assert!(!*controller.connectable.borrow());
        assert!(!has_records(&reopened));
        assert_eq!(*controller.writes.lock().unwrap(), [true, false]);
    }

    #[tokio::test]
    async fn connectable_already_true_or_absent_is_unowned() {
        for present in [false, true] {
            let (controller, client, _server) = fixture(present).await;
            let mut target = target();
            target.adapter.has_connectable = present;
            Connectable::default()
                .prepare(&client, &controller.store, &target)
                .await
                .unwrap();
            assert!(!has_records(&controller.store));
            assert_eq!(*controller.connectable.borrow(), present);
            assert!(controller.writes.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn connectable_is_rechecked_even_while_held() {
        let (controller, bus, _server) = fixture(false).await;
        let mut connectable = Connectable::default();
        let target = target();
        connectable
            .prepare(&bus, &controller.store, &target)
            .await
            .unwrap();
        controller.connectable.send_replace(false);
        connectable
            .prepare(&bus, &controller.store, &target)
            .await
            .unwrap();
        assert!(*controller.connectable.borrow());
        assert!(has_records(&controller.store));
        assert_eq!(*controller.writes.lock().unwrap(), [true, true]);
    }

    #[test]
    fn connectable_grace_counts_from_the_last_closed_window() {
        let mut connectable = Connectable::default();
        assert!(!connectable.update(true, Some(220), 100));
        connectable.held.insert(ADAPTER_PATH.into());
        assert!(!connectable.update(true, None, 222));
        assert_eq!(connectable.restore_at, Some(250));
        assert!(!connectable.update(true, None, 249));
        assert!(!connectable.update(true, Some(369), 249));
        assert_eq!(connectable.restore_at, None);
        assert!(!connectable.update(true, Some(369), 250));
        assert!(connectable.held.contains(ADAPTER_PATH));

        // Turning off FE2C scanning closes an otherwise unexpired window.
        assert!(!connectable.update(true, None, 260));
        assert_eq!(connectable.restore_at, Some(290));
        assert!(!connectable.update(true, None, 289));
        assert!(connectable.update(true, None, 290));
        assert!(connectable.held.is_empty());

        assert!(!connectable.update(true, Some(450), 330));
        connectable.held.insert(ADAPTER_PATH.into());
        assert!(connectable.update(false, None, 331));
        assert!(connectable.held.is_empty());
        assert_eq!(connectable.restore_at, None);
    }

    #[tokio::test]
    async fn advertisement_exports_exact_bluez_property_names_and_types() {
        let (_, client, server) = fixture(false).await;
        server
            .object_server()
            .at(
                PATH,
                Advertisement {
                    bytes: vec![1, 2, 3],
                    owner: ":1.1".into(),
                    released: Default::default(),
                },
            )
            .await
            .unwrap();
        let proxy = proxy(&client, ":1.1", PATH, "org.freedesktop.DBus.Properties")
            .await
            .unwrap();
        let properties: HashMap<String, OwnedVariant> =
            bounded(proxy.call("GetAll", &("org.bluez.LEAdvertisement1",)))
                .await
                .unwrap();
        assert_eq!(properties.len(), 6);
        assert_eq!(<&str>::try_from(&properties["Type"]).unwrap(), "peripheral");
        assert_eq!(
            Vec::<String>::try_from(properties["ServiceUUIDs"].try_clone().unwrap()).unwrap(),
            [UUID]
        );
        let data = HashMap::<String, OwnedVariant>::try_from(
            properties["ServiceData"].try_clone().unwrap(),
        )
        .unwrap();
        assert_eq!(
            Vec::<u8>::try_from(data[UUID].try_clone().unwrap()).unwrap(),
            [1, 2, 3]
        );
        assert_eq!(
            <&str>::try_from(&properties["SecondaryChannel"]).unwrap(),
            "1M"
        );
        assert_eq!(u32::try_from(&properties["MinInterval"]).unwrap(), 100);
        assert_eq!(u32::try_from(&properties["MaxInterval"]).unwrap(), 150);
    }
    #[derive(Default)]
    struct Advertisements {
        started: watch::Sender<usize>,
        stopped: watch::Sender<usize>,
        hang_unregister: bool,
    }

    struct AdvertisingFixture(Arc<Advertisements>);
    #[interface(name = "org.bluez.LEAdvertisingManager1")]
    impl AdvertisingFixture {
        async fn register_advertisement(
            &self,
            path: ObjectPath<'_>,
            options: HashMap<String, OwnedVariant>,
        ) {
            assert_eq!(path.as_str(), PATH);
            assert!(options.is_empty());
            let first = *self.0.started.borrow() == 0;
            self.0.started.send_modify(|count| *count += 1);
            if first {
                // BlueZ got the request but never replies.
                std::future::pending::<()>().await;
            }
        }

        async fn unregister_advertisement(&self, path: ObjectPath<'_>) {
            assert_eq!(path.as_str(), PATH);
            self.0.stopped.send_modify(|count| *count += 1);
            if self.0.hang_unregister {
                std::future::pending::<()>().await;
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn canceled_unregister_uses_the_latest_reason() {
        let (_, bus, server) = fixture(false).await;
        let advertising = Arc::new(Advertisements {
            hang_unregister: true,
            ..Default::default()
        });
        server
            .object_server()
            .at(ADAPTER_PATH, AdvertisingFixture(advertising.clone()))
            .await
            .unwrap();
        let (_released, releases) = watch::channel(false);
        let mut registration = Some(Registration {
            target: target(),
            psm: None,
            manager: proxy(&bus, ":1.1", ADAPTER_PATH, ADVERTISING)
                .await
                .unwrap(),
            released: releases,
            registered: true,
            unregister_reason: None,
            _bus: bus,
            profile: Default::default(),
        });
        let mut stopped = advertising.stopped.subscribe();
        for (count, reason) in [(1, "rename"), (2, "visibility")] {
            tokio::select! {
                result = stopped.wait_for(|stopped| *stopped == count) => { result.unwrap(); },
                _ = unregister(&mut registration, reason) => panic!("unregister finished before cancellation"),
            }
            assert_eq!(
                registration.as_ref().unwrap().unregister_reason,
                Some(reason)
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn receive_recovers_after_scan_toggle_and_adapter_power_cycle() {
        let (controller, bus, _adapter) = fixture(false).await;
        let (configuration, configured) =
            watch::channel(controller.store.load("ignored".into()).unwrap());
        configuration.send_modify(|state| {
            state.features.push("quick-share".into());
            state.quick_share_visibility = "everyone-temporary".into();
            state.quick_share_visible_until = now() + 600;
        });
        let (_ids, ids) = watch::channel(*b"Test");
        let (_sightings, sightings) = watch::channel(0);
        let mut input = Input {
            store: controller.store.clone(),
            ids,
            sightings,
            salt: [1; 16],
            token: [2; 2],
            token_id: *b"Test",
            profile: Default::default(),
            incoming: mpsc::channel(4).0,
            limit: IncomingLimit::new(4),
        };
        let target = target();
        let (snapshot, selected) = watch::channel(Snapshot {
            owner: Some(target.owner),
            adapter: Some(target.adapter),
            powered_adapters: Some(HashSet::from([ADAPTER_PATH.into()])),
            ..Default::default()
        });
        let advertising = Arc::new(Advertisements::default());
        let servers = Arc::new(Mutex::new(Vec::new()));
        let (changes, rejected) = (Changes::default(), Default::default());
        let work = async {
            let mut receiver = Receiver::new(&mut input, &bus);
            receiver
                .run(configured, selected, &changes, &rejected, || async {
                    let (client, server) = zbus::connection::socket::Channel::pair();
                    let guid = zbus::Guid::generate();
                    let server =
                        zbus::connection::Builder::authenticated_socket(server, guid.clone())
                            .p2p()
                            .serve_at(ADAPTER_PATH, AdvertisingFixture(advertising.clone()))
                            .build()
                            .await?;
                    servers.lock().unwrap().push(server);
                    zbus::connection::Builder::authenticated_socket(client, guid)
                        .p2p()
                        .build()
                        .await
                })
                .await
        };
        let exercise = async {
            let (mut started, mut stopped) = (
                advertising.started.subscribe(),
                advertising.stopped.subscribe(),
            );
            started.wait_for(|count| *count == 1).await.unwrap();
            assert!(*controller.connectable.borrow());
            configuration.send_modify(|state| state.quick_share_bluetooth_scan = false);
            stopped.wait_for(|count| *count == 1).await.unwrap();
            // The temporary window can register again with scanning disabled.
            started.wait_for(|count| *count == 2).await.unwrap();
            assert_eq!(*controller.writes.lock().unwrap(), [true]);
            let mut restored = controller.store.bluetooth_records_changed();
            let mut powered_on = snapshot.borrow().clone();
            powered_on.adapter_generation += 2;
            controller.connectable.send_replace(false);
            snapshot.send_modify(|state| {
                state.adapter = None;
                state.powered_adapters = Some(HashSet::new());
                state.adapter_generation += 1;
            });
            stopped.wait_for(|count| *count == 2).await.unwrap();
            assert!(!*controller.connectable.borrow());
            while has_records(&controller.store) {
                restored.changed().await.unwrap();
            }
            snapshot.send_replace(powered_on);
            started.wait_for(|count| *count == 3).await.unwrap();
            assert!(*controller.connectable.borrow());
            assert!(has_records(&controller.store));
            configuration.send_modify(|state| state.quick_share_visibility = "hidden".into());
            stopped.wait_for(|count| *count == 3).await.unwrap();
            controller
                .connectable
                .subscribe()
                .wait_for(|value| !*value)
                .await
                .unwrap();
            while has_records(&controller.store) {
                restored.changed().await.unwrap();
            }
            assert_eq!(*advertising.started.borrow(), 3);
            let writes = controller.writes.lock().unwrap();
            assert_eq!(writes.iter().filter(|value| **value).count(), 2);
            assert_eq!(writes.last(), Some(&false));
        };
        // The lifecycle completes before the original Register timeout.
        tokio::time::timeout(Duration::from_millis(500), async {
            tokio::select! {
                result = work => panic!("receiver stopped early: {result:?}"),
                _ = exercise => {}
            }
        })
        .await
        .unwrap();
    }
}
