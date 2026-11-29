use super::*;
use std::future::pending;
use std::path::Path;
use tokio::task::JoinHandle;
use zbus::proxy::SignalStream;

pub(in crate::quickshare) const INTERFACE: &str = "aqsd0";
pub(in crate::quickshare) const CONTROLLER: &str = "aqsvrf0";
const DROP_IN: &str = "/etc/NetworkManager/conf.d/50-andromeda-quickshare.conf";
const ORIGIN_KEY: &str = "org.freedesktop.NetworkManager.origin";
const ORIGIN: &str = "andromeda-quickshare";
pub(super) const ADD_UNIT: &str = "andromeda-wifi-direct-add.service";
pub(super) const DEL_UNIT: &str = "andromeda-wifi-direct-del.service";
pub(super) const SYSTEMD: &str = "org.freedesktop.systemd1";
pub(super) const SYSTEMD_PATH: &str = "/org/freedesktop/systemd1";
pub(super) const SYSTEMD_MANAGER: &str = "org.freedesktop.systemd1.Manager";
const SYSTEMD_UNIT: &str = "org.freedesktop.systemd1.Unit";
const ACTION: &str = "io.github.kentallenduke.Andromeda.wifi-direct";
const POLKIT: &str = "org.freedesktop.PolicyKit1";
const SUPPLICANT: &str = "fi.w1.wpa_supplicant1";
const AP: &str = "org.freedesktop.NetworkManager.AccessPoint";
const NETWORK_MANAGER: &str = "/usr/sbin/NetworkManager";
const HELPER: &str = "/usr/libexec/andromeda/andromeda-wifi-direct";
pub(super) const ROUTE_TABLE: u32 = 30561;
const HELPER_TIMEOUT: Duration = Duration::from_secs(10);
const STOP_TIMEOUT: Duration = Duration::from_secs(2);
pub(super) const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(20);
pub(super) const CLEANUP_LIMIT: Duration =
    Duration::from_secs(2 * (HELPER_TIMEOUT.as_secs() + STOP_TIMEOUT.as_secs()));
static UNAVAILABLE_LOGGED: OnceLock<()> = OnceLock::new();

pub(super) struct Credentials {
    pub(super) ssid: Vec<u8>,
    pub(super) password: String,
    pub(super) band: &'static str,
    pub(super) channel: u32,
}

fn connection(
    id: &'static str,
    kind: &'static str,
    interface: &'static str,
) -> Properties<'static> {
    HashMap::from([
        ("id", Variant::from(id)),
        ("type", Variant::from(kind)),
        ("interface-name", Variant::from(interface)),
        ("autoconnect", Variant::from(false)),
        ("zone", Variant::from("drop")),
        ("mdns", Variant::from(0i32)),
        ("llmnr", Variant::from(0i32)),
    ])
}

fn user_data() -> Properties<'static> {
    HashMap::from([("data", Variant::from(HashMap::from([(ORIGIN_KEY, ORIGIN)])))])
}

fn disabled_ip() -> Properties<'static> {
    HashMap::from([("method", Variant::from("disabled"))])
}

pub(super) fn controller_profile() -> HashMap<&'static str, Properties<'static>> {
    HashMap::from([
        (
            "connection",
            connection("Andromeda Quick Share VRF", "vrf", CONTROLLER),
        ),
        ("user", user_data()),
        (
            "vrf",
            HashMap::from([("table", Variant::from(ROUTE_TABLE))]),
        ),
        ("ipv4", disabled_ip()),
        ("ipv6", disabled_ip()),
    ])
}

pub(super) fn profile(credentials: &Credentials) -> HashMap<&str, Properties<'_>> {
    let mut connection = connection("Andromeda Quick Share", "802-11-wireless", INTERFACE);
    connection.extend([
        ("controller", Variant::from(CONTROLLER)),
        ("port-type", Variant::from("vrf")),
    ]);
    HashMap::from([
        ("connection", connection),
        ("user", user_data()),
        (
            "802-11-wireless",
            HashMap::from([
                ("ssid", Variant::from(credentials.ssid.as_slice())),
                ("mode", Variant::from("infrastructure")),
                ("band", Variant::from(credentials.band)),
                ("channel", Variant::from(credentials.channel)),
                // The D-Bus string form of cloned-mac-address.
                ("assigned-mac-address", Variant::from("random")),
            ]),
        ),
        (
            "802-11-wireless-security",
            HashMap::from([
                ("key-mgmt", Variant::from("wpa-psk")),
                ("proto", Variant::from(vec!["rsn"])),
                ("pairwise", Variant::from(vec!["ccmp"])),
                ("group", Variant::from(vec!["ccmp"])),
                ("psk", Variant::from(credentials.password.as_str())),
            ]),
        ),
        (
            "ipv4",
            HashMap::from([
                ("method", Variant::from("auto")),
                ("may-fail", Variant::from(false)),
                ("never-default", Variant::from(true)),
                ("ignore-auto-dns", Variant::from(true)),
                ("ignore-auto-routes", Variant::from(true)),
                ("route-table", Variant::from(ROUTE_TABLE)),
                ("dhcp-send-hostname", Variant::from(false)),
                // The explicit ternary also overrides NM's global default.
                ("dhcp-send-hostname-v2", Variant::from(0i32)),
            ]),
        ),
        ("ipv6", disabled_ip()),
    ])
}

type ActionDescription = (
    String,
    String,
    String,
    String,
    String,
    String,
    u32,
    u32,
    u32,
    HashMap<String, String>,
);

pub(super) async fn authority() -> Result<Proxy<'static>> {
    // The integration fixture provides polkit on its private system bus.
    #[cfg(all(feature = "connect-test", debug_assertions))]
    let bus = Connection::system().await?;
    #[cfg(not(all(feature = "connect-test", debug_assertions)))]
    let bus = zbus::connection::Builder::address("unix:path=/run/dbus/system_bus_socket")
        .build()
        .await?;
    proxy(
        &bus,
        POLKIT,
        "/org/freedesktop/PolicyKit1/Authority",
        "org.freedesktop.PolicyKit1.Authority",
    )
    .await
}

async fn authorized() -> Result<bool> {
    let authority = authority().await?;
    let name = authority
        .connection()
        .unique_name()
        .ok_or("missing bus name")?
        .as_str();
    authority_allows(&authority, name).await
}

