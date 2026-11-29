//! Host an ephemeral Wi-Fi AP for one accepted Bluetooth receive.
use super::{
    lan_offer::Listeners,
    upgrade::LanInterface,
    wifi_direct::{
        activate_connection, activated, close_activation_bus, deactivate, drain_cleanup, manager,
        nm_proxy, Failure, Properties, ACTIVATED, ACTIVE, CLEANUP_TIMEOUT, DEACTIVATING, DEVICE,
        DISCONNECTED, WIFI, WIRELESS,
    },
};
use andromeda_connect_quickshare::{bwu, proto::location_nearby_connections as n};
use n::{
    bandwidth_upgrade_negotiation_frame::{
        upgrade_path_info::{Medium, WifiHotspotCredentials},
        UpgradePathInfo,
    },
    connection_request_frame::Medium as RequestMedium,
};
use std::{
    collections::HashMap,
    fs::File,
    future::{poll_fn, Future},
    io::{self, Read},
    pin::Pin,
    sync::{Once, OnceLock},
    time::Duration,
};
use tokio::{
    sync::{oneshot, Notify, Semaphore},
    time::{self, Instant},
};
use zbus::{
    export::futures_core::Stream, fdo, Connection, OwnedObjectPath, OwnedVariant, Proxy, Variant,
};

const WIFI_CAP_AP: u32 = 0x40;
const SHARE_PROTECTED: &str = "org.freedesktop.NetworkManager.wifi.share.protected";
const AP: &str = "org.freedesktop.NetworkManager.AccessPoint";
const FIREWALLD: &str = "org.fedoraproject.FirewallD1";
const FIREWALL_ZONE: &str = "andromeda-quickshare";
const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const INTRO_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const MIN_BYTES: u64 = 8 * 1024 * 1024;
static ENABLED: OnceLock<bool> = OnceLock::new();
static OUTDATED_ZONE_WARNING: Once = Once::new();
static SLOT: Semaphore = Semaphore::const_new(1);
static SHUTDOWN: Notify = Notify::const_new();

pub(crate) fn init() {
    ENABLED.get_or_init(|| {
        std::env::var_os("ANDROMEDA_CONNECT_HOTSPOT").as_deref() != Some("0".as_ref())
    });
}

pub(crate) async fn finish_cleanup() {
    drain_cleanup(&SHUTDOWN, &SLOT).await;
}

pub(super) fn request_id(request: &n::ConnectionRequestFrame, bluetooth: bool) -> Option<String> {
    requested(request, bluetooth, ENABLED.get() == Some(&true))
}

fn requested(
    request: &n::ConnectionRequestFrame,
    bluetooth: bool,
    enabled: bool,
) -> Option<String> {
    (enabled && bluetooth && request.mediums.contains(&RequestMedium::WifiHotspot.into()))
        .then_some(request.endpoint_id.as_ref())
        .flatten()
        .filter(|id| !id.is_empty())
        .cloned()
}

#[derive(Clone, Copy, Default)]
pub(super) enum Lan {
    #[default]
    Unknown,
    NoAddress,
    FirstFailed,
    Available,
}

impl Lan {
    fn allows_hotspot(self) -> bool {
        matches!(self, Self::NoAddress | Self::FirstFailed)
    }
}

pub(super) fn can_check(consented: bool, remaining: u64, untried: bool) -> bool {
    consented && remaining >= MIN_BYTES && untried
}

fn idle_wifi(kind: u32, state: u32, caps: u32) -> bool {
    kind == WIFI && state == DISCONNECTED && caps & WIFI_CAP_AP != 0
}

fn authorized(permission: Option<&str>) -> bool {
    permission == Some("yes")
}

fn credentials() -> io::Result<(String, String)> {
    let mut random = File::open("/dev/urandom")?;
    Ok((
        random_string(&mut random, 12)?,
        random_string(&mut random, 20)?,
    ))
}

fn random_string(random: &mut impl Read, length: usize) -> io::Result<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    // The first 248 byte values cover the 62 letters and digits four times each.
    let mut result = String::with_capacity(length);
    let mut bytes = [0u8; 32];
    while result.len() < length {
        random.read_exact(&mut bytes)?;
        for byte in bytes.into_iter().filter(|&byte| byte < 248) {
            let letter = usize::from(byte)
                .checked_rem(ALPHABET.len())
                .and_then(|index| ALPHABET.get(index))
                .ok_or_else(|| io::Error::other("invalid alphabet"))?;
            result.push(char::from(*letter));
            if result.len() == length {
                break;
            }
        }
    }
    Ok(result)
}

