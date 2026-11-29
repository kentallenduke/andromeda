// Mutations require a native same-user caller. Approvals and sends also require the Shell.
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    future::{poll_fn, Future},
    io,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::{
    sync::{watch, OnceCell},
    task::JoinHandle,
};
use zbus::{
    export::futures_core::Stream,
    fdo,
    message::{Header, Sequence, Type},
    names::{OwnedUniqueName, UniqueName},
    object_server::SignalEmitter,
    Connection, MatchRule, MessageStream, ObjectPath,
};

const SHELL: &str = "org.gnome.Shell";
const BUS: &str = "org.freedesktop.DBus";

#[derive(Default)]
struct ShellOwner {
    position: Sequence,
    name: Option<OwnedUniqueName>,
}

impl ShellOwner {
    fn check(&self, sender: &str) -> fdo::Result<()> {
        if self
            .name
            .as_ref()
            .is_some_and(|name| name.as_str() == sender)
        {
            Ok(())
        } else {
            Err(shell_denied())
        }
    }
}

// Keep the reply's receive position so queued signals cannot overwrite a newer owner.
async fn shell_owner(connection: &Connection) -> crate::Result<ShellOwner> {
    let reply = tokio::time::timeout(
        Duration::from_secs(2),
        connection.call_method(
            Some(BUS),
            "/org/freedesktop/DBus",
            Some(BUS),
            "GetNameOwner",
            &(SHELL,),
        ),
    )
    .await?;
    match reply {
        Ok(message) => Ok(ShellOwner {
            position: message.recv_position(),
            name: Some(message.body().deserialize()?),
        }),
        Err(zbus::Error::FDO(error)) if matches!(*error, fdo::Error::NameHasNoOwner(_)) => {
            Ok(ShellOwner::default())
        }
        Err(error) => Err(error.into()),
    }
}

#[derive(Default)]
struct Cache {
    watching: bool,
    names: HashMap<String, Arc<OnceCell<Caller>>>,
    shell: ShellOwner,
    shell_ended: watch::Sender<()>,
}

