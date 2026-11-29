use crate::{home::Home, Result};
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
    pub sources: Vec<File>,
    pub total: u64,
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
            sources: Vec::new(),
            total: 0,
        };
        for path in &paths {
            check()?;
            let path = Path::new(path);
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("invalid basename")?;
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
            if let Ok(fd) = direct {
                let stat = fd.metadata()?;
                if stat.is_dir() {
                    files.walk(&fd, name, 1, &check)?;
                    continue;
                }
                if stat.is_file() {
                    files.push(File::open(fd_path(&fd))?, name, None)?;
                    continue;
                }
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
            files.push(File::open(fd_path(&fd))?, name, None)?;
        }
        if files.sources.is_empty() {
            return Err("no files".into());
        }
        Ok(files)
    }

    fn walk(
        &mut self,
        dir: &File,
        folder: &str,
        depth: usize,
        check: &impl Fn() -> Result<()>,
    ) -> Result<()> {
        if depth > MAX_FOLDER_DEPTH {
            return Err(TOO_MANY_FILES.into());
        }
        check()?;
        let mut entries = fs::read_dir(fd_path(dir))?;
        loop {
            check()?;
            let Some(entry) = entries.next() else { break };
            let entry = entry?;
            let name = entry.file_name();
            let fd = open_source_at(dir, &name)?;
            let stat = fd.metadata()?;
            if stat.is_file() || stat.is_dir() {
                let name = name.to_str().ok_or("invalid basename")?;
                if stat.is_dir() {
                    self.walk(&fd, &format!("{folder}/{name}"), depth + 1, check)?;
                } else {
                    self.push(File::open(fd_path(&fd))?, name, Some(folder.into()))?;
                }
            }
        }
        Ok(())
    }

    fn push(&mut self, file: File, name: &str, parent_folder: Option<String>) -> Result<()> {
        if self.sources.len() >= MAX_FILES {
            return Err(TOO_MANY_FILES.into());
        }
        let stat = file.metadata()?;
        if !stat.is_file() {
            return Err("not a regular file".into());
        }
        self.total = self.total.checked_add(stat.len()).ok_or("size overflow")?;
        self.metadata.push(Metadata {
            name: name.into(),
            size: i64::try_from(stat.len())?,
            modified_ms: stat
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .and_then(|duration| u64::try_from(duration.as_millis()).ok()),
            parent_folder,
        });
        self.sources.push(file);
        Ok(())
    }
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
    pub fn new(mut sources: Vec<File>) -> Self {
        let (jobs, mut receiver) = mpsc::channel::<ReadJob>(1);
        let task = tokio::task::spawn_blocking(move || {
            while let Some((index, count, reply)) = receiver.blocking_recv() {
                let result = (|| {
                    let source = sources.get_mut(index).ok_or("missing source")?;
                    let mut bytes = vec![0; count.min(CHUNK)];
                    source.read_exact(&mut bytes)?;
                    Ok(bytes)
                })();
                let _ = reply.send(result);
            }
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
