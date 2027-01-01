//! Join the peer's Wi-Fi Direct group through NetworkManager. The dedicated
//! bus connection belongs to the replacement socket's lifetime.
mod netlink;
pub(super) mod station;
pub(crate) mod units;

use super::{bluetooth::proxy, upgrade, Result};
use andromeda_connect_quickshare::{
    bwu,
    proto::location_nearby_connections::{
        self as n,
        bandwidth_upgrade_negotiation_frame::{upgrade_path_info::Medium, UpgradePathInfo},
    },
};
use socket2::{Domain, Protocol, SockRef, Socket, Type};
use std::{
    collections::HashMap,
    future::{poll_fn, Future},
    io,
    net::{Ipv4Addr, Shutdown, SocketAddr, SocketAddrV4},
    num::NonZeroU32,
    pin::Pin,
    sync::{LazyLock, OnceLock},
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    net::{TcpSocket, TcpStream},
    sync::{oneshot, watch, Notify, Semaphore, SemaphorePermit},
    task::JoinSet,
    time::{self, Instant},
};
use zbus::{
    export::futures_core::Stream, fdo, message::Type as MessageType, Connection, MatchRule,
    Message, MessageStream, OwnedObjectPath, OwnedVariant, Proxy, Variant,
};

const NM: &str = "org.freedesktop.NetworkManager";
const ROOT: &str = "/org/freedesktop/NetworkManager";
pub(super) const DEVICE: &str = "org.freedesktop.NetworkManager.Device";
pub(super) const WIRELESS: &str = "org.freedesktop.NetworkManager.Device.Wireless";
pub(super) const ACTIVE: &str = "org.freedesktop.NetworkManager.Connection.Active";
const IP4: &str = "org.freedesktop.NetworkManager.IP4Config";
pub(super) const WIFI: u32 = 2;
const WIFI_CAP_FREQ_5GHZ: u32 = 0x400;
const STATION_FREQUENCIES: &[i32] = &[
    2412, 2417, 2422, 2427, 2432, 2437, 2442, 2447, 2452, 2457, 2462, 2467, 2472, 2484, 5160, 5180,
    5200, 5220, 5240, 5745, 5765, 5785, 5805, 5825,
];
pub(super) const DISCONNECTED: u32 = 30;
pub(super) const ACTIVATED: u32 = 2;
pub(super) const DEACTIVATING: u32 = 3;
const JOIN_TIMEOUT: Duration = Duration::from_secs(30);
const HANDSHAKE_FALLBACK_TIME: Duration = Duration::from_secs(2);
const HOTSPOT_ACTIVATION_CALL_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const CLEANUP_TIMEOUT: Duration = Duration::from_secs(2);
static ENABLED: OnceLock<bool> = OnceLock::new();
static STARTUP_CLEANED: LazyLock<watch::Sender<bool>> = LazyLock::new(|| watch::channel(false).0);
static SLOT: Semaphore = Semaphore::const_new(1);
static SHUTDOWN: Notify = Notify::const_new();

pub(crate) fn init() {
    ENABLED
        .get_or_init(|| enabled_by(std::env::var_os("ANDROMEDA_CONNECT_WIFI_DIRECT").as_deref()));
}

fn enabled_by(value: Option<&std::ffi::OsStr>) -> bool {
    value != Some("0".as_ref())
}

pub(super) fn enabled() -> bool {
    ENABLED.get() == Some(&true)
}

pub(crate) async fn finish_cleanup() {
    SHUTDOWN.notify_one();
    let _ = time::timeout(
        station::CLEANUP_LIMIT.saturating_add(CLEANUP_TIMEOUT.saturating_mul(6)),
        SLOT.acquire(),
    )
    .await;
}

pub(super) async fn drain_cleanup(shutdown: &Notify, slot: &Semaphore) {
    shutdown.notify_one();
    let _ = time::timeout(
        HOTSPOT_ACTIVATION_CALL_TIMEOUT.saturating_add(CLEANUP_TIMEOUT),
        slot.acquire(),
    )
    .await;
}

pub(crate) async fn cleanup_at_startup() {
    station::cleanup_at_startup().await;
    STARTUP_CLEANED.send_replace(true);
}

async fn wait_for_startup_cleanup(cleaned: &watch::Sender<bool>) {
    let _ = cleaned.subscribe().wait_for(|cleaned| *cleaned).await;
}

pub(super) async fn advertise(request: &mut n::OfflineFrame) {
    if enabled() {
        if let Some(station) = direct_request(false).await {
            advertise_password(request, station);
        }
    }
}

// Nearby puts its medium list and metadata only in ConnectionRequest.
fn advertise_password(request: &mut n::OfflineFrame, station: Request) {
    if let Some(request) = request
        .v1
        .as_mut()
        .and_then(|v1| v1.connection_request.as_mut())
    {
        request
            .mediums
            .push(n::connection_request_frame::Medium::WifiDirect.into());
        let metadata = request
            .medium_metadata
            .get_or_insert_with(n::MediumMetadata::default);
        let role = metadata.medium_role.get_or_insert_default();
        role.support_wifi_direct_group_client = Some(true);
        role.support_wifi_direct_group_owner = Some(false);
        metadata.supported_wifi_direct_auth_types =
            vec![n::medium_metadata::WifiDirectAuthType::WifiDirectWithPassword.into()];
        station.add_5_ghz_hint(metadata);
    }
}

pub(super) struct Offer {
    credentials: station::Credentials,
    frequency: i32,
    gateway: SocketAddrV4,
    ack: bool,
    pub(super) plaintext: bool,
}

