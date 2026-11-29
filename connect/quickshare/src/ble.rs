// SPDX-License-Identifier: GPL-3.0-only

//! Regular Quick Share FEF3 service data, without the advertising element header.
use crate::{Error, Result};

pub(crate) const HASH: [u8; 3] = [0xfc, 0x9f, 0x5e];
const MAX_INFO: usize = 131;
const INVALID: Error = Error("invalid Quick Share BLE advertisement");

pub struct Advertisement<'a> {
    pub endpoint_id: [u8; 4],
    pub endpoint_info: &'a [u8],
    pub address: Option<[u8; 6]>,
}

pub fn encode(
    endpoint_id: [u8; 4],
    endpoint_info: &[u8],
    address: [u8; 6],
    token: [u8; 2],
) -> Result<Vec<u8>> {
    encode_with_psm(endpoint_id, endpoint_info, address, token, None)
}

pub fn encode_with_psm(
    endpoint_id: [u8; 4],
    endpoint_info: &[u8],
    address: [u8; 6],
    token: [u8; 2],
    psm: Option<u16>,
) -> Result<Vec<u8>> {
    if endpoint_info.len() > MAX_INFO || !endpoint_id.is_ascii() {
        return Err(INVALID);
    }
    let info_len = u8::try_from(endpoint_info.len()).map_err(|_| INVALID)?;
    let body_len = 17u32.checked_add(u32::from(info_len)).ok_or(INVALID)?;
    let mut bytes = vec![0x48];
    bytes.extend_from_slice(&HASH);
    bytes.extend_from_slice(&body_len.to_be_bytes());
    bytes.push(0x23);
    bytes.extend_from_slice(&HASH);
    bytes.extend_from_slice(&endpoint_id);
    bytes.push(info_len);
    bytes.extend_from_slice(endpoint_info);
    bytes.extend_from_slice(&if psm.is_some() { [0; 6] } else { address });
    bytes.extend_from_slice(&[0, 0]); // UWB length, flags
    bytes.extend_from_slice(&token);
    if let Some(psm) = psm {
        bytes.push(0x01);
        bytes.extend_from_slice(&psm.to_be_bytes());
    }
    Ok(bytes)
}

pub fn decode(bytes: &[u8]) -> Result<Advertisement<'_>> {
    let ([envelope, outer_hash @ ..], rest) = bytes.split_first_chunk::<4>().ok_or(INVALID)?;
    if envelope >> 5 != 2 || envelope & 0x02 != 0 || *outer_hash != HASH {
        return Err(INVALID);
    }
    let (len, rest) = rest.split_first_chunk::<4>().ok_or(INVALID)?;
    let body_len = usize::try_from(u32::from_be_bytes(*len)).map_err(|_| INVALID)?;
    let (body, tail) = rest.split_at_checked(body_len).ok_or(INVALID)?;
    tail.first_chunk::<2>().ok_or(INVALID)?; // Device token precedes optional outer fields.

    let ([header, inner_hash @ ..], body) = body.split_first_chunk::<4>().ok_or(INVALID)?;
    if *header != 0x23 || *inner_hash != HASH {
        return Err(INVALID);
    }
    let (endpoint_id, body) = body.split_first_chunk::<4>().ok_or(INVALID)?;
    let (&info_len, body) = body.split_first().ok_or(INVALID)?;
    let info_len = usize::from(info_len);
    if info_len > MAX_INFO || !endpoint_id.is_ascii() {
        return Err(INVALID);
    }
    let (endpoint_info, body) = body.split_at_checked(info_len).ok_or(INVALID)?;
    let (address, body) = body.split_first_chunk::<6>().ok_or(INVALID)?;
    let (&uwb_len, body) = body.split_first().ok_or(INVALID)?;
    let (_, [_flags]) = body.split_at_checked(usize::from(uwb_len)).ok_or(INVALID)? else {
        return Err(INVALID);
    };
    Ok(Advertisement {
        endpoint_id: *endpoint_id,
        endpoint_info,
        address: (*address != [0; 6]).then_some(*address),
    })
}

/// Cut a BLE endpoint name to the controller's data budget in UTF-8 bytes.
pub fn truncate_name(name: &str, max_adv_len: u8) -> &str {
    truncate_name_with_psm(name, max_adv_len, false)
}

