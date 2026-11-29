use super::super::download::OfferedFile;
use andromeda_connect_quickshare::{
    names::Names,
    payload::{MAX_BYTES, MAX_FILES},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::BTreeMap;

// A 1 MiB text preview plus the request around it.
pub(super) const JSON_BYTES: usize = 2 * 1024 * 1024;
pub(super) const DATAGRAM_BYTES: usize = 4 * 1024;
pub(super) const API: &str = "/api/localsend/v2/";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Device {
    pub alias: String,
    version: String,
    device_model: Option<String>,
    device_type: String,
    pub fingerprint: String,
    pub port: u16,
    pub protocol: String,
    #[serde(default)]
    download: bool,
}

impl Device {
    pub fn local(alias: String, fingerprint: String, port: u16) -> Self {
        Self {
            alias,
            version: "2.2".into(),
            device_model: Some("Linux".into()),
            device_type: "desktop".into(),
            fingerprint,
            port,
            protocol: "https".into(),
            download: false,
        }
    }
    pub fn kind(&self) -> &'static str {
        match self.device_type.as_str() {
            "mobile"
                if self
                    .device_model
                    .as_ref()
                    .is_some_and(|s| s.contains("iPad")) =>
            {
                "tablet"
            }
            "mobile" => "phone",
            _ => "desktop",
        }
    }
    pub fn validate_from(&mut self, certificate: Option<&str>) -> bool {
        if self.protocol == "https" {
            if let Some(fingerprint) = certificate {
                self.fingerprint = fingerprint.into();
            }
        }
        self.validate()
    }
    pub fn validate(&mut self) -> bool {
        if self.port == 0 {
            return false;
        }
        match self.protocol.as_str() {
            "https" => {
                self.fingerprint.make_ascii_uppercase();
                self.fingerprint.len() == 64
                    && self.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
            }
            "http" => {
                !self.fingerprint.is_empty()
                    && self.fingerprint.len() <= 128
                    && self.fingerprint.bytes().all(|b| b.is_ascii_graphic())
            }
            _ => false,
        }
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct Announcement {
    #[serde(flatten)]
    pub device: Device,
    pub announce: bool,
}

pub(super) fn parse<T: DeserializeOwned>(body: &[u8], limit: usize) -> Option<T> {
    (body.len() <= limit)
        .then(|| serde_json::from_slice(body).ok())
        .flatten()
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct File {
    pub id: String,
    pub file_name: String,
    pub size: u64,
    pub file_type: String,
    pub sha256: Option<String>,
    pub preview: Option<String>,
}
#[derive(Deserialize)]
pub(super) struct Prepare {
    pub info: Device,
    pub files: BTreeMap<String, File>,
}
impl Prepare {
    pub fn total(&self) -> Option<u64> {
        if self.files.is_empty()
            || self.files.len() > MAX_FILES
            || self
                .text()
                .is_some_and(|text| text.len() as u64 > MAX_BYTES)
        {
            return None;
        }
        self.files.iter().try_fold(0u64, |total, (key, file)| {
            if key.is_empty()
                || key != &file.id
                || key.len() > 128
                || file.sha256.as_ref().is_some_and(|sha| {
                    sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit())
                })
            {
                return None;
            }
            total.checked_add(file.size)
        })
    }
    pub fn text(&self) -> Option<&str> {
        let file = self.files.values().next()?;
        (self.files.len() == 1 && file.file_type == "text/plain")
            .then_some(file.preview.as_deref())
            .flatten()
    }
    pub fn preview_files(&self) -> crate::Result<Vec<(String, u64)>> {
        if self.text().is_some() {
            return Ok(Vec::new());
        }
        let mut names = Names::default();
        Ok(self
            .files
            .values()
            .map(|f| Ok((names.reserve(&f.file_name)?, f.size)))
            .collect::<Result<_, andromeda_connect_quickshare::Error>>()?)
    }
    pub fn offered_files(&self) -> crate::Result<Vec<OfferedFile>> {
        self.files
            .values()
            .enumerate()
            .map(|(index, f)| {
                Ok(OfferedFile {
                    id: i64::try_from(index)?,
                    name: f.file_name.clone(),
                    size: f.size,
                    parent_folder: None,
                })
            })
            .collect()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Accepted<'a> {
    pub session_id: &'a str,
    pub files: BTreeMap<&'a str, &'a str>,
}

pub(super) fn query(raw: Option<&str>) -> Option<BTreeMap<String, String>> {
    let mut values = BTreeMap::new();
    for part in raw.into_iter().flat_map(|s| s.split('&')) {
        let (key, value) = part.split_once('=')?;
        if values.insert(unescape(key)?, unescape(value)?).is_some() {
            return None;
        }
    }
    Some(values)
}

fn unescape(text: &str) -> Option<String> {
    let mut bytes = text.bytes();
    let mut clean = Vec::new();
    while let Some(byte) = bytes.next() {
        clean.push(match byte {
            b'%' => {
                let high = char::from(bytes.next()?).to_digit(16)?;
                let low = char::from(bytes.next()?).to_digit(16)?;
                u8::try_from((high << 4) | low).ok()?
            }
            b'+' => b' ',
            byte => byte,
        });
    }
    String::from_utf8(clean).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn discovery_json_round_trips_and_ignores_unknown_fields() {
        let mut register = json!({
            "alias": "iPhone", "version": "2.2", "deviceType": "mobile",
            "fingerprint": "ab".repeat(32), "port": 53318, "protocol": "https",
            "futureField": {"enabled": true}
        });
        let mut device: Device = parse(&register.to_string().into_bytes(), DATAGRAM_BYTES).unwrap();
        assert!(device.validate());
        assert_eq!(device.kind(), "phone");
        assert_eq!(device.fingerprint, "AB".repeat(32));
        assert!(serde_json::to_value(&device)
            .unwrap()
            .get("announce")
            .is_none());
        assert_eq!(
            serde_json::to_value(&device).unwrap()["deviceModel"],
            json!(null)
        );

        register["announce"] = json!(false);
        register["deviceModel"] = json!("iPad Pro");
        let announcement: Announcement =
            parse(&register.to_string().into_bytes(), DATAGRAM_BYTES).unwrap();
        assert!(!announcement.announce);
        assert_eq!(announcement.device.kind(), "tablet");
        let bytes = serde_json::to_vec(&announcement).unwrap();
        assert!(parse::<Announcement>(&bytes, bytes.len() - 1).is_none());

        let mut device = announcement.device;
        device.device_type = "future-device".into();
        assert_eq!(device.kind(), "desktop");
        assert!(device.validate_from(Some(&"CC".repeat(32))));
        assert_eq!(device.fingerprint, "CC".repeat(32));
    }

    pub(super) fn prepare(files: serde_json::Value) -> Prepare {
        serde_json::from_value(json!({
            "info": Device::local("Peer".into(), "AB".repeat(32), 1234),
            "files": files,
        }))
        .unwrap()
    }

    pub(super) fn file(id: &str, name: &str, size: u64) -> serde_json::Value {
        json!({"id": id, "fileName": name, "size": size, "fileType": "application/octet-stream"})
    }

    #[test]
    fn prepare_file_counts_sizes_names_and_ids_are_bounded() {
        assert!(prepare(json!({})).total().is_none());
        let mut files = serde_json::Map::new();
        for n in 0..MAX_FILES {
            let id = n.to_string();
            files.insert(id.clone(), file(&id, "a", 0));
        }
        assert_eq!(prepare(json!(files)).total(), Some(0));
        files.insert("extra".into(), file("extra", "a", 0));
        assert!(prepare(json!(files)).total().is_none());
        let mut files = json!({"a": file("a", "../x", MAX_BYTES), "b": file("b", "/x", 0)});
        let valid = prepare(files.clone());
        assert_eq!(valid.total(), Some(MAX_BYTES));
        assert_eq!(
            valid.preview_files().unwrap(),
            [("x".into(), MAX_BYTES), ("x (1)".into(), 0)]
        );
        files["b"]["size"] = json!(1);
        assert_eq!(prepare(files).total(), Some(MAX_BYTES + 1));
        assert!(prepare(json!({"a": file("b", "x", 0)})).total().is_none());
        let mut bad = file("a", "a", 0);
        bad["sha256"] = json!("no");
        assert!(prepare(json!({"a": bad})).total().is_none());
    }

    #[test]
    fn prepare_checks_unsigned_file_size_sums() {
        let single = prepare(json!({"a": file("a", "a", u64::MAX)}));
        assert_eq!(single.total(), Some(u64::MAX));
        assert_eq!(single.offered_files().unwrap()[0].size, u64::MAX);
        let files = json!({"a": file("a", "a", u64::MAX), "b": file("b", "b", 1)});
        assert!(prepare(files).total().is_none());
    }

    #[test]
    fn prepare_caps_text_preview_by_bytes() {
        let mut text = "é".repeat(MAX_BYTES as usize / 2);
        let mut message = file("a", "message", MAX_BYTES);
        message["fileType"] = json!("text/plain");
        message["preview"] = json!(text);
        let at_limit = prepare(json!({"a": message}));
        assert_eq!(at_limit.total(), Some(MAX_BYTES));
        assert_eq!(at_limit.text(), Some(text.as_str()));

        text.push('x');
        message["preview"] = json!(text);
        assert!(prepare(json!({"a": message})).total().is_none());
    }

    #[test]
    fn query_decoding_rejects_duplicate_and_invalid_credentials() {
        assert_eq!(
            query(Some("fileId=%C3%A9%2F%2B&token=0")).unwrap()["fileId"],
            "é/+"
        );
        for bad in [
            "fileId=0&file%49d=1",
            "fileId=%",
            "fileId=%FF",
            "fileId",
            "=0&=1",
        ] {
            assert!(query(Some(bad)).is_none(), "{bad}");
        }
    }
}