impl Offer {
    pub(super) fn parse(path: &UpgradePathInfo) -> Option<Self> {
        let credentials = path.wifi_direct_credentials.as_ref()?;
        if path.medium != Some(Medium::WifiDirect.into()) {
            return None;
        }
        let gateway: Ipv4Addr = credentials.gateway.as_deref()?.parse().ok()?;
        let port = u16::try_from(credentials.port?).ok()?;
        let (ssid, password) = (credentials.ssid(), credentials.password());
        let frequency = credentials.frequency();
        let (band, channel) = station_channel(frequency)?;
        if !gateway.is_private()
            || port < 1024
            || !ssid.starts_with("DIRECT-")
            || ssid.len() > 32
            || !(8..=63).contains(&password.len())
            || password.contains('\0')
            || credentials.pin.as_ref().is_some_and(|pin| !pin.is_empty())
        {
            return None;
        }
        Some(Self {
            credentials: station::Credentials {
                ssid: ssid.as_bytes().to_vec(),
                password: password.to_owned(),
                band,
                channel,
            },
            frequency,
            gateway: SocketAddrV4::new(gateway, port),
            ack: path.supports_client_introduction_ack(),
            plaintext: path.supports_disabling_encryption(),
        })
    }
}

fn station_channel(mhz: i32) -> Option<(&'static str, u32)> {
    STATION_FREQUENCIES.contains(&mhz).then(|| match mhz {
        2412..=2472 => ("bg", (mhz.saturating_sub(2407) / 5) as u32),
        2484 => ("bg", 14),
        _ => ("a", (mhz.saturating_sub(5000) / 5) as u32),
    })
}

pub(super) enum AuthType {
    DeviceName,
    Pin,
    SsidPassword,
    None,
}

impl AuthType {
    pub fn offer_label(&self) -> &'static str {
        match self {
            Self::DeviceName => "device-name",
            Self::Pin => "PIN",
            Self::SsidPassword => "password",
            Self::None => "unknown",
        }
    }

    pub fn reply_label(&self) -> &'static str {
        match self {
            Self::DeviceName => "device-name",
            Self::Pin => "pin",
            Self::SsidPassword => "ssid-password",
            Self::None => "none",
        }
    }
}

pub(super) fn auth_type(path: &UpgradePathInfo) -> AuthType {
    let Some(credentials) = &path.wifi_direct_credentials else {
        return AuthType::None;
    };
    if !credentials.ssid().is_empty() || !credentials.password().is_empty() {
        AuthType::SsidPassword
    } else if credentials
        .device_name
        .as_ref()
        .is_some_and(|name| !name.is_empty())
    {
        AuthType::DeviceName
    } else if credentials.pin.as_ref().is_some_and(|pin| !pin.is_empty()) {
        AuthType::Pin
    } else {
        AuthType::None
    }
}

fn permits_destination(source: Ipv4Addr, prefix: u32, gateway: Ipv4Addr) -> bool {
    if !(1..=32).contains(&prefix)
        || source == gateway
        || source.is_unspecified()
        || source.is_loopback()
        || source.is_link_local()
        || source.is_multicast()
        || source.is_broadcast()
        || !gateway.is_private()
    {
        return false;
    }
    let mask = u32::MAX << 32u32.saturating_sub(prefix);
    let source = u32::from(source);
    let gateway = u32::from(gateway);
    let network = source & mask;
    gateway & mask == network
        && (prefix == 31 || (gateway != network && gateway != (network | !mask)))
}

fn station_lease(source: Ipv4Addr, prefix: u32, gateway: Ipv4Addr) -> bool {
    if !(24..=31).contains(&prefix) || !source.is_private() {
        return false;
    }
    // Both endpoints must be usable addresses in the leased subnet.
    permits_destination(source, prefix, gateway) && permits_destination(gateway, prefix, source)
}

#[derive(Clone, Copy)]
pub(super) enum Failure {
    NoDevice,
    Unauthorized,
    NoFirewallZone,
    Activation,
    Connect,
    Helper,
    HelperFailed,
    Interface,
    RouteTableBusy,
    NotIsolated,
    LeaseChanged,
    Backend,
}
impl Failure {
    fn reason(self) -> &'static str {
        match self {
            Self::NoDevice => "no Wi-Fi device",
            Self::Unauthorized => "not authorized",
            Self::NoFirewallZone => "no firewall zone",
            Self::Activation => "activation failed",
            Self::Connect => "connect failed",
            Self::Helper => "helper unavailable",
            Self::HelperFailed => "helper failed",
            Self::Interface => "interface unavailable",
            Self::RouteTableBusy => "route table busy",
            Self::NotIsolated => "not isolated",
            Self::LeaseChanged => "lease changed",
            Self::Backend => "backend",
        }
    }

    fn log(self) {
        tracing::info!("wifi-direct: {}", self.reason());
    }

    pub(super) fn dbus(self, error: zbus::Error) -> Self {
        let denied = match error {
            zbus::Error::FDO(error) => matches!(*error, fdo::Error::AccessDenied(_)),
            zbus::Error::MethodError(name, _, _) => matches!(
                name.as_str(),
                "org.freedesktop.NetworkManager.PermissionDenied"
                    | "org.freedesktop.NetworkManager.Device.PermissionDenied"
                    | "org.freedesktop.NetworkManager.Device.NotAuthorized"
                    | "org.freedesktop.PolicyKit1.Error.NotAuthorized"
            ),
            _ => false,
        };
        if denied {
            Self::Unauthorized
        } else {
            self
        }
    }
}

type JoinResult<T> = std::result::Result<T, Failure>;

