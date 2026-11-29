use andromeda_connect_proto::{validate_device_id, validate_device_name};
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair, PKCS_ECDSA_P256_SHA256};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct State {
    pub features: Vec<String>,
    pub device_name: String,
    pub device_id: Option<String>,
    #[serde(default = "hidden_visibility")]
    pub quick_share_visibility: String,
    #[serde(default)]
    pub quick_share_visible_until: u64,
    #[serde(default = "bluetooth_scan_default")]
    pub quick_share_bluetooth_scan: bool,
    #[serde(
        default,
        deserialize_with = "bluetooth_records",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub quick_share_bluetooth_restore: BTreeMap<String, BluetoothRestore>,
    /// Set when the bundled daemon's identity was adopted; ImportPairings is accepted once
    /// while it is set, so the session bus cannot add pins outside that migration.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub legacy_import_pending: bool,
}

// Record adapter changes before sending them to BlueZ. The old alias fields
// let recovery preserve a name the user changed after Classic advertising.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BluetoothRestore {
    pub adapter: String,
    pub alias: String,
    pub discoverable: bool,
    pub discoverable_timeout: u32,
    pub encoded_alias: String,
    #[serde(default)]
    pub alias_accepted: bool,
    pub discoverable_set: bool,
    #[serde(default)]
    pub timeout_set: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub connectable_set: bool,
}

impl BluetoothRestore {
    pub fn connectable(adapter: String) -> Self {
        Self {
            adapter,
            alias: String::new(),
            discoverable: false,
            discoverable_timeout: 0,
            encoded_alias: String::new(),
            alias_accepted: false,
            discoverable_set: false,
            timeout_set: false,
            connectable_set: true,
        }
    }

    pub fn is_legacy(&self) -> bool {
        !self.connectable_set
    }
}

// Accept the single 3A write-ahead record as well as the per-adapter map.
fn bluetooth_records<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<BTreeMap<String, BluetoothRestore>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Records {
        Single(BluetoothRestore),
        Map(BTreeMap<String, BluetoothRestore>),
    }
    Ok(match Option::<Records>::deserialize(deserializer)? {
        Some(Records::Single(saved)) => BTreeMap::from([(saved.adapter.clone(), saved)]),
        Some(Records::Map(saved)) => saved,
        None => BTreeMap::new(),
    })
}

fn hidden_visibility() -> String {
    "hidden".into()
}
fn bluetooth_scan_default() -> bool {
    true
}

pub fn validate_features(features: Vec<String>) -> Result<Vec<String>> {
    let mut result = Vec::new();
    for feature in features {
        if !matches!(feature.as_str(), "phone" | "quick-share") {
            return Err("unsupported feature".into());
        }
        if !result.contains(&feature) {
            result.push(feature);
        }
    }
    Ok(result)
}

// OS randomness without adding a UUID dependency. Set the UUID v4/variant bits,
// then use the protocol's dashless, 32-character representation.
pub(crate) fn random_id() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn ensure_dir(path: &Path, restrict_mode: bool) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_dir() || meta.file_type().is_symlink() => {
            return Err(io::Error::other("expected private directory"));
        }
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fs::DirBuilder::new().mode(0o700).create(path)?;
        }
        Err(e) => return Err(e),
    }
    if restrict_mode {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(crate) fn private_dir(path: &Path) -> io::Result<()> {
    ensure_dir(path, true)
}

pub(crate) fn private_file(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(io::Error::other("expected private regular file"));
    }
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

pub(crate) fn write_new(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(data)?;
    file.sync_all()
}

#[derive(Clone)]
struct ReadPrefix {
    path: PathBuf,
    directory: Arc<File>,
}

impl ReadPrefix {
    fn resolve(path: &Path) -> io::Result<Self> {
        let path = path.canonicalize()?;
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&path)?;
        Ok(Self {
            path,
            directory: Arc::new(directory),
        })
    }
}