fn check_zone(settings: &HashMap<String, OwnedVariant>) -> Result<(), Failure> {
    let target = settings
        .get("target")
        .and_then(|v| <&str>::try_from(v).ok());
    let forward = settings.get("forward").and_then(|v| bool::try_from(v).ok());
    if target == Some("ACCEPT") || forward == Some(true) {
        OUTDATED_ZONE_WARNING.call_once(|| {
            tracing::warn!(
                "Quick Share hotspot zone is outdated; reinstall it with firewall-cmd --permanent \
                 --delete-zone=andromeda-quickshare and the command in tools/install-connect.sh"
            );
        });
    } else if target.is_some() && forward == Some(false) {
        return Ok(());
    }
    Err(Failure::NoFirewallZone)
}

async fn firewall_zone(bus: &Connection) -> Result<fdo::NameOwnerChangedStream, Failure> {
    let dbus = fdo::DBusProxy::new(bus)
        .await
        .map_err(|_| Failure::NoFirewallZone)?;
    // Watch the service name before looking up the owner. Call the unique owner
    // so a firewall restart can't make this query auto-start or switch services.
    let owners = dbus
        .receive_name_owner_changed_with_args(&[(0, FIREWALLD)])
        .await
        .map_err(|_| Failure::NoFirewallZone)?;
    let name = FIREWALLD.try_into().map_err(|_| Failure::NoFirewallZone)?;
    let owner = dbus
        .get_name_owner(name)
        .await
        .map_err(|_| Failure::NoFirewallZone)?;
    let settings = bus
        .call_method(
            Some(owner.as_str()),
            "/org/fedoraproject/FirewallD1",
            Some("org.fedoraproject.FirewallD1.zone"),
            "getZoneSettings2",
            &(FIREWALL_ZONE,),
        )
        .await
        .and_then(|reply| reply.body().deserialize())
        .map_err(|_| Failure::NoFirewallZone)?;
    check_zone(&settings)?;
    Ok(owners)
}

async fn firewall_gone(owners: &mut fdo::NameOwnerChangedStream) {
    while let Some(change) = poll_fn(|cx| Pin::new(&mut *owners).poll_next(cx)).await {
        if change
            .args()
            .map_or(true, |args| args.old_owner().as_ref().is_some())
        {
            break;
        }
    }
}

fn profile<'a>(ssid: &str, password: &'a str) -> HashMap<&'static str, Properties<'a>> {
    let connection = HashMap::from([
        ("id", Variant::from("Andromeda Quick Share")),
        ("type", Variant::from("802-11-wireless")),
        ("autoconnect", Variant::from(false)),
        ("zone", Variant::from(FIREWALL_ZONE)),
    ]);
    HashMap::from([
        ("connection", connection),
        (
            "802-11-wireless",
            HashMap::from([
                ("ssid", Variant::from(ssid.as_bytes().to_vec())),
                ("mode", Variant::from("ap")),
                ("band", Variant::from("bg")),
            ]),
        ),
        (
            "802-11-wireless-security",
            HashMap::from([
                ("key-mgmt", Variant::from("wpa-psk")),
                ("proto", Variant::from(vec!["rsn"])),
                ("pairwise", Variant::from(vec!["ccmp"])),
                ("psk", Variant::from(password)),
            ]),
        ),
        ("ipv4", HashMap::from([("method", Variant::from("shared"))])),
        ("ipv6", HashMap::from([("method", Variant::from("ignore"))])),
    ])
}

struct Activation {
    manager: Proxy<'static>,
    active: Option<OwnedObjectPath>,
}

impl Activation {
    async fn prepare(&self) -> Result<(OwnedObjectPath, Proxy<'static>, Proxy<'static>), Failure> {
        let device = idle_device(&self.manager).await?;
        let permissions: HashMap<String, String> = self
            .manager
            .call("GetPermissions", &())
            .await
            .map_err(|_| Failure::Unauthorized)?;
        if !authorized(permissions.get(SHARE_PROTECTED).map(String::as_str)) {
            return Err(Failure::Unauthorized);
        }
        Ok(device)
    }