async fn authority_allows(authority: &Proxy<'_>, name: &str) -> Result<bool> {
    let actions: Vec<ActionDescription> = authority.call("EnumerateActions", &("",)).await?;
    // pkexec selects the action through the installed executable annotation.
    let installed = actions.iter().find(|action| {
        action
            .9
            .get("org.freedesktop.policykit.exec.path")
            .map(String::as_str)
            == Some(HELPER)
    });
    // All implicit defaults must deny. The installed UID rule supplies the grant.
    if !installed.is_some_and(|action| {
        action.0 == ACTION
            && (action.6, action.7, action.8) == (0, 0, 0)
            && !action
                .9
                .contains_key("org.freedesktop.policykit.exec.argv1")
    }) {
        return Ok(false);
    }
    check_action(authority, name, ACTION).await
}

pub(super) async fn grant_present(authority: &Proxy<'_>) -> Result<bool> {
    let name = authority
        .connection()
        .unique_name()
        .ok_or("missing bus name")?
        .as_str();
    check_action(
        authority,
        name,
        "io.github.kentallenduke.Andromeda.wifi-direct-grant-present",
    )
    .await
}

async fn check_action(authority: &Proxy<'_>, name: &str, action: &str) -> Result<bool> {
    let subject = (
        "system-bus-name",
        HashMap::from([("name", Variant::from(name))]),
    );
    // Polkit resolves the bus name to the daemon's UID, which is also the
    // user units' UID. The installed rule grants by UID even outside a login
    // session. Flags 0 disallow an authentication prompt.
    let (reply,): ((bool, bool, HashMap<String, String>),) = authority
        .call(
            "CheckAuthorization",
            &(subject, action, HashMap::<&str, &str>::new(), 0u32, ""),
        )
        .await?;
    Ok(reply.0 && !reply.1 && !reply.2.contains_key("polkit.temporary_authorization_id"))
}

async fn units_loaded(manager: &Proxy<'_>) -> Result<bool> {
    for name in [ADD_UNIT, DEL_UNIT] {
        let path: OwnedObjectPath = manager.call("LoadUnit", &(name,)).await?;
        let unit = proxy(
            manager.connection(),
            manager.destination().as_str(),
            path.as_str(),
            SYSTEMD_UNIT,
        )
        .await?;
        if unit.get_property::<String>("LoadState").await? != "loaded" {
            return Ok(false);
        }
    }
    Ok(true)
}

async fn wait_for_job(
    signals: &mut SignalStream<'_>,
    job: &OwnedObjectPath,
    unit: &str,
) -> Result<bool> {
    while let Some(message) = poll_fn(|cx| Pin::new(&mut *signals).poll_next(cx)).await {
        let body = message.body();
        let (_, path, name, result): (u32, OwnedObjectPath, &str, &str) = body.deserialize()?;
        if &path == job && name == unit {
            return Ok(result == "done");
        }
    }
    Err("systemd job signal stream closed".into())
}

