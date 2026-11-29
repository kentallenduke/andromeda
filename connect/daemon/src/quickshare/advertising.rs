//! BLE wake-up is independent of the receive scanner and never changes Powered.
use super::{
    bluetooth::{bounded, proxy, UUID},
    Result,
};
use std::{
    collections::{BTreeMap, HashMap},
    future::poll_fn,
    time::Duration,
};
use tokio::{sync::watch, task::JoinSet};
use zbus::{
    export::futures_core::Stream, fdo, interface, message::Type, Connection, MatchRule,
    MessageStream, OwnedObjectPath, OwnedVariant, Proxy,
};

const PATH: &str = "/org/gnome/Andromeda/Connect/advertisement";
const MANAGER: &str = "org.bluez.LEAdvertisingManager1";
const ADAPTER: &str = "org.bluez.Adapter1";
// rqs_lib hdl/blea.rs, c9ac93f5, GPL-3.0-only.
const SERVICE_DATA: &[u8] = &[
    252, 18, 142, 1, 66, 0, 0, 0, 0, 0, 0, 0, 0, 0, 191, 45, 91, 160, 225, 216, 117, 36, 202, 0,
];
type Interfaces = HashMap<String, HashMap<String, OwnedVariant>>;
struct Advertisement(watch::Sender<()>);
#[interface(name = "org.bluez.LEAdvertisement1")]
impl Advertisement {
    #[zbus(property(emits_changed_signal = "const"), name = "Type")]
    fn kind(&self) -> &str {
        "broadcast"
    }
    #[zbus(property(emits_changed_signal = "const"))]
    fn service_data(&self) -> HashMap<String, zbus::Variant<'static>> {
        HashMap::from([(UUID.into(), zbus::Variant::from(SERVICE_DATA.to_vec()))])
    }
    fn release(&self) {
        self.0.send_replace(());
    }
}
struct Registration {
    owner: String,
    path: String,
    proxy: Proxy<'static>,
}
async fn unregister(registration: &mut Option<Registration>) {
    if let Some(registration) = registration.as_ref() {
        if let Ok(path) = zbus::ObjectPath::try_from(PATH) {
            let _ = bounded(
                registration
                    .proxy
                    .call::<_, _, ()>("UnregisterAdvertisement", &(path,)),
            )
            .await;
        }
    }
    *registration = None;
}
async fn reconcile(bus: &Connection, registration: &mut Option<Registration>) -> Result<()> {
    let dbus = bounded(fdo::DBusProxy::new(bus)).await?;
    let owner = match bounded(dbus.get_name_owner("org.bluez".try_into()?)).await {
        Ok(owner) => owner.to_string(),
        Err(_) => {
            unregister(registration).await;
            return Ok(());
        }
    };
    if registration.as_ref().is_some_and(|r| r.owner != owner) {
        *registration = None;
    }
    let manager = proxy(bus, &owner, "/", "org.freedesktop.DBus.ObjectManager").await?;
    let objects: HashMap<OwnedObjectPath, Interfaces> =
        bounded(manager.call("GetManagedObjects", &())).await?;
    let objects: BTreeMap<_, _> = objects
        .into_iter()
        .map(|(path, interfaces)| (path.to_string(), interfaces))
        .collect();
    let mut next = None;
    for (path, interfaces) in objects {
        if !interfaces.contains_key(MANAGER) || !interfaces.contains_key(ADAPTER) {
            continue;
        }
        let adapter = proxy(bus, &owner, &path, ADAPTER).await?;
        if bounded(adapter.get_property::<bool>("Powered"))
            .await
            .unwrap_or(false)
        {
            next = Some(path.to_string());
            break;
        }
    }
    if registration.as_ref().map(|r| &r.path) == next.as_ref() {
        return Ok(());
    }
    unregister(registration).await;
    if let Some(path) = next {
        let proxy = proxy(bus, &owner, &path, MANAGER).await?;
        // Retain cleanup ownership before awaiting the reply.
        *registration = Some(Registration {
            owner,
            path,
            proxy: proxy.clone(),
        });
        if bounded(proxy.call::<_, _, ()>(
            "RegisterAdvertisement",
            &(
                zbus::ObjectPath::try_from(PATH)?,
                HashMap::<String, OwnedVariant>::new(),
            ),
        ))
        .await
        .is_err()
        {
            unregister(registration).await;
        }
    }
    Ok(())
}
async fn connected(
    bus: &Connection,
    discovering: &mut watch::Receiver<bool>,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<()> {
    let (refresh, mut refreshes) = watch::channel(());
    let (released, mut releases) = watch::channel(());
    bus.object_server()
        .at(PATH, Advertisement(released))
        .await?;
    let mut tasks = JoinSet::new();
    let mut registration = None;
    let work = async {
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
            tasks.spawn(async move {
                while let Some(Ok(message)) =
                    poll_fn(|cx| std::pin::Pin::new(&mut stream).poll_next(cx)).await
                {
                    let relevant = if member == "PropertiesChanged" {
                        message
                            .body()
                            .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()
                            .is_ok_and(|(_, properties, invalidated)| {
                                properties.contains_key("Powered")
                                    || invalidated.iter().any(|s| s == "Powered")
                            })
                    } else if member == "InterfacesAdded" {
                        message
                            .body()
                            .deserialize::<(OwnedObjectPath, Interfaces)>()
                            .is_ok_and(|(_, interfaces)| {
                                interfaces.contains_key(ADAPTER) || interfaces.contains_key(MANAGER)
                            })
                    } else if member == "InterfacesRemoved" {
                        message
                            .body()
                            .deserialize::<(OwnedObjectPath, Vec<String>)>()
                            .is_ok_and(|(_, interfaces)| {
                                interfaces.iter().any(|s| s == ADAPTER || s == MANAGER)
                            })
                    } else {
                        true
                    };
                    if relevant {
                        refresh.send_replace(());
                    }
                }
            });
        }
        loop {
            let _ = reconcile(bus, &mut registration).await;
            tokio::select! {
                result = refreshes.changed() => { result?; },
                result = releases.changed() => { result?; registration = None; },
                _ = tasks.join_next() => return Err("Bluetooth advertisement watch ended".into()),
            }
        }
    };
    let result = tokio::select! {
        biased;
        _ = discovering.changed() => Ok(()),
        _ = shutdown.changed() => Ok(()),
        result = work => result,
    };
    // Release already removed it in BlueZ, including a release received while
    // an in-flight operation was being canceled.
    if releases.has_changed().unwrap_or(false) {
        registration = None;
    }
    unregister(&mut registration).await;
    bus.object_server().remove::<Advertisement, _>(PATH).await?;
    result
}
pub(super) async fn run(
    mut discovering: watch::Receiver<bool>,
    mut shutdown: watch::Receiver<bool>,
) {
    loop {
        if *shutdown.borrow() {
            return;
        }
        if *discovering.borrow_and_update() {
            let bus = tokio::select! {
                biased;
                _ = discovering.changed() => continue,
                _ = shutdown.changed() => return,
                bus = bounded(zbus::connection::Builder::system().method_timeout(Duration::from_secs(2)).build()) => bus,
            };
            if let Ok(bus) = bus {
                let changed = connected(&bus, &mut discovering, &mut shutdown)
                    .await
                    .is_ok();
                let _ = bounded(bus.close()).await;
                // Stop/Start may coalesce while Unregister is pending. Re-read
                // the current state instead of waiting for an already-seen Start.
                if changed {
                    continue;
                }
            }
        }
        if *shutdown.borrow() {
            return;
        }
        tokio::select! { _ = shutdown.changed() => return, changed = discovering.changed() => { if changed.is_err() { return; } } }
    }
}
