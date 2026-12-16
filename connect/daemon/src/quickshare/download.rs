use super::{info::peer_string, Result};
use crate::{home::Home, open_files, received::Inbox, send_files::MAX_FOLDER_DEPTH};
use andromeda_connect_quickshare::{
    names::{numbered, sanitize, Names},
    payload::Progress,
    proto::location_nearby_connections::payload_transfer_frame::{PayloadChunk, PayloadHeader},
};
use hyper::body::Bytes;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::{CString, OsStr},
    fs::{self, File},
    io::{self, Seek, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::MetadataExt},
    },
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

type Job = Box<dyn FnOnce(&mut Option<Download>) + Send>;
const SPACE_FLOOR: u64 = 512 * 1024 * 1024;
const SPACE_CHECK_BYTES: u64 = 64 * 1024 * 1024;
type Statvfs = dyn Fn(&File) -> io::Result<u64> + Send + Sync;

#[derive(Clone)]
pub(super) struct OfferedFile {
    pub id: i64,
    pub name: String,
    pub size: u64,
    pub parent_folder: Option<String>,
}

#[derive(Clone)]
pub(super) struct Destination {
    pub path: PathBuf,
    home: Option<Home>,
    inbox: Option<Inbox>,
    #[cfg(test)]
    mkdir_error: Option<i32>,
}

impl Destination {
    pub fn new(home: Home, inbox: Inbox) -> Self {
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.path().join(".config"));
        Self {
            path: home.resolved_path(directory(home.path(), &config)),
            home: Some(home),
            inbox: Some(inbox),
            #[cfg(test)]
            mkdir_error: None,
        }
    }

    pub fn ensure_directory(&self) {
        if let Err(error) = self.open_directory() {
            tracing::warn!(%error, "could not create the Swoop Share folder");
        }
    }

    fn open_directory(&self) -> Result<File> {
        let (mut dir, relative) = Home::walk_start(self.home.as_ref(), &self.path)?;
        for component in relative.components() {
            let Component::Normal(name) = component else {
                return Err("invalid download directory".into());
            };
            dir = match open_directory(&dir, name) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    #[cfg(test)]
                    if let Some(errno) = self.mkdir_error {
                        return Err(io::Error::from_raw_os_error(errno).into());
                    }
                    match mkdir(&dir, name) {
                        Ok(()) => {}
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                        Err(error) => return Err(error.into()),
                    }
                    open_directory(&dir, name)?
                }
                result => result?,
            };
        }
        Ok(dir)
    }

    pub fn record_received(&self, paths: &[String], from: &str) {
        if let Some(inbox) = &self.inbox {
            inbox.record(paths, &peer_string("device-name", from));
        }
    }

    #[cfg(test)]
    pub fn with_mkdir_error(mut self, errno: i32) -> Self {
        self.mkdir_error = Some(errno);
        self
    }
}

#[cfg(test)]
impl From<PathBuf> for Destination {
    fn from(path: PathBuf) -> Self {
        Self {
            path,
            home: None,
            inbox: None,
            mkdir_error: None,
        }
    }
}

