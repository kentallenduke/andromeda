// SPDX-License-Identifier: GPL-3.0-only

use crate::{Error, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
pub const SERVICE: &str = "_FC9F5ED42C8A._tcp";
const VISIBILITY_BIT: u8 = 0x10;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub name: String,
    pub kind: u8,
}
impl Endpoint {
    pub fn encode(&self) -> Result<Vec<u8>> {
        self.encode_with_salt(&crate::random()?)
    }
    pub fn encode_with_salt(&self, salt: &[u8; 16]) -> Result<Vec<u8>> {
        let len = u8::try_from(self.name.len()).map_err(|_| Error("name too long"))?;
        if self.kind > 7 {
            return Err(Error("invalid device type"));
        }
        let mut bytes = vec![self.kind << 1];
        bytes.extend_from_slice(salt);
        bytes.push(len);
        bytes.extend_from_slice(self.name.as_bytes());
        Ok(bytes)
    }
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > 273 {
            return Err(Error("invalid endpoint"));
        }
        let flags = *bytes.first().ok_or(Error("invalid endpoint"))?;
        let len = usize::from(*bytes.get(17).ok_or(Error("invalid endpoint"))?);
        let end = 18usize.checked_add(len).ok_or(Error("invalid endpoint"))?;
        let name = std::str::from_utf8(bytes.get(18..end).ok_or(Error("invalid endpoint"))?)
            .map_err(|_| Error("invalid endpoint"))?
            .to_owned();
        Ok(Self {
            name,
            kind: (flags >> 1) & 7,
        })
    }
    pub fn txt(&self) -> Result<String> {
        Ok(URL_SAFE_NO_PAD.encode(self.encode()?))
    }
    pub fn txt_with_salt(&self, salt: &[u8; 16]) -> Result<String> {
        Ok(URL_SAFE_NO_PAD.encode(self.encode_with_salt(salt)?))
    }
    pub fn from_txt(s: &str) -> Result<Self> {
        Self::decode(&decode_txt(s)?)
    }
    pub fn kind_name(&self) -> &'static str {
        match self.kind {
            1 => "phone",
            2 => "tablet",
            3 => "laptop",
            4 => "desktop",
            _ => "unknown",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EndpointInfo {
    Named(Endpoint),
    Hidden,
}
impl EndpointInfo {
    pub fn decode(bytes: &[u8]) -> Result<Self> {
        let visibility = bytes
            .first()
            .is_some_and(|flags| flags & VISIBILITY_BIT != 0);
        // A hidden advertisement can end immediately after the 16-byte salt.
        if visibility && bytes.len() == 17 {
            return Ok(Self::Hidden);
        }
        let endpoint = Endpoint::decode(bytes)?;
        if visibility && endpoint.name.is_empty() {
            Ok(Self::Hidden)
        } else {
            Ok(Self::Named(endpoint))
        }
    }
    pub fn from_txt(s: &str) -> Result<Self> {
        Self::decode(&decode_txt(s)?)
    }
}

fn decode_txt(s: &str) -> Result<Vec<u8>> {
    if s.len() > 364 {
        return Err(Error("invalid endpoint"));
    }
    URL_SAFE_NO_PAD
        .decode(s)
        .map_err(|_| Error("invalid endpoint"))
}

pub fn endpoint_id() -> Result<[u8; 4]> {
    // Rejection sampling avoids bias while retaining rqs's alphanumeric alphabet.
    let mut id = [0; 4];
    for byte in &mut id {
        loop {
            let [candidate] = crate::random::<1>()?;
            if candidate.is_ascii_alphanumeric() {
                *byte = candidate;
                break;
            }
        }
    }
    Ok(id)
}
pub fn instance(id: [u8; 4]) -> String {
    let mut bytes = vec![0x23];
    bytes.extend_from_slice(&id);
    bytes.extend_from_slice(&[0xfc, 0x9f, 0x5e, 0, 0]);
    URL_SAFE_NO_PAD.encode(bytes)
}
pub fn parse_instance(s: &str) -> Result<[u8; 4]> {
    if s.len() != 14 {
        return Err(Error("invalid instance"));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(s)
        .map_err(|_| Error("invalid instance"))?;
    if bytes.first() != Some(&0x23) || bytes.get(5..) != Some(&[0xfc, 0x9f, 0x5e, 0, 0]) {
        return Err(Error("invalid instance"));
    }
    let id: [u8; 4] = bytes
        .get(1..5)
        .ok_or(Error("invalid instance"))?
        .try_into()
        .map_err(|_| Error("invalid instance"))?;
    if !id.iter().all(u8::is_ascii_alphanumeric) {
        return Err(Error("invalid instance"));
    }
    Ok(id)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoints_and_instances() {
        let e = Endpoint {
            name: "电脑 🪐".into(),
            kind: 3,
        };
        assert_eq!(Endpoint::from_txt(&e.txt().unwrap()).unwrap(), e);
        assert_eq!(parse_instance(&instance(*b"aB09")).unwrap(), *b"aB09");
        for b in [vec![], vec![0; 17], vec![255; 19], vec![0; 274]] {
            assert!(Endpoint::decode(&b).is_err());
        }
        assert!(Endpoint::from_txt("!").is_err());
        assert!(Endpoint {
            name: "é".repeat(128),
            kind: 3
        }
        .encode()
        .is_err());
        assert!(parse_instance("AAAAAAAAAAAAAA").is_err());
    }

    #[test]
    fn hidden_endpoint_without_a_name() {
        let mut bytes = vec![0; 17];
        bytes[0] = 0x32;
        assert_eq!(EndpointInfo::decode(&bytes).unwrap(), EndpointInfo::Hidden);
        assert_eq!(
            EndpointInfo::from_txt(&URL_SAFE_NO_PAD.encode(&bytes)).unwrap(),
            EndpointInfo::Hidden
        );
        bytes.push(0);
        assert_eq!(EndpointInfo::decode(&bytes).unwrap(), EndpointInfo::Hidden);
    }

    #[test]
    fn named_endpoint_with_visibility_bit() {
        let endpoint = Endpoint {
            name: "Phone".into(),
            kind: 1,
        };
        let mut bytes = endpoint.encode().unwrap();
        assert_eq!(bytes[0] & VISIBILITY_BIT, 0);
        bytes[0] |= VISIBILITY_BIT;
        assert_eq!(
            EndpointInfo::decode(&bytes).unwrap(),
            EndpointInfo::Named(endpoint)
        );
    }

    #[test]
    fn malformed_endpoint_lengths_and_name() {
        let mut bytes = vec![0; 17];
        assert!(EndpointInfo::decode(&bytes).is_err());
        bytes[0] = 0x32;
        assert!(EndpointInfo::decode(&bytes[..16]).is_err());
        bytes.push(2);
        assert!(EndpointInfo::decode(&bytes).is_err());
        bytes.push(b'A');
        assert!(EndpointInfo::decode(&bytes).is_err());
        bytes.push(0xff);
        assert!(EndpointInfo::decode(&bytes).is_err());
        bytes.resize(274, 0);
        assert!(EndpointInfo::decode(&bytes).is_err());
        assert!(EndpointInfo::from_txt(&URL_SAFE_NO_PAD.encode(&bytes)).is_err());
    }
}
