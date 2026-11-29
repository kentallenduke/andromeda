//! SDP ServiceSearchAttribute exchange for Quick Share's RFCOMM channel.
use std::io;

pub(super) const MAX_ATTRIBUTES: usize = 1024;
pub(super) const MAX_REPLY: usize = 5 + 2 + MAX_ATTRIBUTES + 1 + MAX_STATE;
pub(super) const MAX_CONTINUATIONS: u16 = 4;
const MAX_STATE: usize = 16;
const MAX_DEPTH: u8 = 8;
const UUID: [u8; 16] = [
    0xa8, 0x2e, 0xfa, 0x21, 0xae, 0x5c, 0x3d, 0xde, 0x9b, 0xbc, 0xf1, 0x6d, 0xa7, 0xb1, 0x6c, 0x5a,
];

pub(super) fn request(transaction: u16, state: &[u8]) -> Vec<u8> {
    let state_len = state.len() as u8;
    let mut pdu = vec![0x06];
    pdu.extend_from_slice(&transaction.to_be_bytes());
    pdu.extend_from_slice(&27u16.saturating_add(u16::from(state_len)).to_be_bytes());
    pdu.extend_from_slice(&[0x35, 17, 0x1c]);
    pdu.extend_from_slice(&UUID);
    pdu.extend_from_slice(&(MAX_ATTRIBUTES as u16).to_be_bytes());
    pdu.extend_from_slice(&[0x35, 3, 0x09, 0, 4, state_len]);
    pdu.extend_from_slice(state);
    pdu
}

pub(super) fn response(pdu: &[u8], transaction: u16) -> io::Result<(&[u8], &[u8])> {
    let ([code, tx_a, tx_b, len_a, len_b, count_a, count_b], params) =
        pdu.split_first_chunk::<7>().ok_or_else(invalid)?;
    let len = usize::from(u16::from_be_bytes([*len_a, *len_b]));
    let count = usize::from(u16::from_be_bytes([*count_a, *count_b]));
    if *code != 0x07
        || u16::from_be_bytes([*tx_a, *tx_b]) != transaction
        || pdu.len() != len.saturating_add(5)
        || count > MAX_ATTRIBUTES
    {
        return Err(invalid());
    }
    let (attributes, tail) = params.split_at_checked(count).ok_or_else(invalid)?;
    let (&state_len, state) = tail.split_first().ok_or_else(invalid)?;
    if usize::from(state_len) != state.len()
        || state.len() > MAX_STATE
        || (attributes.is_empty() && !state.is_empty())
    {
        return Err(invalid());
    }
    Ok((attributes, state))
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid Bluetooth SDP response")
}

struct Element<'a> {
    kind: u8,
    data: &'a [u8],
}
fn take<'a>(input: &mut &'a [u8], len: usize) -> io::Result<&'a [u8]> {
    let (data, rest) = input.split_at_checked(len).ok_or_else(invalid)?;
    *input = rest;
    Ok(data)
}
fn element<'a>(input: &mut &'a [u8]) -> io::Result<Element<'a>> {
    let &[header] = take(input, 1)? else {
        return Err(invalid());
    };
    let kind = header >> 3;
    let size = header & 7;
    let len = match (kind, size) {
        (0, 0) => 0, // Nil has no value.
        (1 | 2, 0..=4) | (3, 1 | 2 | 4) | (5, 0) => 1usize << size,
        (4 | 6 | 7 | 8, 5) => usize::from(*take(input, 1)?.first().ok_or_else(invalid)?),
        (4 | 6 | 7 | 8, 6) => usize::from(u16::from_be_bytes(
            take(input, 2)?.try_into().map_err(|_| invalid())?,
        )),
        (4 | 6 | 7 | 8, 7) => {
            let bytes = take(input, 4)?.try_into().map_err(|_| invalid())?;
            usize::try_from(u32::from_be_bytes(bytes)).map_err(|_| invalid())?
        }
        _ => return Err(invalid()),
    };
    Ok(Element {
        kind,
        data: take(input, len)?,
    })
}
fn validate(mut input: &[u8], depth: u8) -> io::Result<()> {
    while !input.is_empty() {
        if depth > MAX_DEPTH {
            return Err(invalid());
        }
        let item = element(&mut input)?;
        if matches!(item.kind, 6 | 7) {
            validate(item.data, depth.saturating_add(1))?;
        }
    }
    Ok(())
}
fn sequence<'a>(input: &mut &'a [u8]) -> io::Result<&'a [u8]> {
    let item = element(input)?;
    if item.kind != 6 {
        return Err(invalid());
    }
    Ok(item.data)
}

