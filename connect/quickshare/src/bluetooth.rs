//! Bluetooth inquiry names for NearbySharing (wire facts from Nearby v1).
use crate::{endpoint::Endpoint, Error, Result};
use base64::{
    alphabet,
    engine::{general_purpose::GeneralPurpose, DecodePaddingMode, GeneralPurposeConfig},
    Engine,
};

pub const RFCOMM_UUID: &str = "a82efa21-ae5c-3dde-9bbc-f16da7b16c5a";
const HASH: [u8; 3] = [0xfc, 0x9f, 0x5e];
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::URL_SAFE,
    GeneralPurposeConfig::new()
        .with_encode_padding(false)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

#[derive(Clone, PartialEq, Eq)]
pub struct BluetoothDeviceName {
    pub endpoint_id: [u8; 4],
    pub pcp: u8,
    pub web_rtc_connectable: bool,
    pub endpoint_info: Vec<u8>,
}
impl BluetoothDeviceName {
    pub fn for_endpoint(endpoint_id: [u8; 4], endpoint: &Endpoint) -> Result<Self> {
        let mut endpoint = endpoint.clone();
        let mut end = endpoint.name.len().min(113);
        while !endpoint.name.is_char_boundary(end) {
            end = end.saturating_sub(1);
        }
        endpoint.name.truncate(end);
        Ok(Self {
            endpoint_id,
            pcp: 3,
            web_rtc_connectable: false,
            endpoint_info: endpoint.encode()?,
        })
    }
    pub fn encode(&self) -> Result<String> {
        if !(1..=3).contains(&self.pcp) || !self.endpoint_id.is_ascii() {
            return Err(Error("invalid Bluetooth name"));
        }
        let info = self
            .endpoint_info
            .get(..self.endpoint_info.len().min(131))
            .ok_or(Error("invalid Bluetooth name"))?;
        let mut bytes = vec![0x20 | self.pcp];
        bytes.extend_from_slice(&self.endpoint_id);
        bytes.extend_from_slice(&HASH);
        bytes.push(u8::from(self.web_rtc_connectable));
        bytes.extend_from_slice(&[0; 6]);
        bytes.push(u8::try_from(info.len()).map_err(|_| Error("invalid Bluetooth name"))?);
        bytes.extend_from_slice(info);
        Ok(BASE64.encode(bytes))
    }
    pub fn decode(name: &str) -> Result<Self> {
        let invalid = Error("invalid Bluetooth name");
        // Header, two length-prefixed byte fields, and optional base64 padding.
        if name.len() > 704 {
            return Err(invalid);
        }
        let bytes = BASE64.decode(name).map_err(|_| invalid)?;
        let flags = *bytes.first().ok_or(invalid)?;
        let pcp = flags & 31;
        if flags >> 5 != 1 || !(1..=3).contains(&pcp) || bytes.get(5..8) != Some(&HASH) {
            return Err(invalid);
        }
        let endpoint_id: [u8; 4] = bytes
            .get(1..5)
            .ok_or(invalid)?
            .try_into()
            .map_err(|_| invalid)?;
        if !endpoint_id.is_ascii() {
            return Err(invalid);
        }
        let len = usize::from(*bytes.get(15).ok_or(invalid)?);
        let end = 16usize.checked_add(len).ok_or(invalid)?;
        let info = bytes.get(16..end).ok_or(invalid)?;
        if let Some(&uwb_len) = bytes.get(end) {
            let uwb_start = end.checked_add(1).ok_or(invalid)?;
            let uwb_end = uwb_start.checked_add(usize::from(uwb_len)).ok_or(invalid)?;
            bytes.get(uwb_start..uwb_end).ok_or(invalid)?;
            if uwb_end != bytes.len() {
                return Err(invalid);
            }
        }
        Ok(Self {
            endpoint_id,
            pcp,
            web_rtc_connectable: bytes.get(8).is_some_and(|b| b & 1 != 0),
            endpoint_info: info.get(..info.len().min(131)).ok_or(invalid)?.to_vec(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn name(info: Vec<u8>) -> BluetoothDeviceName {
        BluetoothDeviceName {
            endpoint_id: *b"ABCD",
            pcp: 3,
            web_rtc_connectable: false,
            endpoint_info: info,
        }
    }
    #[test]
    fn nearby_v1_vectors_empty_info_webrtc_uwb_and_long_info() {
        for info in [vec![], b"GG".to_vec(), vec![b'a'; 131], vec![b'a'; 132]] {
            for connectable in [false, true] {
                let mut input = name(info.clone());
                input.web_rtc_connectable = connectable;
                let encoded = input.encode().unwrap();
                assert!(!encoded.contains('='));
                let mut raw = BASE64.decode(&encoded).unwrap();
                assert_eq!(&raw[..8], b"\x23ABCD\xfc\x9f\x5e");
                assert_eq!(&raw[9..15], &[0; 6]);
                for uwb in [vec![], vec![1, 2], vec![1; 8]] {
                    let original = raw.clone();
                    raw.push(uwb.len() as u8);
                    raw.extend(&uwb);
                    let decoded = BluetoothDeviceName::decode(&BASE64.encode(&raw)).unwrap();
                    assert_eq!(decoded.endpoint_info, info[..info.len().min(131)]);
                    assert_eq!(decoded.web_rtc_connectable, connectable);
                    assert_eq!(decoded.endpoint_id, *b"ABCD");
                    assert_eq!(decoded.pcp, 3);
                    raw = original;
                }
                let padded = base64::engine::general_purpose::URL_SAFE.encode(&raw);
                assert_eq!(
                    BluetoothDeviceName::decode(&padded)
                        .unwrap()
                        .encode()
                        .unwrap(),
                    encoded
                );
            }
        }
    }
    #[test]
    fn exact_service_hash_and_utf8_endpoint_truncation() {
        assert_eq!(
            &ring::digest::digest(&ring::digest::SHA256, b"NearbySharing").as_ref()[..3],
            &HASH
        );
        for text in [
            "a".repeat(255),
            "é".repeat(120),
            "🪐".repeat(60),
            format!("{}🪐", "a".repeat(112)),
        ] {
            let endpoint = Endpoint {
                name: text.clone(),
                kind: 3,
            };
            let input = BluetoothDeviceName::for_endpoint(*b"ABCD", &endpoint).unwrap();
            assert!(input.endpoint_info.len() <= 131);
            let decoded = BluetoothDeviceName::decode(&input.encode().unwrap()).unwrap();
            let short = Endpoint::decode(&decoded.endpoint_info).unwrap();
            assert!(text.starts_with(&short.name));
            assert_eq!(usize::from(decoded.endpoint_info[17]), short.name.len());
            assert!(short.name.len() <= 113 && short.name.len() >= 110);
        }
    }
    #[test]
    fn rejects_invalid_base64_version_pcp_hash_and_short_reads() {
        for s in ["", "!", "====", &"A".repeat(705)] {
            assert!(BluetoothDeviceName::decode(s).is_err());
        }
        let raw = BASE64
            .decode(name(b"GG".to_vec()).encode().unwrap())
            .unwrap();
        for end in 0..raw.len() {
            assert!(BluetoothDeviceName::decode(&BASE64.encode(&raw[..end])).is_err());
        }
        for (index, value) in [
            (0, 0x03),
            (0, 0x43),
            (0, 0x20),
            (0, 0x24),
            (5, 0),
            (15, 255),
        ] {
            let mut bad = raw.clone();
            bad[index] = value;
            assert!(BluetoothDeviceName::decode(&BASE64.encode(bad)).is_err());
        }
        // Nearby v1 reads a full length-prefixed field, then caps stored info.
        let mut long = raw[..16].to_vec();
        long[15] = 132;
        long.extend([b'a'; 132]);
        assert_eq!(
            BluetoothDeviceName::decode(&BASE64.encode(long))
                .unwrap()
                .endpoint_info,
            vec![b'a'; 131]
        );
        let mut bad = raw.clone();
        bad.extend([2, 1]);
        assert!(BluetoothDeviceName::decode(&BASE64.encode(bad)).is_err());
        for pcp in [1, 2, 3] {
            let mut raw = raw.clone();
            raw[0] = 0x20 | pcp;
            assert_eq!(
                BluetoothDeviceName::decode(&BASE64.encode(raw))
                    .unwrap()
                    .pcp,
                pcp
            );
        }
        assert!(BluetoothDeviceName {
            pcp: 0,
            ..name(vec![])
        }
        .encode()
        .is_err());
    }
    #[test]
    fn uuid_is_java_name_uuid_from_md5_nearbysharing() {
        // RFC 1321, one-block MD5, test-only: no runtime MD5 or extra dependency.
        let mut block = [0u8; 64];
        block[..13].copy_from_slice(b"NearbySharing");
        block[13] = 0x80;
        block[56..].copy_from_slice(&(13u64 * 8).to_le_bytes());
        let mut words = [0u32; 16];
        for (word, bytes) in words.iter_mut().zip(block.chunks_exact(4)) {
            *word = u32::from_le_bytes(bytes.try_into().unwrap());
        }
        let initial = [0x67452301u32, 0xefcdab89, 0x98badcfe, 0x10325476];
        let [mut a, mut b, mut c, mut d] = initial;
        let rotations = [
            [7, 12, 17, 22],
            [5, 9, 14, 20],
            [4, 11, 16, 23],
            [6, 10, 15, 21],
        ];
        for i in 0usize..64 {
            let (f, g) = match i / 16 {
                0 => ((b & c) | (!b & d), i),
                1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                2 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            let k = (((i + 1) as f64).sin().abs() * 4294967296.0) as u32;
            let next = b.wrapping_add(
                a.wrapping_add(f)
                    .wrapping_add(k)
                    .wrapping_add(words[g])
                    .rotate_left(rotations[i / 16][i % 4]),
            );
            (a, b, c, d) = (d, next, b, c);
        }
        let mut digest = Vec::new();
        for (value, start) in [a, b, c, d].into_iter().zip(initial) {
            digest.extend(value.wrapping_add(start).to_le_bytes());
        }
        digest[6] = (digest[6] & 15) | 0x30;
        digest[8] = (digest[8] & 63) | 0x80;
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            format!(
                "{}-{}-{}-{}-{}",
                &hex[..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..]
            ),
            RFCOMM_UUID
        );
    }
}