#[derive(Clone)]
pub struct Store {
    pub(crate) root: PathBuf,
    // All clones serialize state.json writes here, independently of D-Bus
    // interface locks. Only save_bluetooth_restore may change the live record.
    state: Arc<Mutex<Option<State>>>,
    #[cfg(test)]
    state_writes: Arc<std::sync::atomic::AtomicUsize>,
    bluetooth_records_changed: tokio::sync::watch::Sender<()>,
    data_prefix: Option<ReadPrefix>,
    legacy: Option<(PathBuf, Option<ReadPrefix>)>,
}
impl Store {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            state: Default::default(),
            #[cfg(test)]
            state_writes: Default::default(),
            bluetooth_records_changed: Default::default(),
            data_prefix: None,
            legacy: None,
        }
    }

    pub fn from_environment() -> Result<Self> {
        let directory = |key| {
            std::env::var_os(key)
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
        };
        Self::from_directories(
            directory("HOME").as_deref(),
            directory("XDG_CONFIG_HOME").as_deref(),
            directory("XDG_DATA_HOME").as_deref(),
        )
    }

    fn from_directories(
        home: Option<&Path>,
        config: Option<&Path>,
        data: Option<&Path>,
    ) -> Result<Self> {
        // Both explicit and default XDG directories are trusted roots. Keep
        // the no-follow walk below the resolved directory.
        let home = home.map(Path::canonicalize);
        let default_config = home
            .as_ref()
            .and_then(|result| result.as_ref().ok())
            .map(|path| path.join(".config"));
        let legacy = config.or(default_config.as_deref()).map(|path| {
            let prefix = ReadPrefix::resolve(path).ok();
            let dir = prefix.as_ref().map_or(path, |prefix| &prefix.path);
            (dir.join("andromeda/phone"), prefix)
        });
        // XDG_DATA_HOME itself can be shared by other applications.
        let data = if let Some(path) = data {
            path.to_path_buf()
        } else {
            home.ok_or("HOME is unset or not absolute")??
                .join(".local/share")
        };
        fs::create_dir_all(&data)?;
        let data_prefix = ReadPrefix::resolve(&data)?;
        let data = &data_prefix.path;
        // This ancestor is outside the unit's writable exception. Do not chmod
        // it on every start when ProtectSystem=strict is active.
        ensure_dir(&data.join("andromeda"), false)?;
        let root = data.join("andromeda/connect");
        private_dir(&root)?;
        Ok(Self {
            data_prefix: Some(data_prefix),
            legacy,
            ..Self::new(root)
        })
    }

    #[cfg(test)]
    pub(crate) fn for_test(root: PathBuf) -> Self {
        Self::new(root)
    }

    #[cfg(test)]
    pub(crate) fn state_writes(&self) -> usize {
        self.state_writes.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(crate) fn read_regular(&self, path: &Path, limit: usize) -> Result<Vec<u8>> {
        read_regular(path, limit, self.data_prefix.as_ref())
    }

    pub fn load(&self, default_name: String) -> Result<State> {
        let mut current = self.state.lock().map_err(|_| "state unavailable")?;
        let path = self.root.join("state.json");
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
        {
            Ok(file) => {
                private_file(&path)?;
                file
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let state = State {
                    features: vec![],
                    device_name: default_name,
                    device_id: None,
                    quick_share_visibility: hidden_visibility(),
                    quick_share_visible_until: 0,
                    quick_share_bluetooth_scan: true,
                    legacy_import_pending: false,
                    quick_share_bluetooth_restore: BTreeMap::new(),
                };
                self.write_state(&state)?;
                *current = Some(state.clone());
                return Ok(state);
            }
            Err(e) => return Err(e.into()),
        };
        // Bound local state too; never silently replace a corrupt identity.
        let mut bytes = Vec::new();
        file.take(64 * 1024 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > 64 * 1024 {
            return Err("state is too large".into());
        }
        let mut state: State = serde_json::from_slice(&bytes)?;
        state.features = validate_features(state.features)?;
        if !matches!(
            state.quick_share_visibility.as_str(),
            "hidden" | "everyone" | "everyone-temporary"
        ) || (state.quick_share_visibility == "everyone-temporary")
            != (state.quick_share_visible_until != 0)
        {
            return Err("invalid Quick Share visibility".into());
        }
        for (path, saved) in &state.quick_share_bluetooth_restore {
            if path != &saved.adapter
                || !saved.adapter.starts_with("/org/bluez/")
                || zbus::ObjectPath::try_from(saved.adapter.as_str()).is_err()
                || saved.alias.len() > 1024
                || saved.encoded_alias.len() > 248
                || if saved.is_legacy() {
                    andromeda_connect_quickshare::bluetooth::BluetoothDeviceName::decode(
                        &saved.encoded_alias,
                    )
                    .is_err()
                } else {
                    saved != &BluetoothRestore::connectable(path.clone())
                }
            {
                return Err("invalid Bluetooth restore record".into());
            }
        }
        validate_device_name(&state.device_name)?;
        if let Some(id) = &state.device_id {
            validate_device_id(id)?;
        }
        *current = Some(state.clone());
        Ok(state)
    }

    pub fn save(&self, state: &State) -> Result<State> {
        let mut current = self.state.lock().map_err(|_| "state unavailable")?;
        let mut next = state.clone();
        if let Some(current) = current.as_ref() {
            next.quick_share_bluetooth_restore = current.quick_share_bluetooth_restore.clone();
        }
        self.write_state(&next)?;
        *current = Some(next.clone());
        Ok(next)
    }

    pub fn bluetooth_restore(&self) -> Result<BTreeMap<String, BluetoothRestore>> {
        let current = self.state.lock().map_err(|_| "state unavailable")?;
        Ok(current
            .as_ref()
            .ok_or("state not loaded")?
            .quick_share_bluetooth_restore
            .clone())
    }

    pub fn bluetooth_records_changed(&self) -> tokio::sync::watch::Receiver<()> {
        self.bluetooth_records_changed.subscribe()
    }

    pub fn save_bluetooth_restore(
        &self,
        adapter: &str,
        record: Option<BluetoothRestore>,
    ) -> Result<()> {
        let mut current = self.state.lock().map_err(|_| "state unavailable")?;
        let mut next = current.as_ref().ok_or("state not loaded")?.clone();
        if next.quick_share_bluetooth_restore.get(adapter) == record.as_ref() {
            return Ok(());
        }
        if let Some(record) = record {
            if record.adapter != adapter {
                return Err("Bluetooth restore adapter mismatch".into());
            }
            next.quick_share_bluetooth_restore
                .insert(adapter.into(), record);
        } else {
            next.quick_share_bluetooth_restore.remove(adapter);
        }
        // No await or interface lock while writing the record. fsync + rename
        // completes before the caller can make its first adapter change.
        self.write_state(&next)?;
        *current = Some(next);
        self.bluetooth_records_changed.send_replace(());
        Ok(())
    }

    fn write_state(&self, state: &State) -> Result<()> {
        let tmp = self.root.join(format!(".state-{}.tmp", random_id()?));
        let result = (|| {
            write_new(&tmp, &serde_json::to_vec(state)?)?;
            fs::rename(&tmp, self.root.join("state.json"))?;
            File::open(&self.root)?.sync_all()?;
            #[cfg(test)]
            self.state_writes
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }

    pub fn credentials(&self) -> Result<crate::link::Credentials> {
        let path = self.root.join("identity");
        let cert = self.read_regular(&path.join("kdeconnect-cert.pem"), 16 * 1024)?;
        let key = self.read_regular(&path.join("kdeconnect-key.pem"), 16 * 1024)?;
        crate::link::Credentials::from_pem(std::str::from_utf8(&cert)?, &key)
    }

    pub fn ensure_identity(&self, state: &mut State) -> Result<()> {
        let legacy = if !self.root.join("identity").try_exists()? {
            self.legacy
                .as_ref()
                .and_then(|(path, prefix)| import_identity(path, prefix.as_ref()).ok())
                .filter(|(id, _, _)| state.device_id.as_ref().is_none_or(|saved| saved == id))
        } else {
            None
        };
        if state.device_id.is_none() || legacy.is_some() && !state.legacy_import_pending {
            // Persist the id before publishing either credential. A crash must
            // never create a certificate whose CN disagrees with durable state.
            let mut next = state.clone();
            if next.device_id.is_none() {
                next.device_id = Some(match &legacy {
                    Some((id, _, _)) => id.clone(),
                    None => random_id()?,
                });
            }
            next.legacy_import_pending |= legacy.is_some();
            next = self.save(&next)?;
            *state = next;
        }
        let identity = self.root.join("identity");
        if identity.try_exists()? {
            private_dir(&identity)?;
            private_file(&identity.join("kdeconnect-cert.pem"))?;
            private_file(&identity.join("kdeconnect-key.pem"))?;
            let credentials = self.credentials()?;
            if andromeda_connect_proto::der::certificate_fields(credentials.cert.as_ref())?
                .common_name
                != state.device_id.as_deref().ok_or("missing id")?
            {
                return Err("identity differs from state".into());
            }
            return Ok(());
        }
        let (cert_pem, key_pem) = if let Some((_, cert, key)) = legacy {
            (cert, key)
        } else {
            let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
            let mut params = CertificateParams::default();
            params.distinguished_name = DistinguishedName::new();
            params.distinguished_name.push(
                DnType::CommonName,
                state.device_id.as_deref().ok_or("missing id")?,
            );
            let cert = params.self_signed(&key)?;
            (cert.pem(), key.serialize_pem().into_bytes())
        };
        // Publish both files as one directory rename, never a half-written pair.
        let staging = self.root.join(format!(".identity-{}.tmp", random_id()?));
        private_dir(&staging)?;
        let result = (|| {
            write_new(&staging.join("kdeconnect-cert.pem"), cert_pem.as_bytes())?;
            write_new(&staging.join("kdeconnect-key.pem"), &key_pem)?;
            File::open(&staging)?.sync_all()?;
            fs::rename(&staging, &identity)?;
            File::open(&self.root)?.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }
}

// Walk from a pinned, resolved prefix or strictly from / for other paths.
fn read_regular(path: &Path, limit: usize, prefix: Option<&ReadPrefix>) -> Result<Vec<u8>> {
    if let Some(prefix) = prefix {
        if let Ok(relative) = path.strip_prefix(&prefix.path) {
            return read_regular_at(&prefix.directory, relative, limit);
        }
    }
    let root = Path::new("/");
    read_regular_at(&File::open(root)?, path.strip_prefix(root)?, limit)
}

fn read_regular_at(directory: &File, path: &Path, limit: usize) -> Result<Vec<u8>> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::path::Component;
    let mut parent = None;
    let mut components = path.components().peekable();
    while let Some(component) = components.next() {
        let Component::Normal(name) = component else {
            return Err("invalid private path".into());
        };
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::CString::new(name.as_bytes())?;
        let last = components.peek().is_none();
        let flags = libc::O_RDONLY
            | libc::O_CLOEXEC
            | libc::O_NOFOLLOW
            | if last {
                libc::O_NONBLOCK
            } else {
                libc::O_DIRECTORY
            };
        // SAFETY: directory and name remain valid throughout openat; ownership
        // of a successful descriptor is transferred exactly once to File.
        let fd = unsafe {
            libc::openat(
                parent.as_ref().unwrap_or(directory).as_raw_fd(),
                name.as_ptr(),
                flags,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error().into());
        }
        let file = unsafe { File::from_raw_fd(fd) };
        if last {
            if !file.metadata()?.is_file() || file.metadata()?.len() > limit as u64 {
                return Err("invalid private file".into());
            }
            let mut bytes = Vec::new();
            file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
            if bytes.len() > limit {
                return Err("private file too large".into());
            }
            return Ok(bytes);
        }
        parent = Some(file);
    }
    Err("missing private file".into())
}

fn import_identity(path: &Path, prefix: Option<&ReadPrefix>) -> Result<(String, String, Vec<u8>)> {
    let cert = String::from_utf8(read_regular(
        &path.join("certificate.pem"),
        16 * 1024,
        prefix,
    )?)?;
    let key = read_regular(&path.join("private.pem"), 16 * 1024, prefix)?;
    let credentials = crate::link::Credentials::from_pem(&cert, &key)?;
    let id = andromeda_connect_proto::der::certificate_fields(credentials.cert.as_ref())?
        .common_name
        .to_owned();
    Ok((id, cert, key))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(Store);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .join(format!("andromeda-connect-test-{}", random_id().unwrap()));
            private_dir(&root).unwrap();
            Self(Store::for_test(root))
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0.root).unwrap();
        }
    }
    #[test]
    fn features_are_validated_and_deduplicated() {
        assert_eq!(
            validate_features(vec!["phone".into(), "phone".into(), "quick-share".into()]).unwrap(),
            ["phone", "quick-share"]
        );
        assert!(validate_features(vec!["Phone".into()]).is_err());
        assert!(validate_features(vec!["".into()]).is_err());
    }
    #[test]
    fn state_and_identity_survive_restart_with_private_permissions() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let mut state = store.load("电脑 🪐".into()).unwrap();
        assert!(state.device_id.is_none());
        assert!(!store.root.join("identity").exists());
        store.ensure_identity(&mut state).unwrap();
        state.features = vec!["phone".into()];
        store.save(&state).unwrap();
        let loaded = store.load("different".into()).unwrap();
        assert_eq!(loaded.device_name, state.device_name);
        assert_eq!(loaded.device_id, state.device_id);
        assert_eq!(loaded.features, state.features);
        assert_eq!(loaded.device_id.as_ref().unwrap().len(), 32);
        let key_path = store.root.join("identity/kdeconnect-key.pem");
        let key = fs::read_to_string(&key_path).unwrap();
        assert_eq!(
            KeyPair::from_pem(&key).unwrap().algorithm(),
            &PKCS_ECDSA_P256_SHA256
        );
        store.ensure_identity(&mut state).unwrap();
        assert_eq!(fs::read_to_string(key_path).unwrap(), key);
        for name in [
            "state.json",
            "identity/kdeconnect-cert.pem",
            "identity/kdeconnect-key.pem",
        ] {
            assert_eq!(
                fs::metadata(store.root.join(name))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        for name in ["", "identity"] {
            assert_eq!(
                fs::metadata(store.root.join(name))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }
        assert_eq!(fs::read_dir(&store.root).unwrap().count(), 2);
    }
    #[test]
    fn quickshare_visibility_migration_validation_and_persistence() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let path = store.root.join("state.json");
        fs::write(
            &path,
            br#"{"features":["phone"],"deviceName":"Test","deviceId":null}"#,
        )
        .unwrap();
        let mut state = store.load("ignored".into()).unwrap();
        assert_eq!(state.quick_share_visibility, "hidden");
        assert_eq!(state.quick_share_visible_until, 0);
        assert!(state.quick_share_bluetooth_scan);
        state.quick_share_bluetooth_scan = false;
        state.quick_share_visibility = "everyone-temporary".into();
        state.quick_share_visible_until = 123456789;
        store.save(&state).unwrap();
        let loaded = store.load("ignored".into()).unwrap();
        assert_eq!(loaded.features, ["phone"]);
        assert_eq!(loaded.quick_share_visibility, "everyone-temporary");
        assert_eq!(loaded.quick_share_visible_until, 123456789);
        assert!(!loaded.quick_share_bluetooth_scan);
        for (visibility, until) in [
            ("everyone", 1),
            ("hidden", 1),
            ("everyone-temporary", 0),
            ("contacts", 0),
        ] {
            state.quick_share_visibility = visibility.into();
            state.quick_share_visible_until = until;
            store.save(&state).unwrap();
            assert!(store.load("ignored".into()).is_err());
        }
    }
    #[test]
    fn quickshare_bluetooth_scan_rejects_non_boolean_state() {
        let fixture = Fixture::new();
        let mut state = serde_json::to_value(fixture.0.load("Test".into()).unwrap()).unwrap();
        assert_eq!(state["quickShareBluetoothScan"], true);
        for value in [
            serde_json::json!("true"),
            serde_json::json!(1),
            serde_json::Value::Null,
        ] {
            state["quickShareBluetoothScan"] = value;
            fs::write(
                fixture.0.root.join("state.json"),
                serde_json::to_vec(&state).unwrap(),
            )
            .unwrap();
            assert!(fixture.0.load("ignored".into()).is_err());
        }
    }
    #[test]
    fn bluetooth_write_ahead_record_is_durable_and_other_state_changes_preserve_it() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let state = store.load("Test".into()).unwrap();
        let endpoint = andromeda_connect_quickshare::endpoint::Endpoint {
            name: "Test".into(),
            kind: 3,
        };
        let encoded_alias =
            andromeda_connect_quickshare::bluetooth::BluetoothDeviceName::for_endpoint(
                *b"Test", &endpoint,
            )
            .unwrap()
            .encode()
            .unwrap();
        let saved = BluetoothRestore {
            adapter: "/org/bluez/hci0".into(),
            alias: "Original alias".into(),
            discoverable: false,
            discoverable_timeout: 180,
            encoded_alias,
            alias_accepted: true,
            discoverable_set: true,
            timeout_set: true,
            connectable_set: false,
        };
        store
            .clone()
            .save_bluetooth_restore(&saved.adapter, Some(saved.clone()))
            .unwrap();
        // A stale owner snapshot must merge the worker's write-ahead record.
        let mut state = store.save(&state).unwrap();
        assert!(state.quick_share_bluetooth_restore.get(&saved.adapter) == Some(&saved));
        let restarted = Store::new(store.root.clone());
        let mut recovered = restarted.load("ignored".into()).unwrap();
        assert!(recovered.quick_share_bluetooth_restore.get(&saved.adapter) == Some(&saved));
        state.device_name = "New name".into();
        store.save(&state).unwrap();
        assert!(
            store
                .load("ignored".into())
                .unwrap()
                .quick_share_bluetooth_restore
                .get(&saved.adapter)
                == Some(&saved)
        );
        store
            .clone()
            .save_bluetooth_restore(&saved.adapter, None)
            .unwrap();
        // A stale owner must not resurrect a record cleared by successful restore.
        recovered = store.save(&recovered).unwrap();
        assert!(recovered.quick_share_bluetooth_restore.is_empty());
        store.save(&recovered).unwrap();
        assert!(store
            .load("ignored".into())
            .unwrap()
            .quick_share_bluetooth_restore
            .is_empty());
    }
    #[test]
    fn bluetooth_records_migrate_and_recover_independently_without_stale_writes() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        let mut state = serde_json::to_value(store.load("Test".into()).unwrap()).unwrap();
        let encoded = andromeda_connect_quickshare::bluetooth::BluetoothDeviceName::for_endpoint(
            *b"Test",
            &andromeda_connect_quickshare::endpoint::Endpoint {
                name: "Test".into(),
                kind: 3,
            },
        )
        .unwrap()
        .encode()
        .unwrap();
        let a = BluetoothRestore {
            adapter: "/org/bluez/hci0".into(),
            alias: "A".into(),
            discoverable: false,
            discoverable_timeout: 180,
            encoded_alias: encoded,
            alias_accepted: true,
            discoverable_set: true,
            timeout_set: true,
            connectable_set: false,
        };
        let mut legacy = serde_json::to_value(&a).unwrap();
        legacy.as_object_mut().unwrap().remove("timeoutSet");
        legacy.as_object_mut().unwrap().remove("aliasAccepted");
        let decoded: BluetoothRestore = serde_json::from_value(legacy).unwrap();
        assert!(!decoded.connectable_set);
        assert!(
            !decoded.alias_accepted,
            "old records need an encoded alias to restore"
        );
        assert!(
            !decoded.timeout_set,
            "old records default to prior restore rules"
        );
        state["quickShareBluetoothRestore"] = serde_json::to_value(&a).unwrap();
        fs::write(
            store.root.join("state.json"),
            serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();
        let stale = store.load("ignored".into()).unwrap();
        assert!(stale.quick_share_bluetooth_restore.get(&a.adapter) == Some(&a));
        let mut b = a.clone();
        b.adapter = "/org/bluez/hci1".into();
        b.alias = "B".into();
        store
            .save_bluetooth_restore(&b.adapter, Some(b.clone()))
            .unwrap();
        assert!(store
            .save_bluetooth_restore(&a.adapter, Some(b.clone()))
            .is_err());
        let persisted: serde_json::Value =
            serde_json::from_slice(&fs::read(store.root.join("state.json")).unwrap()).unwrap();
        assert_eq!(
            persisted["quickShareBluetoothRestore"]
                .as_object()
                .unwrap()
                .len(),
            2
        );
        let restarted = Store::new(store.root.clone());
        assert_eq!(
            restarted
                .load("ignored".into())
                .unwrap()
                .quick_share_bluetooth_restore
                .len(),
            2
        );
        // Recover only B while A is absent; stale configuration cannot erase A
        // or resurrect the cleared B record.
        store.save_bluetooth_restore(&b.adapter, None).unwrap();
        store.save(&stale).unwrap();
        let saved = store.bluetooth_restore().unwrap();
        assert_eq!(saved.len(), 1);
        assert!(saved.get(&a.adapter) == Some(&a));
        store.save_bluetooth_restore(&a.adapter, None).unwrap();
        store.save(&stale).unwrap();
        assert!(store.bluetooth_restore().unwrap().is_empty());
        // Map keys are validated against the embedded adapter path.
        state["quickShareBluetoothRestore"] = serde_json::json!({b.adapter: a});
        fs::write(
            store.root.join("state.json"),
            serde_json::to_vec(&state).unwrap(),
        )
        .unwrap();
        assert!(Store::new(store.root.clone())
            .load("ignored".into())
            .is_err());
    }
    #[test]
    fn corrupt_state_and_partial_identity_fail_closed() {
        let fixture = Fixture::new();
        let store = &fixture.0;
        fs::write(store.root.join("state.json"), b"{").unwrap();
        assert!(store.load("default".into()).is_err());
        fs::remove_file(store.root.join("state.json")).unwrap();
        let mut state = store.load("default".into()).unwrap();
        private_dir(&store.root.join("identity")).unwrap();
        assert!(store.ensure_identity(&mut state).is_err());
        assert!(!store.root.join("identity/kdeconnect-key.pem").exists());
    }
}

#[cfg(test)]
mod import_tests {
    use super::*;
    use crate::{devices::Trusted, link::tests::pem_identity};
    fn fixture() -> Store {
        let root =
            std::env::temp_dir().join(format!("andromeda-import-test-{}", random_id().unwrap()));
        private_dir(&root).unwrap();
        Store::for_test(root)
    }
    #[test]
    fn trusted_home_and_xdg_prefixes_accept_symlinked_ancestors_only() {
        use std::os::unix::fs::symlink;

        let fixture = fixture();
        let home = fixture.root.join("var/home/user");
        let legacy = home.join(".config/andromeda/phone");
        fs::create_dir_all(&legacy).unwrap();
        symlink("var/home", fixture.root.join("home")).unwrap();
        let home_alias = fixture.root.join("home/user");
        let config_alias = fixture.root.join("config");
        let data_alias = fixture.root.join("data");
        symlink(home.join(".config"), &config_alias).unwrap();
        fs::create_dir_all(home.join("data")).unwrap();
        symlink(home.join("data"), &data_alias).unwrap();

        let id = "a".repeat(32);
        let (cert, key) = pem_identity(&id);
        write_new(&legacy.join("certificate.pem"), cert.as_bytes()).unwrap();
        write_new(&legacy.join("private.pem"), key.as_bytes()).unwrap();
        let store = Store::from_directories(Some(&home_alias), None, None).unwrap();
        let mut state = store.load("Test".into()).unwrap();
        store.ensure_identity(&mut state).unwrap();
        assert_eq!(state.device_id.as_deref(), Some(id.as_str()));
        assert!(state.legacy_import_pending);
        assert!(store.credentials().is_ok());

        let store =
            Store::from_directories(Some(&home_alias), Some(&config_alias), Some(&data_alias))
                .unwrap();
        let mut state = store.load("Test".into()).unwrap();
        store.ensure_identity(&mut state).unwrap();
        assert_eq!(state.device_id.as_deref(), Some(id.as_str()));
        assert!(store.credentials().is_ok());
        assert!(store
            .read_regular(
                &config_alias.join("andromeda/phone/certificate.pem"),
                16 * 1024
            )
            .is_err());

        let credentials = store.root.join("identity");
        fs::rename(&credentials, store.root.join("real-identity")).unwrap();
        symlink("real-identity", &credentials).unwrap();
        assert!(store.credentials().is_err());
        fs::rename(&legacy, legacy.with_file_name("real-phone")).unwrap();
        symlink("real-phone", &legacy).unwrap();
        let (path, prefix) = store.legacy.as_ref().unwrap();
        assert!(import_identity(path, prefix.as_ref()).is_err());
        fs::remove_dir_all(&fixture.root).unwrap();
    }
    #[test]
    fn symlinked_default_xdg_dirs_import_and_reopen_identity() {
        use std::os::unix::fs::symlink;

        let fixture = fixture();
        let home = fixture.root.join("home");
        let config = fixture.root.join("config");
        let data = fixture.root.join("data");
        let legacy = config.join("andromeda/phone");
        fs::create_dir_all(home.join(".local")).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir(&data).unwrap();
        symlink(&config, home.join(".config")).unwrap();
        symlink(&data, home.join(".local/share")).unwrap();

        let id = "a".repeat(32);
        let (cert, key) = pem_identity(&id);
        write_new(&legacy.join("certificate.pem"), cert.as_bytes()).unwrap();
        write_new(&legacy.join("private.pem"), key.as_bytes()).unwrap();
        {
            let store = Store::from_directories(Some(&home), None, None).unwrap();
            assert_eq!(
                store.root,
                data.canonicalize().unwrap().join("andromeda/connect")
            );
            let mut state = store.load("Test".into()).unwrap();
            store.ensure_identity(&mut state).unwrap();
            assert_eq!(state.device_id.as_deref(), Some(id.as_str()));
            assert!(state.legacy_import_pending);
        }
        let store = Store::from_directories(Some(&home), None, None).unwrap();
        let mut state = store.load("Test".into()).unwrap();
        store.ensure_identity(&mut state).unwrap();
        assert!(store.credentials().is_ok());

        let identity = store.root.join("identity");
        fs::rename(&identity, store.root.join("real-identity")).unwrap();
        symlink("real-identity", &identity).unwrap();
        assert!(store.credentials().is_err());
        fs::rename(&legacy, legacy.with_file_name("real-phone")).unwrap();
        symlink("real-phone", &legacy).unwrap();
        let (path, prefix) = store.legacy.as_ref().unwrap();
        assert!(import_identity(path, prefix.as_ref()).is_err());
        fs::remove_dir_all(fixture.root).unwrap();
    }
    #[test]
    fn legacy_requires_matching_regular_files_and_private_paths() {
        let store = fixture();
        let directory = &store.root;
        let id = "a".repeat(32);
        let (cert, key) = pem_identity(&id);
        write_new(&directory.join("certificate.pem"), cert.as_bytes()).unwrap();
        write_new(&directory.join("private.pem"), key.as_bytes()).unwrap();
        assert_eq!(import_identity(directory, None).unwrap().0, id);
        let (_, other_key) = pem_identity(&"b".repeat(32));
        fs::write(directory.join("private.pem"), other_key).unwrap();
        assert!(import_identity(directory, None).is_err());
        fs::remove_file(directory.join("private.pem")).unwrap();
        std::os::unix::fs::symlink("certificate.pem", directory.join("private.pem")).unwrap();
        assert!(import_identity(directory, None).is_err());
        let alias = directory.with_extension("symlink");
        std::os::unix::fs::symlink(directory, &alias).unwrap();
        assert!(read_regular(&alias.join("certificate.pem"), 16 * 1024, None).is_err());
        fs::remove_file(alias).unwrap();
        fs::remove_file(directory.join("private.pem")).unwrap();
        fs::write(directory.join("private.pem"), vec![0; 16385]).unwrap();
        assert!(import_identity(directory, None).is_err());
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn trust_is_durable_private_and_symlinks_are_refused() {
        let store = fixture();
        let id = "a".repeat(32);
        let (certificate, _) = pem_identity(&id);
        let trust = Trusted {
            id: id.clone(),
            name: "Test".into(),
            kind: "phone".into(),
            certificate,
            quick_share_trusted: true,
        };
        store.save_device(&trust).unwrap();
        let stale = store
            .root
            .join("devices/.device-00000000000000000000000000000000.tmp");
        write_new(&stale, b"incomplete").unwrap();
        let loaded = store.load_devices().unwrap();
        assert_eq!(loaded[&id].certificate, trust.certificate);
        assert!(loaded[&id].quick_share_trusted);
        let file = store.root.join(format!("devices/{id}.json"));
        let mut json = serde_json::to_value(&trust).unwrap();
        assert_eq!(json["quickShareTrusted"], true);
        json.as_object_mut().unwrap().remove("quickShareTrusted");
        fs::write(&file, serde_json::to_vec(&json).unwrap()).unwrap();
        assert!(!store.load_devices().unwrap()[&id].quick_share_trusted);
        for invalid in [
            serde_json::json!("true"),
            serde_json::json!(1),
            serde_json::Value::Null,
        ] {
            json["quickShareTrusted"] = invalid;
            fs::write(&file, serde_json::to_vec(&json).unwrap()).unwrap();
            assert!(store.load_devices().is_err());
        }
        store.save_device(&trust).unwrap();
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(store.root.join("devices"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        store.remove_device(&id).unwrap();
        assert!(store.load_devices().unwrap().is_empty());
        let target = store.root.join("target");
        fs::write(&target, b"{}").unwrap();
        std::os::unix::fs::symlink(target, file).unwrap();
        assert!(store.load_devices().is_err());
        fs::remove_dir_all(store.root).unwrap();
    }
}