pub(super) fn channel(mut attributes: &[u8]) -> io::Result<u8> {
    if attributes.len() > MAX_ATTRIBUTES {
        return Err(invalid());
    }
    validate(attributes, 1)?;
    let mut records = sequence(&mut attributes)?;
    if !attributes.is_empty() {
        return Err(invalid());
    }
    let mut channel = None;
    while !records.is_empty() {
        let mut record = sequence(&mut records)?;
        while !record.is_empty() {
            let id = element(&mut record)?;
            if id.kind != 1 || id.data.len() != 2 {
                return Err(invalid());
            }
            if id.data != [0, 4] {
                element(&mut record)?;
                continue;
            }
            let mut protocols = sequence(&mut record)?;
            while !protocols.is_empty() {
                let mut descriptor = sequence(&mut protocols)?;
                let uuid = element(&mut descriptor)?;
                if uuid.kind != 3 {
                    return Err(invalid());
                }
                if matches!(
                    uuid.data,
                    [0, 3]
                        | [0, 0, 0, 3]
                        | [0, 0, 0, 3, 0, 0, 0x10, 0, 0x80, 0, 0, 0x80, 0x5f, 0x9b, 0x34, 0xfb]
                ) {
                    let parameter = element(&mut descriptor)?;
                    let &[value @ 1..=30] = parameter.data else {
                        return Err(invalid());
                    };
                    if parameter.kind != 1 || !descriptor.is_empty() {
                        return Err(invalid());
                    }
                    channel.get_or_insert(value);
                }
            }
        }
    }
    channel.ok_or_else(invalid)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    // Attribute 0x0004, with L2CAP followed by the RFCOMM channel from the Pixel check.
    pub(in crate::quickshare) const ATTRIBUTES: &[u8] = &[
        0x35, 19, 0x35, 17, 0x09, 0, 4, 0x35, 12, 0x35, 3, 0x19, 1, 0, 0x35, 5, 0x19, 0, 3, 0x08,
        14,
    ];

    pub(in crate::quickshare) fn reply(tx: u16, attributes: &[u8], state: &[u8]) -> Vec<u8> {
        let mut reply = vec![7];
        reply.extend_from_slice(&tx.to_be_bytes());
        reply.extend_from_slice(&((attributes.len() + state.len() + 3) as u16).to_be_bytes());
        reply.extend_from_slice(&(attributes.len() as u16).to_be_bytes());
        reply.extend_from_slice(attributes);
        reply.push(state.len() as u8);
        reply.extend_from_slice(state);
        reply
    }

    #[test]
    fn request_uses_quick_share_uuid_and_protocol_descriptor_attribute() {
        let uuid = andromeda_connect_quickshare::bluetooth::RFCOMM_UUID.replace('-', "");
        assert_eq!(
            UUID.iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            uuid
        );
        let pdu = request(1, &[]);
        assert_eq!(&pdu[..8], &[6, 0, 1, 0, 27, 0x35, 17, 0x1c]);
        assert_eq!(&pdu[24..], &[4, 0, 0x35, 3, 9, 0, 4, 0]);
        let continuation = request(2, &[0xa1, 0xb2]);
        assert_eq!(&continuation[..5], &[6, 0, 2, 0, 29]);
        assert_eq!(&continuation[31..], &[2, 0xa1, 0xb2]);
    }

    #[test]
    fn validates_records_and_channel_bounds() {
        assert_eq!(channel(ATTRIBUTES).unwrap(), 14);
        for end in 0..ATTRIBUTES.len() {
            assert!(channel(&ATTRIBUTES[..end]).is_err());
        }
        for value in [0, 1, 30, 31] {
            let mut bytes = ATTRIBUTES.to_vec();
            *bytes.last_mut().unwrap() = value;
            assert_eq!(
                channel(&bytes).ok(),
                (1..=30).contains(&value).then_some(value)
            );
        }
        let mut wrong_attr = ATTRIBUTES.to_vec();
        wrong_attr[6] = 5;
        assert!(channel(&wrong_attr).is_err());
        let mut too_deep = vec![0];
        for _ in 0..MAX_DEPTH {
            too_deep.splice(..0, [0x35, too_deep.len() as u8]);
        }
        assert!(validate(&too_deep, 1).is_err());
        assert!(channel(&[0; MAX_ATTRIBUTES + 1]).is_err());
    }

    #[test]
    fn checks_response_and_continuation_lengths() {
        let pdu = reply(1, ATTRIBUTES, &[]);
        assert_eq!(response(&pdu, 1).unwrap(), (ATTRIBUTES, &[][..]));
        for end in 0..pdu.len() {
            assert!(response(&pdu[..end], 1).is_err());
        }
        assert!(response(&pdu, 2).is_err());
        let pdu = reply(1, &ATTRIBUTES[..8], &[0xab, 0xcd]);
        let (first, state) = response(&pdu, 1).unwrap();
        assert_eq!(state, [0xab, 0xcd]);
        let rest = reply(1, &ATTRIBUTES[8..], &[]);
        let (last, done) = response(&rest, 1).unwrap();
        assert!(done.is_empty());
        assert_eq!(channel(&[first, last].concat()).unwrap(), 14);
        assert!(response(&reply(1, &[], &[1]), 1).is_err());
        assert!(response(&reply(1, ATTRIBUTES, &[0; MAX_STATE + 1]), 1).is_err());
        assert!(response(&reply(1, &[0; MAX_ATTRIBUTES + 1], &[]), 1).is_err());
    }
}