impl Cache {
    fn update_shell(&mut self, position: Sequence, name: Option<OwnedUniqueName>) {
        if position > self.shell.position {
            if self.shell.name != name {
                // Close receivers held by operations bound to the previous owner.
                self.shell_ended = watch::Sender::default();
            }
            self.shell = ShellOwner { position, name };
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Caller {
    Denied,
    Native,
    Shell,
}

#[derive(Clone, Default)]
pub struct Callers {
    cache: Arc<RwLock<Cache>>,
    shell_exes: Arc<[PathBuf]>,
}

fn shell_executables() -> Vec<PathBuf> {
    // Test only: the private-bus rig runs its fake Shell in Python.
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("ANDROMEDA_CONNECT_TEST_SHELL_EXE") {
        return fs::canonicalize(path).into_iter().collect();
    }
    let system = fs::canonicalize("/usr/bin/gnome-shell").ok();
    let local = trusted_local_shell(Path::new("/usr/local/bin/gnome-shell"));
    system.into_iter().chain(local).collect()
}

fn root_protected(uid: u32, mode: u32) -> bool {
    uid == 0 && mode & 0o022 == 0
}

fn trusted_local_shell(path: &Path) -> Option<PathBuf> {
    // A protected executable in a writable directory could still be replaced by name.
    let file = fs::symlink_metadata(path).ok()?;
    if !file.is_file() || !root_protected(file.uid(), file.mode()) {
        return None;
    }
    for directory in path.parent()?.ancestors() {
        let metadata = fs::symlink_metadata(directory).ok()?;
        if !metadata.is_dir() || !root_protected(metadata.uid(), metadata.mode()) {
            return None;
        }
    }
    fs::canonicalize(path).ok()
}

fn denied() -> fdo::Error {
    fdo::Error::AccessDenied("caller is sandboxed or could not be identified".into())
}

fn shell_denied() -> fdo::Error {
    fdo::Error::AccessDenied("caller is not the GNOME Shell process owning org.gnome.Shell".into())
}

impl Callers {
    pub fn new() -> Self {
        Self {
            shell_exes: shell_executables().into(),
            ..Self::default()
        }
    }

    pub async fn watch(&self, connection: &Connection) -> crate::Result<JoinHandle<()>> {
        let rule = MatchRule::builder()
            .msg_type(Type::Signal)
            .sender(BUS)
            .interface(BUS)
            .member("NameOwnerChanged")
            .build()?;
        let mut owners = MessageStream::for_match_rule(rule, connection, None).await?;
        self.cache
            .write()
            .map_err(|_| "caller cache unavailable")?
            .watching = true;
        let callers = self.clone();
        let watch = tokio::spawn(async move {
            while let Some(Ok(message)) =
                poll_fn(|cx| std::pin::Pin::new(&mut owners).poll_next(cx)).await
            {
                let Ok((name, previous, owner)) =
                    message.body().deserialize::<(String, String, String)>()
                else {
                    break;
                };
                if let Ok(mut cache) = callers.cache.write() {
                    if name == SHELL {
                        // The former Shell must be identified again if it reacquires the name.
                        cache.names.remove(&previous);
                        cache.update_shell(
                            message.recv_position(),
                            OwnedUniqueName::try_from(owner).ok(),
                        );
                    } else {
                        cache.names.remove(&name);
                        if owner.is_empty() && cache.shell.check(&name).is_ok() {
                            cache.update_shell(message.recv_position(), None);
                        }
                    }
                }
            }
            if let Ok(mut cache) = callers.cache.write() {
                *cache = Cache::default();
            }
        });
        // Drain owner changes while fetching the initial snapshot.
        let initialize = async {
            let shell = shell_owner(connection).await?;
            let mut cache = self.cache.write().map_err(|_| "caller cache unavailable")?;
            if !cache.watching {
                return Err("caller watch stopped".into());
            }
            cache.update_shell(shell.position, shell.name);
            Ok(())
        };
        if let Err(error) = initialize.await {
            watch.abort();
            if let Ok(mut cache) = self.cache.write() {
                *cache = Cache::default();
            }
            return Err(error);
        }
        Ok(watch)
    }

    #[cfg(test)]
    fn invalidate(&self, name: &str) {
        if let Ok(mut cache) = self.cache.write() {
            cache.names.remove(name);
        }
    }

    pub async fn authorize(
        &self,
        connection: &Connection,
        header: Option<&Header<'_>>,
    ) -> fdo::Result<()> {
        let sender = header.and_then(Header::sender).ok_or_else(denied)?;
        self.identify(connection, sender).await.map(|_| ())
    }

    async fn identify(
        &self,
        connection: &Connection,
        sender: &UniqueName<'_>,
    ) -> fdo::Result<Caller> {
        self.decision(sender.as_str(), || async {
            let lookup = async {
                let dbus = fdo::DBusProxy::new(connection).await.ok()?;
                dbus.get_connection_credentials(sender.into()).await.ok()
            };
            let Ok(Some(credentials)) = tokio::time::timeout(Duration::from_secs(2), lookup).await
            else {
                return Caller::Denied;
            };
            let shell_exes = self.shell_exes.clone();
            tokio::task::spawn_blocking(move || {
                // SAFETY: geteuid has no preconditions.
                if credentials.unix_user_id() != Some(unsafe { libc::geteuid() }) {
                    return Caller::Denied;
                }
                process_caller(Path::new("/proc"), &credentials, &shell_exes)
                    .unwrap_or(Caller::Denied)
            })
            .await
            .unwrap_or(Caller::Denied)
        })
        .await
    }

    // The returned receiver closes when this verified Shell owner leaves.
    pub async fn authorize_shell(
        &self,
        connection: &Connection,
        header: Option<&Header<'_>>,
    ) -> fdo::Result<watch::Receiver<()>> {
        let sender = header.and_then(Header::sender).ok_or_else(shell_denied)?;
        if self.identify(connection, sender).await? != Caller::Shell {
            return Err(shell_denied());
        }
        self.confirm_shell(connection, sender).await
    }

    async fn confirm_shell(
        &self,
        connection: &Connection,
        sender: &UniqueName<'_>,
    ) -> fdo::Result<watch::Receiver<()>> {
        // The watcher runs independently. Verify with the bus
        // so a queued owner change cannot grant the former owner access.
        let shell = shell_owner(connection).await.map_err(|_| shell_denied())?;
        shell.check(sender.as_str())?;
        let mut cache = self.cache.write().map_err(|_| shell_denied())?;
        if !cache.watching {
            return Err(shell_denied());
        }
        cache.update_shell(shell.position, shell.name);
        if cache.names.get(sender.as_str()).and_then(|cell| cell.get()) != Some(&Caller::Shell) {
            return Err(shell_denied());
        }
        cache.shell.check(sender.as_str())?;
        Ok(cache.shell_ended.subscribe())
    }

    async fn shell_recipient(&self, connection: &Connection) -> Option<OwnedUniqueName> {
        let name = shell_owner(connection).await.ok()?.name?;
        if self.identify(connection, &name).await.ok()? != Caller::Shell {
            return None;
        }
        self.confirm_shell(connection, &name).await.ok()?;
        Some(name)
    }

    pub async fn shell_emitter<'a>(
        &self,
        connection: &Connection,
        path: ObjectPath<'a>,
    ) -> Option<SignalEmitter<'a>> {
        let recipient = self.shell_recipient(connection).await?;
        Some(
            SignalEmitter::from_parts(connection.clone(), path)
                .set_destination(recipient.into_inner().into()),
        )
    }

    async fn decision<F: Future<Output = Caller>>(
        &self,
        sender: &str,
        lookup: impl FnOnce() -> F,
    ) -> fdo::Result<Caller> {
        let decision = {
            let mut cache = self.cache.write().map_err(|_| denied())?;
            if !cache.watching {
                return Err(denied());
            }
            // Bound memory even when many short-lived callers arrive together.
            if cache.names.len() >= 1024 {
                cache.names.clear();
            }
            cache.names.entry(sender.into()).or_default().clone()
        };
        // Install the cell before querying. An owner-loss signal removes even an
        // in-flight decision; it can never reinsert a departed unique name.
        let caller = *decision.get_or_init(lookup).await;
        let cache = self.cache.read().map_err(|_| denied())?;
        if caller != Caller::Denied
            && cache.watching
            && cache
                .names
                .get(sender)
                .is_some_and(|current| Arc::ptr_eq(current, &decision))
        {
            Ok(caller)
        } else {
            Err(denied())
        }
    }
}

async fn policy(connection: &Connection) -> fdo::Result<Callers> {
    let root = connection
        .object_server()
        .interface::<_, crate::Connect>(crate::ROOT)
        .await
        .map_err(|_| denied())?;
    let callers = root.get().await.callers.clone();
    Ok(callers)
}

// Other interfaces share the root's policy, including org.freedesktop.Application.
pub async fn authorize(connection: &Connection, header: Option<&Header<'_>>) -> fdo::Result<()> {
    policy(connection)
        .await?
        .authorize(connection, header)
        .await
}

pub async fn authorize_shell(
    connection: &Connection,
    header: Option<&Header<'_>>,
) -> fdo::Result<watch::Receiver<()>> {
    policy(connection)
        .await?
        .authorize_shell(connection, header)
        .await
}

pub async fn shell_emitter<'a>(
    connection: &Connection,
    path: ObjectPath<'a>,
) -> Option<SignalEmitter<'a>> {
    policy(connection)
        .await
        .ok()?
        .shell_emitter(connection, path)
        .await
}

