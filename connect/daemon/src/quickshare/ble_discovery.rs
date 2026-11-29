//! The send scan has its own BlueZ client, independent of the FE2C scan.
use super::{
    bluetooth::{
        bounded, managed_objects, proxy, scan_owner, start_discovery, ScanBackoff, ScanChanges,
        StartError, Warnings,
    },
    discovery::{Candidate, Registry, Target},
    receive::{parse_address, UUID},
    Result,
};
use andromeda_connect_quickshare::{ble, endpoint::EndpointInfo};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    future::poll_fn,
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::{watch, Mutex},
    task::JoinSet,
    time::Instant,
};
use zbus::{
    export::futures_core::Stream, message::Type, Connection, MatchRule, MessageStream,
    OwnedObjectPath, OwnedVariant, Proxy,
};

const ADAPTER: &str = "org.bluez.Adapter1";
const DEVICE: &str = "org.bluez.Device1";
type Properties = HashMap<String, OwnedVariant>;
type Interfaces = HashMap<String, Properties>;

fn candidate(mut properties: Properties, own: [u8; 4]) -> Option<([u8; 4], EndpointInfo, [u8; 6])> {
    let data: HashMap<String, OwnedVariant> = properties.remove("ServiceData")?.try_into().ok()?;
    let (_, value) = data
        .into_iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(UUID))?;
    let bytes = Vec::<u8>::try_from(value).ok()?;
    let advert = ble::decode(&bytes).ok()?;
    let address = advert.address?;
    if advert.endpoint_id == own {
        return None;
    }
    let info = EndpointInfo::decode(advert.endpoint_info).ok()?;
    Some((advert.endpoint_id, info, address))
}
fn scan_candidates(
    local: [u8; 6],
    adverts: impl Iterator<Item = ([u8; 4], EndpointInfo, [u8; 6])>,
) -> (BTreeMap<[u8; 4], Candidate>, HashSet<[u8; 4]>) {
    let mut peers = HashMap::new();
    let mut found = BTreeMap::new();
    let mut hidden = HashSet::new();
    for (endpoint_id, info, peer) in adverts {
        let seen = peers.entry(endpoint_id).or_insert(Some(peer));
        if *seen != Some(peer) {
            // Keep the id hidden even if another copy of the first advert follows.
            *seen = None;
            found.remove(&endpoint_id);
            hidden.insert(endpoint_id);
            continue;
        }
        match info {
            EndpointInfo::Named(endpoint) if !endpoint.name.is_empty() => {
                found.entry(endpoint_id).or_insert(Candidate {
                    endpoint_id,
                    endpoint,
                    target: Target::Bluetooth { local, peer },
                });
            }
            EndpointInfo::Hidden => {
                hidden.insert(endpoint_id);
            }
            _ => (),
        }
    }
    (found, hidden)
}

