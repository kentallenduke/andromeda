//! The BlueZ Profile1 listener for incoming RFCOMM connections.
use super::{
    admission::{IncomingLimit, PeerKey},
    bluetooth::{bounded, proxy},
    classic::Incoming,
    link_close::{Cause, Reason},
    rfcomm, Result,
};
use andromeda_connect_quickshare::bluetooth::RFCOMM_UUID;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{mpsc, watch};
use tokio::time::Instant;
use zbus::{fdo, interface, message::Header, Connection, OwnedObjectPath, OwnedVariant};

pub(super) const PATH: &str = "/org/gnome/Andromeda/Connect/profile";
const DISCONNECT_TIMEOUT: Duration = Duration::from_secs(3);
#[derive(Clone)]
pub(super) struct Ready {
    pub bus: Connection,
    pub owner: String,
}
struct Link {
    device: OwnedObjectPath,
    stop: watch::Sender<bool>,
    gate: Arc<tokio::sync::Mutex<()>>,
    close_cause: Cause,
}
#[derive(Default)]
struct Router {
    ready: Option<Ready>,
    adapter: Option<String>,
    advertised_adapter: Option<(String, String)>,
    links: HashMap<u64, Link>,
    serial: u64,
}
#[derive(Clone, Default)]
pub(super) struct Handle {
    router: Arc<Mutex<Router>>,
    pub live_links: rfcomm::Links,
    pub connections: watch::Sender<()>,
}
pub(super) struct Lease {
    handle: Handle,
    id: u64,
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut router) = self.handle.router.lock() {
            router.links.remove(&self.id);
        }
        self.handle.connections.send_replace(());
    }
}
impl Handle {
    pub fn busy(&self) -> bool {
        self.router.lock().is_ok_and(|r| !r.links.is_empty())
    }
    pub fn adapter(&self, adapter: Option<String>) {
        if let Ok(mut router) = self.router.lock() {
            router.adapter = adapter;
        }
    }
    pub fn advertised_adapter(&self, adapter: Option<(String, String)>) {
        if let Ok(mut router) = self.router.lock() {
            router.advertised_adapter = adapter;
        }
    }
    pub fn ready(&self, ready: Ready) {
        if let Ok(mut router) = self.router.lock() {
            router.ready = Some(ready);
        }
    }
    pub fn invalidate(&self) {
        if let Ok(mut router) = self.router.lock() {
            router.ready = None;
            for link in router.links.values() {
                link.stop.send_replace(true);
            }
        }
    }
    pub fn retire_if_idle(&self) -> bool {
        self.router.lock().is_ok_and(|mut router| {
            if !router.links.is_empty() {
                return false;
            }
            router.ready = None;
            true
        })
    }
}
impl Lease {
    pub async fn disconnect(&self, ready: &Ready) {
        let path = self
            .handle
            .router
            .lock()
            .ok()
            .and_then(|r| r.links.get(&self.id).map(|l| l.device.clone()));
        let Some(path) = path else { return };
        let Some(deadline) = Instant::now().checked_add(DISCONNECT_TIMEOUT) else {
            return;
        };
        // BlueZ 5.88 device_profile_disconnected replies after the service
        // disconnect completes and removes the profile's connection. Device1's
        // Connected can stay true for other profiles.
        let disconnect = async {
            let device =
                proxy(&ready.bus, &ready.owner, path.as_str(), "org.bluez.Device1").await?;
            device
                .call::<_, _, ()>("DisconnectProfile", &(RFCOMM_UUID,))
                .await?;
            Result::Ok(())
        };
        let acknowledged = matches!(
            tokio::time::timeout_at(deadline, disconnect).await,
            Ok(Ok(()))
        );
        if !acknowledged {
            // Give BlueZ time to process the socket shutdown after an error.
            tokio::time::sleep_until(deadline).await;
        }
    }
}
pub(super) struct Profile {
    handle: Handle,
    allowed: Box<dyn Fn() -> bool + Send + Sync>,
    incoming: mpsc::Sender<Incoming>,
    limit: IncomingLimit,
    released: watch::Sender<()>,
}
impl Profile {
    pub fn new(
        handle: Handle,
        allowed: impl Fn() -> bool + Send + Sync + 'static,
        incoming: mpsc::Sender<Incoming>,
        limit: IncomingLimit,
        released: watch::Sender<()>,
    ) -> Self {
        Self {
            handle,
            allowed: Box::new(allowed),
            incoming,
            limit,
            released,
        }
    }
    async fn authorize(bus: &Connection, header: &Header<'_>) -> fdo::Result<String> {
        let dbus = bounded(fdo::DBusProxy::new(bus))
            .await
            .map_err(|_| denied())?;
        let owner = bounded(dbus.get_name_owner("org.bluez".try_into().map_err(|_| denied())?))
            .await
            .map_err(|_| denied())?;
        if header.sender().map(|s| s.as_str()) != Some(owner.as_str()) {
            return Err(denied());
        }
        Ok(owner.to_string())
    }
    pub(super) fn route(
        &self,
        owner: &str,
        device: OwnedObjectPath,
        fd: rfcomm::Socket,
    ) -> fdo::Result<()> {
        let mut router = self.handle.router.lock().map_err(|_| denied())?;
        let ready = router
            .ready
            .as_ref()
            .filter(|r| r.owner == owner)
            .cloned()
            .ok_or_else(denied)?;
        let adapter = router
            .advertised_adapter
            .as_ref()
            .filter(|(advertising_owner, _)| advertising_owner == owner)
            .map(|(_, path)| path)
            .or(router.adapter.as_ref());
        if !(self.allowed)()
            || !adapter.is_some_and(|a| device.as_str().starts_with(&format!("{a}/")))
        {
            return Err(fdo::Error::Failed("Bluetooth listener inactive".into()));
        }
        let gate = router
            .links
            .values()
            .find(|link| link.device == device)
            .map(|link| link.gate.clone())
            .unwrap_or_default();
        let guard = gate.clone().try_lock_owned().map_err(|_| denied())?;
        // BlueZ encodes the remote Bluetooth address in the final component
        // (dev_XX_XX_XX_XX_XX_XX), independent of the local adapter.
        let address = device.as_str().rsplit('/').next().ok_or_else(denied)?;
        let (pending, permit) = self
            .limit
            .try_acquire(PeerKey::Bluetooth(address.into()))
            .ok_or_else(|| {
                fdo::Error::LimitsExceeded("inbound transfer temporarily unavailable".into())
            })?;
        let stream = fd.stream().map_err(|_| invalid_socket())?;
        let id = router.serial.checked_add(1).ok_or_else(denied)?;
        router.serial = id;
        let (stop, stopped) = watch::channel(false);
        router.links.insert(
            id,
            Link {
                device,
                stop,
                gate,
                close_cause: stream.close_cause(),
            },
        );
        let lease = Arc::new(Lease {
            handle: self.handle.clone(),
            id,
        });
        // Drop the lock before any error can drop the lease.
        drop(router);
        let stream = stream
            .track_link(self.handle.live_links.opened())
            .own_device(lease.clone(), guard, ready);
        self.incoming
            .try_send(Incoming {
                stream,
                permit,
                pending,
                stopped,
                lease,
            })
            .map_err(|_| fdo::Error::LimitsExceeded("inbound queue full".into()))
    }
}
fn denied() -> fdo::Error {
    fdo::Error::AccessDenied("BlueZ caller and active profile required".into())
}
fn invalid_socket() -> fdo::Error {
    fdo::Error::Failed("invalid Bluetooth socket".into())
}
#[interface(name = "org.bluez.Profile1")]
impl Profile {
    async fn new_connection(
        &self,
        device: OwnedObjectPath,
        fd: zbus::OwnedFd,
        _props: HashMap<String, OwnedVariant>,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] bus: &Connection,
    ) -> fdo::Result<()> {
        let fd = rfcomm::Socket::from(fd);
        let owner = Self::authorize(bus, &header).await?;
        self.route(&owner, device, fd)
    }
    async fn request_disconnection(
        &self,
        device: OwnedObjectPath,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] bus: &Connection,
    ) -> fdo::Result<()> {
        Self::authorize(bus, &header).await?;
        for link in self
            .handle
            .router
            .lock()
            .map_err(|_| denied())?
            .links
            .values()
            .filter(|l| l.device == device && !*l.stop.borrow())
        {
            link.close_cause.record(Reason::PeerDisconnect);
            link.stop.send_replace(true);
        }
        Ok(())
    }
    async fn release(
        &self,
        #[zbus(header)] header: Header<'_>,
        #[zbus(connection)] bus: &Connection,
    ) -> fdo::Result<()> {
        Self::authorize(bus, &header).await?;
        self.handle.invalidate();
        self.released.send_replace(());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        os::fd::OwnedFd,
        sync::atomic::{AtomicBool, Ordering},
    };
    use tokio::io::AsyncReadExt;
    const A: &str = "/org/bluez/hci0/a";
    const B: &str = "/org/bluez/hci0/b";
    struct Bus;
    #[interface(name = "org.freedesktop.DBus")]
    impl Bus {
        fn get_name_owner(&self, _name: &str) -> &str {
            ":1.1"
        }
    }
    async fn bus() -> (Connection, Connection) {
        let (a, b) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(b, guid.clone())
            .p2p()
            .serve_at("/org/freedesktop/DBus", Bus)
            .build()
            .await
            .unwrap();
        let client = zbus::connection::Builder::authenticated_socket(a, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        (client, server)
    }
    fn fd() -> (zbus::OwnedFd, std::os::unix::net::UnixStream) {
        let (a, b) = std::os::unix::net::UnixStream::pair().unwrap();
        (OwnedFd::from(a).into(), b)
    }
    #[tokio::test(start_paused = true)]
    async fn callbacks_require_current_bluez_owner_and_disconnect_exact_device() {
        let (bus, _server) = bus().await;
        let handle = Handle::default();
        let count = handle.live_links.subscribe();
        handle.ready(Ready {
            bus: bus.clone(),
            owner: ":1.1".into(),
        });
        handle.adapter(Some("/org/bluez/hci0".into()));
        let (incoming, mut receives) = mpsc::channel(4);
        let slots = IncomingLimit::new(4);
        let allowed = Arc::new(AtomicBool::new(true));
        let gate = allowed.clone();
        let profile = Profile::new(
            handle.clone(),
            move || gate.load(Ordering::Relaxed),
            incoming,
            slots.clone(),
            watch::channel(()).0,
        );
        for sender in [":1.2", ":1.1"] {
            let message = zbus::Message::method_call(PATH, "NewConnection")
                .sender(sender)
                .build(&())
                .unwrap();
            let result = profile
                .new_connection(
                    A.try_into().unwrap(),
                    fd().0,
                    HashMap::new(),
                    message.header(),
                    &bus,
                )
                .await;
            assert_eq!(result.is_ok(), sender == ":1.1");
        }
        let inbound = receives.recv().await.unwrap();
        assert_eq!(*count.borrow(), 1);
        assert_eq!(slots.available_permits(), 3);
        assert!(!handle.retire_if_idle());
        assert!(profile
            .route(":1.1", A.try_into().unwrap(), fd().0.into())
            .is_err());
        let message = zbus::Message::method_call(PATH, "RequestDisconnection")
            .sender(":1.1")
            .build(&())
            .unwrap();
        profile
            .request_disconnection(B.try_into().unwrap(), message.header(), &bus)
            .await
            .unwrap();
        assert!(!*inbound.stopped.borrow());
        profile
            .request_disconnection(A.try_into().unwrap(), message.header(), &bus)
            .await
            .unwrap();
        assert!(*inbound.stopped.borrow());

        allowed.store(false, Ordering::Relaxed);
        let (socket, remote) = fd();
        assert!(profile
            .route(":1.1", B.try_into().unwrap(), socket.into())
            .is_err());
        let mut remote = rfcomm::Stream::new(remote.into()).unwrap();
        assert_eq!(remote.read(&mut [0]).await.unwrap(), 0);

        drop(inbound);
        handle
            .connections
            .subscribe()
            .wait_for(|_| !handle.busy())
            .await
            .unwrap();
        assert!(handle.retire_if_idle());
        assert_eq!(*count.borrow(), 0);
        assert_eq!(slots.available_permits(), 4);
    }
}
