use crate::{home::Home, open_files, Result};
use andromeda_connect_quickshare::{payload::MAX_FILES, Error};
use std::{
    ffi::CString,
    fs::{self, File, OpenOptions},
    io::Read,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    },
    path::{Component, Path},
    time::UNIX_EPOCH,
};
use tokio::sync::{mpsc, oneshot};

pub const CHUNK: usize = 512 * 1024;
pub const MAX_FOLDER_DEPTH: usize = 64;
pub const TOO_MANY_FILES: Error = Error("Too many files");

pub struct Metadata {
    pub name: String,
    pub size: i64,
    pub modified_ms: Option<u64>,
    pub parent_folder: Option<String>,
}

pub struct Files {
    pub metadata: Vec<Metadata>,
    pub sources: Sources,
    pub total: u64,
}

#[derive(Default)]
pub struct Sources {
    pub files: Vec<File>,
    reservation: open_files::Reservation,
}

#[cfg(test)]
impl Sources {
    pub fn unreserved(files: Vec<File>) -> Self {
        Self {
            files,
            ..Default::default()
        }
    }
}

impl Files {
    pub fn open_share(
        paths: Vec<String>,
        home: Option<&Home>,
        check: impl Fn() -> Result<()>,
    ) -> Result<Self> {
        if paths.len() > MAX_FILES {
            return Err(TOO_MANY_FILES.into());
        }
        if paths.iter().any(|path| !Path::new(path).is_absolute()) {
            return Err("paths must be absolute".into());
        }
        let mut files = Self {
            metadata: Vec::new(),
            sources: Sources::default(),
            total: 0,
        };
        visit(&paths, home, &check, &mut |fd, name, folder| {
            files.push(fd, name, folder)
        })?;
        if files.sources.files.is_empty() {
            return Err("no files".into());
        }
        Ok(files)
    }

    fn push(&mut self, fd: &File, name: &str, parent_folder: Option<&str>) -> Result<()> {
        let count = self.sources.files.len() + 1;
        if count > MAX_FILES {
            return Err(TOO_MANY_FILES.into());
        }
        self.sources.reservation.resize(count)?;
        let file = File::open(fd_path(fd))?;
        let stat = file.metadata()?;
        self.total = self.total.checked_add(stat.len()).ok_or("size overflow")?;
        self.metadata.push(Metadata {
            name: name.into(),
            size: i64::try_from(stat.len())?,
            modified_ms: stat
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .and_then(|duration| u64::try_from(duration.as_millis()).ok()),
            parent_folder: parent_folder.map(String::from),
        });
        self.sources.files.push(file);
        Ok(())
    }
}

type VisitFile<'a> = dyn FnMut(&File, &str, Option<&str>) -> Result<()> + 'a;

fn visit(
    paths: &[String],
    home: Option<&Home>,
    check: &impl Fn() -> Result<()>,
    file: &mut VisitFile<'_>,
) -> Result<()> {
    for path in paths {
        check()?;
        let path = Path::new(path);
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("invalid basename")?;
        // Resolving a component holds the parent and the next fd at once.
        let mut path_fds = open_files::Reservation::default();
        path_fds.resize(2)?;
        let direct = (|| -> Result<_> {
            let (mut directory, relative) = Home::walk_start(home, path)?;
            for component in relative.components() {
                check()?;
                let Component::Normal(name) = component else {
                    return Err("invalid directory path".into());
                };
                directory = open_source_at(&directory, name)?;
            }
            Ok(directory)
        })();
        path_fds.resize(1)?;
        match direct {
            Ok(fd) => {
                let stat = fd.metadata()?;
                if stat.is_dir() {
                    walk(&fd, name, 1, check, file)?;
                    continue;
                }
                if stat.is_file() {
                    file(&fd, name, None)?;
                    continue;
                }
            }
            Err(error) if open_files::exhausted(error.as_ref()) => return Err(error),
            Err(_) => {}
        }
        // Keep aliases for directly selected regular files. Directory roots
        // and anything reached by walking them require no-follow descriptors.
        check()?;
        let fd = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_PATH)
            .open(path)?;
        if !fd.metadata()?.is_file() {
            return Err("not a regular file or directory".into());
        }
        file(&fd, name, None)?;
    }
    Ok(())
}

fn walk(
    dir: &File,
    folder: &str,
    depth: usize,
    check: &impl Fn() -> Result<()>,
    file: &mut VisitFile<'_>,
) -> Result<()> {
    if depth > MAX_FOLDER_DEPTH {
        return Err(TOO_MANY_FILES.into());
    }
    check()?;
    let mut dir_fd = open_files::Reservation::default();
    dir_fd.resize(1)?;
    let mut entries = fs::read_dir(fd_path(dir))?;
    loop {
        check()?;
        let Some(entry) = entries.next() else { break };
        let entry = entry?;
        let name = entry.file_name();
        let mut entry_fd = open_files::Reservation::default();
        entry_fd.resize(1)?;
        let fd = open_source_at(dir, &name)?;
        let stat = fd.metadata()?;
        if stat.is_file() || stat.is_dir() {
            let name = name.to_str().ok_or("invalid basename")?;
            if stat.is_dir() {
                walk(&fd, &format!("{folder}/{name}"), depth + 1, check, file)?;
            } else {
                file(&fd, name, Some(folder))?;
            }
        }
    }
    Ok(())
}

fn open_source_at(dir: &File, name: &std::ffi::OsStr) -> Result<File> {
    let name = CString::new(name.as_bytes())?;
    // SAFETY: held parent fd and a C string. O_PATH opens the entry itself, inert even
    // for a symlink, FIFO or device. A non-directory fd cannot resolve a child.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    // SAFETY: openat returned a new owned fd.
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn fd_path(file: &File) -> String {
    // Kernel-owned handle to the already validated inode, independent of path races.
    format!("/proc/self/fd/{}", file.as_raw_fd())
}

type ReadJob = (usize, usize, oneshot::Sender<Result<Vec<u8>>>);
pub struct Reader {
    jobs: mpsc::Sender<ReadJob>,
    task: tokio::task::JoinHandle<()>,
}
impl Reader {
    pub fn new(mut sources: Sources) -> Self {
        let (jobs, mut receiver) = mpsc::channel::<ReadJob>(1);
        let task = tokio::task::spawn_blocking(move || {
            while let Some((index, count, reply)) = receiver.blocking_recv() {
                let result = (|| {
                    let source = sources.files.get_mut(index).ok_or("missing source")?;
                    let mut bytes = vec![0; count.min(CHUNK)];
                    source.read_exact(&mut bytes)?;
                    Ok(bytes)
                })();
                let _ = reply.send(result);
            }
            drop(sources);
        });
        Self { jobs, task }
    }
    pub async fn read(&self, index: usize, count: usize) -> Result<Vec<u8>> {
        let (reply, result) = oneshot::channel();
        self.jobs
            .send((index, count, reply))
            .await
            .map_err(|_| "source worker closed")?;
        result.await.map_err(|_| "source worker closed")?
    }
    pub async fn close(self) -> Result<()> {
        drop(self.jobs);
        self.task.await?;
        Ok(())
    }
}