pub(super) async fn manager() -> JoinResult<Proxy<'static>> {
    let bus = Connection::system().await.map_err(|_| Failure::NoDevice)?;
    let dbus = fdo::DBusProxy::new(&bus)
        .await
        .map_err(|_| Failure::NoDevice)?;
    // A unique owner prevents auto-start and keeps cleanup on the same service
    // if NetworkManager restarts while the session is using the group.
    let owner = dbus
        .get_name_owner(NM.try_into().map_err(|_| Failure::NoDevice)?)
        .await
        .map_err(|_| Failure::NoDevice)?;
    proxy(&bus, owner.as_str(), ROOT, NM)
        .await
        .map_err(|_| Failure::NoDevice)
}

pub(super) async fn nm_proxy(
    manager: &Proxy<'_>,
    path: &OwnedObjectPath,
    interface: &str,
) -> Result<Proxy<'static>> {
    proxy(
        manager.connection(),
        manager.destination().as_str(),
        path.as_str(),
        interface,
    )
    .await
}

pub(super) fn peer_can_host(request: &n::ConnectionRequestFrame) -> bool {
    request
        .mediums
        .contains(&n::connection_request_frame::Medium::WifiDirect.into())
        && request
            .medium_metadata
            .as_ref()
            .and_then(|metadata| metadata.medium_role)
            .is_some_and(|role| role.support_wifi_direct_group_owner())
}

// Read-only probe for a ConnectionRequest or BWU request. The station join acquires the
// slot and checks the device again if the peer actually offers a group.
async fn request_station(
    cleaned: &watch::Sender<bool>,
    slot: &Semaphore,
    wait_for_cleanup: bool,
) -> Option<(Proxy<'static>, Proxy<'static>)> {
    if wait_for_cleanup {
        wait_for_startup_cleanup(cleaned).await;
    }
    if !*cleaned.borrow() || slot.available_permits() == 0 {
        return None;
    }
    time::timeout(Duration::from_secs(3), async {
        let manager = manager().await.ok()?;
        let wireless = match station::preflight(&manager).await {
            Ok((_, wireless)) => wireless,
            Err(failure @ (Failure::Backend | Failure::RouteTableBusy)) => {
                failure.log();
                return None;
            }
            Err(_) => return None,
        };
        (slot.available_permits() > 0).then_some((manager, wireless))
    })
    .await
    .ok()
    .flatten()
}

#[derive(Clone, Copy)]
pub(super) struct Request {
    pub(super) supports_5_ghz: bool,
    pub(super) ap_frequency: Option<i32>,
}

impl Request {
    fn add_5_ghz_hint(self, metadata: &mut n::MediumMetadata) {
        // The current association proves the channel is usable on this phy,
        // provided the Direct station also accepts it.
        if let Some(frequency) = self.ap_frequency.filter(|&frequency| {
            self.supports_5_ghz && station_channel(frequency).is_some_and(|(band, _)| band == "a")
        }) {
            metadata.supports_5_ghz = Some(true);
            metadata.ap_frequency = Some(frequency);
            metadata.available_channels = Some(n::AvailableChannels {
                channels: vec![frequency],
            });
            metadata.wifi_direct_cli_usable_channels = Some(n::WifiDirectCliUsableChannels {
                channels: vec![frequency],
            });
        }
    }

    pub(super) fn frame(self) -> n::OfflineFrame {
        let mut metadata = n::MediumMetadata {
            supports_5_ghz: Some(self.supports_5_ghz),
            ap_frequency: self.ap_frequency,
            ..Default::default()
        };
        self.add_5_ghz_hint(&mut metadata);
        bwu::request_wifi_direct(metadata)
    }
}

pub(super) async fn direct_request(wait_for_cleanup: bool) -> Option<Request> {
    let (manager, wireless) = request_station(&STARTUP_CLEANED, &SLOT, wait_for_cleanup).await?;
    let station = station::channel_info(&manager, &wireless).await;
    (SLOT.available_permits() > 0).then_some(station)
}

pub(super) async fn device_types() -> HashMap<String, u32> {
    async fn read() -> Result<HashMap<String, u32>> {
        let manager = manager().await.map_err(|error| error.reason())?;
        let devices: Vec<OwnedObjectPath> = manager.call("GetDevices", &()).await?;
        let mut types = HashMap::new();
        for path in devices {
            if let Ok(device) = nm_proxy(&manager, &path, DEVICE).await {
                if let (Ok(name), Ok(kind)) = (
                    device.get_property::<String>("Interface").await,
                    device.get_property::<u32>("DeviceType").await,
                ) {
                    types.insert(name, kind);
                }
            }
        }
        Ok(types)
    }

    time::timeout(Duration::from_secs(2), read())
        .await
        .ok()
        .and_then(std::result::Result::ok)
        .unwrap_or_default()
}

pub(super) type Properties<'a> = HashMap<&'a str, Variant<'a>>;

fn activation_options() -> Properties<'static> {
    HashMap::from([
        ("persist", Variant::from("volatile")),
        ("bind-activation", Variant::from("dbus-client")),
    ])
}

pub(super) async fn activate_connection(
    manager: &Proxy<'_>,
    device: &OwnedObjectPath,
    profile: HashMap<&str, Properties<'_>>,
) -> JoinResult<OwnedObjectPath> {
    Ok(activate_profile(manager, device, profile).await?.1)
}

