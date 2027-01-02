mod app;
mod callers;
mod controller;
mod dbus;
mod devices;
mod features;
mod home;
mod lan;
mod link;
mod mdns;
mod open_files;
mod pairing;
mod quickshare;
mod received;
mod send_files;
mod state;
mod tray;

use andromeda_connect_proto::validate_device_name;
use state::{validate_features, State, Store};
use std::{collections::HashMap, future::poll_fn, time::Duration};
use tokio::{
    sync::watch,
    task::{JoinHandle, JoinSet},
    time::Instant,
};
use tracing_subscriber::prelude::*;
use zbus::{
    export::futures_core::Stream, fdo, interface, message::Type, Connection, MatchRule,
    MessageStream,
};

const BUS_NAME: &str = "org.gnome.Andromeda.Connect";
const STARTUP_NAME: &str = "org.gnome.Andromeda.Connect.Startup";
const ROOT: &str = "/org/gnome/Andromeda/Connect";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

struct Connect {
    callers: callers::Callers,
    state: State,
    store: Store,
    enabled: watch::Sender<bool>,
    configuration: watch::Sender<State>,
    phone: dbus::Handle,
    phone_errors: std::sync::Arc<std::sync::RwLock<HashMap<String, String>>>,
}

impl Connect {
    fn persist_features(&mut self, features: Vec<String>) -> fdo::Result<()> {
        let features = validate_features(features)
            .map_err(|_| fdo::Error::InvalidArgs("expected phone or quick-share".into()))?;
        if !features.is_empty() {
            self.store
                .ensure_identity(&mut self.state)
                .map_err(|_| storage_error())?;
        }
        let mut next = self.state.clone();
        next.features = features;
        self.state = self.store.save(&next).map_err(|_| storage_error())?;
        self.enabled.send_replace(!self.state.features.is_empty());
        self.configuration.send_replace(self.state.clone());
        Ok(())
    }

    fn change_feature(&mut self, feature: String, enabled: bool) -> fdo::Result<bool> {
        validate_features(vec![feature.clone()])
            .map_err(|_| fdo::Error::InvalidArgs("expected phone or quick-share".into()))?;
        let mut features = self.state.features.clone();
        if enabled {
            if features.contains(&feature) {
                return Ok(false);
            }
            features.push(feature);
        } else {
            features.retain(|name| name != &feature);
            if features == self.state.features {
                return Ok(false);
            }
        }
        self.persist_features(features)?;
        Ok(true)
    }
}

#[interface(name = "org.gnome.Andromeda.Connect1")]
impl Connect {
    #[zbus(property(emits_changed_signal = "const"))]
    fn version(&self) -> u32 {
        1
    }

    #[zbus(property)]
    fn features(&self) -> Vec<String> {
        self.state.features.clone()
    }

    #[zbus(property)]
    async fn set_features(
        &mut self,
        features: Vec<String>,
        #[zbus(header)] header: Option<zbus::message::Header<'_>>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers
            .authorize_shell(connection, header.as_ref())
            .await?;
        self.persist_features(features)
    }

    #[zbus(property)]
    fn clipboard_sync(&self) -> bool {
        self.state.clipboard_sync
    }

    #[zbus(property)]
    async fn set_clipboard_sync(
        &mut self,
        enabled: bool,
        #[zbus(header)] header: Option<zbus::message::Header<'_>>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers
            .authorize_shell(connection, header.as_ref())
            .await?;
        if self.state.clipboard_sync != enabled {
            let mut next = self.state.clone();
            next.clipboard_sync = enabled;
            self.state = self.store.save(&next).map_err(|_| storage_error())?;
            self.configuration.send_replace(self.state.clone());
        }
        Ok(())
    }

    async fn enable_feature(
        &mut self,
        feature: String,
        #[zbus(signal_emitter)] emitter: zbus::object_server::SignalEmitter<'_>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers
            .authorize_shell(connection, Some(&header))
            .await?;
        if self.change_feature(feature, true)? {
            self.features_changed(&emitter).await?;
        }
        Ok(())
    }

    async fn disable_feature(
        &mut self,
        feature: String,
        #[zbus(signal_emitter)] emitter: zbus::object_server::SignalEmitter<'_>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers
            .authorize_shell(connection, Some(&header))
            .await?;
        if self.change_feature(feature, false)? {
            self.features_changed(&emitter).await?;
        }
        Ok(())
    }