fn pidfd_pid(fd: &impl AsRawFd) -> io::Result<u32> {
    fs::read_to_string(format!("/proc/self/fdinfo/{}", fd.as_raw_fd()))?
        .lines()
        .find_map(|line| {
            line.strip_prefix("Pid:")
                .and_then(|s| s.trim().parse().ok())
        })
        .filter(|pid| *pid > 0)
        .ok_or_else(|| io::Error::other("invalid process fd"))
}
fn alive(fd: &impl AsRawFd) -> bool {
    let mut poll = libc::pollfd {
        fd: fd.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll points to one initialized pollfd; zero timeout never blocks.
    unsafe { libc::poll(&mut poll, 1, 0) == 0 }
}
fn process_caller(
    proc: &Path,
    credentials: &fdo::ConnectionCredentials,
    shell_exes: &[PathBuf],
) -> io::Result<Caller> {
    let pid = if let Some(fd) = credentials.process_fd() {
        let pid = pidfd_pid(fd)?;
        if !alive(fd) || credentials.process_id().is_some_and(|id| id != pid) {
            return Ok(Caller::Denied);
        }
        Some(pid)
    } else {
        credentials.process_id()
    };
    let pid = pid
        .filter(|id| *id > 0)
        .ok_or_else(|| io::Error::other("missing pid"))?;
    let process = proc.join(pid.to_string());
    if !host_root(&process)? {
        return Ok(Caller::Denied);
    }
    // /proc/PID/exe exposes the resolved executable, even when launched through a symlink.
    let shell = !shell_exes.is_empty()
        && fs::read_link(process.join("exe")).is_ok_and(|exe| shell_exes.contains(&exe));
    // A readable process directory from an exited/recycled PID must not grant authority.
    if credentials.process_fd().is_some_and(|fd| !alive(fd)) {
        return Ok(Caller::Denied);
    }
    Ok(if shell { Caller::Shell } else { Caller::Native })
}

fn host_root(process: &Path) -> io::Result<bool> {
    // Pin the readable root directory: ENOENT for a vanished /proc entry must
    // never be mistaken for an absent Flatpak marker. Do not use Path::exists(),
    // which also hides permission errors. A marker of any type refuses access.
    let root: File = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open(process.join("root"))?;
    match fs::symlink_metadata(format!("/proc/self/fd/{}/.flatpak-info", root.as_raw_fd())) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::Notify;

    #[test]
    fn shell_executable_resolution_ignores_path_and_gates_override() {
        const TEST: &str =
            "callers::tests::shell_executable_resolution_ignores_path_and_gates_override";
        const CHILD: &str = "ANDROMEDA_CALLERS_RESOLUTION_TEST";
        const OVERRIDE: &str = "ANDROMEDA_CONNECT_TEST_SHELL_EXE";
        if std::env::var_os(CHILD).is_some() {
            let actual = shell_executables();
            let fake = fs::canonicalize(std::env::current_exe().unwrap()).unwrap();
            if cfg!(debug_assertions) && std::env::var_os(OVERRIDE).is_some() {
                assert_eq!(actual, [fake]);
            } else {
                assert!(!actual.contains(&fake));
                if let Ok(system) = fs::canonicalize("/usr/bin/gnome-shell") {
                    assert!(actual.contains(&system));
                }
            }
            return;
        }

        // Exercise the real environment lookup without changing the test runner's environment.
        let directory = std::env::temp_dir().join(format!(
            "andromeda-shell-path-{}",
            crate::state::random_id().unwrap()
        ));
        fs::create_dir(&directory).unwrap();
        let fake = directory.join("gnome-shell");
        std::os::unix::fs::symlink(std::env::current_exe().unwrap(), &fake).unwrap();
        for override_enabled in [false, true] {
            let mut child = std::process::Command::new(std::env::current_exe().unwrap());
            child
                .args(["--exact", TEST])
                .env(CHILD, "1")
                .env("PATH", &directory);
            if override_enabled {
                child.env(OVERRIDE, &fake);
            } else {
                child.env_remove(OVERRIDE);
            }
            let result = child.output().unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stdout)
            );
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn local_shell_requires_root_and_protects_against_group_and_other_writes() {
        assert!(root_protected(0, 0o755));
        assert!(!root_protected(1000, 0o755));
        assert!(!root_protected(0, 0o775));
        assert!(!root_protected(0, 0o757));
    }

    #[test]
    fn shell_owner_check_denies_missing_and_different_owners() {
        let mut shell = ShellOwner::default();
        let denied = |result| assert!(matches!(result, Err(fdo::Error::AccessDenied(_))));
        denied(shell.check(":1.2"));
        shell.name = Some(":1.2".try_into().unwrap());
        assert!(shell.check(":1.2").is_ok());
        denied(shell.check(":1.3"));
        denied(shell.check(SHELL));
        shell.name = Some(":1.3".try_into().unwrap());
        denied(shell.check(":1.2"));
        assert!(shell.check(":1.3").is_ok());
        shell.name = None;
        denied(shell.check(":1.3"));
    }

    #[derive(Default)]
    struct CredentialLookup {
        requested: Notify,
        resume: Notify,
    }

    struct Bus {
        owner: Arc<RwLock<Option<String>>>,
        credentials: Option<Arc<CredentialLookup>>,
    }

    #[zbus::interface(name = "org.freedesktop.DBus")]
    impl Bus {
        fn get_name_owner(&self, name: &str) -> fdo::Result<String> {
            assert_eq!(name, SHELL);
            self.owner
                .read()
                .unwrap()
                .clone()
                .ok_or_else(|| fdo::Error::NameHasNoOwner("Shell absent".into()))
        }

        async fn get_connection_credentials(&self, name: &str) -> fdo::ConnectionCredentials {
            assert_eq!(name, ":1.2");
            let lookup = self
                .credentials
                .as_ref()
                .expect("unexpected credential lookup");
            lookup.requested.notify_one();
            lookup.resume.notified().await;
            // SAFETY: geteuid has no preconditions.
            fdo::ConnectionCredentials::default()
                .set_unix_user_id(unsafe { libc::geteuid() })
                .set_process_id(std::process::id())
        }
    }

    async fn caller_bus(bus: Bus) -> (Connection, Connection) {
        let (client, server) = zbus::connection::socket::Channel::pair();
        let guid = zbus::Guid::generate();
        let server = zbus::connection::Builder::authenticated_socket(server, guid.clone())
            .p2p()
            .serve_at("/org/freedesktop/DBus", bus)
            .build()
            .await
            .unwrap();
        let client = zbus::connection::Builder::authenticated_socket(client, guid)
            .p2p()
            .build()
            .await
            .unwrap();
        (client, server)
    }

    #[tokio::test]
    async fn shell_authorization_checks_the_current_bus_owner_and_native_caller() {
        let owner = Arc::new(RwLock::new(Some(":1.2".into())));
        let (client, _server) = caller_bus(Bus {
            owner: owner.clone(),
            credentials: None,
        })
        .await;
        let callers = Callers::default();
        let watch = callers.watch(&client).await.unwrap();
        assert!(callers.cache.read().unwrap().shell.check(":1.2").is_ok());
        let accept = |sender: &'static str| {
            zbus::Message::method_call(crate::ROOT, "AcceptPair")
                .sender(sender)
                .build(&())
                .unwrap()
        };
        let former = accept(":1.2");
        let replacement = accept(":1.3");
        callers
            .decision(":1.2", || async { Caller::Shell })
            .await
            .unwrap();
        callers
            .decision(":1.3", || async { Caller::Native })
            .await
            .unwrap();
        assert!(callers
            .authorize_shell(&client, Some(&former.header()))
            .await
            .is_ok());
        let path = || crate::ROOT.try_into().unwrap();
        assert_eq!(
            callers
                .shell_emitter(&client, path())
                .await
                .unwrap()
                .destination()
                .unwrap()
                .as_str(),
            ":1.2"
        );
        assert!(callers
            .authorize_shell(&client, Some(&replacement.header()))
            .await
            .is_err());

        // Delay the signal to verify revocation does not depend on watcher scheduling.
        *owner.write().unwrap() = None;
        assert!(callers.shell_emitter(&client, path()).await.is_none());
        assert!(callers
            .authorize_shell(&client, Some(&former.header()))
            .await
            .is_err());
        *owner.write().unwrap() = Some(":1.3".into());
        assert!(callers.shell_emitter(&client, path()).await.is_none());
        assert!(callers
            .authorize_shell(&client, Some(&former.header()))
            .await
            .is_err());
        assert!(
            callers
                .authorize_shell(&client, Some(&replacement.header()))
                .await
                .is_err(),
            "a native caller cannot become the Shell by claiming its name"
        );
        callers.invalidate(":1.3");
        callers
            .decision(":1.3", || async { Caller::Shell })
            .await
            .unwrap();
        assert!(callers
            .authorize_shell(&client, Some(&replacement.header()))
            .await
            .is_ok());
        assert_eq!(
            callers
                .shell_emitter(&client, path())
                .await
                .unwrap()
                .destination()
                .unwrap()
                .as_str(),
            ":1.3"
        );

        callers.invalidate(":1.3");
        assert!(callers
            .decision(":1.3", || async { Caller::Denied })
            .await
            .is_err());
        assert!(callers
            .authorize_shell(&client, Some(&replacement.header()))
            .await
            .is_err());
        watch.abort();
    }

    #[tokio::test]
    async fn verified_shell_lifetime_ends_on_name_loss_or_disconnect() {
        let owner = Arc::new(RwLock::new(Some(":1.2".into())));
        let (client, server) = caller_bus(Bus {
            owner: owner.clone(),
            credentials: None,
        })
        .await;
        let callers = Callers::default();
        let watch = callers.watch(&client).await.unwrap();
        let start = |sender: &'static str| {
            zbus::Message::method_call(crate::ROOT, "StartDiscovery")
                .sender(sender)
                .build(&())
                .unwrap()
        };
        let signal = |name, previous| {
            zbus::Message::signal("/org/freedesktop/DBus", BUS, "NameOwnerChanged")
                .sender(BUS)
                .build(&(name, previous, ""))
                .unwrap()
        };
        let first = start(":1.2");
        callers
            .decision(":1.2", || async { Caller::Shell })
            .await
            .unwrap();
        let mut first_lifetime = callers
            .authorize_shell(&client, Some(&first.header()))
            .await
            .unwrap();
        let repeated = callers
            .authorize_shell(&client, Some(&first.header()))
            .await
            .unwrap();
        assert!(first_lifetime.same_channel(&repeated));

        *owner.write().unwrap() = None;
        server.send(&signal(SHELL, ":1.2")).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), first_lifetime.changed())
            .await
            .unwrap()
            .unwrap_err();

        *owner.write().unwrap() = Some(":1.3".into());
        callers
            .decision(":1.3", || async { Caller::Shell })
            .await
            .unwrap();
        let second = start(":1.3");
        let mut second_lifetime = callers
            .authorize_shell(&client, Some(&second.header()))
            .await
            .unwrap();
        assert!(!first_lifetime.same_channel(&second_lifetime));

        // Disconnect the old connection, leaving the replacement verified owner active.
        server.send(&signal(":1.2", ":1.2")).await.unwrap();
        let repeated = callers
            .authorize_shell(&client, Some(&second.header()))
            .await
            .unwrap();
        assert!(second_lifetime.same_channel(&repeated));
        assert!(!second_lifetime.has_changed().unwrap());

        *owner.write().unwrap() = None;
        server.send(&signal(":1.3", ":1.3")).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), second_lifetime.changed())
            .await
            .unwrap()
            .unwrap_err();
        watch.abort();
    }

    #[tokio::test]
    async fn shell_signal_recipient_rejects_a_handoff_during_credential_verification() {
        let owner = Arc::new(RwLock::new(Some(":1.2".into())));
        let lookup = Arc::new(CredentialLookup::default());
        let (client, _server) = caller_bus(Bus {
            owner: owner.clone(),
            credentials: Some(lookup.clone()),
        })
        .await;
        let callers = Callers {
            shell_exes: vec![fs::read_link("/proc/self/exe").unwrap()].into(),
            ..Callers::default()
        };
        let watch = callers.watch(&client).await.unwrap();
        let handoff = async {
            tokio::time::timeout(Duration::from_secs(2), lookup.requested.notified())
                .await
                .unwrap();
            // The former owner stays connected and the watcher has yet to see the handoff.
            *owner.write().unwrap() = Some(":1.3".into());
            lookup.resume.notify_one();
        };
        let (emitter, ()) = tokio::join!(
            callers.shell_emitter(&client, crate::ROOT.try_into().unwrap()),
            handoff,
        );
        assert_eq!(
            callers.cache.read().unwrap().names[":1.2"].get(),
            Some(&Caller::Shell)
        );
        assert!(emitter.is_none());
        watch.abort();
    }

    #[test]
    fn fake_proc_roots_refuse_sandboxes_and_unknown_or_unreadable_processes() {
        let proc = std::env::temp_dir().join(format!(
            "andromeda-callers-{}",
            crate::state::random_id().unwrap()
        ));
        let root = proc.join("42/root");
        fs::create_dir_all(&root).unwrap();
        let credentials = fdo::ConnectionCredentials::default().set_process_id(42);
        let expected = PathBuf::from("/usr/bin/gnome-shell");
        let identify = || process_caller(&proc, &credentials, std::slice::from_ref(&expected));
        assert_eq!(identify().unwrap(), Caller::Native);
        let exe = proc.join("42/exe");
        std::os::unix::fs::symlink("/usr/bin/python3", &exe).unwrap();
        assert_eq!(identify().unwrap(), Caller::Native);
        fs::remove_file(&exe).unwrap();
        std::os::unix::fs::symlink(&expected, &exe).unwrap();
        assert_eq!(identify().unwrap(), Caller::Shell);
        assert_eq!(
            process_caller(&proc, &credentials, &[]).unwrap(),
            Caller::Native
        );
        fs::write(root.join(".flatpak-info"), "[Application]\n").unwrap();
        assert_eq!(identify().unwrap(), Caller::Denied);
        fs::remove_file(root.join(".flatpak-info")).unwrap();
        std::os::unix::fs::symlink("missing", root.join(".flatpak-info")).unwrap();
        assert_eq!(identify().unwrap(), Caller::Denied);
        assert!(process_caller(&proc, &fdo::ConnectionCredentials::default(), &[]).is_err());
        for pid in [0, 43] {
            let credentials = fdo::ConnectionCredentials::default().set_process_id(pid);
            assert!(process_caller(&proc, &credentials, &[]).is_err());
        }
        fs::remove_dir_all(&root).unwrap();
        // An inaccessible root (a symlink loop) and a non-directory fail closed.
        std::os::unix::fs::symlink("root", &root).unwrap();
        assert!(identify().is_err());
        fs::remove_file(&root).unwrap();
        fs::write(&root, "not a root directory").unwrap();
        assert!(identify().is_err());
        fs::remove_dir_all(proc).unwrap();
    }

    #[test]
    fn process_fd_takes_precedence_and_invalid_fds_fail_closed() {
        let file = File::open("/proc/self").unwrap();
        let credentials = fdo::ConnectionCredentials::default()
            .set_process_id(std::process::id())
            .set_process_fd(std::os::fd::OwnedFd::from(file).into());
        assert!(process_caller(Path::new("/proc"), &credentials, &[]).is_err());
        // SAFETY: pidfd_open accepts this process's PID and flags 0.
        let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, std::process::id(), 0) };
        assert!(fd >= 0);
        use std::os::fd::{FromRawFd, OwnedFd};
        // SAFETY: the syscall returned a new owned fd.
        let fd = unsafe { OwnedFd::from_raw_fd(i32::try_from(fd).unwrap()) };
        assert_eq!(pidfd_pid(&fd).unwrap(), std::process::id());
        assert!(alive(&fd));
        let proc = std::env::temp_dir().join(format!(
            "andromeda-pidfd-{}",
            crate::state::random_id().unwrap()
        ));
        let root = proc.join(std::process::id().to_string()).join("root");
        fs::create_dir_all(&root).unwrap();
        let credentials = fdo::ConnectionCredentials::default().set_process_fd(fd.into());
        let expected = PathBuf::from("/usr/local/bin/gnome-shell");
        let executables = [PathBuf::from("/usr/bin/gnome-shell"), expected.clone()];
        std::os::unix::fs::symlink(expected, root.with_file_name("exe")).unwrap();
        assert_eq!(
            process_caller(&proc, &credentials, &executables).unwrap(),
            Caller::Shell,
            "ProcessFD works without a numeric credential"
        );
        fs::write(root.join(".flatpak-info"), "sandbox").unwrap();
        assert_eq!(
            process_caller(&proc, &credentials, &executables).unwrap(),
            Caller::Denied
        );
        fs::remove_file(root.join(".flatpak-info")).unwrap();
        let credentials = credentials.set_process_id(0);
        assert_eq!(
            process_caller(&proc, &credentials, &executables).unwrap(),
            Caller::Denied
        );
        fs::remove_dir_all(proc).unwrap();
    }

    #[tokio::test]
    async fn unique_name_cache_invalidates_denials_and_pending_lookups() {
        let callers = Callers::default();
        callers.cache.write().unwrap().watching = true;
        assert!(matches!(
            callers.decision(":1.2", || async { Caller::Denied }).await,
            Err(fdo::Error::AccessDenied(_))
        ));
        assert!(callers
            .decision(":1.2", || async { panic!("denial must be cached") })
            .await
            .is_err());
        callers.invalidate(":1.2");
        assert!(callers
            .decision(":1.2", || async { Caller::Shell })
            .await
            .is_ok());
        assert!(callers
            .decision(":1.3", || async { Caller::Denied })
            .await
            .is_err());
        callers.invalidate(":1.2");
        let (started, running) = tokio::sync::oneshot::channel();
        let (release, ready) = tokio::sync::oneshot::channel();
        let in_flight = callers.clone();
        let pending = tokio::spawn(async move {
            in_flight
                .decision(":1.2", || async {
                    started.send(()).unwrap();
                    ready.await.unwrap();
                    Caller::Shell
                })
                .await
        });
        running.await.unwrap();
        callers.invalidate(":1.2");
        release.send(()).unwrap();
        assert!(
            pending.await.unwrap().is_err(),
            "owner loss revokes a pending authorization"
        );
        assert!(!callers.cache.read().unwrap().names.contains_key(":1.2"));
        assert!(callers
            .decision(":1.2", || async { Caller::Denied })
            .await
            .is_err());
        callers.cache.write().unwrap().watching = false;
        assert!(callers
            .decision(":1.4", || async { panic!("lost watch must fail closed") })
            .await
            .is_err());
    }
}