async fn activate_profile(
    manager: &Proxy<'_>,
    device: &OwnedObjectPath,
    mut profile: HashMap<&str, Properties<'_>>,
) -> JoinResult<(OwnedObjectPath, OwnedObjectPath)> {
    // NetworkManager resolves its caller by UID. Use the same account and keep the
    // profile private even when the user's environment names a different login.
    let mut id = tokio::process::Command::new("/usr/bin/id");
    id.arg("-un").env_clear().kill_on_drop(true);
    let user = time::timeout(CLEANUP_TIMEOUT, id.output())
        .await
        .map_err(|_| Failure::Unauthorized)?
        .map_err(|_| Failure::Unauthorized)?;
    let name = std::str::from_utf8(&user.stdout)
        .ok()
        .and_then(|name| name.strip_suffix('\n'))
        .filter(|name| {
            user.status.success()
                && !name.is_empty()
                && !name.contains(':')
                && !name.chars().any(char::is_control)
        })
        .ok_or(Failure::Unauthorized)?;
    profile
        .get_mut("connection")
        .ok_or(Failure::Activation)?
        .insert("permissions", Variant::from(vec![format!("user:{name}:")]));
    let (profile, active, _result): (
        OwnedObjectPath,
        OwnedObjectPath,
        HashMap<String, OwnedVariant>,
    ) = manager
        .call(
            "AddAndActivateConnection2",
            &(
                profile,
                device,
                OwnedObjectPath::default(),
                activation_options(),
            ),
        )
        .await
        .map_err(|error| Failure::Activation.dbus(error))?;
    Ok((profile, active))
}

pub(super) async fn deactivate(manager: &Proxy<'_>, active: Option<&OwnedObjectPath>) {
    if let Some(active) = active {
        let _: zbus::Result<()> = manager.call("DeactivateConnection", &(active,)).await;
    }
}

pub(super) async fn close_activation_bus(manager: Proxy<'_>, deadline: Instant) {
    // Covers cancellation racing AddAndActivateConnection2's reply as well.
    let _ = time::timeout_at(deadline, manager.connection().clone().close()).await;
}

struct Join {
    manager: Option<Proxy<'static>>,
    controller_profile: Option<(OwnedObjectPath, OwnedObjectPath)>,
    port_profile: Option<(OwnedObjectPath, OwnedObjectPath)>,
    station: Option<station::Interface>,
    stage_failure: Failure,
}

impl Join {
    async fn cleanup(&mut self) {
        let check_table = self.controller_profile.is_some() || self.station.is_some();
        if let Some(manager) = self.manager.take() {
            for (profile, active) in [self.port_profile.take(), self.controller_profile.take()]
                .into_iter()
                .flatten()
            {
                let _ = time::timeout(CLEANUP_TIMEOUT, deactivate(&manager, Some(&active))).await;
                let _ = time::timeout(CLEANUP_TIMEOUT, async {
                    if let Ok(profile) = nm_proxy(
                        &manager,
                        &profile,
                        "org.freedesktop.NetworkManager.Settings.Connection",
                    )
                    .await
                    {
                        let _: zbus::Result<()> = profile.call("Delete", &()).await;
                    }
                })
                .await;
            }
            let now = Instant::now();
            close_activation_bus(manager, now.checked_add(CLEANUP_TIMEOUT).unwrap_or(now)).await;
        }
        if let Some(interface) = self.station.take() {
            interface.cleanup().await;
        }
        if check_table {
            if let Err(failure) = station::check_table().await {
                failure.log();
            }
        }
    }

    async fn connect(&mut self, offer: &Offer) -> JoinResult<(TcpStream, station::LeaseWatch)> {
        wait_for_startup_cleanup(&STARTUP_CLEANED).await;
        let manager = manager().await?;
        self.manager = Some(manager.clone());
        // A slow version probe leaves the full activation window for the join.
        let early_master = station::Helper::enslaves_before_association().await;
        let (lease, mut watch) = time::timeout(
            station::ACTIVATION_TIMEOUT,
            self.join_station(&manager, offer, early_master),
        )
        .await
        .unwrap_or(Err(self.stage_failure))?;
        self.stage_failure = Failure::Connect;
        if upgrade::local_addresses()
            .map_err(|_| Failure::Connect)?
            .contains(&(*offer.gateway.ip()).into())
        {
            return Err(Failure::Connect);
        }
        let stream = tokio::select! {
            biased;
            _ = watch.changed() => return Err(Failure::LeaseChanged),
            result = dial_with_retries(lease, offer.gateway) => result?,
        };
        Ok((stream, watch))
    }

    async fn join_station(
        &mut self,
        manager: &Proxy<'_>,
        offer: &Offer,
        early_master: bool,
    ) -> JoinResult<(station::Lease, station::LeaseWatch)> {
        let (helper, _) = station::preflight(manager).await?;
        let controller_device = if early_master {
            Some(self.activate_controller(manager).await?)
        } else {
            None
        };
        self.stage_failure = Failure::HelperFailed;
        let interface = station::Interface::start(helper, &STARTUP_CLEANED).await;
        let interface = self.station.insert(interface);
        let index = interface.wait_for_add().await?;
        self.stage_failure = Failure::Activation;
        if let Some(home_frequency) = station::ap_frequency(manager, station::INTERFACE).await {
            if home_frequency == offer.frequency {
                tracing::info!("wifi-direct: channel shared");
            } else {
                tracing::info!("wifi-direct: channel split");
            }
        }
        let (path, device) = station::device(manager).await?;

        let controller_device = match controller_device {
            Some(device) => device,
            None => self.activate_controller(manager).await?,
        };
        station::check_backend(manager).await?;
        if station::interface_index(c"aqsd0") != Some(index) {
            return Err(Failure::NotIsolated);
        }
        if early_master {
            station::check_master(index).await?;
        }
        let port = activate_profile(manager, &path, station::profile(&offer.credentials)).await?;
        let active = port.1.clone();
        self.port_profile = Some(port);

        activated(manager, &device, &active, |name| name == station::INTERFACE).await?;
        station::isolated_lease(
            manager,
            &active,
            &path,
            &controller_device,
            index,
            *offer.gateway.ip(),
        )
        .await
    }