    async fn start(
        &mut self,
        (path, device, wireless): (OwnedObjectPath, Proxy<'static>, Proxy<'static>),
    ) -> Result<(LanInterface, WifiHotspotCredentials), Failure> {
        let (ssid, password) = credentials().map_err(|_| Failure::Activation)?;
        // Recheck the uncached state just before requesting activation.
        if device.get_property::<u32>("State").await != Ok(DISCONNECTED) {
            return Err(Failure::NoDevice);
        }
        let active = activate_connection(&self.manager, &path, profile(&ssid, &password)).await?;
        self.active = Some(active.clone());
        let (name, addresses) =
            activated(&self.manager, &device, &active, |name| !name.is_empty()).await?;
        let nic = addresses
            .into_iter()
            .find_map(|data| {
                let address = <&str>::try_from(data.get("address")?).ok()?.parse().ok()?;
                let prefix = data.get("prefix")?.downcast_ref::<u32>().ok()?;
                if !bwu::valid_v4(address) {
                    return None;
                }
                LanInterface::from_prefix(name.clone(), address, prefix)
            })
            .ok_or(Failure::Activation)?;
        let ap: OwnedObjectPath = wireless
            .get_property("ActiveAccessPoint")
            .await
            .map_err(|_| Failure::Activation)?;
        let ap = nm_proxy(&self.manager, &ap, AP)
            .await
            .map_err(|_| Failure::Activation)?;
        let frequency: u32 = ap
            .get_property("Frequency")
            .await
            .map_err(|_| Failure::Activation)?;
        if !(2412..=2484).contains(&frequency) {
            return Err(Failure::Activation);
        }

        let credentials = WifiHotspotCredentials {
            ssid: Some(ssid),
            password: Some(password),
            port: None,
            gateway: Some(nic.address.to_string()),
            frequency: i32::try_from(frequency).ok(),
        };
        Ok((nic, credentials))
    }

    async fn cleanup(self) {
        let now = Instant::now();
        let deadline = now.checked_add(CLEANUP_TIMEOUT).unwrap_or(now);
        let _ = time::timeout_at(deadline, deactivate(&self.manager, self.active.as_ref())).await;
        close_activation_bus(self.manager, deadline).await;
    }
}

async fn idle_device(
    manager: &Proxy<'_>,
) -> Result<(OwnedObjectPath, Proxy<'static>, Proxy<'static>), Failure> {
    let devices: Vec<OwnedObjectPath> = manager
        .call("GetDevices", &())
        .await
        .map_err(|error| Failure::NoDevice.dbus(error))?;
    for path in devices {
        let Ok(device) = nm_proxy(manager, &path, DEVICE).await else {
            continue;
        };
        let kind = device
            .get_property::<u32>("DeviceType")
            .await
            .unwrap_or_default();
        if kind != WIFI {
            continue;
        }
        let state = device
            .get_property::<u32>("State")
            .await
            .unwrap_or_default();
        let Ok(wireless) = nm_proxy(manager, &path, WIRELESS).await else {
            continue;
        };
        let caps = wireless
            .get_property::<u32>("WirelessCapabilities")
            .await
            .unwrap_or_default();
        if idle_wifi(kind, state, caps) {
            return Ok((path, device, wireless));
        }
    }
    Err(Failure::NoDevice)
}

pub(super) struct Lease {
    lost: oneshot::Receiver<()>,
    _release: oneshot::Sender<()>,
}

impl Lease {
    pub fn is_lost(&mut self) -> bool {
        !matches!(
            self.lost.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        )
    }

    pub async fn lost(&mut self) {
        let _ = (&mut self.lost).await;
    }
}

pub(super) struct Offer {
    pub listeners: Listeners,
    pub path: UpgradePathInfo,
    pub peer_id: String,
    pub lease: Lease,
}

pub(super) type Opening = Pin<Box<dyn Future<Output = Option<Offer>> + Send>>;

pub(super) async fn open(peer_id: String, lan: Lan) -> Option<Offer> {
    let permit = SLOT.try_acquire().ok()?;
    // Where there was no LAN proposal to perform the S3 address check, do it here.
    let lan = if matches!(lan, Lan::Unknown) {
        match super::lan_offer::eligible_interfaces().await {
            Ok(nics) if nics.is_empty() => Lan::NoAddress,
            _ => Lan::Available,
        }
    } else {
        lan
    };
    if !lan.allows_hotspot() {
        return None;
    }
    let (ready, offer) = oneshot::channel();
    let (release, released) = oneshot::channel();
    let (loss, lost) = oneshot::channel();
    tokio::spawn(async move {
        let _permit = permit;
        host(ready, released, loss).await;
    });
    let lease = Lease {
        lost,
        _release: release,
    };
    let (listeners, path) = offer.await.ok()?;
    Some(Offer {
        listeners,
        path,
        peer_id,
        lease,
    })
}

