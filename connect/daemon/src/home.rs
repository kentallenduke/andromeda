use std::{
    fs::{File, OpenOptions},
    io,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone)]
pub(crate) struct Home {
    path: PathBuf,
    resolved: PathBuf,
    directory: Arc<File>,
}

impl Home {
    pub(crate) fn open(path: PathBuf) -> io::Result<Self> {
        if !path.is_absolute() {
            return Err(io::Error::other("invalid HOME"));
        }
        let resolved = path.canonicalize()?;
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&resolved)?;
        Ok(Self {
            path,
            resolved,
            directory: Arc::new(directory),
        })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn resolved_path(&self, path: PathBuf) -> PathBuf {
        match path.strip_prefix(&self.path) {
            Ok(relative) => self.resolved.join(relative),
            Err(_) => path,
        }
    }

    pub(crate) fn walk_start<'a>(
        home: Option<&Self>,
        path: &'a Path,
    ) -> io::Result<(File, &'a Path)> {
        if let Some(home) = home {
            if let Ok(relative) = path
                .strip_prefix(&home.path)
                .or_else(|_| path.strip_prefix(&home.resolved))
            {
                return Ok((home.directory.try_clone()?, relative));
            }
        }
        let root = Path::new("/");
        let relative = path.strip_prefix(root).map_err(io::Error::other)?;
        Ok((File::open(root)?, relative))
    }
}