    async fn activate_controller(&mut self, manager: &Proxy<'_>) -> JoinResult<OwnedObjectPath> {
        self.stage_failure = Failure::Activation;
        // The active VRF can populate its routing table before the port joins.
        station::check_table().await?;
        let controller = activate_profile(
            manager,
            &OwnedObjectPath::default(),
            station::controller_profile(),
        )
        .await?;
        let controller_active = controller.1.clone();
        self.controller_profile = Some(controller);
        station::controller_device(manager, &controller_active).await
    }
}

pub(super) type AddressData = Vec<HashMap<String, OwnedVariant>>;

fn leased_source(addresses: &AddressData, gateway: Ipv4Addr) -> Option<(Ipv4Addr, u8)> {
    addresses.iter().find_map(|data| {
        let address = <&str>::try_from(data.get("address")?).ok()?.parse().ok()?;
        let prefix = data.get("prefix")?.downcast_ref::<u32>().ok()?;
        station_lease(address, prefix, gateway).then_some((address, prefix as u8))
    })
}

fn activation_property_changed(
    message: &Message,
    active: &OwnedObjectPath,
    device: &OwnedObjectPath,
) -> bool {
    let Ok((interface, changed, invalidated)) =
        message
            .body()
            .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()
    else {
        return false;
    };
    let header = message.header();
    let Some(path) = header.path() else {
        return false;
    };
    let properties: &[&str] = match interface.as_str() {
        ACTIVE if path.as_str() == active.as_str() => &["State", "Ip4Config"],
        DEVICE if path.as_str() == device.as_str() => &["IpInterface"],
        IP4 => &["AddressData"],
        _ => return false,
    };
    properties.iter().any(|name| {
        changed.contains_key(*name) || invalidated.iter().any(|property| property == name)
    })
}

pub(super) async fn activated(
    manager: &Proxy<'_>,
    device: &Proxy<'_>,
    path: &OwnedObjectPath,
    valid_interface: impl Fn(&str) -> bool,
) -> JoinResult<(String, AddressData)> {
    let active = nm_proxy(manager, path, ACTIVE)
        .await
        .map_err(|_| Failure::Activation)?;
    let properties_rule = MatchRule::builder()
        .msg_type(MessageType::Signal)
        .sender(manager.destination().clone())
        .interface("org.freedesktop.DBus.Properties")
        .member("PropertiesChanged")
        .path_namespace(ROOT)
        .build()
        .map_err(|_| Failure::Activation)?;
    let mut states = active
        .receive_signal("StateChanged")
        .await
        .map_err(|error| Failure::Activation.dbus(error))?;
    let mut properties = MessageStream::for_match_rule(properties_rule, manager.connection(), None)
        .await
        .map_err(|error| Failure::Activation.dbus(error))?;
    let (refresh, mut changes) = watch::channel(());
    let (active_path, device_path) = (
        path.clone(),
        OwnedObjectPath::from(device.path().to_owned()),
    );
    let mut drainers = JoinSet::new();
    // Keep draining while D-Bus property calls are in flight. Coalesce signals
    // into a new snapshot, including DHCP updates on a newly published IP4Config.
    drainers.spawn(async move {
        loop {
            tokio::select! {
                signal = poll_fn(|cx| Pin::new(&mut states).poll_next(cx)) => {
                    if signal.is_none() || refresh.send(()).is_err() {
                        break;
                    }
                }
                signal = poll_fn(|cx| Pin::new(&mut properties).poll_next(cx)) => {
                    let Some(Ok(signal)) = signal else { break };
                    if activation_property_changed(&signal, &active_path, &device_path)
                        && refresh.send(()).is_err()
                    {
                        break;
                    }
                }
            }
        }
    });

    // Subscribe before reading so changes during the snapshot trigger a fresh read.
    loop {
        changes.borrow_and_update();
        let state: u32 = active
            .get_property("State")
            .await
            .map_err(|error| Failure::Activation.dbus(error))?;
        if state >= DEACTIVATING {
            return Err(Failure::Activation);
        }
        if state == ACTIVATED {
            let interface: String = device
                .get_property("IpInterface")
                .await
                .map_err(|error| Failure::Activation.dbus(error))?;
            let config: OwnedObjectPath = active
                .get_property("Ip4Config")
                .await
                .map_err(|error| Failure::Activation.dbus(error))?;
            if valid_interface(&interface) && config.as_str() != "/" {
                let config = nm_proxy(manager, &config, IP4)
                    .await
                    .map_err(|_| Failure::Activation)?;
                let addresses: AddressData = config
                    .get_property("AddressData")
                    .await
                    .map_err(|error| Failure::Activation.dbus(error))?;
                if !addresses.is_empty() {
                    return Ok((interface, addresses));
                }
            }
        }
        changes.changed().await.map_err(|_| Failure::Activation)?;
    }
}

async fn dial_with_retries(
    lease: station::Lease,
    destination: SocketAddrV4,
) -> JoinResult<TcpStream> {
    for attempt in 0..3 {
        if attempt > 0 {
            time::sleep(Duration::from_secs(2)).await;
        }
        if let Ok(result @ (Ok(_) | Err(Failure::LeaseChanged))) =
            time::timeout(Duration::from_secs(2), dial(lease, destination)).await
        {
            return result;
        }
    }
    Err(Failure::Connect)
}