    #[zbus(property)]
    fn device_name(&self) -> String {
        self.state.device_name.clone()
    }

    #[zbus(property)]
    async fn set_device_name(
        &mut self,
        name: String,
        #[zbus(header)] header: Option<zbus::message::Header<'_>>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers.authorize(connection, header.as_ref()).await?;
        validate_device_name(&name).map_err(|_| {
            fdo::Error::InvalidArgs("expected 1–32 characters without controls".into())
        })?;
        let mut next = self.state.clone();
        next.device_name = name;
        self.state = self.store.save(&next).map_err(|_| storage_error())?;
        self.configuration.send_replace(self.state.clone());
        Ok(())
    }

    async fn refresh(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers.authorize(connection, Some(&header)).await?;
        self.phone.call(dbus::Command::Refresh).await
    }

    async fn import_pairings(
        &mut self,
        devices: Vec<(String, String, String, String)>,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] connection: &Connection,
    ) -> fdo::Result<()> {
        self.callers
            .authorize_shell(connection, Some(&header))
            .await?;
        if !self.state.legacy_import_pending {
            return Err(fdo::Error::AccessDenied(
                "pairings are imported once, after adopting the legacy identity".into(),
            ));
        }
        if devices.len() > devices::MAX_PAIRED {
            return Err(fdo::Error::InvalidArgs("too many devices".into()));
        }
        let entries = devices
            .into_iter()
            .map(|(id, name, kind, certificate)| devices::Trusted {
                id,
                name,
                kind,
                certificate,
                quick_share_trusted: false,
            })
            .collect();
        let entries = controller::validate_import(entries, &Default::default())?;
        self.phone
            .call(|reply| dbus::Command::Import(entries, reply))
            .await?;
        let mut next = self.state.clone();
        next.legacy_import_pending = false;
        self.state = self.store.save(&next).map_err(|_| storage_error())?;
        Ok(())
    }

    #[zbus(property)]
    fn errors(&self) -> HashMap<String, String> {
        self.phone_errors.read().unwrap().clone()
    }
}

fn storage_error() -> fdo::Error {
    tracing::error!("could not persist Connect state or identity");
    fdo::Error::Failed("could not persist Connect state or identity".into())
}

async fn default_device_name() -> String {
    let hostname = async {
        let bus = Connection::system().await.ok()?;
        let proxy = zbus::Proxy::new(
            &bus,
            "org.freedesktop.hostname1",
            "/org/freedesktop/hostname1",
            "org.freedesktop.hostname1",
        )
        .await
        .ok()?;
        for property in ["PrettyHostname", "StaticHostname"] {
            if let Ok(name) = proxy.get_property::<String>(property).await {
                if !name.is_empty() {
                    return Some(name);
                }
            }
        }
        None
    };
    let name = tokio::time::timeout(Duration::from_secs(2), hostname)
        .await
        .ok()
        .flatten()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .unwrap_or_else(|| "Andromeda".into());
    let name: String = name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(32)
        .collect();
    if name.is_empty() {
        "Andromeda".into()
    } else {
        name
    }
}

async fn default_device_type() -> String {
    let chassis = async {
        let bus = Connection::system().await.ok()?;
        let proxy = zbus::Proxy::new(
            &bus,
            "org.freedesktop.hostname1",
            "/org/freedesktop/hostname1",
            "org.freedesktop.hostname1",
        )
        .await
        .ok()?;
        proxy.get_property::<String>("Chassis").await.ok()
    };
    match tokio::time::timeout(Duration::from_secs(2), chassis)
        .await
        .ok()
        .flatten()
        .as_deref()
    {
        Some("desktop") => "desktop".into(),
        _ => "laptop".into(),
    }
}

fn init_logging() {
    // Dependency debug spans may contain D-Bus arguments or certificate data.
    // Keep both sinks restricted to this daemon's generic status messages.
    let filter = tracing_subscriber::filter::Targets::new().with_target(
        "andromeda_connectd",
        tracing_subscriber::filter::LevelFilter::INFO,
    );
    let journal = std::env::var_os("JOURNAL_STREAM").and_then(|_| tracing_journald::layer().ok());
    if let Some(journal) = journal {
        tracing_subscriber::registry()
            .with(journal.with_filter(filter))
            .init();
    } else {
        tracing_subscriber::registry()
            .with(
                tracing_subscriber::fmt::layer()
                    .with_writer(std::io::stderr)
                    .with_target(false)
                    .with_filter(filter),
            )
            .init();
    }
}