async fn host(
    ready: oneshot::Sender<(Listeners, UpgradePathInfo)>,
    mut released: oneshot::Receiver<()>,
    loss: oneshot::Sender<()>,
) {
    let shutdown = SHUTDOWN.notified();
    tokio::pin!(shutdown);
    let now = Instant::now();
    let deadline = now.checked_add(ACTIVATION_TIMEOUT).unwrap_or(now);
    let manager = tokio::select! {
        biased;
        _ = &mut shutdown => return,
        _ = &mut released => return,
        result = time::timeout_at(deadline, manager()) => match result {
            Ok(Ok(manager)) => manager,
            _ => { tracing::info!("quick share: hotspot: no idle wifi"); return; }
        }
    };
    let mut activation = Activation {
        manager,
        active: None,
    };
    let result = tokio::select! {
        biased;
        _ = &mut shutdown => Ok(()),
        _ = &mut released => Ok(()),
        result = serve(&mut activation, ready, deadline) => result,
    };
    // Wake the session before waiting for D-Bus cleanup.
    drop(loss);
    if let Err(failure) = result {
        let reason = match failure {
            Failure::NoDevice => "no idle wifi",
            Failure::Unauthorized => "not authorized",
            Failure::NoFirewallZone => "no firewall zone",
            _ => "activation failed",
        };
        tracing::info!("quick share: hotspot: {reason}");
    }
    activation.cleanup().await;
}