fn bound_socket(index: NonZeroU32) -> io::Result<TcpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_nonblocking(true)?;
    socket.bind_device_by_index_v4(Some(index))?;
    Ok(TcpSocket::from_std_stream(socket.into()))
}

async fn dial(lease: station::Lease, destination: SocketAddrV4) -> JoinResult<TcpStream> {
    let socket = bound_socket(lease.index).map_err(|_| Failure::Connect)?;
    socket
        .bind(SocketAddr::V4(SocketAddrV4::new(lease.source, 0)))
        .map_err(|_| Failure::Connect)?;
    if !lease.source_is_current().await {
        return Err(Failure::LeaseChanged);
    }
    socket
        .connect(destination.into())
        .await
        .map_err(|_| Failure::Connect)
}

pub(super) fn prepare(
    offer: Offer,
    id: [u8; 4],
    handshake_deadline: Option<Instant>,
) -> Option<(upgrade::Preparation, watch::Receiver<bool>)> {
    prepare_with(offer, id, handshake_deadline, connect)
}

fn prepare_with<F: Future<Output = ()> + Send + 'static>(
    offer: Offer,
    id: [u8; 4],
    handshake_deadline: Option<Instant>,
    connect: impl FnOnce(
        Offer,
        Instant,
        SemaphorePermit<'static>,
        oneshot::Sender<JoinResult<TcpStream>>,
        oneshot::Receiver<()>,
        watch::Sender<bool>,
    ) -> F,
) -> Option<(upgrade::Preparation, watch::Receiver<bool>)> {
    let now = Instant::now();
    let fallback_deadline = match handshake_deadline {
        Some(deadline) => Some(deadline.checked_sub(HANDSHAKE_FALLBACK_TIME)?),
        None => None,
    };
    if fallback_deadline.is_some_and(|deadline| deadline <= now) {
        return None;
    }
    let permit = SLOT.try_acquire().ok()?;
    let join_deadline = now.checked_add(JOIN_TIMEOUT)?;
    let deadline = fallback_deadline.map_or(join_deadline, |early| early.min(join_deadline));
    let (ready, socket) = oneshot::channel();
    let (lease, released) = oneshot::channel();
    let ack = offer.ack;
    let plaintext = offer.plaintext;
    let (lost, loss) = watch::channel(false);
    tokio::spawn(connect(offer, deadline, permit, ready, released, lost));
    let mut introduction_loss = loss.clone();
    let preparation: upgrade::Preparation = Box::pin(async move {
        let stream = socket.await?.map_err(|failure| failure.reason())?;
        let introduction = upgrade::introduce(
            Box::new(DirectSocket {
                stream,
                _lease: lease,
                loss: introduction_loss.clone(),
            }),
            ack,
            id,
            plaintext,
        );
        tokio::select! {
            biased;
            _ = lease_lost(&mut introduction_loss) => Err(Failure::LeaseChanged.reason().into()),
            result = async {
                match fallback_deadline {
                    Some(deadline) => time::timeout_at(deadline, introduction).await?,
                    None => introduction.await,
                }
            } => result,
        }
    });
    Some((preparation, loss))
}

pub(super) async fn lease_lost(loss: &mut watch::Receiver<bool>) {
    if loss.wait_for(|lost| *lost).await.is_err() {
        std::future::pending::<()>().await;
    }
}

async fn connect(
    offer: Offer,
    deadline: Instant,
    _permit: SemaphorePermit<'static>,
    ready: oneshot::Sender<JoinResult<TcpStream>>,
    mut released: oneshot::Receiver<()>,
    lost: watch::Sender<bool>,
) {
    let mut join = Join {
        manager: None,
        controller_profile: None,
        port_profile: None,
        station: None,
        stage_failure: Failure::NoDevice,
    };
    let shutdown = SHUTDOWN.notified();
    tokio::pin!(shutdown);
    let result = tokio::select! {
        biased;
        _ = &mut shutdown => None,
        _ = &mut released => None,
        result = time::timeout_at(deadline, join.connect(&offer)) => {
            Some(result.unwrap_or(Err(join.stage_failure)))
        }
    };
    let result = result.map(|result| {
        let (stream, watch) = result?;
        // A duplicate lets the watcher wake an I/O poll when it invalidates the lease.
        let shutdown_socket = SockRef::from(&stream)
            .try_clone()
            .map_err(|_| Failure::Connect)?;
        Ok((stream, shutdown_socket, watch))
    });
    if let Some(result) = result {
        match result {
            Ok((stream, shutdown_socket, mut watch)) => {
                tracing::info!("wifi-direct: join (password) ok");
                if ready.send(Ok(stream)).is_ok() {
                    tokio::select! {
                        biased;
                        _ = watch.changed() => {
                            Failure::LeaseChanged.log();
                            lost.send_replace(true);
                            let _ = shutdown_socket.shutdown(Shutdown::Both);
                        },
                        _ = &mut shutdown => {},
                        _ = released => {},
                    }
                }
            }
            Err(failure) => {
                match failure {
                    Failure::RouteTableBusy
                    | Failure::NotIsolated
                    | Failure::LeaseChanged
                    | Failure::Backend => failure.log(),
                    _ => {
                        tracing::info!("wifi-direct: join (password) failed ({})", failure.reason())
                    }
                }
                let _ = ready.send(Err(failure));
            }
        }
    }
    join.cleanup().await;
}

// The same paused transport and handoff as LAN hold this socket. Dropping it
// on introduction error, cancellation or normal completion releases the group.
struct DirectSocket {
    stream: TcpStream,
    _lease: oneshot::Sender<()>,
    loss: watch::Receiver<bool>,
}

