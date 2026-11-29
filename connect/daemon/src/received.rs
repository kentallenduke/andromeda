use crate::{
    state::{ensure_dir, random_id, write_new},
    Result,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

const FILE_NAME: &str = "quick-share-received.json";
const VERSION: u32 = 1;
const MAX_RECORDS: usize = 100;

#[derive(Deserialize, Serialize)]
struct Receipt {
    path: String,
    name: String,
    from: String,
    time: u64,
}

#[derive(Deserialize, Serialize)]
struct History {
    version: u32,
    received: Vec<Receipt>,
}

#[derive(Clone)]
pub(crate) struct Inbox(mpsc::UnboundedSender<Vec<Receipt>>);

impl Inbox {
    pub(crate) fn start(home: &Path, mut stop: oneshot::Receiver<()>) -> (Self, JoinHandle<()>) {
        let state = std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| home.join(".local/state"));
        let directory = state.join("andromeda");
        let (sender, mut incoming) = mpsc::unbounded_channel();
        let task = tokio::spawn(async move {
            loop {
                let records = tokio::select! {
                    _ = &mut stop => break,
                    records = incoming.recv() => records,
                };
                let Some(records) = records else { return };
                write_batch(directory.clone(), records).await;
            }
            incoming.close();
            while let Some(records) = incoming.recv().await {
                write_batch(directory.clone(), records).await;
            }
        });
        (Self(sender), task)
    }

    pub(crate) fn record(&self, paths: &[String], from: &str) {
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let records: Vec<_> = paths
            .iter()
            .filter_map(|path| {
                let file = Path::new(path);
                let name = file.file_name()?.to_str()?;
                file.is_absolute().then(|| Receipt {
                    path: path.clone(),
                    name: name.into(),
                    from: from.into(),
                    time,
                })
            })
            .collect();
        if !records.is_empty() && self.0.send(records).is_err() {
            tracing::warn!("Quick Share inbox writer closed");
        }
    }
}

async fn write_batch(directory: PathBuf, records: Vec<Receipt>) {
    let result = tokio::task::spawn_blocking(move || append(&directory, records)).await;
    if let Err(error) = result.map_err(Into::into).and_then(|result| result) {
        tracing::warn!(%error, "could not update the Quick Share inbox");
    }
}

fn read_history(path: &Path) -> Result<Option<History>> {
    let mut file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !file.metadata()?.is_file() {
        return Err("expected a regular Quick Share inbox file".into());
    }
    let mut contents = Vec::new();
    file.read_to_end(&mut contents)?;
    Ok(serde_json::from_slice::<History>(&contents)
        .ok()
        .filter(|history| history.version == VERSION))
}

fn append(directory: &Path, records: Vec<Receipt>) -> Result<()> {
    if let Some(parent) = directory.parent() {
        fs::create_dir_all(parent)?;
    }
    ensure_dir(directory, false)?;
    let path = directory.join(FILE_NAME);
    let mut history = read_history(&path)?.unwrap_or_else(|| History {
        version: VERSION,
        received: Vec::new(),
    });
    history.received.extend(records);
    let excess = history.received.len().saturating_sub(MAX_RECORDS);
    history.received.drain(..excess);

    let tmp = directory.join(format!(".quick-share-received-{}.tmp", random_id()?));
    let result = (|| {
        write_new(&tmp, &serde_json::to_vec(&history)?)?;
        fs::rename(&tmp, path)?;
        File::open(directory)?.sync_all()?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("andromeda-inbox-{}", random_id().unwrap()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn records(&self) -> Vec<Receipt> {
            read_history(&self.0.join(FILE_NAME))
                .unwrap()
                .unwrap()
                .received
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn receipt(time: u64) -> Receipt {
        let name = format!("Photo {time}.jpg");
        Receipt {
            path: format!("/home/alex/Downloads/{name}"),
            name,
            from: "Pixel 9".into(),
            time,
        }
    }

    #[test]
    fn appends_to_existing_history_and_preserves_other_state() {
        let fixture = Fixture::new();
        let other = fixture.0.join("other.json");
        fs::write(&other, b"untouched").unwrap();
        append(&fixture.0, vec![receipt(1)]).unwrap();
        append(&fixture.0, vec![receipt(2), receipt(3)]).unwrap();
        let records = fixture.records();
        assert_eq!(
            records.iter().map(|r| r.time).collect::<Vec<_>>(),
            [1, 2, 3]
        );
        assert_eq!(records[2].path, "/home/alex/Downloads/Photo 3.jpg");
        assert_eq!(records[2].name, "Photo 3.jpg");
        assert_eq!(records[2].from, "Pixel 9");
        assert_eq!(fs::read(other).unwrap(), b"untouched");
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
    }

    #[test]
    fn keeps_the_latest_hundred_records() {
        let fixture = Fixture::new();
        append(&fixture.0, (0..95).map(receipt).collect()).unwrap();
        append(&fixture.0, (95..105).map(receipt).collect()).unwrap();
        let records = fixture.records();
        assert_eq!(
            records.iter().map(|r| r.time).collect::<Vec<_>>(),
            (5..105).collect::<Vec<_>>()
        );
    }

    #[test]
    fn replaces_corrupt_or_unknown_version_history() {
        let fixture = Fixture::new();
        for contents in ["broken JSON", r#"{"version":2,"received":[]}"#] {
            fs::write(fixture.0.join(FILE_NAME), contents).unwrap();
            append(&fixture.0, vec![receipt(1)]).unwrap();
            let records = fixture.records();
            assert_eq!(records.len(), 1);
            assert_eq!(records[0].time, 1);
        }
    }

    #[test]
    fn creates_the_private_directory_and_file() {
        let fixture = Fixture::new();
        let directory = fixture.0.join(".local/state/andromeda");
        append(&directory, vec![receipt(1)]).unwrap();
        let mode = |path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(directory.clone()), 0o700);
        assert_eq!(mode(directory.join(FILE_NAME)), 0o600);
    }
}