pub fn truncate_name_with_psm(name: &str, max_adv_len: u8, l2cap: bool) -> &str {
    // 11 bytes of AD overhead and 45 bytes of fixed service data.
    let overhead = if l2cap { 59 } else { 56 };
    let budget = usize::from(max_adv_len.saturating_sub(overhead)).min(113);
    let mut end = name.len().min(budget);
    while !name.is_char_boundary(end) {
        end = end.saturating_sub(1);
    }
    name.get(..end).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    // ble-facts F
    const LAPTOP: [u8; 58] = [
        0x48, 0xfc, 0x9f, 0x5e, 0x00, 0x00, 0x00, 0x30, 0x23, 0xfc, 0x9f, 0x5e, 0x41, 0x33, 0x42,
        0x37, 0x1f, 0x06, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c,
        0x0d, 0x0e, 0x0f, 0x10, 0x0d, 0x41, 0x6e, 0x64, 0x72, 0x6f, 0x6d, 0x65, 0x64, 0x61, 0x20,
        0x42, 0x4c, 0x45, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x00, 0x00, 0x12, 0x34,
    ];
    // ble-facts A #1, including the phone's optional fields after the token.
    const PIXEL: [u8; 131] = [
        0x48, 0xfc, 0x9f, 0x5e, 0x00, 0x00, 0x00, 0x36, 0x23, 0xfc, 0x9f, 0x5e, 0x52, 0x47, 0x53,
        0x33, 0x25, 0x22, 0x39, 0x7c, 0x7c, 0x3e, 0x3f, 0x32, 0xf3, 0x20, 0xb0, 0x16, 0x53, 0x63,
        0x1b, 0x1c, 0x75, 0xd8, 0x13, 0x4b, 0x65, 0x6e, 0x74, 0x27, 0x73, 0x20, 0x50, 0x69, 0x78,
        0x65, 0x6c, 0x20, 0x31, 0x31, 0x20, 0x50, 0x72, 0x6f, 0x4c, 0x80, 0xfb, 0x1e, 0x9c, 0xb4,
        0x00, 0x00, 0xf5, 0x5f, 0x03, 0x00, 0x81, 0x3f, 0xa0, 0x17, 0x39, 0x10, 0x50, 0xc4, 0xe0,
        0xef, 0x02, 0x40, 0xc8, 0x72, 0x70, 0x32, 0xfc, 0xb9, 0x1f, 0x15, 0x56, 0x40, 0xb9, 0xe9,
        0x64, 0x68, 0xfd, 0x08, 0xb7, 0x21, 0x54, 0xd5, 0xfc, 0xdf, 0x83, 0x31, 0x84, 0x15, 0x05,
        0x3f, 0x00, 0x00, 0x84, 0x15, 0x06, 0x21, 0x00, 0x00, 0x84, 0x15, 0x04, 0x7f, 0xff, 0x1f,
        0x84, 0x15, 0x07, 0x21, 0xff, 0x1f, 0x83, 0x15, 0x01, 0xff, 0xff,
    ];

    #[test]
    fn laptop_test_vector() {
        let mut info = vec![0x06];
        info.extend(1..=16);
        info.push(13);
        info.extend_from_slice(b"Andromeda BLE");
        let address = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
        assert_eq!(
            encode(*b"A3B7", &info, address, [0x12, 0x34]).unwrap(),
            LAPTOP
        );
        let decoded = decode(&LAPTOP).unwrap();
        assert_eq!(decoded.endpoint_id, *b"A3B7");
        assert_eq!(decoded.endpoint_info, info);
        assert_eq!(decoded.address, Some(address));
    }

    #[test]
    fn pixel_capture() {
        let decoded = decode(&PIXEL).unwrap();
        assert_eq!(decoded.endpoint_id, *b"RGS3");
        assert_eq!(decoded.endpoint_info, &PIXEL[17..54]);
        assert_eq!(decoded.endpoint_info.len(), 37);
        let address = [0x4c, 0x80, 0xfb, 0x1e, 0x9c, 0xb4];
        assert_eq!(decoded.address, Some(address));
        assert_eq!(
            encode(
                decoded.endpoint_id,
                decoded.endpoint_info,
                address,
                [0xf5, 0x5f]
            )
            .unwrap(),
            &PIXEL[..64]
        );
    }

    #[test]
    fn skips_uwb_accepts_other_socket_bits_and_ignores_outer_extras() {
        let mut bytes = encode(*b"A3B7", &[1; MAX_INFO], [0; 6], [1, 2]).unwrap();
        bytes[0] = 0x45; // Envelope v2, socket v1, second-profile bit set.
        let uwb = 17 + MAX_INFO + 6;
        bytes[uwb] = 3;
        bytes.splice(uwb + 1..uwb + 1, [1, 2, 3]);
        bytes[7] += 3;
        bytes.extend([0xff, 0xff]);
        let decoded = decode(&bytes).unwrap();
        assert_eq!(decoded.endpoint_id, *b"A3B7");
        assert_eq!(decoded.endpoint_info, &[1; MAX_INFO]);
        assert_eq!(decoded.address, None);
    }

    #[test]
    fn rejects_invalid_headers_and_lengths() {
        for (offset, value) in [
            (0, 0x28),  // envelope version
            (0, 0x4a),  // fast
            (1, 0),     // outer hash
            (4, 0xff),  // body length overrun
            (7, 47),    // body too short, even though outer bytes still fit
            (7, 49),    // body eats into the token
            (8, 0x43),  // inner version
            (8, 0x22),  // PCP
            (9, 0),     // inner hash
            (12, 0xff), // endpoint ID outside ASCII
            (16, 32),   // endpoint info overrun
            (54, 2),    // UWB overrun
            (54, 1),    // UWB consumes the flags byte
        ] {
            let mut bytes = LAPTOP;
            bytes[offset] = value;
            assert!(
                decode(&bytes).is_err(),
                "accepted offset {offset} value {value}"
            );
        }
        for length in 0..LAPTOP.len() {
            assert!(
                decode(&LAPTOP[..length]).is_err(),
                "accepted prefix of {length} bytes"
            );
        }
        let mut oversized = encode(*b"A3B7", &[1; MAX_INFO], [0; 6], [0; 2]).unwrap();
        oversized[7] += 1;
        oversized[16] += 1;
        oversized.insert(17, 1);
        assert!(decode(&oversized).is_err());
        assert!(encode(*b"A3B7", &[1; MAX_INFO + 1], [0; 6], [0; 2]).is_err());
        assert!(decode(b"VSAgABAKBAADAQC1rzsgAIE").is_err());
    }

    #[test]
    fn name_limit_uses_bytes_and_a_utf8_boundary() {
        let name = format!("{}🪐end", "A".repeat(39));
        assert_eq!(truncate_name(&name, 56), "");
        assert_eq!(truncate_name(&name, 31), "");
        assert_eq!(truncate_name(&name, 96), "A".repeat(39));
        assert_eq!(truncate_name(&name, 99), &name[..43]);
        assert_eq!(truncate_name(&name, 251), name);
        assert_eq!(truncate_name(&"A".repeat(140), 251).len(), 113);
        assert_eq!(truncate_name(&"é".repeat(60), 251).len(), 112);
    }

    #[test]
    fn l2cap_suffix_is_outside_the_body_and_uses_the_advertisement_budget() {
        let decoded = decode(&LAPTOP).unwrap();
        let bytes = encode_with_psm(
            decoded.endpoint_id,
            decoded.endpoint_info,
            decoded.address.unwrap(),
            [0x12, 0x34],
            Some(0x0080),
        )
        .unwrap();
        let mut expected = LAPTOP.to_vec();
        expected[48..54].fill(0);
        expected.extend([1, 0, 0x80]);
        assert_eq!(bytes, expected);
        assert_eq!(decode(&bytes).unwrap().address, None);

        let name = format!("{}éend", "A".repeat(36));
        assert_eq!(truncate_name_with_psm(&name, 96, true), &name[..36]);
        assert_eq!(truncate_name_with_psm(&name, 97, true), &name[..38]);
        assert_eq!(
            truncate_name_with_psm(&"A".repeat(140), 251, true).len(),
            113
        );
    }
}