struct Space {
    // Sum of bytes not yet written, keyed by the directory's filesystem st_dev.
    remaining: Mutex<HashMap<u64, Reserved>>,
    statvfs: Box<Statvfs>,
}
#[derive(Default)]
struct Reserved {
    bytes: u64,
    offers: u64,
}
impl Space {
    fn shared() -> Arc<Self> {
        static SPACE: OnceLock<Arc<Space>> = OnceLock::new();
        SPACE.get_or_init(|| Self::new(free_bytes)).clone()
    }
    fn new(statvfs: impl Fn(&File) -> io::Result<u64> + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            remaining: Mutex::new(HashMap::new()),
            statvfs: Box::new(statvfs),
        })
    }
    fn fits(&self, dir: &File, outstanding: u64, total: u64) -> Result<bool> {
        Ok((self.statvfs)(dir)?
            .checked_sub(outstanding)
            .and_then(|space| space.checked_sub(total))
            .is_some_and(|space| space >= SPACE_FLOOR))
    }
    fn has_space(&self, dir: &File, total: u64) -> Result<bool> {
        let device = dir.metadata()?.dev();
        let remaining = self
            .remaining
            .lock()
            .map_err(|_| "space table unavailable")?;
        let outstanding = remaining.get(&device).map_or(0, |r| r.bytes);
        self.fits(dir, outstanding, total)
    }
    fn reserve(self: &Arc<Self>, dir: &File, total: u64) -> Result<Option<Reservation>> {
        let device = dir.metadata()?.dev();
        let mut remaining = self
            .remaining
            .lock()
            .map_err(|_| "space table unavailable")?;
        let outstanding = remaining.get(&device).map_or(0, |r| r.bytes);
        if !self.fits(dir, outstanding, total)? {
            return Ok(None);
        }
        let reserved = remaining.entry(device).or_default();
        reserved.bytes = outstanding.checked_add(total).ok_or("space overflow")?;
        reserved.offers = reserved
            .offers
            .checked_add(1)
            .ok_or("offer count overflow")?;
        Ok(Some(Reservation {
            space: self.clone(),
            device,
            remaining: total,
            since_check: 0,
        }))
    }
}
struct Reservation {
    space: Arc<Space>,
    device: u64,
    remaining: u64,
    since_check: u64,
}
impl Reservation {
    fn written(&mut self, dir: &File, bytes: u64) -> Result<()> {
        let mut remaining = self
            .space
            .remaining
            .lock()
            .map_err(|_| "space table unavailable")?;
        self.remaining = self
            .remaining
            .checked_sub(bytes)
            .ok_or("reservation exceeded")?;
        let total = remaining
            .get_mut(&self.device)
            .ok_or("missing reservation")?;
        total.bytes = total
            .bytes
            .checked_sub(bytes)
            .ok_or("reservation exceeded")?;
        self.since_check = self.since_check.saturating_add(bytes);
        if self.since_check >= SPACE_CHECK_BYTES || self.remaining == 0 {
            self.check_floor(dir, total.bytes)?;
            self.since_check = 0;
        }
        Ok(())
    }
    fn restart(&mut self, file: &File, bytes: u64) -> Result<()> {
        let mut remaining = self
            .space
            .remaining
            .lock()
            .map_err(|_| "space table unavailable")?;
        let total = remaining
            .get_mut(&self.device)
            .ok_or("missing reservation")?;
        let outstanding = total.bytes.checked_add(bytes).ok_or("space overflow")?;
        let restored = self.remaining.checked_add(bytes).ok_or("space overflow")?;
        // Restore the reservation while freeing the bytes, so another offer
        // cannot claim the space between truncation and updating the table.
        file.set_len(0)?;
        total.bytes = outstanding;
        self.remaining = restored;
        Ok(())
    }
    fn check(&self, dir: &File) -> Result<()> {
        let remaining = self
            .space
            .remaining
            .lock()
            .map_err(|_| "space table unavailable")?;
        self.check_floor(
            dir,
            remaining
                .get(&self.device)
                .map(|r| r.bytes)
                .ok_or("missing reservation")?,
        )
    }
    fn check_floor(&self, dir: &File, outstanding: u64) -> Result<()> {
        if (self.space.statvfs)(dir)?
            .checked_sub(outstanding)
            .is_none_or(|free| free < SPACE_FLOOR)
        {
            return Err(io::Error::from_raw_os_error(libc::ENOSPC).into());
        }
        Ok(())
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut remaining) = self.space.remaining.lock() {
            if let Some(total) = remaining.get_mut(&self.device) {
                total.bytes = total.bytes.saturating_sub(self.remaining);
                total.offers = total.offers.saturating_sub(1);
                if total.offers == 0 {
                    remaining.remove(&self.device);
                }
            }
        }
    }
}
fn free_bytes(dir: &File) -> io::Result<u64> {
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: stat points to writable storage and dir is an open directory fd.
    if unsafe { libc::fstatvfs(dir.as_raw_fd(), stat.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: successful fstatvfs initialized every field.
    let stat = unsafe { stat.assume_init() };
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

// The blocking worker owns every fd, including their Drop cleanup. Keep this handle outside
// cancellable session futures, close the queue, then join before reporting a terminal state.
pub(super) struct Worker {
    jobs: mpsc::Sender<Job>,
    task: JoinHandle<()>,
    space: Arc<Space>,
}
impl Worker {
    pub fn new() -> Self {
        Self::with_space(Space::shared())
    }
    #[cfg(test)]
    pub fn with_statvfs(
        statvfs: impl Fn(&File) -> io::Result<u64> + Send + Sync + 'static,
    ) -> Self {
        Self::with_space(Space::new(statvfs))
    }
    fn with_space(space: Arc<Space>) -> Self {
        let (jobs, mut incoming) = mpsc::channel::<Job>(1);
        let task = tokio::task::spawn_blocking(move || {
            let mut download = None;
            while let Some(job) = incoming.blocking_recv() {
                job(&mut download);
            }
            drop(download);
        });
        Self { jobs, task, space }
    }
    async fn call<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&mut Option<Download>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (reply, result) = oneshot::channel();
        self.jobs
            .send(Box::new(move |download| {
                let _ = reply.send(operation(download));
            }))
            .await
            .map_err(|_| "download worker closed")?;
        result.await.map_err(|_| "download worker closed")?
    }
    pub async fn prepare(
        &self,
        destination: impl Into<Destination>,
        transfer: String,
        files: Vec<OfferedFile>,
    ) -> Result<Vec<(String, u64)>> {
        let destination = destination.into();
        self.call(move |slot| {
            let mut download = Download::open(&destination, &transfer)?;
            for file in files {
                download.add(file)?;
            }
            let names = download.names();
            *slot = Some(download);
            Ok(names)
        })
        .await
    }
    pub async fn has_space(&self, total: u64) -> Result<bool> {
        let space = self.space.clone();
        self.call(move |slot| {
            let download = slot.as_ref().ok_or("missing download")?;
            space.has_space(&download.dir, total)
        })
        .await
    }
    pub async fn start(&self, total: u64) -> Result<bool> {
        let space = self.space.clone();
        self.call(move |slot| {
            let download = slot.as_mut().ok_or("missing download")?;
            let Some(reservation) = space.reserve(&download.dir, total)? else {
                return Ok(false);
            };
            download.space = Some(reservation);
            download.start()?;
            Ok(true)
        })
        .await
    }
    pub async fn write(
        &self,
        header: PayloadHeader,
        chunk: PayloadChunk,
    ) -> Result<(u64, Option<Vec<String>>)> {
        self.write_and_finish(move |download| download.write(&header, &chunk))
            .await
    }
    pub async fn write_upload(
        &self,
        id: i64,
        offset: u64,
        bytes: Bytes,
        last: bool,
    ) -> Result<(u64, Option<Vec<String>>)> {
        self.write_and_finish(move |download| {
            download.write_part(id, &bytes, |progress| {
                progress.advance_bytes(offset, bytes.len(), last)
            })
        })
        .await
    }
    async fn write_and_finish(
        &self,
        write: impl FnOnce(&mut Download) -> Result<bool> + Send + 'static,
    ) -> Result<(u64, Option<Vec<String>>)> {
        self.call(move |slot| {
            let download = slot.as_mut().ok_or("missing download")?;
            let paths = if write(download)? {
                Some(download.finish()?)
            } else {
                None
            };
            Ok((download.done(), paths))
        })
        .await
    }
    pub async fn restart(&self, id: i64) -> Result<u64> {
        self.call(move |slot| {
            let download = slot.as_mut().ok_or("missing download")?;
            download.restart(id)?;
            Ok(download.done())
        })
        .await
    }
    pub async fn cleanup(self) -> Result<()> {
        drop(self.jobs);
        self.task.await?;
        Ok(())
    }
}

fn directory(home: &Path, config: &Path) -> PathBuf {
    fs::read_to_string(config.join("user-dirs.dirs"))
        .ok()
        .and_then(|text| configured_directory(home, &text))
        .filter(|path| path != home)
        .unwrap_or_else(|| home.join("Downloads"))
        .join("Swoop Share")
}
fn configured_directory(home: &Path, text: &str) -> Option<PathBuf> {
    for line in text.lines().take(1024) {
        let Some(value) = line
            .trim()
            .strip_prefix("XDG_DOWNLOAD_DIR=")
            .and_then(|v| v.strip_prefix('"'))
            .and_then(|v| v.strip_suffix('"'))
        else {
            continue;
        };
        let path = if let Some(rest) = value.strip_prefix("$HOME/") {
            if rest.contains(['$', '`', '\\', '"', '\0']) {
                continue;
            }
            home.join(rest)
        } else {
            if value.contains(['$', '`', '\\', '"', '\0']) {
                continue;
            }
            PathBuf::from(value)
        };
        if path.is_absolute() {
            return Some(path);
        }
    }
    None
}

fn cstr(name: impl AsRef<OsStr>) -> io::Result<CString> {
    CString::new(name.as_ref().as_bytes()).map_err(|_| io::Error::other("invalid file name"))
}
fn unlink(dir: &File, name: &str, flags: i32) {
    if let Ok(name) = cstr(name) {
        // SAFETY: directory fd and NUL-terminated single-component name remain valid.
        unsafe {
            libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), flags);
        }
    }
}
fn open_directory(dir: &File, name: impl AsRef<OsStr>) -> io::Result<File> {
    let name = cstr(name)?;
    // SAFETY: held directory fd and one NUL-terminated component.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openat returned a new owned fd.
    Ok(unsafe { File::from_raw_fd(fd) })
}
fn mkdir(dir: &File, name: impl AsRef<OsStr>) -> io::Result<()> {
    let name = cstr(name)?;
    // SAFETY: held directory fd and one NUL-terminated component.
    if unsafe { libc::mkdirat(dir.as_raw_fd(), name.as_ptr(), 0o755) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
fn parent_components(parent: &str) -> Option<Vec<&str>> {
    let mut components = Vec::new();
    for name in parent.split('/') {
        if components.len() == MAX_FOLDER_DEPTH
            || name.is_empty()
            || matches!(name, "." | "..")
            || name.contains('\0')
        {
            return None;
        }
        components.push(name);
    }
    Some(components)
}

fn fits_path(path: &Path) -> bool {
    // PATH_MAX includes the terminating NUL; NAME_MAX counts only component bytes.
    path.as_os_str().len() < libc::PATH_MAX as usize
        && path
            .components()
            .all(|component| component.as_os_str().len() <= libc::NAME_MAX as usize)
}

const MAX_RECEIVED_FOLDERS: usize = 4096;

#[derive(Default)]
struct Folder {
    children: BTreeMap<String, Folder>,
    names: Names,
    parts: Vec<usize>,
    created: Option<(String, u64, u64)>,
}
impl Folder {
    fn missing(&self, components: &[&str]) -> usize {
        let mut folder = self;
        for (index, name) in components.iter().enumerate() {
            let Some(child) = folder.children.get(*name) else {
                return components.len().saturating_sub(index);
            };
            folder = child;
        }
        0
    }

    fn create(parent: &File, path: &Path, base: &str) -> Result<Option<(String, File, PathBuf)>> {
        for index in 0..100_000 {
            let name = numbered(base, index);
            let target = path.join(&name);
            if !fits_path(&target) {
                return Ok(None);
            }
            match mkdir(parent, &name) {
                Ok(()) => {
                    let dir = open_directory(parent, &name)?;
                    return Ok(Some((name, dir, target)));
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
        }
        Err("too many folder conflicts".into())
    }

    fn publish(
        &mut self,
        staging: &File,
        dir: &File,
        path: &Path,
        parts: &mut [Part],
    ) -> Result<bool> {
        let mut published = false;
        for &index in &self.parts {
            let part = parts.get_mut(index).ok_or("missing file")?;
            loop {
                let target = path.join(&part.name);
                if !fits_path(&target) {
                    break;
                }
                if part.publish(staging, dir, target)? {
                    published = true;
                    break;
                }
                part.name = self.names.reserve(&part.base)?;
            }
        }
        // Keep original components as keys so equal sanitized names get separate directories.
        for (raw, child) in &mut self.children {
            let Some((name, file, target)) = Self::create(dir, path, &sanitize(raw))? else {
                continue;
            };
            let stat = file.metadata()?;
            child.created = Some((name, stat.dev(), stat.ino()));
            if child.publish(staging, &file, &target, parts)? {
                file.sync_all()?;
                published = true;
            } else {
                child.remove(dir, parts);
                child.created = None;
            }
        }
        Ok(published)
    }

    fn rollback(&self, dir: &File, parts: &[Part]) {
        for &index in &self.parts {
            if let Some(part) = parts
                .get(index)
                .filter(|part| part.nested && part.published.is_some())
            {
                unlink(dir, &part.name, 0);
            }
        }
        for child in self.children.values() {
            child.remove(dir, parts);
        }
    }

    fn remove(&self, parent: &File, parts: &[Part]) {
        let Some((name, dev, ino)) = &self.created else {
            return;
        };
        if let Ok(file) = open_directory(parent, name) {
            if file
                .metadata()
                .is_ok_and(|stat| stat.dev() == *dev && stat.ino() == *ino)
            {
                self.rollback(&file, parts);
                unlink(parent, name, libc::AT_REMOVEDIR);
            }
        }
    }
}

struct Download {
    dir: File,
    path: PathBuf,
    files: Vec<Part>,
    reserved: HashSet<String>,
    folders: Folder,
    folder_count: usize,
    committed: bool,
    transfer: String,
    space: Option<Reservation>,
    descriptors: open_files::Reservation,
}
struct Part {
    id: i64,
    base: String,
    name: String,
    temporary: String,
    file: Option<File>,
    progress: Progress,
    published: Option<PathBuf>,
    nested: bool,
}
impl Part {
    fn publish(&mut self, staging: &File, dir: &File, target_path: PathBuf) -> Result<bool> {
        let source = cstr(&self.temporary)?;
        let target = cstr(&self.name)?;
        // SAFETY: both names are single components relative to held directory fds.
        let result = unsafe {
            libc::renameat2(
                staging.as_raw_fd(),
                source.as_ptr(),
                dir.as_raw_fd(),
                target.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        if result == 0 {
            self.published = Some(target_path);
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::AlreadyExists {
            return Ok(false);
        }
        Err(error.into())
    }
}
impl Download {
    pub fn open(destination: &Destination, transfer: &str) -> Result<Self> {
        // IDs are local, not peer input. Bound them so every part stays within NAME_MAX.
        if transfer.is_empty()
            || transfer.len() > 32
            || !transfer.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            return Err("invalid transfer id".into());
        }
        let mut descriptors = open_files::Reservation::default();
        descriptors.resize(2)?;
        let dir = destination.open_directory()?;
        descriptors.resize(1)?;
        Ok(Self {
            dir,
            path: destination.path.clone(),
            files: Vec::new(),
            reserved: HashSet::new(),
            folders: Folder::default(),
            folder_count: 0,
            committed: false,
            transfer: transfer.into(),
            space: None,
            descriptors,
        })
    }
    fn exists(dir: &File, name: &str) -> Result<bool> {
        let name = cstr(name)?;
        let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: valid directory fd, C string, and writable stat; never follows symlinks.
        if unsafe {
            libc::fstatat(
                dir.as_raw_fd(),
                name.as_ptr(),
                stat.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } == 0
        {
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::NotFound {
            Ok(false)
        } else {
            Err(error.into())
        }
    }
    fn reserve(dir: &File, reserved: &mut HashSet<String>, base: &str) -> Result<String> {
        for n in 0..100_000 {
            let name = numbered(base, n);
            if !reserved.contains(&name) && !Self::exists(dir, &name)? {
                reserved.insert(name.clone());
                return Ok(name);
            }
        }
        Err("too many file conflicts".into())
    }
    pub fn add(
        &mut self,
        OfferedFile {
            id,
            name,
            size,
            parent_folder,
        }: OfferedFile,
    ) -> Result<String> {
        if self.files.len() >= 1000 || self.files.iter().any(|f| f.id == id) {
            return Err("invalid files".into());
        }
        let base = sanitize(&name);
        let parent = parent_folder
            .as_deref()
            .and_then(parent_components)
            .and_then(|components| {
                let mut path = self.path.clone();
                for component in &components {
                    path.push(sanitize(component));
                }
                path.push(&base);
                let count = self
                    .folder_count
                    .saturating_add(self.folders.missing(&components));
                (count <= MAX_RECEIVED_FOLDERS && fits_path(&path)).then_some((components, count))
            });
        if parent.is_none() && parent_folder.is_some() {
            tracing::warn!("invalid Quick Share parent folder; saving file in Swoop Share");
        }
        let nested = parent.is_some();
        let (name, temporary) = if let Some((components, count)) = parent {
            self.folder_count = count;
            let mut folder = &mut self.folders;
            for name in components {
                folder = folder.children.entry(name.into()).or_default();
            }
            folder.parts.push(self.files.len());
            (
                folder.names.reserve(&base)?,
                format!("..{}.{}.andromeda-part", self.files.len(), self.transfer),
            )
        } else {
            let name = Self::reserve(&self.dir, &mut self.reserved, &base)?;
            let temporary = format!(".{name}.{}.andromeda-part", self.transfer);
            (name, temporary)
        };
        if temporary.len() > libc::NAME_MAX as usize {
            return Err("part name too long".into());
        }
        self.files.push(Part {
            id,
            base,
            name: name.clone(),
            temporary,
            file: None,
            progress: Progress {
                size,
                offset: 0,
                finished: false,
            },
            published: None,
            nested,
        });
        Ok(name)
    }
    pub fn start(&mut self) -> Result<()> {
        if let Some(space) = &self.space {
            space.check(&self.dir)?;
        }
        // Keep room for the staging directory, the publish walk and reopening a child during cleanup.
        self.descriptors
            .resize(self.files.len().saturating_add(2 + MAX_FOLDER_DEPTH))?;
        for part in &mut self.files {
            let c = cstr(&part.temporary)?;
            // SAFETY: held directory fd and a single-component C string; exclusive no-follow open.
            let fd = unsafe {
                libc::openat(
                    self.dir.as_raw_fd(),
                    c.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o644,
                )
            };
            if fd < 0 {
                return Err(io::Error::last_os_error().into());
            }
            // SAFETY: openat returned a new owned fd.
            part.file = Some(unsafe { File::from_raw_fd(fd) });
        }
        Ok(())
    }
    pub fn names(&self) -> Vec<(String, u64)> {
        self.files
            .iter()
            .map(|f| (f.name.clone(), f.progress.size))
            .collect()
    }
    pub fn write(&mut self, header: &PayloadHeader, chunk: &PayloadChunk) -> Result<bool> {
        let id = header.id.ok_or("missing payload id")?;
        self.write_part(id, chunk.body(), |progress| progress.advance(header, chunk))
    }
    fn write_part(
        &mut self,
        id: i64,
        bytes: &[u8],
        advance: impl FnOnce(&mut Progress) -> andromeda_connect_quickshare::Result<bool>,
    ) -> Result<bool> {
        let part = self
            .files
            .iter_mut()
            .find(|f| f.id == id)
            .ok_or("unknown payload")?;
        let last = advance(&mut part.progress)?;
        let file = part.file.as_mut().ok_or("download not started")?;
        file.write_all(bytes)?;
        if let Some(space) = &mut self.space {
            space.written(&self.dir, u64::try_from(bytes.len())?)?;
        }
        if last {
            file.sync_all()?;
        }
        Ok(last && self.files.iter().all(|f| f.progress.finished))
    }
    fn restart(&mut self, id: i64) -> Result<()> {
        let part = self
            .files
            .iter_mut()
            .find(|part| part.id == id)
            .ok_or("unknown payload")?;
        if part.progress.finished {
            return Err("payload already finished".into());
        }
        let file = part.file.as_mut().ok_or("download not started")?;
        file.rewind()?;
        if let Some(space) = &mut self.space {
            space.restart(file, part.progress.offset)?;
        } else {
            file.set_len(0)?;
        }
        part.progress.offset = 0;
        Ok(())
    }
    pub fn done(&self) -> u64 {
        self.files
            .iter()
            .fold(0u64, |total, f| total.saturating_add(f.progress.offset))
    }
    fn publish_flat(
        dir: &File,
        path: &Path,
        reserved: &mut HashSet<String>,
        part: &mut Part,
    ) -> Result<()> {
        loop {
            let target = path.join(&part.name);
            if !fits_path(&target) {
                return Err(io::Error::from_raw_os_error(libc::ENAMETOOLONG).into());
            }
            if part.publish(dir, dir, target)? {
                return Ok(());
            }
            part.name = Self::reserve(dir, reserved, &part.base)?;
        }
    }
    pub fn finish(&mut self) -> Result<Vec<String>> {
        if !self.files.iter().all(|f| f.progress.finished) {
            return Err("short files".into());
        }
        for part in self.files.iter_mut().filter(|part| !part.nested) {
            Self::publish_flat(&self.dir, &self.path, &mut self.reserved, part)?;
        }
        self.folders
            .publish(&self.dir, &self.dir, &self.path, &mut self.files)?;
        // A collision can lengthen a folder or filename after the offer was accepted.
        for part in self
            .files
            .iter_mut()
            .filter(|part| part.published.is_none())
        {
            tracing::warn!("invalid Quick Share parent folder; saving file in Swoop Share");
            part.nested = false;
            part.name = Self::reserve(&self.dir, &mut self.reserved, &part.base)?;
            Self::publish_flat(&self.dir, &self.path, &mut self.reserved, part)?;
        }
        self.dir.sync_all()?;
        let paths = self
            .files
            .iter()
            .map(|part| {
                part.published
                    .as_ref()
                    .map(|path| path.to_string_lossy().into_owned())
                    .ok_or("missing published file")
            })
            .collect::<std::result::Result<Vec<_>, _>>()?;
        self.committed = true;
        self.space.take();
        Ok(paths)
    }
}
impl Drop for Download {
    fn drop(&mut self) {
        for part in &self.files {
            if part.published.is_none() && part.file.is_some() {
                unlink(&self.dir, &part.temporary, 0);
            }
            // If committing a multi-file transfer failed, remove only entries we published.
            else if part.published.is_some() && !part.nested && !self.committed {
                unlink(&self.dir, &part.name, 0);
            }
        }
        if !self.committed {
            self.folders.rollback(&self.dir, &self.files);
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        os::unix::fs::symlink,
        sync::atomic::{AtomicU64, Ordering},
    };
    fn open_download(path: &Path, transfer: &str) -> Result<Download> {
        Download::open(&path.to_path_buf().into(), transfer)
    }
    fn offered(id: i64, name: &str, size: u64) -> OfferedFile {
        OfferedFile {
            id,
            name: name.into(),
            size,
            parent_folder: None,
        }
    }
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "andromeda-qs-{}",
                crate::state::random_id().unwrap()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    #[test]
    fn swoop_share_uses_default_or_configured_downloads() {
        let f = Fixture::new();
        let config = f.0.join(".config");
        assert_eq!(directory(&f.0, &config), f.0.join("Downloads/Swoop Share"));
        fs::create_dir(&config).unwrap();
        let user_dirs = config.join("user-dirs.dirs");
        fs::write(&user_dirs, "XDG_DOWNLOAD_DIR=\"$HOME/My Downloads\"\n").unwrap();
        assert_eq!(
            directory(&f.0, &config),
            f.0.join("My Downloads/Swoop Share")
        );
        fs::write(&user_dirs, "XDG_DOWNLOAD_DIR=\"$HOME/\"\n").unwrap();
        assert_eq!(directory(&f.0, &config), f.0.join("Downloads/Swoop Share"));
    }
    #[test]
    fn swoop_share_is_created_at_startup_and_recreated_for_transfers() {
        let f = Fixture::new();
        let path = directory(&f.0, &f.0.join(".config"));
        let destination = Destination {
            path: path.clone(),
            home: Some(Home::open(f.0.clone()).unwrap()),
            inbox: None,
            mkdir_error: None,
        };
        destination.ensure_directory();
        assert!(path.is_dir());
        let downloads = path.parent().unwrap();
        fs::write(downloads.join("old.txt"), "previous transfer").unwrap();

        for removed in [&*path, downloads] {
            fs::remove_dir_all(removed).unwrap();
            let mut download = Download::open(&destination, "test").unwrap();
            download.add(offered(1, "new.txt", 3)).unwrap();
            download.start().unwrap();
            assert!(download
                .write_part(1, b"new", |progress| progress.advance_bytes(0, 3, true))
                .unwrap());
            assert_eq!(
                download.finish().unwrap(),
                [path.join("new.txt").to_str().unwrap()]
            );
            assert_eq!(fs::read(path.join("new.txt")).unwrap(), b"new");
            assert!(!downloads.join("new.txt").exists());
            if removed == path {
                assert!(downloads.join("old.txt").is_file());
            }
        }
    }
    #[test]
    fn downloads_and_outgoing_folders_use_the_pinned_home_below_a_symlink() {
        use crate::send_files::Files;
        let f = Fixture::new();
        let real_home = f.0.join("var/home/alex");
        fs::create_dir_all(real_home.join("Photos")).unwrap();
        let alias = f.0.join("home");
        symlink(f.0.join("var/home"), &alias).unwrap();
        let home = Home::open(alias.join("alex")).unwrap();
        let outside = f.0.join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("private"), b"outside").unwrap();
        symlink(&outside, real_home.join("redirect")).unwrap();

        let destination = Destination {
            path: home.resolved_path(alias.join("alex/Downloads/Swoop Share")),
            home: Some(home.clone()),
            inbox: None,
            mkdir_error: None,
        };
        fs::write(real_home.join("Photos/keep"), b"photo").unwrap();
        let replaced = real_home.join("Photos/replaced");
        fs::write(&replaced, b"original").unwrap();
        fs::remove_file(&replaced).unwrap();
        symlink(outside.join("private"), &replaced).unwrap();
        fs::remove_file(&alias).unwrap();
        symlink(&outside, &alias).unwrap();

        let mut download = Download::open(&destination, "test").unwrap();
        assert!(real_home.join("Downloads/Swoop Share").is_dir());
        assert!(download.finish().unwrap().is_empty());
        let redirected = Destination {
            path: alias.join("alex/redirect/new"),
            home: Some(home.clone()),
            inbox: None,
            mkdir_error: None,
        };
        redirected.ensure_directory();
        assert!(Download::open(&redirected, "test").is_err());
        assert!(!outside.join("new").exists());
        let files = Files::open_share(
            vec![alias.join("alex/Photos").to_str().unwrap().into()],
            Some(&home),
            || Ok(()),
        )
        .unwrap();
        assert_eq!(files.sources.files.len(), 1);
        assert_eq!(files.metadata[0].name, "keep");
        assert!(Files::open_share(
            vec![alias.join("alex/redirect").to_str().unwrap().into()],
            Some(&home),
            || Ok(())
        )
        .is_err());
    }
    #[test]
    fn parent_folder_components_reject_traversal_and_limit_depth() {
        let name_max = "é".repeat(127) + "x";
        let at_depth_cap = vec!["x"; MAX_FOLDER_DEPTH].join("/");
        for (raw, expected) in [
            ("Photos/2026", vec!["Photos", "2026"]),
            (
                ".hidden/é \\ directory.",
                vec![".hidden", "é \\ directory."],
            ),
            (name_max.as_str(), vec![name_max.as_str()]),
            (at_depth_cap.as_str(), vec!["x"; MAX_FOLDER_DEPTH]),
        ] {
            assert_eq!(parent_components(raw), Some(expected));
        }
        for raw in [
            "",
            ".",
            "..",
            "/absolute",
            "a/.",
            "a/..",
            "a//b",
            "a/",
            &format!("{at_depth_cap}/x"),
        ] {
            assert_eq!(parent_components(raw), None, "{raw:?}");
        }
    }

    #[test]
    fn folder_budget_keeps_existing_paths_and_flattens_excess() {
        let f = Fixture::new();
        let mut download = open_download(&f.0, "budget").unwrap();
        let tail = vec!["x"; MAX_FOLDER_DEPTH - 1].join("/");
        let trees = MAX_RECEIVED_FOLDERS / MAX_FOLDER_DEPTH;
        for index in 0..trees {
            let mut file = offered(index as i64, "file", 1);
            file.parent_folder = Some(format!("{index}/{tail}"));
            download.add(file).unwrap();
        }
        assert_eq!(download.folder_count, MAX_RECEIVED_FOLDERS);
        for (index, (folder, nested)) in [("0", true), ("0/new", false), ("new", false)]
            .into_iter()
            .enumerate()
        {
            let mut file = offered((trees + index) as i64, "file", 1);
            file.parent_folder = Some(folder.into());
            download.add(file).unwrap();
            assert_eq!(download.files.last().unwrap().nested, nested);
        }
        assert_eq!(download.folder_count, MAX_RECEIVED_FOLDERS);
    }

    #[test]
    fn published_paths_fit_path_max_after_sanitizing_and_numbering() {
        let f = Fixture::new();
        let out = f.0.join("Downloads");
        let mut download = open_download(&out, "pathmax").unwrap();
        fs::create_dir(out.join("Taken")).unwrap();

        let too_deep = vec!["é".repeat(150); 21].join("/");
        // Fill the byte budget up to the last byte before the terminating NUL.
        let room = libc::PATH_MAX as usize - 1 - out.join("Clean/leaf").as_os_str().len();
        let count = room.div_ceil(201);
        let tail = (0..count)
            .map(|i| "x".repeat(room / count - 1 + usize::from(i < room % count)))
            .collect::<Vec<_>>()
            .join("/");
        let clean = format!("Clean/{tail}");
        let at_limit = out.join(&clean).join("leaf");
        assert_eq!(at_limit.as_os_str().len() + 1, libc::PATH_MAX as usize);

        for (id, (name, parent)) in [
            ("deep.txt", too_deep),
            ("leaf", clean.clone()),
            ("leaf", clean),
            ("leaf", format!("Taken/{tail}")),
        ]
        .into_iter()
        .enumerate()
        {
            let mut file = offered(id as i64, name, 1);
            file.parent_folder = Some(parent);
            download.add(file).unwrap();
        }
        download.start().unwrap();
        for id in 0..4 {
            download
                .write(
                    &PayloadHeader {
                        id: Some(id),
                        total_size: Some(1),
                        ..Default::default()
                    },
                    &PayloadChunk {
                        flags: Some(1),
                        body: Some(vec![id as u8]),
                        ..Default::default()
                    },
                )
                .unwrap();
        }
        let paths = download.finish().unwrap();
        let expected = [
            out.join("deep.txt"),
            at_limit,
            out.join("leaf"),
            out.join("leaf (1)"),
        ];
        assert_eq!(
            paths,
            expected.map(|path| path.into_os_string().into_string().unwrap())
        );
        for (id, path) in paths.iter().enumerate() {
            assert_eq!(fs::read(path).unwrap(), [id as u8]);
        }
        assert!(!out.join("é".repeat(100)).exists());
        assert!(!out.join("Taken (1)").exists());
    }

    #[test]
    fn published_paths_keep_clean_trees_and_the_users_downloads_path() {
        let f = Fixture::new();
        let out = f.0.join(".Downloads\u{200d}");
        let mut download = open_download(&out, "safe").unwrap();
        let long = "é".repeat(150);
        for (id, folder) in [
            format!(".Family/Al\u{202e}b\u{200d}um\n/{long}"),
            ".Family/Album".into(),
        ]
        .into_iter()
        .enumerate()
        {
            let mut file = offered(id as i64, "leaf", 0);
            file.parent_folder = Some(folder);
            download.add(file).unwrap();
        }
        download.start().unwrap();
        for part in &mut download.files {
            part.progress.finished = true;
        }
        let paths = download.finish().unwrap();
        assert_eq!(
            Path::new(&paths[0]),
            out.join("_Family/Album (1)")
                .join("é".repeat(100))
                .join("leaf")
        );
        assert_eq!(Path::new(&paths[1]), out.join("_Family/Album/leaf"));
        assert!(paths.iter().all(|path| Path::new(path).is_file()));
        let mut info = super::super::Info::new();
        info.paths(paths.clone()).unwrap();
        assert_eq!(
            Vec::<String>::try_from(info["paths"].try_clone().unwrap()).unwrap(),
            paths
        );
    }

    #[test]
    fn parent_folder_with_nul_saves_the_file_flat() {
        let f = Fixture::new();
        let out = f.0.join("Downloads");
        let mut download = open_download(&out, "nulparent").unwrap();
        let mut file = offered(1, "photo.jpg", 1);
        file.parent_folder = Some("Photos/Al\0bum".into());
        download.add(file).unwrap();
        download.start().unwrap();
        assert!(download
            .write(
                &PayloadHeader {
                    id: Some(1),
                    total_size: Some(1),
                    ..Default::default()
                },
                &PayloadChunk {
                    flags: Some(1),
                    body: Some(vec![42]),
                    ..Default::default()
                },
            )
            .unwrap());
        let paths = download.finish().unwrap();
        let expected = out.join("photo.jpg");
        assert_eq!(paths, [expected.to_str().unwrap()]);
        assert_eq!(fs::read(expected).unwrap(), [42]);
        assert!(!out.join("Photos").exists());
    }

    #[test]
    fn folder_conflicts_are_unique_per_share_and_invalid_parents_save_flat() {
        let f = Fixture::new();
        let outside = f.0.join("outside");
        let out = f.0.join("Downloads");
        fs::create_dir(&outside).unwrap();
        fs::create_dir(&out).unwrap();
        symlink(&outside, out.join("Photos")).unwrap();
        fs::create_dir(out.join("Photos (1)")).unwrap();
        fs::write(out.join("Photos (1)/untouched"), b"existing").unwrap();
        assert!(open_download(&out.join("Photos/new"), "no").is_err());
        for (transfer, expected) in [("first", "Photos (2)"), ("second", "Photos (3)")] {
            let mut download = open_download(&out, transfer).unwrap();
            for (index, (name, folder)) in [
                ("same.jpg", "Photos"),
                ("same.jpg", "Photos/2026"),
                ("same.jpg", "Photos/2026"),
                ("flat", "../outside"),
            ]
            .into_iter()
            .enumerate()
            {
                let mut file = offered(index as i64, name, 1);
                file.parent_folder = Some(folder.into());
                download.add(file).unwrap();
            }
            assert!(!out.join(expected).exists());
            download.start().unwrap();
            assert!(
                !out.join(expected).exists(),
                "only completed trees are published"
            );
            for id in 0..4 {
                download
                    .write(
                        &PayloadHeader {
                            id: Some(id),
                            total_size: Some(1),
                            ..Default::default()
                        },
                        &PayloadChunk {
                            offset: Some(0),
                            flags: Some(1),
                            body: Some(vec![id as u8]),
                        },
                    )
                    .unwrap();
            }
            let paths = download.finish().unwrap();
            assert_eq!(Path::new(&paths[0]), out.join(expected).join("same.jpg"));
            assert_eq!(
                Path::new(&paths[1]),
                out.join(expected).join("2026/same.jpg")
            );
            assert_eq!(
                Path::new(&paths[2]),
                out.join(expected).join("2026/same (1).jpg")
            );
            assert_eq!(Path::new(&paths[3]).parent(), Some(out.as_path()));
            assert_eq!(fs::read(&paths[3]).unwrap(), [3]);
        }
        assert!(out.join("Photos").is_symlink());
        assert!(fs::read_dir(outside).unwrap().next().is_none());
        assert_eq!(
            fs::read(out.join("Photos (1)/untouched")).unwrap(),
            b"existing"
        );
    }
    #[test]
    fn shared_reservations_include_other_directories_on_the_same_filesystem() {
        let f = Fixture::new();
        fs::create_dir(f.0.join("other")).unwrap();
        let dir = File::open(&f.0).unwrap();
        let other = File::open(f.0.join("other")).unwrap();
        let space = Space::new(|_| Ok(SPACE_FLOOR + 100));
        let first = space.reserve(&dir, 60).unwrap().unwrap();
        assert!(space.reserve(&other, 41).unwrap().is_none());
        let second = space.reserve(&other, 40).unwrap().unwrap();
        assert!(space.reserve(&dir, 1).unwrap().is_none());
        drop(first);
        let third = space.reserve(&dir, 60).unwrap().unwrap();
        drop(second);
        drop(third);
        assert!(space.remaining.lock().unwrap().is_empty());
        // Even an empty offer must retain the floor; subtraction never saturates
        // into accepting an empty file on a full disk.
        let full = Space::new(|_| Ok(SPACE_FLOOR - 1));
        assert!(full.reserve(&dir, 0).unwrap().is_none());
        assert!(space.reserve(&dir, u64::MAX).unwrap().is_none());
        let broken = Space::new(|_| Err(io::Error::other("unreadable statvfs")));
        assert!(broken.reserve(&dir, 1).is_err());
    }
    #[test]
    fn reservations_shrink_and_recheck_injected_statvfs_at_64_mib() {
        let f = Fixture::new();
        let dir = File::open(&f.0).unwrap();
        let free = Arc::new(AtomicU64::new(SPACE_FLOOR + SPACE_CHECK_BYTES * 3));
        let calls = Arc::new(AtomicU64::new(0));
        let stat_free = free.clone();
        let stat_calls = calls.clone();
        let space = Space::new(move |_| {
            stat_calls.fetch_add(1, Ordering::SeqCst);
            Ok(stat_free.load(Ordering::SeqCst))
        });
        let mut first = space.reserve(&dir, SPACE_CHECK_BYTES * 2).unwrap().unwrap();
        let second = space.reserve(&dir, SPACE_CHECK_BYTES).unwrap().unwrap();
        first.written(&dir, SPACE_CHECK_BYTES - 1).unwrap();
        assert_eq!(
            calls.load(Ordering::SeqCst),
            2,
            "no statvfs for every chunk"
        );
        assert_eq!(
            space.remaining.lock().unwrap()[&dir.metadata().unwrap().dev()].bytes,
            SPACE_CHECK_BYTES * 2 + 1
        );
        free.store(SPACE_FLOOR + SPACE_CHECK_BYTES * 2 - 1, Ordering::SeqCst);
        let error = first.written(&dir, 1).unwrap_err();
        assert_eq!(
            error.downcast_ref::<io::Error>().unwrap().raw_os_error(),
            Some(libc::ENOSPC)
        );
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        drop(first);
        drop(second);
        assert!(space.remaining.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn pending_offer_checks_space_without_reserving_until_start() {
        let f = Fixture::new();
        let calls = Arc::new(AtomicU64::new(0));
        let stat_calls = calls.clone();
        let space = Space::new(move |_| {
            stat_calls.fetch_add(1, Ordering::SeqCst);
            Ok(SPACE_FLOOR + 3)
        });
        let pending = Worker::with_space(space.clone());
        let other = Worker::with_space(space.clone());
        let files = pending
            .prepare(f.0.clone(), "pending".into(), vec![offered(1, "x", 3)])
            .await
            .unwrap();
        assert_eq!(files, [("x".into(), 3)]);
        other
            .prepare(f.0.clone(), "other".into(), vec![offered(1, "y", 1)])
            .await
            .unwrap();
        assert!(pending.has_space(3).await.unwrap());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(space.remaining.lock().unwrap().is_empty());
        assert!(fs::read_dir(&f.0).unwrap().next().is_none());

        assert!(other.start(1).await.unwrap());
        assert!(!pending.has_space(3).await.unwrap());
        assert!(!pending.start(3).await.unwrap());
        other.cleanup().await.unwrap();
        assert!(pending.start(3).await.unwrap());
        pending.cleanup().await.unwrap();
        assert!(space.remaining.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn worker_terminal_cleanup_releases_partial_failed_and_done_reservations() {
        let f = Fixture::new();
        let free = Arc::new(AtomicU64::new(SPACE_FLOOR + 3));
        let stat_free = free.clone();
        let space = Space::new(move |_| Ok(stat_free.load(Ordering::SeqCst)));
        for mode in ["canceled", "stop", "failed", "no-space", "done"] {
            let path = f.0.join(mode);
            let worker = Worker::with_space(space.clone());
            worker
                .prepare(path.clone(), "id".into(), vec![offered(1, "x", 3)])
                .await
                .unwrap();
            assert!(worker.start(3).await.unwrap());
            if matches!(mode, "failed" | "no-space" | "done" | "canceled") {
                if mode == "no-space" {
                    free.store(SPACE_FLOOR - 1, Ordering::SeqCst);
                }
                let result = worker
                    .write(
                        PayloadHeader {
                            id: Some(1),
                            total_size: Some(3),
                            ..Default::default()
                        },
                        PayloadChunk {
                            offset: Some(0),
                            flags: Some(i32::from(mode != "canceled")),
                            body: Some(if mode == "done" || mode == "no-space" {
                                b"abc".to_vec()
                            } else {
                                b"a".to_vec()
                            }),
                        },
                    )
                    .await;
                if mode == "failed" || mode == "no-space" {
                    assert!(result.is_err());
                } else {
                    assert!(result.is_ok());
                }
                if mode == "done" {
                    assert!(
                        space.remaining.lock().unwrap().is_empty(),
                        "done releases before worker shutdown"
                    );
                }
            }
            worker.cleanup().await.unwrap();
            free.store(SPACE_FLOOR + 3, Ordering::SeqCst);
            assert!(
                space.remaining.lock().unwrap().is_empty(),
                "{mode} leaked a reservation"
            );
            assert_eq!(
                fs::read_dir(path).unwrap().count(),
                usize::from(mode == "done")
            );
        }
        // Two simultaneous zero-byte reservations retain separate lifetimes.
        let dir = File::open(&f.0).unwrap();
        let first = space.reserve(&dir, 0).unwrap().unwrap();
        let second = space.reserve(&dir, 0).unwrap().unwrap();
        drop(first);
        second.check(&dir).unwrap();
        drop(second);
        assert!(space.remaining.lock().unwrap().is_empty());
        let worker = Worker::with_space(space.clone());
        assert!(worker
            .prepare(
                f.0.join("invalid"),
                "invalid".into(),
                vec![offered(1, "x", 1), offered(1, "y", 1)],
            )
            .await
            .is_err());
        assert!(
            space.remaining.lock().unwrap().is_empty(),
            "failed prepare leaves no reservation"
        );
        worker.cleanup().await.unwrap();
    }
    #[test]
    fn user_dirs_accepts_only_literal_home_or_absolute() {
        let home = Path::new("/home/test");
        for (text, expected) in [
            (
                "XDG_DOWNLOAD_DIR=\"$HOME/My Downloads\"",
                Some("/home/test/My Downloads"),
            ),
            (
                "XDG_DOWNLOAD_DIR=\"/srv/downloads\"",
                Some("/srv/downloads"),
            ),
            ("XDG_DOWNLOAD_DIR=\"relative\"", None),
            ("XDG_DOWNLOAD_DIR=\"$(touch /tmp/qs-bad)\"", None),
            ("XDG_DOWNLOAD_DIR=\"$HOME/$OTHER\"", None),
            ("XDG_DOWNLOAD_DIR=\"~\"", None),
        ] {
            assert_eq!(
                configured_directory(home, text),
                expected.map(PathBuf::from)
            );
        }
    }
    #[test]
    fn traversal_duplicates_symlink_and_cleanup() {
        let f = Fixture::new();
        let out = f.0.join("Downloads");
        let mut d = open_download(&out, "test").unwrap();
        assert_eq!(d.add(offered(1, "../escape.txt", 3)).unwrap(), "escape.txt");
        assert_eq!(
            d.add(offered(2, "/elsewhere/escape.txt", 0)).unwrap(),
            "escape (1).txt"
        );
        let h = |id, size| PayloadHeader {
            id: Some(id),
            total_size: Some(size),
            ..Default::default()
        };
        let c = |body| PayloadChunk {
            offset: Some(0),
            flags: Some(1),
            body: Some(body),
        };
        d.start().unwrap();
        d.write(&h(1, 3), &c(b"abc".to_vec())).unwrap();
        d.write(&h(2, 0), &c(vec![])).unwrap();
        // A final-name race must also retain the existing entry.
        fs::write(out.join("escape.txt"), "existing").unwrap();
        let paths = d.finish().unwrap();
        drop(d);
        assert_eq!(fs::read(&paths[0]).unwrap(), b"abc");
        assert_eq!(fs::read(out.join("escape.txt")).unwrap(), b"existing");
        assert!(!f.0.join("escape.txt").exists());
        let target = f.0.join("target");
        fs::write(&target, "safe").unwrap();
        symlink(&target, out.join(".trap.test.andromeda-part")).unwrap();
        let mut d = open_download(&out, "test").unwrap();
        d.add(offered(3, "trap", 4)).unwrap();
        assert!(d.start().is_err());
        drop(d);
        assert!(out.join(".trap.test.andromeda-part").is_symlink());
        assert_eq!(fs::read(&target).unwrap(), b"safe");
        let mut d = open_download(&out, "test").unwrap();
        d.add(offered(4, "partial", 4)).unwrap();
        d.start().unwrap();
        assert!(d.write(&h(4, 4), &c(vec![1])).is_err());
        drop(d);
        assert!(!out.join(".partial.test.andromeda-part").exists());
        symlink(&out, f.0.join("link")).unwrap();
        assert!(open_download(&f.0.join("link"), "test").is_err());
    }
    #[test]
    fn concurrent_same_names_finish_without_part_collisions() {
        let f = Fixture::new();
        let mut first = open_download(&f.0, "first").unwrap();
        let mut second = open_download(&f.0, "second").unwrap();
        for download in [&mut first, &mut second] {
            assert_eq!(download.add(offered(1, "x.txt", 1)).unwrap(), "x.txt");
            download.start().unwrap();
        }
        assert!(f.0.join(".x.txt.first.andromeda-part").exists());
        assert!(f.0.join(".x.txt.second.andromeda-part").exists());
        let header = PayloadHeader {
            id: Some(1),
            total_size: Some(1),
            ..Default::default()
        };
        let mut paths = Vec::new();
        for (download, body) in [(&mut first, b'a'), (&mut second, b'b')] {
            download
                .write(
                    &header,
                    &PayloadChunk {
                        offset: Some(0),
                        flags: Some(1),
                        body: Some(vec![body]),
                    },
                )
                .unwrap();
            paths.push(download.finish().unwrap().remove(0));
        }
        assert_ne!(paths[0], paths[1]);
        assert_eq!(fs::read(&paths[0]).unwrap(), b"a");
        assert_eq!(fs::read(&paths[1]).unwrap(), b"b");
        assert_eq!(fs::read_dir(&f.0).unwrap().count(), 2);
    }
    #[test]
    fn maximum_part_name_fits_name_max() {
        let f = Fixture::new();
        let mut d = open_download(&f.0, &"a".repeat(32)).unwrap();
        d.add(offered(1, &format!("{}.txt", "é".repeat(150)), 0))
            .unwrap();
        assert!(d.files[0].temporary.len() <= 255);
        d.start().unwrap();
        assert!(open_download(&f.0, &"a".repeat(33)).is_err());
        assert!(open_download(&f.0, "../bad").is_err());
    }
    #[tokio::test]
    async fn canceled_job_still_joins_blocking_cleanup() {
        use std::time::Duration;
        let f = Fixture::new();
        let worker = Worker::new();
        worker
            .prepare(f.0.clone(), "test".into(), vec![offered(1, "partial", 2)])
            .await
            .unwrap();
        assert!(worker.start(2).await.unwrap());
        let (started, running) = oneshot::channel();
        let (release, blocked) = std::sync::mpsc::channel();
        {
            let write = worker.call(move |slot| {
                let _ = started.send(());
                blocked.recv_timeout(Duration::from_secs(2))?;
                slot.as_mut().unwrap().write(
                    &PayloadHeader {
                        id: Some(1),
                        total_size: Some(2),
                        ..Default::default()
                    },
                    &PayloadChunk {
                        offset: Some(0),
                        flags: Some(0),
                        body: Some(vec![1]),
                    },
                )
            });
            tokio::pin!(write);
            tokio::select! { _ = running => {}, _ = &mut write => panic!("write must still be blocked") }
            // Dropping this async request must not drop its fds on the runtime thread.
        }
        let cleanup = worker.cleanup();
        tokio::pin!(cleanup);
        assert!(
            tokio::time::timeout(Duration::from_millis(20), &mut cleanup)
                .await
                .is_err()
        );
        release.send(()).unwrap();
        cleanup.await.unwrap();
        assert!(fs::read_dir(&f.0).unwrap().next().is_none());
    }
}