struct Scan<'a> {
    bus: &'a Connection,
    discovery_bus: Option<Connection>,
    registry: Arc<Mutex<Registry>>,
    own: watch::Receiver<[u8; 4]>,
    owner: Option<String>,
    active: Option<(String, [u8; 6], Proxy<'static>)>,
    backoff: ScanBackoff,
    warnings: Warnings,
}
impl Scan<'_> {
    async fn stop(&mut self) {
        if let Some((_, _, adapter)) = &self.active {
            if let Err(error) = bounded(adapter.call::<_, _, ()>("StopDiscovery", &())).await {
                self.warnings.once("send", "stop", error.as_ref());
                // Release this client without closing the signal watcher.
                if let Some(bus) = &self.discovery_bus {
                    let _ = bounded(bus.clone().close()).await;
                }
                self.discovery_bus = None;
            }
        }
        self.active = None;
    }
    async fn reconcile(&mut self, changes: &ScanChanges) -> Result<()> {
        let owner = match scan_owner(self.bus).await {
            Ok(owner) => owner,
            Err(error) => {
                self.warnings.once("send", "refresh", error.as_ref());
                self.backoff.read_failed();
                return Ok(());
            }
        };
        if owner != self.owner {
            self.stop().await;
            self.owner = owner;
            self.backoff.reset();
            self.registry
                .lock()
                .await
                .bluetooth(BTreeMap::new(), HashSet::new())?;
        }
        let Some(owner) = self.owner.clone() else {
            return Ok(());
        };
        let snapshot = async {
            let objects: BTreeMap<_, _> = managed_objects(self.bus, &owner)
                .await?
                .into_iter()
                .map(|(path, interfaces)| (path.to_string(), interfaces))
                .collect();
            let mut next = None;
            for (path, interfaces) in &objects {
                let Some(props) = interfaces.get(ADAPTER) else {
                    continue;
                };
                let powered =
                    bool::try_from(props.get("Powered").ok_or("missing adapter Powered")?)?;
                let address = props
                    .get("Address")
                    .and_then(|value| <&str>::try_from(value).ok())
                    .and_then(parse_address);
                if let (true, Some(address)) = (powered, address) {
                    next = Some((path.clone(), address));
                    break;
                }
            }
            Ok::<_, Box<dyn std::error::Error + Send + Sync>>((objects, next))
        };
        let (objects, next) = match snapshot.await {
            Ok(snapshot) => snapshot,
            Err(error) => {
                self.warnings.once("send", "refresh", error.as_ref());
                self.backoff.read_failed();
                return self
                    .registry
                    .lock()
                    .await
                    .bluetooth(BTreeMap::new(), HashSet::new());
            }
        };
        let path = next.as_ref().map(|(path, _)| path.as_str());
        if self.backoff.adapter_changed(path, changes)
            && self
                .active
                .as_ref()
                .is_some_and(|(active, _, _)| Some(active.as_str()) == path)
        {
            // A power cycle invalidated this session even though the path stayed the same.
            self.active = None;
        }
        if self
            .active
            .as_ref()
            .map(|(path, address, _)| (path, address))
            != next.as_ref().map(|(path, address)| (path, address))
        {
            if self.backoff.until.is_some() {
                return Ok(());
            }
            self.stop().await;
            self.registry
                .lock()
                .await
                .bluetooth(BTreeMap::new(), HashSet::new())?;
            if let Some((path, address)) = next {
                let adapter = async {
                    let bus = match &self.discovery_bus {
                        Some(bus) => bus,
                        None => self
                            .discovery_bus
                            .insert(bounded(Connection::system()).await?),
                    };
                    proxy(bus, &owner, &path, ADAPTER).await
                };
                let adapter = match adapter.await {
                    Ok(adapter) => adapter,
                    Err(error) => {
                        self.warnings.once("send", "scan adapter", error.as_ref());
                        self.backoff.failed();
                        return Ok(());
                    }
                };
                let filter = HashMap::from([
                    ("Transport", zbus::Variant::from("le")),
                    ("DuplicateData", zbus::Variant::from(true)),
                ]);
                if let Err(error) =
                    bounded(adapter.call::<_, _, ()>("SetDiscoveryFilter", &(filter,))).await
                {
                    self.warnings.once("send", "filter", error.as_ref());
                    self.backoff.failed();
                    return Ok(());
                }
                // Retain cleanup ownership even if Start's reply is lost or canceled.
                self.active = Some((path, address, adapter.clone()));
                if let Err(StartError {
                    error,
                    may_be_discovering,
                }) = start_discovery(&adapter).await
                {
                    self.warnings.once("send", "start", error.as_ref());
                    if !may_be_discovering {
                        self.active = None;
                    }
                    self.stop().await;
                    self.backoff.failed();
                    return Ok(());
                }
                self.backoff.reset();
                self.warnings.recovered("send");
            }
        }
        let (found, hidden) = if let Some((adapter, local, _)) = &self.active {
            let own = *self.own.borrow_and_update();
            let adverts = objects.into_values().filter_map(|mut interfaces| {
                let properties = interfaces.remove(DEVICE)?;
                if properties
                    .get("Adapter")
                    .and_then(|v| <&zbus::ObjectPath<'_>>::try_from(v).ok())
                    .is_none_or(|p| p.as_str() != adapter)
                {
                    return None;
                }
                candidate(properties, own)
            });
            scan_candidates(*local, adverts)
        } else {
            Default::default()
        };
        self.registry.lock().await.bluetooth(found, hidden)
    }
}
async fn subscribe(
    bus: &Connection,
    tasks: &mut JoinSet<()>,
    dirty: watch::Sender<()>,
    lifecycle: watch::Sender<ScanChanges>,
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
            Some(DEVICE),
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
            std::num::NonZeroUsize::new(64),
        ))
        .await?;
        let dirty = dirty.clone();
        let lifecycle = lifecycle.clone();
        tasks.spawn(async move {
            while let Some(Ok(message)) =
                poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
            {
                let adapter_changed = match member {
                    "InterfacesAdded" => message
                        .body()
                        .deserialize::<(OwnedObjectPath, Interfaces)>()
                        .is_ok_and(|(_, interfaces)| interfaces.contains_key(ADAPTER)),
                    "InterfacesRemoved" => message
                        .body()
                        .deserialize::<(OwnedObjectPath, Vec<String>)>()
                        .is_ok_and(|(_, interfaces)| interfaces.iter().any(|i| i == ADAPTER)),
                    "NameOwnerChanged" => true,
                    _ => arg == Some(ADAPTER),
                };
                let (relevant, powered_off) = if member == "PropertiesChanged" {
                    message
                        .body()
                        .deserialize::<(String, Properties, Vec<String>)>()
                        .map_or((false, false), |(interface, changed, invalidated)| {
                            let names: &[&str] = if interface == DEVICE {
                                &["ServiceData", "Adapter"]
                            } else {
                                &["Powered", "Address"]
                            };
                            let relevant = names.iter().any(|name| {
                                changed.contains_key(*name) || invalidated.iter().any(|v| v == name)
                            });
                            let powered_off = interface == ADAPTER
                                && changed
                                    .get("Powered")
                                    .and_then(|value| bool::try_from(value).ok())
                                    == Some(false);
                            (relevant, powered_off)
                        })
                } else {
                    (true, false)
                };
                if relevant {
                    if adapter_changed {
                        ScanChanges::notify(&lifecycle, &message, powered_off);
                    } else {
                        dirty.send_replace(());
                    }
                }
            }
        });
    }
    Ok(())
}
pub(super) async fn run(
    registry: Arc<Mutex<Registry>>,
    own: watch::Receiver<[u8; 4]>,
    mut stopped: watch::Receiver<bool>,
    active: watch::Sender<Option<bool>>,
) {
    let mut bus = None;
    let setup = async {
        bus = Some(
            bounded(
                zbus::connection::Builder::system()
                    .method_timeout(Duration::from_secs(2))
                    .build(),
            )
            .await?,
        );
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let ready = tokio::select! {
        biased;
        _ = async { if !*stopped.borrow() { let _ = stopped.changed().await; } } => false,
        result = setup => result.is_ok(),
    };
    if ready {
        if let Some(bus) = &bus {
            let mut scan = Scan {
                bus,
                discovery_bus: None,
                registry,
                own,
                owner: None,
                active: None,
                backoff: ScanBackoff::default(),
                warnings: Warnings::default(),
            };
            let mut tasks = JoinSet::new();
            let (dirty, mut changed) = watch::channel(());
            let (lifecycle, mut adapters) = watch::channel(ScanChanges::default());
            let work = async {
                subscribe(bus, &mut tasks, dirty, lifecycle).await?;
                loop {
                    if scan.backoff.until.is_none() {
                        changed.borrow_and_update();
                    }
                    let adapter_changes = adapters.borrow_and_update().clone();
                    if let Err(error) = scan.reconcile(&adapter_changes).await {
                        // Fail only this medium; retry on the next BlueZ change.
                        scan.warnings.once("send", "refresh", error.as_ref());
                        scan.stop().await;
                        scan.registry
                            .lock()
                            .await
                            .bluetooth(BTreeMap::new(), HashSet::new())?;
                    }
                    let ready = Some(scan.active.is_some());
                    active.send_if_modified(|previous| std::mem::replace(previous, ready) != ready);
                    let retry = scan.backoff.until;
                    tokio::select! {
                        result = adapters.changed() => result?,
                        result = changed.changed(), if retry.is_none() => result?,
                        result = scan.own.changed(), if retry.is_none() => result?,
                        _ = tokio::time::sleep_until(retry.unwrap_or_else(Instant::now)), if retry.is_some() => {
                            scan.backoff.until = None;
                        }
                        _ = tasks.join_next() => return Err("BlueZ scan stream ended".into()),
                    }
                }
            };
            let _: Result<()> = tokio::select! {
                biased;
                _ = async { if !*stopped.borrow() { let _ = stopped.changed().await; } } => Ok(()),
                result = work => result,
            };
            scan.stop().await;
            // End this discovery client even if its adapter vanished during the scan.
            if let Some(bus) = scan.discovery_bus.take() {
                let _ = bounded(bus.close()).await;
            }
            let _ = scan
                .registry
                .lock()
                .await
                .bluetooth(BTreeMap::new(), HashSet::new());
            tasks.abort_all();
            while tasks.join_next().await.is_some() {}
        }
    }
    active.send_replace(Some(false));
    if let Some(bus) = bus {
        let _ = bounded(bus.close()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quickshare::{
        bluetooth::tests::{scan_fixture, ScanFixture, PATH},
        discovery,
    };
    use andromeda_connect_quickshare::endpoint::Endpoint;
    use std::sync::atomic::Ordering;

    #[tokio::test(start_paused = true)]
    async fn read_failure_at_retry_arms_the_next_send_scan_attempt() {
        let fixture = Arc::new(ScanFixture::default());
        let (bus, _server) = scan_fixture(fixture.clone()).await;
        let (_own, own) = watch::channel(*b"Self");
        let mut scan = Scan {
            bus: &bus,
            discovery_bus: Some(bus.clone()),
            registry: Arc::new(Mutex::new(Registry::new(discovery::prepare().0))),
            own,
            owner: None,
            active: None,
            backoff: ScanBackoff::default(),
            warnings: Warnings::default(),
        };
        let changes = ScanChanges::default();
        fixture.filter_ready.send_replace(true);
        fixture.fail_start.store(true, Ordering::Relaxed);
        scan.reconcile(&changes).await.unwrap();
        assert!(scan.active.is_none());
        assert_eq!(*fixture.attempts.borrow(), 1);
        let retry = scan.backoff.until.take().unwrap();
        assert_eq!(retry, Instant::now() + Duration::from_secs(5));
        tokio::time::sleep_until(retry).await;

        fixture.hang_snapshot.store(true, Ordering::Relaxed);
        fixture.fail_start.store(false, Ordering::Relaxed);
        scan.reconcile(&changes).await.unwrap();
        assert!(scan.active.is_none());
        assert_eq!(*fixture.attempts.borrow(), 1);
        let retry = scan.backoff.until.take().unwrap();
        assert_eq!(retry, Instant::now() + Duration::from_secs(15));
        tokio::time::sleep_until(retry).await;

        scan.reconcile(&changes).await.unwrap();
        assert_eq!(scan.active.as_ref().unwrap().0, PATH);
        assert!(scan.backoff.until.is_none());
        assert_eq!(*fixture.attempts.borrow(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn failed_snapshot_withdraws_send_destinations_until_the_next_snapshot() {
        let fixture = Arc::new(ScanFixture::default());
        let endpoint = Endpoint {
            name: "Phone".into(),
            kind: 1,
        };
        let info = endpoint.encode_with_salt(&[0; 16]).unwrap();
        let peer_address = [2, 4, 6, 8, 10, 12];
        let advert = ble::encode(*b"Peer", &info, peer_address, [0; 2]).unwrap();
        let adapter = zbus::ObjectPath::try_from(PATH).unwrap();
        *fixture.sighting.lock().unwrap() = Some(HashMap::from([
            (
                "Adapter".into(),
                OwnedVariant::try_from(zbus::Variant::from(adapter)).unwrap(),
            ),
            (
                "ServiceData".into(),
                OwnedVariant::from(HashMap::from([(
                    UUID.to_owned(),
                    zbus::Variant::from(advert),
                )])),
            ),
        ]));
        fixture.filter_ready.send_replace(true);
        let (bus, peer) = scan_fixture(fixture.clone()).await;
        bus.object_server()
            .at(crate::ROOT, zbus::fdo::ObjectManager)
            .await
            .unwrap();
        let manager = Proxy::new(
            &peer,
            "org.test.Nearby",
            crate::ROOT,
            "org.freedesktop.DBus.ObjectManager",
        )
        .await
        .unwrap();
        let destinations = || async {
            let objects: HashMap<OwnedObjectPath, Interfaces> =
                manager.call("GetManagedObjects", &()).await.unwrap();
            objects
                .values()
                .filter_map(|interfaces| interfaces.get("org.gnome.Andromeda.Connect1.Nearby"))
                .map(|properties| String::try_from(properties["Id"].clone()).unwrap())
                .collect::<Vec<_>>()
        };
        let (handle, _, _) = discovery::prepare();
        let (_own, own) = watch::channel(*b"Self");
        let mut scan = Scan {
            bus: &bus,
            discovery_bus: Some(bus.clone()),
            registry: Arc::new(Mutex::new(Registry::new(handle.clone()))),
            own,
            owner: None,
            active: None,
            backoff: ScanBackoff::default(),
            warnings: Warnings::default(),
        };
        let changes = ScanChanges::default();
        let target = Target::Bluetooth {
            local: [0, 17, 34, 51, 68, 85],
            peer: peer_address,
        };

        scan.reconcile(&changes).await.unwrap();
        scan.registry.lock().await.reconcile(&bus).await.unwrap();
        let ids = destinations().await;
        assert_eq!(ids.len(), 1);
        assert_eq!(handle.targets(&ids[0]).unwrap().primary, target);

        fixture.hang_snapshot.store(true, Ordering::Relaxed);
        scan.reconcile(&changes).await.unwrap();
        assert!(handle.targets(&ids[0]).is_err());
        scan.registry.lock().await.reconcile(&bus).await.unwrap();
        assert!(destinations().await.is_empty());
        assert_eq!(scan.active.as_ref().unwrap().0, PATH);
        assert_eq!(
            scan.backoff.until,
            Some(Instant::now() + Duration::from_secs(5))
        );

        scan.reconcile(&changes).await.unwrap();
        scan.registry.lock().await.reconcile(&bus).await.unwrap();
        let ids = destinations().await;
        assert_eq!(ids.len(), 1);
        assert_eq!(handle.targets(&ids[0]).unwrap().primary, target);
        assert_eq!(*fixture.attempts.borrow(), 1);
    }

    #[test]
    fn conflicting_peers_hide_the_endpoint_for_the_scan() {
        let named = || {
            EndpointInfo::Named(Endpoint {
                name: "Phone".into(),
                kind: 1,
            })
        };
        let (found, hidden) = scan_candidates(
            [1; 6],
            [
                (*b"Peer", named(), [2; 6]),
                (*b"Peer", named(), [3; 6]),
                (*b"Peer", named(), [2; 6]),
                (*b"Hide", EndpointInfo::Hidden, [2; 6]),
                (*b"Hide", named(), [3; 6]),
                (*b"Same", named(), [4; 6]),
                (*b"Same", named(), [4; 6]),
            ]
            .into_iter(),
        );
        assert_eq!(found.keys().copied().collect::<Vec<_>>(), [*b"Same"]);
        assert_eq!(hidden, HashSet::from([*b"Peer", *b"Hide"]));
    }

    #[test]
    fn fef3_uses_the_embedded_address_and_sharing_endpoint_info() {
        let endpoint = Endpoint {
            name: "Pixel test receiver".into(),
            kind: 1,
        };
        let info = endpoint.encode_with_salt(&[0; 16]).unwrap();
        let peer = [2, 4, 6, 8, 10, 12];
        let own = *b"Self";
        let properties = |bytes: Vec<u8>| {
            HashMap::from([(
                "ServiceData".into(),
                OwnedVariant::from(HashMap::from([(
                    UUID.to_uppercase(),
                    zbus::Variant::from(bytes),
                )])),
            )])
        };
        let mut named = ble::encode(*b"Peer", &info, peer, [0; 2]).unwrap();
        named.extend_from_slice(&[3, 0, 0x81, 63]);
        named.extend_from_slice(&[0; 63]);
        assert_eq!(named.len(), 131);
        assert_eq!(
            candidate(properties(named.clone()), own),
            Some((*b"Peer", EndpointInfo::Named(endpoint), peer)),
        );
        assert!(candidate(properties(named), *b"Peer").is_none());
        assert!(candidate(properties(b"VSAgABAKBAADAQC1rzsgAIE".to_vec()), own).is_none());

        let mut hidden = vec![0; 17];
        hidden[0] = 0x12;
        let advert = |peer| properties(ble::encode(*b"Hide", &hidden, peer, [0; 2]).unwrap());
        assert_eq!(
            candidate(advert(peer), own),
            Some((*b"Hide", EndpointInfo::Hidden, peer))
        );
        assert!(candidate(advert([0; 6]), own).is_none());
    }
}