async fn serve(
    activation: &mut Activation,
    ready: oneshot::Sender<(Listeners, UpgradePathInfo)>,
    deadline: Instant,
) -> Result<(), Failure> {
    let (device, mut firewall_owners) = time::timeout_at(deadline, async {
        let device = activation.prepare().await?;
        let owners = firewall_zone(activation.manager.connection()).await?;
        Ok((device, owners))
    })
    .await
    .unwrap_or(Err(Failure::Activation))?;
    let startup = time::timeout_at(deadline, async {
        let (nic, mut credentials) = activation.start(device).await?;
        let (listeners, port) = Listeners::single(nic).map_err(|_| Failure::Activation)?;
        credentials.port = Some(i32::from(port));
        let path = UpgradePathInfo {
            medium: Some(Medium::WifiHotspot.into()),
            wifi_hotspot_credentials: Some(credentials),
            supports_client_introduction_ack: Some(true),
            supports_disabling_encryption: Some(false),
            ..Default::default()
        };
        let active = nm_proxy(
            &activation.manager,
            activation.active.as_ref().ok_or(Failure::Activation)?,
            ACTIVE,
        )
        .await
        .map_err(|_| Failure::Activation)?;
        let states = active
            .receive_signal("StateChanged")
            .await
            .map_err(|_| Failure::Activation)?;
        let owners = active
            .receive_owner_changed()
            .await
            .map_err(|_| Failure::Activation)?;
        // Subscribe first so a change during the property read is also observed.
        if active.get_property::<u32>("State").await != Ok(ACTIVATED) {
            return Err(Failure::Activation);
        }
        Ok((listeners, path, states, owners))
    });
    let (listeners, path, mut states, mut owners) = tokio::select! {
        biased;
        _ = firewall_gone(&mut firewall_owners) => return Err(Failure::NoFirewallZone),
        result = startup => result.unwrap_or(Err(Failure::Activation))?,
    };
    if ready.send((listeners, path)).is_ok() {
        loop {
            tokio::select! {
                _ = firewall_gone(&mut firewall_owners) => break,
                _ = poll_fn(|cx| Pin::new(&mut owners).poll_next(cx)) => break,
                signal = poll_fn(|cx| Pin::new(&mut states).poll_next(cx)) => {
                    let Some(signal) = signal else { break; };
                    if signal.body().deserialize::<(u32, u32)>().is_ok_and(|(state, _)| state >= DEACTIVATING) {
                        break;
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_requires_hotspot_enabled_and_advertised_over_inbound_bluetooth() {
        let mut request = n::ConnectionRequestFrame {
            endpoint_id: Some("Phon".into()),
            mediums: vec![RequestMedium::WifiHotspot.into()],
            ..Default::default()
        };
        for (enabled, bluetooth, expected) in [
            (true, true, Some("Phon")),
            (false, true, None),
            (true, false, None),
        ] {
            assert_eq!(requested(&request, bluetooth, enabled).as_deref(), expected);
        }
        request.mediums = vec![RequestMedium::WifiLan.into()];
        assert!(requested(&request, true, true).is_none());
    }

    #[test]
    fn session_eligibility_requires_consent_size_lan_fallback_and_one_attempt() {
        for (consent, remaining, lan, untried, expected) in [
            (true, MIN_BYTES, Lan::NoAddress, true, true),
            (true, MIN_BYTES, Lan::FirstFailed, true, true),
            (false, MIN_BYTES, Lan::NoAddress, true, false),
            (true, MIN_BYTES - 1, Lan::NoAddress, true, false),
            (true, MIN_BYTES, Lan::Unknown, true, false),
            (true, MIN_BYTES, Lan::Available, true, false),
            (true, MIN_BYTES, Lan::NoAddress, false, false),
        ] {
            assert_eq!(
                can_check(consent, remaining, untried) && lan.allows_hotspot(),
                expected
            );
        }
    }

    #[tokio::test]
    async fn requires_one_free_hotspot_slot() {
        let permit = SLOT.try_acquire().unwrap();
        assert!(open("Phon".into(), Lan::NoAddress).await.is_none());
        drop(permit);
        assert_eq!(SLOT.available_permits(), 1);
    }

    #[test]
    fn requires_idle_ap_capable_wifi_and_explicit_permission() {
        for (kind, state, caps, expected) in [
            (WIFI, DISCONNECTED, WIFI_CAP_AP, true),
            (1, DISCONNECTED, WIFI_CAP_AP, false),
            (WIFI, 20, WIFI_CAP_AP, false),
            (WIFI, 40, WIFI_CAP_AP, false),
            (WIFI, 100, WIFI_CAP_AP, false),
            (WIFI, DISCONNECTED, 0, false),
        ] {
            assert_eq!(idle_wifi(kind, state, caps), expected);
        }
        assert!(authorized(Some("yes")));
        for permission in [None, Some("no"), Some("auth")] {
            assert!(!authorized(permission));
        }
    }

    #[test]
    fn firewall_requires_filtering_zone_settings() {
        let settings = |target, forward| {
            HashMap::from([
                ("target".into(), OwnedVariant::from(zbus::Str::from(target))),
                ("forward".into(), OwnedVariant::from(forward)),
            ])
        };
        assert!(check_zone(&settings("default", false)).is_ok());
        assert!(check_zone(&settings("DROP", false)).is_ok());
        let mut missing_forward = settings("default", false);
        missing_forward.remove("forward");
        let mut malformed_forward = settings("default", false);
        malformed_forward.insert("forward".into(), OwnedVariant::from(0u32));
        for zone in [
            settings("ACCEPT", false),
            settings("default", true),
            missing_forward,
            malformed_forward,
            HashMap::new(),
        ] {
            assert!(matches!(check_zone(&zone), Err(Failure::NoFirewallZone)));
        }
        let profile = profile("test", "password");
        assert_eq!(
            <&str>::try_from(&profile["connection"]["zone"]).unwrap(),
            FIREWALL_ZONE
        );
    }

    #[test]
    fn shipped_firewall_zone_uses_the_default_target_without_forwarding() {
        let zone = include_str!("../../../../data/firewalld/andromeda-quickshare.xml");
        assert!(!zone.contains("target="));
        assert!(!zone.contains("<forward"));
        assert!(!zone.contains("priority=\"32767\""));
    }

    #[test]
    fn generates_alphanumeric_ssid_and_password_with_rejection_sampling() {
        let (ssid, password) = credentials().unwrap();
        assert_eq!(ssid.len(), 12);
        assert_eq!(password.len(), 20);
        assert!(ssid
            .bytes()
            .chain(password.bytes())
            .all(|b| b.is_ascii_alphanumeric()));
        let bytes = [255, 248, 0, 247]
            .into_iter()
            .chain(std::iter::repeat_n(255, 28))
            .collect::<Vec<_>>();
        assert_eq!(random_string(&mut bytes.as_slice(), 2).unwrap(), "A9");
    }
}