impl DirectSocket {
    fn check_lease(&self) -> io::Result<()> {
        if *self.loss.borrow() {
            Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                "wifi-direct: lease changed",
            ))
        } else {
            Ok(())
        }
    }
}
impl AsyncRead for DirectSocket {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        self.check_lease()?;
        Pin::new(&mut self.stream).poll_read(cx, buffer)
    }
}
impl AsyncWrite for DirectSocket {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.check_lease()?;
        Pin::new(&mut self.stream).poll_write(cx, bytes)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use andromeda_connect_quickshare::{endpoint::Endpoint, wire};
    use n::bandwidth_upgrade_negotiation_frame::upgrade_path_info::WifiDirectCredentials;
    use n::connection_request_frame::Medium as RequestMedium;
    use prost::Message;

    #[tokio::test]
    async fn request_station_skips_pending_startup_cleanup() {
        let (cleaned, _) = watch::channel(false);
        let slot = Semaphore::new(1);
        tokio::select! {
            biased;
            station = request_station(&cleaned, &slot, false) => assert!(station.is_none()),
            _ = std::future::ready(()) => panic!("station probe waited for startup cleanup"),
        }
    }

    #[tokio::test]
    async fn request_station_waits_for_startup_cleanup() {
        let (cleaned, _) = watch::channel(false);
        // An occupied slot ends the probe without contacting NetworkManager.
        let slot = Semaphore::new(0);
        let probe = request_station(&cleaned, &slot, true);
        tokio::pin!(probe);
        tokio::select! {
            biased;
            _ = &mut probe => panic!("station probe completed before startup cleanup"),
            _ = std::future::ready(()) => {},
        }
        cleaned.send_replace(true);
        assert!(time::timeout(Duration::from_secs(1), probe)
            .await
            .unwrap()
            .is_none());
    }

    #[test]
    fn plaintext_connection_request_advertises_only_a_usable_5_ghz_station_channel() {
        let endpoint = Endpoint {
            name: "Laptop".into(),
            kind: 3,
        };
        for (supports_5_ghz, ap_frequency, expected) in [
            (true, Some(5220), Some(5220)),
            (true, Some(2437), None),
            (true, None, None),
            (false, Some(5220), None),
            (true, Some(5260), None),
        ] {
            let station = Request {
                supports_5_ghz,
                ap_frequency,
            };
            let mut frame = wire::connection_request(&endpoint, *b"test").unwrap();
            advertise_password(&mut frame, station);

            let metadata = n::MediumMetadata {
                medium_role: Some(n::MediumRole {
                    support_wifi_direct_group_client: Some(true),
                    support_wifi_direct_group_owner: Some(false),
                }),
                supported_wifi_direct_auth_types: vec![
                    n::medium_metadata::WifiDirectAuthType::WifiDirectWithPassword.into(),
                ],
                supports_5_ghz: expected.map(|_| true),
                ap_frequency: expected,
                available_channels: expected.map(|frequency| n::AvailableChannels {
                    channels: vec![frequency],
                }),
                wifi_direct_cli_usable_channels: expected.map(|frequency| {
                    n::WifiDirectCliUsableChannels {
                        channels: vec![frequency],
                    }
                }),
                ..Default::default()
            };
            // The rest of the plaintext frame must match the base request, with
            // no network identifiers, credentials, or other channel lists.
            let decoded = wire::parse_offline(&frame.encode_to_vec()).unwrap();
            let request = decoded.connection_request.as_ref().unwrap();
            let endpoint_info = request.endpoint_info.as_ref().unwrap();
            let salt = endpoint_info[1..17].try_into().unwrap();
            assert_eq!(
                decoded,
                n::V1Frame {
                    r#type: Some(n::v1_frame::FrameType::ConnectionRequest.into()),
                    connection_request: Some(n::ConnectionRequestFrame {
                        endpoint_id: Some("test".into()),
                        endpoint_name: Some(endpoint.name.as_bytes().to_vec()),
                        endpoint_info: Some(endpoint.encode_with_salt(salt).unwrap()),
                        mediums: vec![
                            RequestMedium::WifiLan.into(),
                            RequestMedium::WifiDirect.into()
                        ],
                        medium_metadata: Some(metadata.clone()),
                        ..Default::default()
                    }),
                    ..Default::default()
                }
            );

            let upgrade = station
                .frame()
                .v1
                .unwrap()
                .bandwidth_upgrade_negotiation
                .unwrap()
                .upgrade_path_info
                .unwrap()
                .upgrade_path_request
                .unwrap()
                .medium_meta_data
                .unwrap();
            assert_eq!(upgrade.available_channels, metadata.available_channels);
            assert_eq!(
                upgrade.wifi_direct_cli_usable_channels,
                metadata.wifi_direct_cli_usable_channels
            );
        }
    }

    #[test]
    fn request_requires_both_wifi_direct_and_the_peer_group_owner_role() {
        let mut request = n::ConnectionRequestFrame::default();
        assert!(!peer_can_host(&request));
        request.mediums = vec![n::connection_request_frame::Medium::WifiDirect.into()];
        assert!(!peer_can_host(&request));
        request.medium_metadata = Some(n::MediumMetadata {
            medium_role: Some(n::MediumRole {
                support_wifi_direct_group_client: Some(true),
                support_wifi_direct_group_owner: Some(false),
            }),
            ..Default::default()
        });
        assert!(!peer_can_host(&request));
        request
            .medium_metadata
            .as_mut()
            .unwrap()
            .medium_role
            .as_mut()
            .unwrap()
            .support_wifi_direct_group_owner = Some(true);
        assert!(peer_can_host(&request));
        request.mediums.clear();
        assert!(!peer_can_host(&request));
    }

