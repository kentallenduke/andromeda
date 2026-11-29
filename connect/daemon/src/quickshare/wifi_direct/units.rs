use super::{
    proxy, station,
    station::{ADD_UNIT, DEL_UNIT, SYSTEMD, SYSTEMD_MANAGER, SYSTEMD_PATH},
    wait_for_startup_cleanup, Connection, Proxy, Result, STARTUP_CLEANED,
};
use crate::state::{random_id, write_new, State};
use std::{
    fs,
    future::{poll_fn, Future},
    io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{sync::watch, time::timeout};
use zbus::export::futures_core::Stream;

const MARKER: &str = "# Installed by andromeda-connectd\n";
const UNITS: [(&str, &str); 2] = [
    (
        ADD_UNIT,
        concat!(
            "# Installed by andromeda-connectd\n",
            include_str!("../../../../../data/systemd/user/andromeda-wifi-direct-add.service")
        ),
    ),
    (
        DEL_UNIT,
        concat!(
            "# Installed by andromeda-connectd\n",
            include_str!("../../../../../data/systemd/user/andromeda-wifi-direct-del.service")
        ),
    ),
];

fn directory(key: &str) -> Option<PathBuf> {
    std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
}

fn packaged_units(paths: &[PathBuf], user_roots: &[PathBuf]) -> bool {
    paths.iter().any(|path| {
        !user_roots.iter().any(|root| path.starts_with(root))
            && UNITS.iter().all(|(name, _)| path.join(name).is_file())
    })
}

fn write_unit(path: &Path, contents: &[u8]) -> io::Result<()> {
    let staged = path.with_file_name(format!(".andromeda-unit-{}", random_id()?));
    let result = (|| {
        write_new(&staged, contents)?;
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o644))?;
        fs::rename(&staged, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(staged);
    }
    result
}

async fn refresh<F>(
    directory: &Path,
    packaged: bool,
    remove: bool,
    reload_pending: &mut bool,
    reload: impl FnOnce() -> F,
) -> Result<()>
where
    F: Future<Output = Result<()>>,
{
    if packaged {
        return Ok(());
    }
    let result = (|| -> io::Result<()> {
        for (name, contents) in UNITS {
            let path = directory.join(name);
            let installed = match fs::read(&path) {
                Ok(installed) => installed,
                Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
                Err(error) => return Err(error),
            };
            if remove {
                if installed.starts_with(MARKER.as_bytes()) {
                    fs::remove_file(path)?;
                    *reload_pending = true;
                }
            } else if installed != contents.as_bytes() {
                fs::create_dir_all(directory)?;
                write_unit(&path, contents.as_bytes())?;
                *reload_pending = true;
            }
        }
        Ok(())
    })();
    if *reload_pending {
        reload().await?;
        *reload_pending = false;
    }
    result?;
    Ok(())
}

pub(crate) struct UserUnits {
    directory: PathBuf,
    manager: Proxy<'static>,
    authority: Option<Proxy<'static>>,
    reload_pending: bool,
}

impl UserUnits {
    pub(crate) async fn start(connection: &Connection, configuration: &State) -> Option<Self> {
        let mut units = timeout(Duration::from_secs(2), Self::discover(connection))
            .await
            .ok()?
            .ok()??;
        units.sync(configuration).await;
        Some(units)
    }

    async fn discover(connection: &Connection) -> Result<Option<Self>> {
        let home = directory("HOME");
        let Some(data) = directory("XDG_DATA_HOME")
            .or_else(|| home.as_ref().map(|home| home.join(".local/share")))
        else {
            return Ok(None);
        };
        let manager = proxy(connection, SYSTEMD, SYSTEMD_PATH, SYSTEMD_MANAGER).await?;
        let paths: Vec<String> = manager.get_property("UnitPath").await?;
        let paths = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
        let user_roots = [
            home,
            directory("XDG_CONFIG_HOME"),
            directory("XDG_RUNTIME_DIR"),
            Some(data.clone()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
        if packaged_units(&paths, &user_roots) {
            return Ok(None);
        }
        Ok(Some(Self {
            directory: data.join("systemd/user"),
            manager,
            authority: station::authority().await.ok(),
            reload_pending: false,
        }))
    }

    async fn sync(&mut self, configuration: &State) {
        let enabled = configuration
            .features
            .iter()
            .any(|feature| feature == "quick-share");
        let sync = async {
            let remove = if enabled {
                false
            } else if let Some(authority) = &self.authority {
                !station::grant_present(authority).await?
            } else {
                return Ok(());
            };
            refresh(
                &self.directory,
                false,
                remove,
                &mut self.reload_pending,
                || async {
                    self.manager.call::<_, _, ()>("Reload", &()).await?;
                    Ok(())
                },
            )
            .await
        };
        if !matches!(timeout(Duration::from_secs(3), sync).await, Ok(Ok(()))) {
            tracing::warn!("wifi-direct: could not refresh user units");
        }
    }

    pub(crate) async fn watch(mut self, mut configuration: watch::Receiver<State>) {
        wait_for_startup_cleanup(&STARTUP_CLEANED).await;
        let mut changes = match &self.authority {
            Some(authority) => authority.receive_signal("Changed").await.ok(),
            None => None,
        };
        let mut enabled = configuration
            .borrow_and_update()
            .features
            .iter()
            .any(|feature| feature == "quick-share");
        let initial = configuration.borrow().clone();
        self.sync(&initial).await;
        loop {
            tokio::select! {
                result = configuration.changed() => {
                    if result.is_err() {
                        break;
                    }
                    let state = configuration.borrow_and_update().clone();
                    let next = state.features.iter().any(|feature| feature == "quick-share");
                    if enabled != next {
                        self.sync(&state).await;
                        enabled = next;
                    }
                }
                signal = async {
                    match &mut changes {
                        Some(stream) => poll_fn(|cx| std::pin::Pin::new(&mut *stream).poll_next(cx)).await,
                        None => std::future::pending().await,
                    }
                } => {
                    if signal.is_none() {
                        changes = None;
                    } else if !enabled {
                        let state = configuration.borrow().clone();
                        self.sync(&state).await;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[tokio::test]
    async fn unit_install_content_refresh_revoke_and_packaged_skip() {
        let root = std::env::temp_dir().join(format!("andromeda-units-{}", random_id().unwrap()));
        let user = root.join("home/share/systemd/user");
        let system = root.join("prefix/lib/systemd/user");
        let reloads = Cell::new(0);
        let mut reload_pending = false;
        let reload = || async {
            reloads.set(reloads.get() + 1);
            Ok(())
        };
        let roots = [root.join("home")];
        let paths = [user.clone(), system.clone()];
        for (stale, expected) in [(false, 1), (false, 1), (true, 2)] {
            if stale {
                fs::write(user.join(ADD_UNIT), b"old unit").unwrap();
            }
            refresh(
                &user,
                packaged_units(&paths, &roots),
                false,
                &mut reload_pending,
                reload,
            )
            .await
            .unwrap();
            assert_eq!(reloads.get(), expected);
            for (name, contents) in UNITS {
                assert_eq!(fs::read_to_string(user.join(name)).unwrap(), contents);
            }
        }
        refresh(&user, false, true, &mut reload_pending, reload)
            .await
            .unwrap();
        assert_eq!(reloads.get(), 3);
        assert!(UNITS.iter().all(|(name, _)| !user.join(name).exists()));
        fs::create_dir_all(&system).unwrap();
        for (name, contents) in UNITS {
            fs::write(system.join(name), contents).unwrap();
        }
        assert!(packaged_units(&paths, &roots));
        refresh(
            &user,
            packaged_units(&paths, &roots),
            false,
            &mut reload_pending,
            reload,
        )
        .await
        .unwrap();
        assert_eq!(reloads.get(), 3);
        assert!(UNITS.iter().all(|(name, _)| !user.join(name).exists()));
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn failed_or_timed_out_reload_is_retried_without_file_changes() {
        let root = std::env::temp_dir().join(format!("andromeda-units-{}", random_id().unwrap()));
        let mut reload_pending = false;
        let failure = refresh(&root, false, false, &mut reload_pending, || async {
            Err("reload failed".into())
        })
        .await;
        assert!(failure.is_err() && reload_pending);
        let expired = timeout(
            Duration::ZERO,
            refresh(
                &root,
                false,
                false,
                &mut reload_pending,
                std::future::pending,
            ),
        )
        .await;
        assert!(expired.is_err() && reload_pending);
        let reloaded = Cell::new(false);
        refresh(&root, false, false, &mut reload_pending, || async {
            reloaded.set(true);
            Ok(())
        })
        .await
        .unwrap();
        assert!(reloaded.get() && !reload_pending);
        fs::remove_dir_all(root).unwrap();
    }
}