async fn run() -> Result<()> {
    let connection = Connection::session().await?;
    let dbus = fdo::DBusProxy::new(&connection).await?;
    // Reserve startup before touching state, with ownership tied to the session connection.
    if dbus
        .request_name(
            STARTUP_NAME.try_into()?,
            fdo::RequestNameFlags::DO_NOT_QUEUE,
        )
        .await?
        == fdo::RequestNameReply::Exists
    {
        return Err(zbus::Error::NameTaken.into());
    }
    if dbus.name_has_owner(BUS_NAME.try_into()?).await? {
        return Err(zbus::Error::NameTaken.into());
    }

    // Catch SIGTERM during startup so serve() can shut down the workers.
    let terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let store = Store::from_environment()?;
    // Keep both hostname1 lookups within the same two-second window.
    let (name, kind) = tokio::join!(default_device_name(), default_device_type());
    let mut state = store.load(name)?;
    if !state.features.is_empty() {
        store.ensure_identity(&mut state)?;
    }
    let (enabled_tx, enabled_rx) = watch::channel(!state.features.is_empty());
    let (configuration_tx, configuration_rx) = watch::channel(state.clone());
    let (commands_tx, commands_rx) = tokio::sync::mpsc::channel(32);
    let phone = dbus::Handle(commands_tx);
    let phone_store = store.clone();
    let quickshare_store = store.clone();
    let phone_errors = Default::default();
    let callers = callers::Callers::new();
    let server = connection.object_server();
    server
        .at(
            ROOT,
            Connect {
                callers: callers.clone(),
                state,
                store,
                enabled: enabled_tx,
                configuration: configuration_tx,
                phone: phone.clone(),
                phone_errors: std::sync::Arc::clone(&phone_errors),
            },
        )
        .await?;
    server.at(ROOT, fdo::ObjectManager).await?;
    let caller_watch = callers.watch(&connection).await?;
    let initial = configuration_rx.borrow().clone();
    let user_units = quickshare::wifi_direct::units::UserUnits::start(&connection, &initial).await;
    let controller = controller::Controller::new(
        connection.clone(),
        callers,
        phone_store,
        phone.clone(),
        std::sync::Arc::clone(&phone_errors),
    )
    .await?;
    let (controller_shutdown, shutdown_rx) = watch::channel(false);
    let quickshare_task = quickshare::start(
        connection.clone(),
        configuration_rx.clone(),
        phone_errors,
        shutdown_rx.clone(),
        phone,
        quickshare_store,
    )
    .await?;
    // Publish the name only after Quick Share and paired devices are exported.
    if let Err(error) = connection
        .request_name_with_flags(BUS_NAME, fdo::RequestNameFlags::DO_NOT_QUEUE)
        .await
    {
        let _ = shutdown(
            connection,
            controller_shutdown,
            caller_watch,
            None,
            quickshare_task,
            None,
        )
        .await;
        return Err(error.into());
    }
    let startup_cleanup = tokio::spawn(quickshare::wifi_direct::cleanup_at_startup());
    let unit_updates = user_units.map(|units| tokio::spawn(units.watch(configuration_rx.clone())));
    let phone_task = tokio::spawn(controller.run(configuration_rx, commands_rx, kind, shutdown_rx));
    let result = serve(
        connection,
        terminate,
        enabled_rx,
        controller_shutdown,
        caller_watch,
        phone_task,
        (quickshare_task, startup_cleanup),
    )
    .await;
    if let Some(updates) = unit_updates {
        updates.abort();
    }
    result
}