    fn path(credentials: WifiDirectCredentials) -> UpgradePathInfo {
        UpgradePathInfo {
            medium: Some(Medium::WifiDirect.into()),
            wifi_direct_credentials: Some(credentials),
            supports_client_introduction_ack: Some(true),
            ..Default::default()
        }
    }

    fn credentials() -> WifiDirectCredentials {
        WifiDirectCredentials {
            ssid: Some("DIRECT-test".into()),
            password: Some("test-password".into()),
            port: Some(1024),
            gateway: Some("192.168.49.1".into()),
            frequency: Some(5180),
            ..Default::default()
        }
    }

    #[test]
    fn password_offers_require_valid_byte_lengths_and_non_dfs_frequency() {
        let valid = WifiDirectCredentials {
            ssid: Some(format!("DIRECT-x{}", "🪐".repeat(6))),
            password: Some("a".repeat(63)),
            device_name: None,
            ..credentials()
        };
        let offer = Offer::parse(&path(valid.clone())).unwrap();
        assert!(
            offer.credentials.band == "a"
                && offer.credentials.channel == 36
                && offer.credentials.ssid.len() == 32
                && offer.credentials.password.len() == 63
        );
        let offer = Offer::parse(&path(WifiDirectCredentials {
            ssid: Some("DIRECT-x".into()),
            password: Some("abcdefgh".into()),
            frequency: Some(2412),
            ..valid.clone()
        }))
        .unwrap();
        assert!(offer.credentials.band == "bg" && offer.credentials.channel == 1);
        for ssid in [
            None,
            Some(String::new()),
            Some("Ordinary AP".into()),
            Some("direct-lowercase".into()),
            Some(format!("DIRECT-{}", "a".repeat(26))),
            Some(format!("DIRECT-{}", "🪐".repeat(7))),
        ] {
            assert!(Offer::parse(&path(WifiDirectCredentials {
                ssid,
                ..valid.clone()
            }))
            .is_none());
        }
        for password in [
            None,
            Some("a".repeat(7)),
            Some("a".repeat(64)),
            Some("1234567\0".into()),
        ] {
            assert!(Offer::parse(&path(WifiDirectCredentials {
                password,
                ..valid.clone()
            }))
            .is_none());
        }
        for frequency in [
            None,
            Some(0),
            Some(5170),
            Some(5260),
            Some(5500),
            Some(5845),
            Some(5955),
        ] {
            assert!(Offer::parse(&path(WifiDirectCredentials {
                frequency,
                ..valid.clone()
            }))
            .is_none());
        }
        for gateway in ["10.1.1.1", "172.16.1.1"] {
            assert!(Offer::parse(&path(WifiDirectCredentials {
                gateway: Some(gateway.into()),
                ..valid.clone()
            }))
            .is_some());
        }
        assert!(Offer::parse(&path(WifiDirectCredentials {
            pin: Some("12345678".as_bytes().to_vec()),
            ..valid
        }))
        .is_none());
    }

    #[test]
    fn station_lease_requires_usable_private_addresses_inside_the_leased_subnet() {
        let source = Ipv4Addr::new(192, 168, 49, 10);
        let gateway = Ipv4Addr::new(192, 168, 49, 1);
        for prefix in [24, 25, 26, 27, 28] {
            assert!(station_lease(source, prefix, gateway));
        }
        for prefix in [0, 16, 23, 29, 30, 32, 33] {
            assert!(!station_lease(source, prefix, gateway));
        }
        for invalid in ["192.168.48.10", "192.168.49.0", "192.168.49.255", "8.8.8.8"] {
            assert!(!station_lease(invalid.parse().unwrap(), 24, gateway));
        }
        assert!(station_lease(Ipv4Addr::new(192, 168, 49, 0), 31, gateway));
    }

    #[test]
    fn direct_is_enabled_by_default_and_only_zero_disables_it() {
        assert!(enabled_by(None));
        assert!(enabled_by(Some("1".as_ref())));
        assert!(!enabled_by(Some("0".as_ref())));
    }

    #[test]
    fn device_name_only_offer_is_rejected() {
        let mut legacy = credentials();
        legacy.ssid = None;
        legacy.password = None;
        legacy.device_name = Some(b"Phone".to_vec());
        assert!(Offer::parse(&path(legacy)).is_none());
    }

    #[tokio::test]
    async fn binds_a_socket_to_the_supplied_index() {
        // SAFETY: the name is a NUL-terminated C string.
        let index = NonZeroU32::new(unsafe { libc::if_nametoindex(c"lo".as_ptr()) }).unwrap();
        let socket = match bound_socket(index) {
            // Some test sandboxes filter this option even on a fresh socket.
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => return,
            result => result.unwrap(),
        };
        assert_eq!(
            socket2::SockRef::from(&socket).device().unwrap().as_deref(),
            Some(&b"lo"[..])
        );
    }

    #[tokio::test]
    async fn dropping_a_direct_preparation_releases_the_daemon_wide_slot() {
        let start = || {
            prepare_with(
                Offer::parse(&path(credentials())).unwrap(),
                *b"Test",
                None,
                |_, _, permit, _, released, _| async move {
                    let _ = released.await;
                    drop(permit);
                },
            )
        };
        let pending = start().unwrap();
        assert!(start().is_none());
        drop(pending);
        let permit = time::timeout(Duration::from_secs(1), SLOT.acquire())
            .await
            .unwrap()
            .unwrap();
        drop(permit);
    }
}
