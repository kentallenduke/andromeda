use crate::{
    link::certificate,
    state::{private_dir, private_file, random_id, write_new, Store},
    Result,
};
use andromeda_connect_proto::{
    der::certificate_fields, validate_device_id, validate_device_name, validate_device_type,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
};

pub const MAX_PAIRED: usize = 32;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trusted {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub certificate: String,
    #[serde(default, rename = "quickShareTrusted")]
    pub quick_share_trusted: bool,
}
impl Trusted {
    pub fn validate(&self) -> Result<()> {
        validate_device_id(&self.id)?;
        validate_device_name(&self.name)?;
        validate_device_type(&self.kind)?;
        let cert = certificate(&self.certificate)?;
        if certificate_fields(cert.as_ref())?.common_name != self.id {
            return Err("certificate CN differs from id".into());
        }
        Ok(())
    }
    pub fn der(&self) -> Result<Vec<u8>> {
        Ok(certificate(&self.certificate)?.as_ref().to_vec())
    }
}
impl Store {
    pub fn load_devices(&self) -> Result<BTreeMap<String, Trusted>> {
        let directory = self.root.join("devices");
        private_dir(&directory)?;
        let mut devices = BTreeMap::new();
        for (index, entry) in fs::read_dir(&directory)?
            .take(MAX_PAIRED * 2 + 1)
            .enumerate()
        {
            if index == MAX_PAIRED * 2 {
                return Err("too many trust directory entries".into());
            }
            let path = entry?.path();
            // A crash before rename may leave an exclusive staging file. It
            // never represents trust, just as .state staging files do not.
            if path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|name| {
                    name.strip_prefix(".device-")
                        .and_then(|name| name.strip_suffix(".tmp"))
                        .is_some_and(|id| {
                            id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                })
            {
                private_file(&path)?;
                continue;
            }
            if devices.len() == MAX_PAIRED {
                return Err("too many stored devices".into());
            }
            private_file(&path)?;
            let trusted: Trusted = serde_json::from_slice(&self.read_regular(&path, 32 * 1024)?)?;
            trusted.validate()?;
            if path.file_name().and_then(|s| s.to_str()) != Some(&format!("{}.json", trusted.id)) {
                return Err("invalid trust filename".into());
            }
            devices.insert(trusted.id.clone(), trusted);
        }
        Ok(devices)
    }
    pub fn save_device(&self, device: &Trusted) -> Result<()> {
        device.validate()?;
        let directory = self.root.join("devices");
        private_dir(&directory)?;
        let tmp = directory.join(format!(".device-{}.tmp", random_id()?));
        let result = (|| {
            write_new(&tmp, &serde_json::to_vec(device)?)?;
            fs::rename(&tmp, directory.join(format!("{}.json", device.id)))?;
            File::open(&directory)?.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    }
    pub fn remove_device(&self, id: &str) -> Result<()> {
        validate_device_id(id)?;
        let directory = self.root.join("devices");
        match fs::remove_file(directory.join(format!("{id}.json"))) {
            Ok(()) => File::open(&directory)?.sync_all()?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        Ok(())
    }
}