async fn serve(
    connection: Connection,
    mut terminate: tokio::signal::unix::Signal,
    mut enabled_rx: watch::Receiver<bool>,
    controller_shutdown: watch::Sender<bool>,
    mut caller_watch: JoinHandle<()>,
    mut phone_task: JoinHandle<Result<()>>,
    (mut quickshare_task, startup_cleanup): (JoinHandle<Result<()>>, JoinHandle<()>),
) -> Result<()> {
    let mut observers = JoinSet::new();
    let (activity, mut activities) = watch::channel(());
    let result: Result<()> = async {
        // Observe all incoming calls, including Properties, Introspectable and Peer.
        // Signals and replies must not extend idle lifetime.
        let rule = MatchRule::builder().msg_type(Type::MethodCall).build()?;
        let mut calls = MessageStream::for_match_rule(rule, &connection, None).await?;
        // Keep reading during shutdown too, while workers await their cleanup calls.
        observers.spawn(async move {
            while let Some(Ok(_)) = poll_fn(|cx| std::pin::Pin::new(&mut calls).poll_next(cx)).await
            {
                if activity.send(()).is_err() {
                    break;
                }
            }
        });
        let idle = std::env::var("ANDROMEDA_CONNECT_IDLE_SECONDS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|s| *s > 0 && *s < 30)
            .unwrap_or(30);
        let mut deadline = Instant::now() + Duration::from_secs(idle);
        tracing::info!("Andromeda Connect ready");
        loop {
            let enabled = *enabled_rx.borrow_and_update();
            tokio::select! {
                biased;
                _ = terminate.recv() => return Ok(()),
                _ = &mut caller_watch => return Err("caller credential watch stopped".into()),
                _ = &mut phone_task => return Err("phone service stopped".into()),
                _ = &mut quickshare_task => return Err("Quick Share service stopped".into()),
                call = activities.changed() => {
                    match call {
                        Ok(()) => deadline = Instant::now() + Duration::from_secs(idle),
                        Err(_) => return Err("session bus disconnected".into()),
                    }
                }
                changed = enabled_rx.changed() => {
                    changed?;
                    deadline = Instant::now() + Duration::from_secs(idle);
                }
                _ = tokio::time::sleep_until(deadline), if !enabled => return Ok(()),
            }
        }
    }
    .await;
    let closed = shutdown(
        connection,
        controller_shutdown,
        caller_watch,
        Some(phone_task),
        quickshare_task,
        Some(startup_cleanup),
    )
    .await;
    result?;
    closed?;
    tracing::info!("Andromeda Connect stopped");
    Ok(())
}

async fn shutdown(
    connection: Connection,
    controller_shutdown: watch::Sender<bool>,
    caller_watch: JoinHandle<()>,
    phone_task: Option<JoinHandle<Result<()>>>,
    quickshare_task: JoinHandle<Result<()>>,
    startup_cleanup: Option<JoinHandle<()>>,
) -> zbus::Result<()> {
    controller_shutdown.send_replace(true);
    // The serve loop may already have consumed a finished task's result.
    if let Some(phone_task) = phone_task.filter(|task| !task.is_finished()) {
        let _ = phone_task.await;
    }
    if !quickshare_task.is_finished() {
        let _ = quickshare_task.await;
    }
    if let Some(startup_cleanup) = startup_cleanup {
        let _ = startup_cleanup.await;
    }
    tokio::join!(
        quickshare::wifi_direct::finish_cleanup(),
        quickshare::hotspot::finish_cleanup(),
    );
    caller_watch.abort();
    if !caller_watch.is_finished() {
        let _ = caller_watch.await;
    }
    connection.close().await
}

/// A share holds every source file open (up to 1000), and several transfers can run at once, so the
/// default soft limit of 1024 open files is too low. Raise the soft limit to the inherited hard limit,
/// however the daemon was started (systemd unit or plain D-Bus activation).
fn raise_open_file_limit() {
    if let Ok(mut limit) = open_files::limit() {
        if limit.rlim_cur < limit.rlim_max {
            limit.rlim_cur = limit.rlim_max;
            // SAFETY: the struct is valid and only the soft limit is increased.
            unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limit) };
        }
    }
}

fn main() -> std::process::ExitCode {
    raise_open_file_limit();
    run_daemon()
}