#[derive(Clone)]
pub(super) struct Helper(Proxy<'static>);

impl Helper {
    async fn available() -> Option<Self> {
        time::timeout(Duration::from_secs(2), Self::connect())
            .await
            .ok()?
            .ok()?
    }

    async fn connect() -> Result<Option<Self>> {
        let bus = Connection::session().await?;
        let manager = proxy(&bus, SYSTEMD, SYSTEMD_PATH, SYSTEMD_MANAGER).await?;
        if !units_loaded(&manager).await? || !authorized().await? {
            return Ok(None);
        }
        // Subscribe belongs to this dedicated connection and ends with it.
        manager.call::<_, _, ()>("Subscribe", &()).await?;
        Ok(Some(Self(manager)))
    }

    pub(super) async fn enslaves_before_association() -> bool {
        #[cfg(all(feature = "connect-test", debug_assertions))]
        let path = std::env::var_os("ANDROMEDA_CONNECT_TEST_WIFI_DIRECT_HELPER")
            .unwrap_or_else(|| HELPER.into());
        #[cfg(not(all(feature = "connect-test", debug_assertions)))]
        let path = HELPER;
        Self::probe_version(path.as_ref()).await
    }

    async fn probe_version(path: &std::ffi::OsStr) -> bool {
        Self::probe_version_with(|| async move {
            tokio::process::Command::new(path)
                .arg("version")
                .env_clear()
                .current_dir("/")
                .kill_on_drop(true)
                .output()
                .await
        })
        .await
    }

    async fn probe_version_with<F: Future<Output = std::io::Result<std::process::Output>>>(
        mut output: impl FnMut() -> F,
    ) -> bool {
        for _ in 0..2 {
            let Ok(Ok(output)) = time::timeout(Duration::from_secs(3), output()).await else {
                continue;
            };
            if output.status.success() {
                if let Some(version) = std::str::from_utf8(&output.stdout)
                    .ok()
                    .and_then(|text| text.trim().parse::<u32>().ok())
                {
                    return version >= 7;
                }
            }
        }
        false
    }

    async fn run(&self, unit: &'static str, cancelled: impl Future<Output = ()>) -> bool {
        let manager = &self.0;
        let Some(deadline) = Instant::now().checked_add(HELPER_TIMEOUT) else {
            return false;
        };
        tokio::pin!(cancelled);
        // Install the match before StartUnit so a fast oneshot's result is queued
        // even if JobRemoved arrives before StartUnit's reply.
        let mut signals = tokio::select! {
            biased;
            _ = &mut cancelled => return false,
            result = time::timeout_at(deadline, manager.receive_signal("JobRemoved")) => {
                let Ok(Ok(signals)) = result else { return false };
                signals
            }
        };
        let mut start_sent = false;
        let result = tokio::select! {
            biased;
            _ = &mut cancelled => None,
            result = time::timeout_at(deadline, async {
                start_sent = true;
                let job: OwnedObjectPath = manager.call("StartUnit", &(unit, "replace")).await?;
                wait_for_job(&mut signals, &job, unit).await
            }) => result.ok().and_then(std::result::Result::ok),
        };
        if result.is_none() && start_sent {
            // CancelJob leaves a started process running. Queue a stop and give
            // it a bounded chance to finish before cleanup runs.
            let _ = time::timeout(STOP_TIMEOUT, async {
                let job: OwnedObjectPath = manager.call("StopUnit", &(unit, "replace")).await?;
                wait_for_job(&mut signals, &job, unit).await
            })
            .await;
        }
        result == Some(true)
    }
}

pub(super) fn interface_index(name: &std::ffi::CStr) -> Option<NonZeroU32> {
    // SAFETY: name is a NUL-terminated C string.
    NonZeroU32::new(unsafe { libc::if_nametoindex(name.as_ptr()) })
}

fn interface_exists() -> bool {
    interface_index(c"aqsd0").is_some()
}

pub(super) async fn cleanup_at_startup() {
    // Only the helper can see an interrupted add's root-owned records.
    if let Some(helper) = Helper::available().await {
        remove(&helper).await;
        if let Err(failure) = check_table().await {
            failure.log();
        }
    }
}

async fn remove(helper: &Helper) {
    let station_present = interface_exists();
    if helper.run(DEL_UNIT, pending()).await {
        if station_present && !interface_exists() {
            tracing::info!("wifi-direct: interface removed");
        }
    } else {
        tracing::warn!("wifi-direct: helper cleanup failed");
    }
}

pub(super) struct Interface {
    helper: Helper,
    add: Option<(oneshot::Sender<()>, JoinHandle<bool>)>,
}

impl Interface {
    pub(super) async fn start(helper: Helper, cleaned: &watch::Sender<bool>) -> Self {
        wait_for_startup_cleanup(cleaned).await;
        let runner = helper.clone();
        let (cancel_add, cancelled) = oneshot::channel();
        let add = tokio::spawn(async move {
            let added = runner
                .run(ADD_UNIT, async {
                    let _ = cancelled.await;
                })
                .await;
            if added {
                tracing::info!("wifi-direct: interface added");
            }
            added
        });
        Self {
            helper,
            add: Some((cancel_add, add)),
        }
    }

    pub(super) async fn wait_for_add(&mut self) -> JoinResult<NonZeroU32> {
        let Some((_, add)) = &mut self.add else {
            return Err(Failure::Interface);
        };
        let result = add.await;
        self.add = None;
        if matches!(result, Ok(true)) {
            interface_index(c"aqsd0").ok_or(Failure::Interface)
        } else {
            Err(Failure::HelperFailed)
        }
    }

    pub(super) async fn cleanup(mut self) {
        if let Some((cancel, add)) = self.add.take() {
            let _ = cancel.send(());
            let _ = add.await;
        }
        remove(&self.helper).await;
    }
}

fn drop_in_allows(text: &str) -> bool {
    text.lines()
        .any(|line| line.trim() == "allowed-connections=origin:andromeda-quickshare")
}

async fn check_drop_in() -> JoinResult<()> {
    #[cfg(all(feature = "connect-test", debug_assertions))]
    let path =
        std::env::var_os("ANDROMEDA_CONNECT_TEST_NM_DROP_IN").unwrap_or_else(|| DROP_IN.into());
    #[cfg(not(all(feature = "connect-test", debug_assertions)))]
    let path = DROP_IN;
    if tokio::fs::read_to_string(path)
        .await
        .is_ok_and(|text| drop_in_allows(&text))
    {
        return Ok(());
    }
    UNAVAILABLE_LOGGED.get_or_init(|| tracing::info!("wifi-direct: helper unavailable"));
    Err(Failure::Helper)
}

fn supplicant_config(text: &str) -> bool {
    let mut device = false;
    for line in text.lines().map(str::trim) {
        if let Some(name) = line
            .strip_prefix('[')
            .and_then(|line| line.strip_suffix(']'))
        {
            device = name == "device" || name.starts_with("device-") || name.starts_with("device.");
        } else if device
            && line.split_once('=').is_some_and(|(key, value)| {
                key.trim() == "wifi.backend" && value.trim() != "wpa_supplicant"
            })
        {
            return false;
        }
    }
    true
}

async fn network_manager_config(command: &str) -> JoinResult<String> {
    let output = time::timeout(
        Duration::from_secs(2),
        tokio::process::Command::new(command)
            .arg("--print-config")
            .env_clear()
            .env("LC_ALL", "C")
            .env("PATH", "/usr/bin:/usr/sbin")
            .current_dir("/")
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| Failure::Backend)?
    .map_err(|_| Failure::Backend)?;
    if !output.status.success() {
        return Err(Failure::Backend);
    }
    String::from_utf8(output.stdout).map_err(|_| Failure::Backend)
}

pub(super) async fn check_backend(manager: &Proxy<'_>) -> JoinResult<()> {
    let config = async {
        #[cfg(all(feature = "connect-test", debug_assertions))]
        if let Some(path) = std::env::var_os("ANDROMEDA_CONNECT_TEST_NM_CONFIG") {
            return tokio::fs::read_to_string(path)
                .await
                .map_err(|_| Failure::Backend);
        }
        network_manager_config(NETWORK_MANAGER).await
    }
    .await?;
    if !supplicant_config(&config) {
        return Err(Failure::Backend);
    }
    check_supplicant_owner(manager.connection()).await
}

async fn check_supplicant_owner(bus: &Connection) -> JoinResult<()> {
    let name = SUPPLICANT.try_into().map_err(|_| Failure::Backend)?;
    fdo::DBusProxy::new(bus)
        .await
        .map_err(|_| Failure::Backend)?
        .get_name_owner(name)
        .await
        .map(|_| ())
        .map_err(|_| Failure::Backend)
}

pub(super) async fn check_table() -> JoinResult<()> {
    if matches!(
        time::timeout(Duration::from_secs(1), netlink::table_empty(ROUTE_TABLE)).await,
        Ok(Ok(true))
    ) {
        Ok(())
    } else {
        Err(Failure::RouteTableBusy)
    }
}

pub(super) async fn preflight(manager: &Proxy<'_>) -> JoinResult<(Helper, Proxy<'static>)> {
    let helper = Helper::available().await.ok_or_else(|| {
        UNAVAILABLE_LOGGED.get_or_init(|| tracing::info!("wifi-direct: helper unavailable"));
        Failure::Helper
    })?;
    check_drop_in().await?;
    check_table().await?;
    if interface_exists() || interface_index(c"aqsvrf0").is_some() {
        return Err(Failure::Interface);
    }
    check_permissions(manager).await?;
    Ok((helper, connected_supplicant(manager).await?))
}

async fn supports_5_ghz(wireless: &Proxy<'_>) -> bool {
    wireless
        .get_property::<u32>("WirelessCapabilities")
        .await
        .is_ok_and(|capabilities| capabilities & WIFI_CAP_FREQ_5GHZ != 0)
}

async fn phy(net: &Path, interface: &str) -> io::Result<Option<u32>> {
    let name = match tokio::fs::read_to_string(net.join(interface).join("phy80211/name")).await {
        Ok(name) => name,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    Ok(name
        .trim_ascii()
        .strip_prefix("phy")
        .filter(|index| index.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|index| index.parse().ok()))
}

async fn device_status() -> Option<String> {
    if cfg!(all(feature = "connect-test", debug_assertions)) {
        let path = std::env::var_os("ANDROMEDA_CONNECT_TEST_NM_DEVICE_STATUS")?;
        return tokio::fs::read_to_string(path).await.ok();
    }
    // Use the same ordering and connected state as the helper's nmcli query.
    let output = tokio::process::Command::new("/usr/bin/nmcli")
        .args([
            "--terse",
            "--escape",
            "no",
            "--fields",
            "DEVICE,TYPE,STATE,DBUS-PATH",
            "device",
            "status",
        ])
        .env_clear()
        .env("LC_ALL", "C")
        .env("PATH", "/usr/bin:/usr/sbin")
        .current_dir("/")
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

async fn home_wireless(manager: &Proxy<'_>, station: Option<&str>) -> Option<Proxy<'static>> {
    let net = Path::new("/sys/class/net");
    #[cfg(all(feature = "connect-test", debug_assertions))]
    let fixture = std::env::var_os("ANDROMEDA_CONNECT_TEST_SYS_CLASS_NET");
    #[cfg(all(feature = "connect-test", debug_assertions))]
    let net = fixture.as_deref().map_or(net, Path::new);
    let station_phy = match station {
        Some(name) => Some(phy(net, name).await.ok()??),
        None => None,
    };
    let status = device_status().await?;
    for (name, path) in status
        .lines()
        .filter_map(|line| line.split_once(":wifi:connected:"))
    {
        let mut bytes = name.bytes();
        if name == INTERFACE
            || name.len() >= libc::IF_NAMESIZE
            || !bytes
                .next()
                .is_some_and(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            || !bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        {
            continue;
        }
        let Some(phy) = phy(net, name).await.ok()? else {
            continue;
        };
        if station_phy.is_some_and(|station_phy| phy != station_phy) {
            continue;
        }
        let path = OwnedObjectPath::try_from(path).ok()?;
        let device = nm_proxy(manager, &path, DEVICE).await.ok()?;
        if device.get_property::<u32>("State").await.ok()? != 100 {
            return None;
        }
        return nm_proxy(manager, &path, WIRELESS).await.ok();
    }
    None
}

async fn active_ap_frequency(manager: &Proxy<'_>, wireless: &Proxy<'_>) -> Option<i32> {
    let path: OwnedObjectPath = wireless.get_property("ActiveAccessPoint").await.ok()?;
    if path.as_str() == "/" {
        return None;
    }
    let ap = nm_proxy(manager, &path, AP).await.ok()?;
    let frequency: u32 = ap.get_property("Frequency").await.ok()?;
    i32::try_from(frequency)
        .ok()
        .filter(|frequency| *frequency > 0)
}

pub(super) async fn ap_frequency(manager: &Proxy<'_>, station: &str) -> Option<i32> {
    time::timeout(Duration::from_secs(1), async {
        let wireless = home_wireless(manager, Some(station)).await?;
        active_ap_frequency(manager, &wireless).await
    })
    .await
    .ok()
    .flatten()
}

pub(super) async fn channel_info(manager: &Proxy<'_>, preflight: &Proxy<'_>) -> Request {
    time::timeout(Duration::from_secs(1), async {
        let home = home_wireless(manager, None).await;
        let ap_frequency = match &home {
            Some(wireless) => active_ap_frequency(manager, wireless).await,
            None => None,
        };
        Request {
            supports_5_ghz: supports_5_ghz(home.as_ref().unwrap_or(preflight)).await,
            ap_frequency,
        }
    })
    .await
    .unwrap_or(Request {
        supports_5_ghz: false,
        ap_frequency: None,
    })
}

async fn connected_supplicant(manager: &Proxy<'_>) -> JoinResult<Proxy<'static>> {
    let devices: Vec<OwnedObjectPath> = manager
        .call("GetDevices", &())
        .await
        .map_err(|error| Failure::NoDevice.dbus(error))?;
    for path in devices {
        if let Ok(device) = nm_proxy(manager, &path, DEVICE).await {
            if device.get_property::<u32>("DeviceType").await == Ok(WIFI)
                && device.get_property::<bool>("Managed").await == Ok(true)
                && device.get_property::<u32>("State").await == Ok(100)
            {
                let name: String = device
                    .get_property("Interface")
                    .await
                    .map_err(|_| Failure::Backend)?;
                if name == INTERFACE {
                    continue;
                }
                check_backend(manager).await?;
                return nm_proxy(manager, &path, WIRELESS)
                    .await
                    .map_err(|_| Failure::NoDevice);
            }
        }
    }
    Err(Failure::NoDevice)
}

pub(super) async fn check_permissions(manager: &Proxy<'_>) -> JoinResult<()> {
    let permissions: HashMap<String, String> = manager
        .call("GetPermissions", &())
        .await
        .map_err(|error| Failure::Unauthorized.dbus(error))?;
    for name in [
        "org.freedesktop.NetworkManager.network-control",
        "org.freedesktop.NetworkManager.settings.modify.own",
    ] {
        if permissions.get(name).map(String::as_str) != Some("yes") {
            return Err(Failure::Unauthorized);
        }
    }
    Ok(())
}

pub(super) async fn device(manager: &Proxy<'_>) -> JoinResult<(OwnedObjectPath, Proxy<'static>)> {
    let rule = MatchRule::builder()
        .msg_type(MessageType::Signal)
        .sender(manager.destination().clone())
        .path_namespace(ROOT)
        .build()
        .map_err(|_| Failure::Activation)?;
    let mut signals = MessageStream::for_match_rule(rule, manager.connection(), None)
        .await
        .map_err(|error| Failure::Activation.dbus(error))?;
    loop {
        if let Ok(path) = manager.call("GetDeviceByIpIface", &(INTERFACE,)).await {
            let device = nm_proxy(manager, &path, DEVICE)
                .await
                .map_err(|_| Failure::Activation)?;
            let state: u32 = device
                .get_property("State")
                .await
                .map_err(|error| Failure::Activation.dbus(error))?;
            if device.get_property::<u32>("DeviceType").await != Ok(WIFI) || state > DISCONNECTED {
                return Err(Failure::Activation);
            }
            if state == DISCONNECTED && device.get_property::<bool>("Managed").await == Ok(true) {
                return Ok((path, device));
            }
        }
        // NetworkManager can publish the device before it is ready to activate.
        // Take another snapshot only after a device lifecycle signal.
        loop {
            let Some(Ok(signal)) = poll_fn(|cx| Pin::new(&mut signals).poll_next(cx)).await else {
                return Err(Failure::Activation);
            };
            let header = signal.header();
            if matches!(
                (
                    header.interface().map(|name| name.as_str()),
                    header.member().map(|name| name.as_str())
                ),
                (Some(NM), Some("DeviceAdded")) | (Some(DEVICE), Some("StateChanged"))
            ) {
                break;
            }
        }
    }
}

pub(super) async fn controller_device(
    manager: &Proxy<'_>,
    path: &OwnedObjectPath,
) -> JoinResult<OwnedObjectPath> {
    let active = nm_proxy(manager, path, ACTIVE)
        .await
        .map_err(|_| Failure::Activation)?;
    let mut changes = active
        .receive_signal("StateChanged")
        .await
        .map_err(|_| Failure::Activation)?;
    loop {
        match active.get_property::<u32>("State").await {
            Ok(ACTIVATED) => break,
            Ok(state) if state < ACTIVATED => {
                if poll_fn(|cx| Pin::new(&mut changes).poll_next(cx))
                    .await
                    .is_none()
                {
                    return Err(Failure::Activation);
                }
            }
            _ => return Err(Failure::Activation),
        }
    }
    let devices: Vec<OwnedObjectPath> = active
        .get_property("Devices")
        .await
        .map_err(|_| Failure::NotIsolated)?;
    let [device] = devices.try_into().map_err(|_| Failure::NotIsolated)?;
    let controller = nm_proxy(manager, &device, DEVICE)
        .await
        .map_err(|_| Failure::NotIsolated)?;
    if !controller
        .get_property::<String>("Interface")
        .await
        .is_ok_and(|name| name == CONTROLLER)
    {
        return Err(Failure::NotIsolated);
    }
    Ok(device)
}

#[derive(Clone, Copy)]
pub(super) struct Lease {
    pub(super) index: NonZeroU32,
    pub(super) source: Ipv4Addr,
    pub(super) prefix: u32,
    pub(super) master: NonZeroU32,
}

impl Lease {
    pub(super) async fn source_is_current(self) -> bool {
        has_vrf_master(self.index, self.master).await
            && matches!(netlink::in_local_table(self.source).await, Ok(false))
            && matches!(
                netlink::has_address(self.index, self.source, self.prefix).await,
                Ok(true)
            )
    }
}

async fn has_vrf_master(index: NonZeroU32, master: NonZeroU32) -> bool {
    matches!(netlink::has_master(index, master).await, Ok(true))
        && matches!(netlink::is_vrf(master, ROUTE_TABLE).await, Ok(true))
}

pub(super) async fn check_master(index: NonZeroU32) -> JoinResult<()> {
    let master = interface_index(c"aqsvrf0").ok_or(Failure::NotIsolated)?;
    if !has_vrf_master(index, master).await {
        return Err(Failure::NotIsolated);
    }
    Ok(())
}

pub(super) async fn isolated_lease(
    manager: &Proxy<'_>,
    active_path: &OwnedObjectPath,
    station_path: &OwnedObjectPath,
    controller: &OwnedObjectPath,
    index: NonZeroU32,
    gateway: Ipv4Addr,
) -> JoinResult<(Lease, LeaseWatch)> {
    let active = nm_proxy(manager, active_path, ACTIVE)
        .await
        .map_err(|_| Failure::NotIsolated)?;
    // Subscribe before reading the final lease so changes during the snapshot
    // are queued. The kernel watch also sees changes before NM reports them.
    let kernel = netlink::LinkWatch::new().map_err(|_| Failure::NotIsolated)?;
    let rule = MatchRule::builder()
        .msg_type(MessageType::Signal)
        .sender(manager.destination().clone())
        .path_namespace(ROOT)
        .build()
        .map_err(|_| Failure::NotIsolated)?;
    let signals = MessageStream::for_match_rule(rule, manager.connection(), None)
        .await
        .map_err(|_| Failure::NotIsolated)?;
    let owner = active
        .receive_owner_changed()
        .await
        .map_err(|_| Failure::NotIsolated)?;
    let config: OwnedObjectPath = active
        .get_property("Ip4Config")
        .await
        .map_err(|_| Failure::NotIsolated)?;
    if !active
        .get_property::<OwnedObjectPath>("Controller")
        .await
        .is_ok_and(|path| &path == controller)
        || active.get_property::<u32>("State").await != Ok(ACTIVATED)
        || config.as_str() == "/"
        || interface_index(c"aqsd0") != Some(index)
    {
        return Err(Failure::NotIsolated);
    }
    let ip4 = nm_proxy(manager, &config, IP4)
        .await
        .map_err(|_| Failure::NotIsolated)?;
    let addresses: AddressData = ip4
        .get_property("AddressData")
        .await
        .map_err(|_| Failure::NotIsolated)?;
    let (source, prefix) = leased_source(&addresses, gateway).ok_or(Failure::NotIsolated)?;
    let lease = Lease {
        index,
        source,
        prefix: u32::from(prefix),
        master: interface_index(c"aqsvrf0").ok_or(Failure::NotIsolated)?,
    };
    if !lease.source_is_current().await {
        return Err(Failure::NotIsolated);
    }
    let watch = LeaseWatch {
        kernel,
        lease,
        signals,
        owner,
        active: active_path.clone(),
        station: station_path.clone(),
        controller: controller.clone(),
        config,
    };
    Ok((lease, watch))
}

pub(super) struct LeaseWatch {
    kernel: netlink::LinkWatch,
    lease: Lease,
    signals: MessageStream,
    owner: zbus::proxy::OwnerChangedStream<'static>,
    active: OwnedObjectPath,
    station: OwnedObjectPath,
    controller: OwnedObjectPath,
    config: OwnedObjectPath,
}

impl LeaseWatch {
    pub(super) async fn changed(&mut self) {
        let Self {
            kernel,
            lease,
            signals,
            owner,
            active,
            station,
            controller,
            config,
        } = self;
        loop {
            tokio::select! {
                _ = kernel.changed(*lease) => return,
                _ = poll_fn(|cx| Pin::new(&mut *owner).poll_next(cx)) => return,
                signal = poll_fn(|cx| Pin::new(&mut *signals).poll_next(cx)) => {
                    let Some(Ok(message)) = signal else { return };
                    if lease_change(&message, active, station, controller, config) {
                        return;
                    }
                }
            }
        }
    }
}

fn lease_change(
    message: &Message,
    active: &OwnedObjectPath,
    station: &OwnedObjectPath,
    controller: &OwnedObjectPath,
    config: &OwnedObjectPath,
) -> bool {
    let header = message.header();
    let Some(path) = header.path() else {
        return false;
    };
    let (path, active, station, controller, config) = (
        path.as_str(),
        active.as_str(),
        station.as_str(),
        controller.as_str(),
        config.as_str(),
    );
    match (
        header.interface().map(|name| name.as_str()),
        header.member().map(|name| name.as_str()),
    ) {
        (Some(ACTIVE), Some("StateChanged")) => return path == active,
        (Some(DEVICE), Some("StateChanged")) => return path == station || path == controller,
        (Some(NM), Some("DeviceRemoved")) => {
            return message
                .body()
                .deserialize::<(OwnedObjectPath,)>()
                .is_ok_and(|(removed,)| {
                    removed.as_str() == station || removed.as_str() == controller
                });
        }
        (Some("org.freedesktop.DBus.Properties"), Some("PropertiesChanged")) => {}
        _ => return false,
    }
    let Ok((interface, changed, invalidated)) =
        message
            .body()
            .deserialize::<(String, HashMap<String, OwnedVariant>, Vec<String>)>()
    else {
        return false;
    };
    let properties: &[&str] = match interface.as_str() {
        ACTIVE if path == active => &["State", "Ip4Config", "Controller", "Master"],
        DEVICE if path == station => &[
            "State",
            "IpInterface",
            "Interface",
            "InterfaceFlags",
            "Ip4Config",
        ],
        DEVICE if path == controller => &["State", "Interface", "InterfaceFlags", "Ports"],
        WIRELESS if path == station => &["ActiveAccessPoint"],
        IP4 if path == config => &["AddressData", "Addresses"],
        _ => return false,
    };
    properties
        .iter()
        .any(|name| changed.contains_key(*name) || invalidated.iter().any(|key| key == name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::{self, OpenOptions},
        io::Write,
        path::{Path, PathBuf},
    };

    #[tokio::test]
    async fn helper_version_probe_retries_failures_and_falls_back() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "andromeda-helper-version-{}",
            crate::state::random_id().unwrap()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("helper");
        let calls = dir.join("helper.calls");
        assert!(!Helper::probe_version(path.as_os_str()).await);

        for (body, early_master, attempts) in [
            ("printf '6\\n'", false, "version\n"),
            ("printf '7\\n'", true, "version\n"),
            (
                "[ \"$(cat \"$0.calls\")\" != version ] && printf '7\\n'",
                true,
                "version\nversion\n",
            ),
        ] {
            fs::write(&calls, "").unwrap();
            fs::write(
                &path,
                format!("#!/bin/sh\nprintf '%s\\n' \"$1\" >> \"$0.calls\"\n{body}\n"),
            )
            .unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(Helper::probe_version(path.as_os_str()).await, early_master);
            assert_eq!(fs::read_to_string(&calls).unwrap(), attempts);
        }
        fs::remove_dir_all(dir).unwrap();

        // A timed-out child can be killed before it writes a call log.
        time::pause();
        let started = Instant::now();
        let mut attempts = 0;
        assert!(
            !Helper::probe_version_with(|| {
                attempts += 1;
                std::future::pending()
            })
            .await
        );
        assert_eq!(attempts, 2);
        // Tokio's timer wheel rounds each timeout up to its next millisecond.
        assert_eq!(started.elapsed().as_secs(), 6);
    }

    #[test]
    fn supplicant_policy_matches_the_helper() {
        let fixtures: Vec<(String, bool)> = serde_json::from_str(include_str!(
            "../../../../../tools/wifi-direct-backend-fixtures.json"
        ))
        .unwrap();
        for (config, allowed) in fixtures {
            assert_eq!(supplicant_config(&config), allowed, "{config}");
        }
    }

    #[tokio::test]
    async fn failed_network_manager_config_is_backend_failure() {
        for command in ["/usr/bin/false", "/nonexistent/NetworkManager"] {
            assert!(matches!(
                network_manager_config(command).await,
                Err(Failure::Backend)
            ));
        }
    }

    struct Authority {
        policy: bool,
        granted: bool,
    }

    #[zbus::interface(name = "org.freedesktop.PolicyKit1.Authority")]
    impl Authority {
        fn enumerate_actions(&self, _locale: &str) -> Vec<ActionDescription> {
            if !self.policy {
                return Vec::new();
            }
            vec![(
                ACTION.into(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                String::new(),
                0,
                0,
                0,
                HashMap::from([("org.freedesktop.policykit.exec.path".into(), HELPER.into())]),
            )]
        }

        fn check_authorization(
            &self,
            subject: (String, HashMap<String, OwnedVariant>),
            action: &str,
            details: HashMap<String, String>,
            flags: u32,
            cancellation_id: &str,
        ) -> ((bool, bool, HashMap<String, String>),) {
            assert!(self.policy);
            assert_eq!(subject.0, "system-bus-name");
            assert_eq!(<&str>::try_from(&subject.1["name"]).unwrap(), ":1.1");
            assert_eq!(action, ACTION);
            assert!(details.is_empty() && cancellation_id.is_empty());
            assert_eq!(flags, 0, "the preflight must not invoke an agent");
            ((self.granted, false, HashMap::new()),)
        }
    }

    #[tokio::test]
    async fn the_installed_action_requires_a_noninteractive_polkit_grant() {
        const PATH: &str = "/org/freedesktop/PolicyKit1/Authority";
        for (policy, granted) in [(false, false), (true, false), (true, true)] {
            let (client, server) = zbus::connection::socket::Channel::pair();
            let guid = zbus::Guid::generate();
            let _server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
                .p2p()
                .serve_at(PATH, Authority { policy, granted })
                .build()
                .await
                .unwrap();
            let bus = zbus::connection::Builder::authenticated_socket(client, guid)
                .p2p()
                .build()
                .await
                .unwrap();
            let authority = proxy(&bus, ":1.1", PATH, "org.freedesktop.PolicyKit1.Authority")
                .await
                .unwrap();
            assert_eq!(authority_allows(&authority, ":1.1").await.unwrap(), granted);
        }
    }

    #[test]
    fn station_profile_is_volatile_and_isolates_the_link() {
        let credentials = Credentials {
            ssid: b"DIRECT-test".to_vec(),
            password: "test-password".into(),
            band: "a",
            channel: 149,
        };
        let settings = profile(&credentials);
        assert_eq!(settings.len(), 6);
        let controller = controller_profile();
        for (settings, id, kind, interface) in [
            (
                &settings,
                "Andromeda Quick Share",
                "802-11-wireless",
                "aqsd0",
            ),
            (&controller, "Andromeda Quick Share VRF", "vrf", "aqsvrf0"),
        ] {
            let connection = &settings["connection"];
            assert_eq!(connection["id"], Variant::from(id));
            assert_eq!(connection["type"], Variant::from(kind));
            assert_eq!(connection["interface-name"], Variant::from(interface));
            assert_eq!(connection["autoconnect"], Variant::from(false));
            assert_eq!(connection["zone"], Variant::from("drop"));
            assert_eq!(connection["mdns"], Variant::from(0i32));
            assert_eq!(connection["llmnr"], Variant::from(0i32));
            assert_eq!(
                settings["user"]["data"],
                Variant::from(HashMap::from([(
                    "org.freedesktop.NetworkManager.origin",
                    "andromeda-quickshare"
                ),]))
            );
            assert_eq!(settings["ipv6"]["method"], Variant::from("disabled"));
        }
        assert_eq!(controller["ipv4"]["method"], Variant::from("disabled"));
        assert_eq!(controller["vrf"]["table"], Variant::from(30561u32));
        assert_eq!(
            settings["connection"]["controller"],
            Variant::from("aqsvrf0")
        );
        assert_eq!(settings["connection"]["port-type"], Variant::from("vrf"));
        assert_eq!(
            settings["802-11-wireless"],
            HashMap::from([
                ("ssid", Variant::from(b"DIRECT-test".as_slice())),
                ("band", Variant::from("a")),
                ("channel", Variant::from(149u32)),
                ("mode", Variant::from("infrastructure")),
                ("assigned-mac-address", Variant::from("random")),
            ])
        );
        assert_eq!(
            settings["802-11-wireless-security"],
            HashMap::from([
                ("key-mgmt", Variant::from("wpa-psk")),
                ("proto", Variant::from(vec!["rsn"])),
                ("pairwise", Variant::from(vec!["ccmp"])),
                ("group", Variant::from(vec!["ccmp"])),
                ("psk", Variant::from("test-password")),
            ])
        );
        assert_eq!(
            settings["ipv4"],
            HashMap::from([
                ("method", Variant::from("auto")),
                ("may-fail", Variant::from(false)),
                ("never-default", Variant::from(true)),
                ("ignore-auto-dns", Variant::from(true)),
                ("ignore-auto-routes", Variant::from(true)),
                ("route-table", Variant::from(30561u32)),
                ("dhcp-send-hostname", Variant::from(false)),
                ("dhcp-send-hostname-v2", Variant::from(0i32)),
            ])
        );
        assert_eq!(
            settings["ipv6"],
            HashMap::from([("method", Variant::from("disabled"))])
        );
        assert_eq!(
            activation_options(),
            HashMap::from([
                ("persist", Variant::from("volatile")),
                ("bind-activation", Variant::from("dbus-client")),
            ])
        );
    }

    #[test]
    fn drop_in_requires_the_exact_uncommented_origin_rule() {
        assert!(drop_in_allows(
            "[device-andromeda-qs]\nallowed-connections=origin:andromeda-quickshare\n"
        ));
        for text in [
            "",
            "#allowed-connections=origin:andromeda-quickshare",
            "allowed-connections=origin:other",
            "allowed-connections=origin:andromeda-quickshare-extra",
        ] {
            assert!(!drop_in_allows(text));
        }
    }

    struct Bus(bool);

    #[zbus::interface(name = "org.freedesktop.DBus")]
    impl Bus {
        fn get_name_owner(&self, name: &str) -> fdo::Result<String> {
            assert_eq!(name, SUPPLICANT);
            if self.0 {
                Ok(":1.2".into())
            } else {
                Err(fdo::Error::NameHasNoOwner("Supplicant absent".into()))
            }
        }
    }

    #[tokio::test]
    async fn backend_requires_a_supplicant_owner() {
        for present in [true, false] {
            let (client, server) = zbus::connection::socket::Channel::pair();
            let guid = zbus::Guid::generate();
            let _server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
                .p2p()
                .serve_at("/org/freedesktop/DBus", Bus(present))
                .build()
                .await
                .unwrap();
            let client = zbus::connection::Builder::authenticated_socket(client, guid)
                .p2p()
                .build()
                .await
                .unwrap();
            let result = check_supplicant_owner(&client).await;
            assert_eq!(result.is_ok(), present);
            assert!(present || matches!(result, Err(Failure::Backend)));
        }
    }

    #[test]
    fn nm_signals_invalidate_only_the_watched_devices_and_lease() {
        let active = "/active".try_into().unwrap();
        let station = "/station".try_into().unwrap();
        let controller = "/controller".try_into().unwrap();
        let config = "/config".try_into().unwrap();
        for (path, interface, property, invalidates) in [
            ("/config", IP4, "AddressData", true),
            ("/other_config", IP4, "AddressData", false),
            ("/config", IP4, "Nameservers", false),
            ("/station", DEVICE, "InterfaceFlags", true),
            ("/other_station", DEVICE, "InterfaceFlags", false),
            ("/controller", DEVICE, "Ports", true),
            ("/active", ACTIVE, "Controller", true),
        ] {
            let message =
                Message::signal(path, "org.freedesktop.DBus.Properties", "PropertiesChanged")
                    .build(&(interface, HashMap::<&str, Variant>::new(), vec![property]))
                    .unwrap();
            assert_eq!(
                lease_change(&message, &active, &station, &controller, &config),
                invalidates,
            );
        }
    }

    fn record(path: &Path, method: &str) {
        let mut log = OpenOptions::new()
            .append(true)
            .create(true)
            .open(path)
            .unwrap();
        writeln!(log, "{method}").unwrap();
    }

    struct Manager(PathBuf);

    #[zbus::interface(name = "org.freedesktop.NetworkManager")]
    impl Manager {
        fn add_and_activate_connection2(
            &self,
            profile: HashMap<&str, Properties<'_>>,
            _device: OwnedObjectPath,
            _specific_object: OwnedObjectPath,
            options: Properties<'_>,
        ) -> fdo::Result<()> {
            let user = std::process::Command::new("/usr/bin/id")
                .arg("-un")
                .output()
                .unwrap();
            let user = std::str::from_utf8(&user.stdout)
                .unwrap()
                .trim_end_matches('\n');
            assert_eq!(
                Vec::<String>::try_from(profile["connection"]["permissions"].try_clone().unwrap())
                    .unwrap(),
                [format!("user:{user}:")]
            );
            assert_eq!(<&str>::try_from(&options["persist"]).unwrap(), "volatile");
            assert_eq!(
                <&str>::try_from(&options["bind-activation"]).unwrap(),
                "dbus-client"
            );
            record(&self.0, "activate");
            Err(fdo::Error::Failed("CCMP mismatch".into()))
        }

        fn deactivate_connection(&self, _active: OwnedObjectPath) {
            record(&self.0, "deactivate");
        }
    }

    struct Profile(PathBuf);

    #[zbus::interface(name = "org.freedesktop.NetworkManager.Settings.Connection")]
    impl Profile {
        fn delete(&self) {
            record(&self.0, "delete");
        }
    }

    struct Systemd {
        log: PathBuf,
        add_result: Option<&'static str>,
        started: std::sync::Arc<Notify>,
    }

    async fn job_removed(
        connection: &Connection,
        id: u32,
        unit: &str,
        result: &str,
    ) -> OwnedObjectPath {
        let job = OwnedObjectPath::try_from(format!("/org/freedesktop/systemd1/job/{id}")).unwrap();
        let signal = Message::signal(SYSTEMD_PATH, SYSTEMD_MANAGER, "JobRemoved")
            .sender(":1.1")
            .build(&(id, &job, unit, result))
            .unwrap();
        connection.send(&signal).await.unwrap();
        job
    }

    #[zbus::interface(name = "org.freedesktop.systemd1.Manager")]
    impl Systemd {
        fn load_unit(&self, unit: &str) -> OwnedObjectPath {
            match unit {
                ADD_UNIT => "/add".try_into().unwrap(),
                DEL_UNIT => "/del".try_into().unwrap(),
                _ => panic!("unexpected unit {unit}"),
            }
        }

        async fn start_unit(
            &self,
            unit: &str,
            mode: &str,
            #[zbus(connection)] connection: &Connection,
        ) -> OwnedObjectPath {
            assert_eq!(mode, "replace");
            match unit {
                ADD_UNIT => {
                    record(&self.log, "add");
                    self.started.notify_one();
                    // The daemon must ignore jobs with the wrong path or name.
                    job_removed(connection, 2, unit, "failed").await;
                    job_removed(connection, 1, DEL_UNIT, "failed").await;
                    if let Some(result) = self.add_result {
                        return job_removed(connection, 1, unit, result).await;
                    }
                    "/org/freedesktop/systemd1/job/1".try_into().unwrap()
                }
                DEL_UNIT => {
                    record(&self.log, "del");
                    job_removed(connection, 3, unit, "done").await
                }
                _ => panic!("unexpected unit {unit}"),
            }
        }

        async fn stop_unit(
            &self,
            unit: &str,
            mode: &str,
            #[zbus(connection)] connection: &Connection,
        ) -> OwnedObjectPath {
            assert_eq!((unit, mode), (ADD_UNIT, "replace"));
            record(&self.log, "stop-add");
            job_removed(connection, 1, unit, "canceled").await;
            job_removed(connection, 4, unit, "done").await
        }
    }

    struct Unit(&'static str);

    #[zbus::interface(name = "org.freedesktop.systemd1.Unit")]
    impl Unit {
        #[zbus(property)]
        fn load_state(&self) -> &str {
            self.0
        }
    }

    #[tokio::test]
    async fn helper_jobs_gate_activation_and_cleanup_runs_in_order() {
        let dir =
            std::env::temp_dir().join(format!("andromeda-station-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _fixture = Fixture(dir.clone());
        let log = dir.join("calls");
        const PROFILE: &str = "/org/freedesktop/NetworkManager/Settings/1";
        const ACTIVE: &str = "/org/freedesktop/NetworkManager/ActiveConnection/1";

        for (add_result, cancel, load_state, calls) in [
            (
                Some("done"),
                false,
                "loaded",
                "del\nadd\nactivate\ndeactivate\ndelete\ndel\n",
            ),
            (Some("failed"), false, "loaded", "del\nadd\ndel\n"),
            (None, true, "loaded", "add\nstop-add\n"),
            (None, false, "loaded", "add\nstop-add\n"),
            (None, false, "masked", ""),
            (None, false, "not-found", ""),
        ] {
            fs::write(&log, "").unwrap();
            let (client, server) = zbus::connection::socket::Channel::pair();
            let guid = zbus::Guid::generate();
            let started = std::sync::Arc::new(Notify::new());
            let _server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
                .p2p()
                .serve_at(
                    SYSTEMD_PATH,
                    Systemd {
                        log: log.clone(),
                        add_result,
                        started: started.clone(),
                    },
                )
                .serve_at("/add", Unit("loaded"))
                .serve_at("/del", Unit(load_state))
                .build()
                .await
                .unwrap();
            let client = zbus::connection::Builder::authenticated_socket(client, guid)
                .p2p()
                .build()
                .await
                .unwrap();
            let systemd = proxy(&client, ":1.1", SYSTEMD_PATH, SYSTEMD_MANAGER)
                .await
                .unwrap();
            assert_eq!(
                units_loaded(&systemd).await.unwrap(),
                load_state == "loaded"
            );
            if load_state != "loaded" {
                continue;
            }
            let helper = Helper(systemd);
            if add_result.is_none() {
                let (sender, receiver) = oneshot::channel();
                let add = helper.run(ADD_UNIT, async {
                    let _ = receiver.await;
                });
                time::pause();
                let (added, _) = tokio::join!(add, async {
                    started.notified().await;
                    if cancel {
                        sender.send(()).unwrap();
                    } else {
                        // Keep the sender alive until the job hits its deadline.
                        time::sleep(HELPER_TIMEOUT + STOP_TIMEOUT).await;
                    }
                });
                assert!(!added);
                time::resume();
                assert_eq!(fs::read_to_string(&log).unwrap(), calls);
                continue;
            }
            let (cleaned, _) = watch::channel(false);
            let start = Interface::start(helper.clone(), &cleaned);
            tokio::pin!(start);
            tokio::select! {
                biased;
                _ = &mut start => panic!("station started before cleanup"),
                _ = std::future::ready(()) => {},
            }
            remove(&helper).await;
            assert_eq!(fs::read_to_string(&log).unwrap(), "del\n");
            cleaned.send_replace(true);
            let mut station = start.await;
            let result = time::timeout(Duration::from_secs(3), station.wait_for_add())
                .await
                .unwrap();
            if add_result == Some("failed") {
                assert!(matches!(result, Err(Failure::HelperFailed)));
                station.cleanup().await;
                assert_eq!(fs::read_to_string(&log).unwrap(), calls);
                continue;
            }
            // The NM connection is closed before the delete unit is started.
            let (client, server) = zbus::connection::socket::Channel::pair();
            let guid = zbus::Guid::generate();
            let _nm_server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
                .p2p()
                .serve_at(ROOT, Manager(log.clone()))
                .serve_at(PROFILE, Profile(log.clone()))
                .build()
                .await
                .unwrap();
            let client = zbus::connection::Builder::authenticated_socket(client, guid)
                .p2p()
                .build()
                .await
                .unwrap();
            let manager = proxy(&client, ":1.1", ROOT, NM).await.unwrap();
            let credentials = Credentials {
                ssid: b"DIRECT-test".to_vec(),
                password: "test-password".into(),
                band: "a",
                channel: 149,
            };
            let result = activate_profile(
                &manager,
                &"/station".try_into().unwrap(),
                profile(&credentials),
            )
            .await;
            assert!(matches!(result, Err(Failure::Activation)));
            let mut join = Join {
                manager: Some(manager),
                controller_profile: None,
                port_profile: Some((PROFILE.try_into().unwrap(), ACTIVE.try_into().unwrap())),
                station: Some(station),
                stage_failure: Failure::Activation,
            };
            time::timeout(Duration::from_secs(3), join.cleanup())
                .await
                .unwrap();
            assert_eq!(fs::read_to_string(&log).unwrap(), calls);
            assert!(join.station.is_none() && join.manager.is_none());
        }
    }
}