#[tokio::main(flavor = "current_thread")]
async fn run_daemon() -> std::process::ExitCode {
    #[cfg(test)]
    if std::env::var_os("ANDROMEDA_TEST_NOFILE_CHILD").is_some() {
        let limit = open_files::limit().unwrap();
        println!("NOFILE {} {}", limit.rlim_cur, limit.rlim_max);
        return std::process::ExitCode::SUCCESS;
    }
    init_logging();
    quickshare::init_trace();
    quickshare::init_mtu_override();
    quickshare::wifi_direct::init();
    quickshare::hotspot::init();
    let result = run().await;
    if result.is_err() {
        // Do not print underlying errors: they may include private paths or data.
        tracing::error!("Andromeda Connect failed to start or lost its session bus");
        std::process::ExitCode::FAILURE
    } else {
        std::process::ExitCode::SUCCESS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_daemon_startup_limit(hard: libc::rlim_t) {
        let child = open_files::test_subprocess(
            "tests::daemon_startup_raises_the_soft_open_file_limit",
            (hard / 2).min(1024),
            hard,
        );
        let expected = format!("NOFILE {hard} {hard}");
        assert!(String::from_utf8_lossy(&child.stdout)
            .lines()
            .any(|line| line == expected));
    }

    #[test]
    fn daemon_startup_raises_the_soft_open_file_limit() {
        let limit = open_files::limit().unwrap();
        if std::env::var_os("ANDROMEDA_TEST_NOFILE_CHILD").is_some() {
            assert_eq!(limit.rlim_cur, (limit.rlim_max / 2).min(1024));
            assert_eq!(super::main(), std::process::ExitCode::SUCCESS);
            return;
        }
        check_daemon_startup_limit(limit.rlim_max.min(4096));
    }

    #[test]
    fn daemon_startup_raises_the_soft_limit_under_a_constrained_hard_limit() {
        check_daemon_startup_limit(open_files::limit().unwrap().rlim_max.min(1024));
    }

    struct Fixture(Store);
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0.root).unwrap();
        }
    }

    #[test]
    fn atomic_feature_changes_validate_persist_and_preserve_other_features() {
        let fixture = Fixture(Store::for_test(std::env::temp_dir().join(format!(
            "andromeda-feature-test-{}",
            state::random_id().unwrap()
        ))));
        std::fs::create_dir(&fixture.0.root).unwrap();
        let state = fixture.0.load("Test".into()).unwrap();
        let (enabled, _) = watch::channel(false);
        let (configuration, _) = watch::channel(state.clone());
        let (commands, _) = tokio::sync::mpsc::channel(1);
        let mut connect = Connect {
            callers: Default::default(),
            state,
            store: fixture.0.clone(),
            enabled,
            configuration,
            phone: dbus::Handle(commands),
            phone_errors: Default::default(),
        };
        for enabled in [true, false] {
            for name in ["", "Phone", "bogus"] {
                assert!(matches!(
                    connect.change_feature(name.into(), enabled),
                    Err(fdo::Error::InvalidArgs(_))
                ));
            }
        }
        assert!(connect.state.features.is_empty());
        assert!(!fixture.0.root.join("identity").exists());
        assert!(!connect.change_feature("phone".into(), false).unwrap());
        assert!(connect.change_feature("quick-share".into(), true).unwrap());
        let identity = connect.state.device_id.clone().unwrap();
        let key = std::fs::read(fixture.0.root.join("identity/kdeconnect-key.pem")).unwrap();
        assert!(connect.change_feature("phone".into(), true).unwrap());
        assert!(!connect.change_feature("phone".into(), true).unwrap());
        assert_eq!(connect.features(), ["quick-share", "phone"]);
        assert_eq!(
            fixture.0.load("ignored".into()).unwrap().features,
            connect.features()
        );
        assert!(connect.change_feature("phone".into(), false).unwrap());
        assert!(!connect.change_feature("phone".into(), false).unwrap());
        assert_eq!(connect.features(), ["quick-share"]);
        assert!(connect.change_feature("quick-share".into(), false).unwrap());
        assert!(!*connect.enabled.borrow());
        let loaded = fixture.0.load("ignored".into()).unwrap();
        assert!(loaded.features.is_empty());
        assert_eq!(loaded.device_id.as_deref(), Some(identity.as_str()));
        assert_eq!(
            std::fs::read(fixture.0.root.join("identity/kdeconnect-key.pem")).unwrap(),
            key
        );
        // Persistence failure must leave the in-memory features unchanged.
        std::fs::remove_file(fixture.0.root.join("state.json")).unwrap();
        std::fs::create_dir(fixture.0.root.join("state.json")).unwrap();
        assert!(connect.change_feature("phone".into(), true).is_err());
        assert!(connect.features().is_empty());
    }
}
