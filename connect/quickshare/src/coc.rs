// SPDX-License-Identifier: GPL-3.0-only

//! Android Nearby BLE CoC framing, independent of socket and SDU boundaries.
use crate::{ble::HASH, framing, Error, Result};
use prost::{
    encoding::{decode_key, decode_varint, WireType},
    Message,
};
use std::fmt;

const INVALID: Error = Error("invalid Quick Share CoC message");
const CONTROL_MARKER: [u8; 3] = [0; 3];
const MAX_CONTROL: usize = 1024;
const DATA_HEADER: usize = 7;

pub const READY: [u8; 5] = [0, 0, 0, 1, 0x17];

#[derive(Clone, PartialEq, Message)]
struct Control {
    #[prost(uint32, tag = "1")]
    kind: u32,
    #[prost(message, optional, tag = "2")]
    introduction: Option<ControlFields>,
    #[prost(message, optional, tag = "3")]
    disconnection: Option<ControlFields>,
    #[prost(message, optional, tag = "4")]
    acknowledgement: Option<ControlFields>,
}

#[derive(Clone, PartialEq, Message)]
struct ControlFields {
    #[prost(bytes = "vec", tag = "1")]
    hash: Vec<u8>,
    // Socket version in an introduction, received payload size in an ACK.
    #[prost(uint32, optional, tag = "2")]
    value: Option<u32>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Packet {
    Request,
    Introduction,
    Disconnect,
    Ack,
    DataLength(usize),
    Data(Vec<u8>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DecodeError {
    LengthSize,
    Command,
    Marker,
    DataLength,
    ControlDecode(ControlPrefix),
    ControlKind(Option<u8>, ControlPrefix),
    Oversized,
}

impl DecodeError {
    pub const fn label(self) -> &'static str {
        match self {
            Self::LengthSize => "length-size",
            Self::Command => "command",
            Self::Marker => "marker",
            Self::DataLength => "data-length",
            Self::ControlDecode(_) => "control-decode",
            Self::ControlKind(_, _) => "control-kind",
            Self::Oversized => "oversized-frame",
        }
    }

    pub fn control_prefix(self) -> Option<ControlPrefix> {
        match self {
            Self::ControlDecode(prefix) | Self::ControlKind(_, prefix) => Some(prefix),
            _ => None,
        }
    }
}

impl From<DecodeError> for Error {
    fn from(error: DecodeError) -> Self {
        match error {
            DecodeError::Oversized => framing::OVERSIZED,
            _ => INVALID,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ControlPrefix {
    pub outer_size: usize,
    bytes: [u8; 16],
    len: usize,
}

impl ControlPrefix {
    fn new(protobuf: &[u8]) -> Self {
        let mut bytes = [0; 16];
        let marker_size = CONTROL_MARKER.len();
        let size = public_prefix_len(protobuf, false).min(bytes.len().saturating_sub(marker_size));
        let len = marker_size.saturating_add(size);
        if let (Some(dest), Some(prefix)) = (bytes.get_mut(marker_size..len), protobuf.get(..size))
        {
            dest.copy_from_slice(prefix);
        }
        Self {
            outer_size: marker_size.saturating_add(protobuf.len()),
            bytes,
            len,
        }
    }
}

impl fmt::Display for ControlPrefix {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for byte in self.bytes.iter().take(self.len) {
            write!(f, "{byte:02x}")?;
        }
        Ok(())
    }
}

// A malformed or reordered introduction can put opaque fields inside the first
// 16 bytes. Keep only the contiguous prefix of recognizable protocol bytes.
fn public_prefix_len(mut bytes: &[u8], nested: bool) -> usize {
    use WireType::{LengthDelimited, Varint};

    let size = bytes.len();
    while !bytes.is_empty() {
        let mut rest = bytes;
        let Ok((tag, wire_type)) = decode_key(&mut rest) else {
            break;
        };
        match (nested, tag, wire_type) {
            (false, 1, Varint) | (true, 2, Varint) => {
                let max = if nested {
                    u64::from(u32::MAX)
                } else {
                    u64::from(u8::MAX)
                };
                if !decode_varint(&mut rest).is_ok_and(|n| n <= max) {
                    break;
                }
            }
            (true, 1, LengthDelimited) if matches!(decode_varint(&mut rest), Ok(3)) => {
                let Some(tail) = rest.strip_prefix(&HASH) else {
                    return size.saturating_sub(rest.len());
                };
                rest = tail;
            }
            (false, 2..=4, LengthDelimited) => {
                let Some(field_size) = decode_varint(&mut rest)
                    .ok()
                    .and_then(|n| usize::try_from(n).ok())
                else {
                    break;
                };
                let (field, tail) = rest.split_at(field_size.min(rest.len()));
                let prefix = public_prefix_len(field, true);
                if prefix < field.len() {
                    return size.saturating_sub(rest.len()).saturating_add(prefix);
                }
                rest = tail;
            }
            _ => break,
        }
        bytes = rest;
    }
    size.saturating_sub(bytes.len())
}

fn control(bytes: &[u8]) -> std::result::Result<Packet, DecodeError> {
    let control = Control::decode(bytes)
        .map_err(|_| DecodeError::ControlDecode(ControlPrefix::new(bytes)))?;
    let kind = control.kind;
    match control {
        Control {
            kind: 1,
            introduction: Some(fields),
            ..
        } if fields.hash == HASH && fields.value == Some(2) => Ok(Packet::Introduction),
        Control {
            kind: 2,
            disconnection: Some(fields),
            ..
        } if fields.hash == HASH => Ok(Packet::Disconnect),
        Control {
            kind: 3,
            acknowledgement: Some(fields),
            ..
        } if fields.hash == HASH && fields.value.is_some() => Ok(Packet::Ack),
        _ => Err(DecodeError::ControlKind(
            u8::try_from(kind).ok(),
            ControlPrefix::new(bytes),
        )),
    }
}

pub fn ack(size: usize) -> Result<Vec<u8>> {
    let control = Control {
        kind: 3,
        acknowledgement: Some(ControlFields {
            hash: HASH.to_vec(),
            value: Some(u32::try_from(size).map_err(|_| INVALID)?),
        }),
        ..Default::default()
    };
    let size = u32::try_from(control.encoded_len().saturating_add(3)).map_err(|_| INVALID)?;
    let mut bytes = size.to_be_bytes().to_vec();
    bytes.extend_from_slice(&CONTROL_MARKER);
    control.encode(&mut bytes).map_err(|_| INVALID)?;
    Ok(bytes)
}

pub fn data(frame: &[u8]) -> Result<Vec<u8>> {
    let size = u32::try_from(frame.len()).map_err(|_| INVALID)?;
    let prefix = size.to_be_bytes();
    framing::length(prefix)?;
    let outer = size.checked_add(7).ok_or(INVALID)?;
    let mut bytes = Vec::with_capacity(frame.len().saturating_add(11));
    bytes.extend_from_slice(&outer.to_be_bytes());
    bytes.extend_from_slice(&HASH);
    bytes.extend_from_slice(&prefix);
    bytes.extend_from_slice(frame);
    Ok(bytes)
}

#[derive(Default)]
enum Stage {
    #[default]
    Length,
    Command,
    Marker(usize),
    DataLength(usize),
    Control(usize),
    Data(usize),
}

#[derive(Default)]
pub struct Decoder {
    stage: Stage,
    bytes: Vec<u8>,
}

impl Decoder {
    /// Consume bytes through one packet or data length, leaving subsequent bytes in input.
    /// Report the inner length before consuming the data body so the caller can ACK it.
    pub fn next(
        &mut self,
        input: &mut &[u8],
        maximum: usize,
    ) -> std::result::Result<Option<Packet>, DecodeError> {
        loop {
            let needed = match self.stage {
                Stage::Length | Stage::DataLength(_) => 4,
                Stage::Command => 1,
                Stage::Marker(_) => 3,
                Stage::Control(size) | Stage::Data(size) => size,
            };
            let (part, rest) =
                input.split_at(needed.saturating_sub(self.bytes.len()).min(input.len()));
            *input = rest;
            self.bytes.extend_from_slice(part);
            if self.bytes.len() < needed {
                return Ok(None);
            }
            let event = match self.stage {
                Stage::Length => {
                    let size = self.length().map_err(|_| DecodeError::LengthSize)?;
                    if size > maximum.max(MAX_CONTROL).saturating_add(DATA_HEADER) {
                        return Err(DecodeError::Oversized);
                    }
                    self.stage = match size {
                        1 => Stage::Command,
                        3.. => Stage::Marker(size),
                        _ => return Err(DecodeError::LengthSize),
                    };
                    None
                }
                Stage::Command => match self.bytes.as_slice() {
                    [0x03] => Some(Packet::Request),
                    _ => return Err(DecodeError::Command),
                },
                Stage::Marker(size) => {
                    self.stage = match self.bytes.as_slice() {
                        marker if marker == HASH && size > DATA_HEADER => {
                            Stage::DataLength(size.saturating_sub(DATA_HEADER))
                        }
                        marker if marker == CONTROL_MARKER && (4..=MAX_CONTROL).contains(&size) => {
                            Stage::Control(size.saturating_sub(3))
                        }
                        marker if marker == CONTROL_MARKER && size > MAX_CONTROL => {
                            return Err(DecodeError::Oversized);
                        }
                        _ => return Err(DecodeError::Marker),
                    };
                    None
                }
                Stage::DataLength(size) => {
                    if size > maximum || size > framing::MAX_FRAME {
                        return Err(DecodeError::Oversized);
                    }
                    if self.length().map_err(|_| DecodeError::DataLength)? != size {
                        return Err(DecodeError::DataLength);
                    }
                    self.stage = Stage::Data(size);
                    self.bytes.clear();
                    return Ok(Some(Packet::DataLength(size)));
                }
                Stage::Control(_) => Some(control(&self.bytes)?),
                Stage::Data(_) => Some(Packet::Data(std::mem::take(&mut self.bytes))),
            };
            self.bytes.clear();
            if event.is_some() {
                self.stage = Stage::Length;
                return Ok(event);
            }
        }
    }

    fn length(&self) -> Result<usize> {
        let prefix = self.bytes.as_slice().try_into().map_err(|_| INVALID)?;
        usize::try_from(u32::from_be_bytes(prefix)).map_err(|_| INVALID)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_sdus() {
        // The probe recorded the heads only. Fill each missing tail to its original SDU size.
        let capture = [
            (5, "0000000103"),
            (42, "000000260000000801121f0a03fc9f5e10021a1631487a6e464d787941766154546464756756774c4c77"),
            (672, "00000352fc9f5e0000034b080112c606080112c1060a04374746501231224041d0a7efbfbd7c507befbfbd3befbfbdef"),
            (182, "f1129913f612ec128f1394136210080110011801200128013001380040006a0301030250015a5c454fffff5400000001"),
            (147, "0000008ffc9f5e000000880802128301080112207f0e854311eb48780b68efd52dd8f7519a7e39af27f14cf8935681d8"),
            (16, "0000000c00000008021a050a03fc9f5e"),
        ];
        let sdus = capture.map(|(size, hex)| {
            let mut bytes: Vec<_> = hex
                .as_bytes()
                .chunks_exact(2)
                .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
                .collect();
            bytes.resize(size, 0);
            bytes
        });
        let mut decoder = Decoder::default();
        let mut events = Vec::new();
        for (i, sdu) in sdus.iter().enumerate() {
            let mut input = sdu.as_slice();
            while let Some(packet) = decoder.next(&mut input, framing::MAX_FRAME).unwrap() {
                events.push(packet);
            }
            if i == 2 {
                assert_eq!(events.last(), Some(&Packet::DataLength(843)));
            }
            assert!(input.is_empty());
        }
        let frame = [&sdus[2][11..], &sdus[3]].concat();
        assert_eq!(
            events,
            [
                Packet::Request,
                Packet::Introduction,
                Packet::DataLength(843),
                Packet::Data(frame.clone()),
                Packet::DataLength(136),
                Packet::Data(sdus[4][11..].to_vec()),
                Packet::Disconnect,
            ]
        );
        assert_eq!(READY, [0, 0, 0, 1, 0x17]);
        assert_eq!(
            ack(843).unwrap(),
            b"\0\0\0\x0f\0\0\0\x08\x03\x22\x08\x0a\x03\xfc\x9f\x5e\x10\xcb\x06"
        );
        assert_eq!(
            ack(136).unwrap(),
            b"\0\0\0\x0f\0\0\0\x08\x03\x22\x08\x0a\x03\xfc\x9f\x5e\x10\x88\x01"
        );
        assert_eq!(
            ack(127).unwrap(),
            b"\0\0\0\x0e\0\0\0\x08\x03\x22\x07\x0a\x03\xfc\x9f\x5e\x10\x7f"
        );
        assert_eq!(data(&frame).unwrap(), [&sdus[2][..], &sdus[3]].concat());
        assert_eq!(
            decoder
                .next(&mut ack(843).unwrap().as_slice(), framing::MAX_FRAME)
                .unwrap(),
            Some(Packet::Ack)
        );
    }

    #[test]
    fn rejects_bad_headers_with_specific_labels() {
        for (mut bytes, label) in [
            (&b"\0\0\0\0"[..], "length-size"),
            (b"\0\0\0\x02", "length-size"),
            (b"\0\0\0\x01\x17", "command"),
            (b"\0\0\0\x08\xfc\x9f\x5f", "marker"),
            (b"\0\0\0\x07\xfc\x9f\x5e", "marker"),
            (b"\0\0\0\x03\0\0\0", "marker"),
            (b"\0\0\0\x08\xfc\x9f\x5e\0\0\0\x02", "data-length"),
            (b"\xff\xff\xff\xff", "oversized-frame"),
            (b"\0\0\x04\x01\0\0\0", "oversized-frame"),
            (b"\0\0\0\x09\xfc\x9f\x5e\0\0\0\x02", "oversized-frame"),
            (b"\0\0\0\x04\0\0\0\x08", "control-decode"),
            (b"\0\0\0\x05\0\0\0\x08\x04", "control-kind"),
            (
                b"\0\0\0\x0c\0\0\0\x08\x02\x1a\x05\x0a\x03\xfc\x9f\x5f",
                "control-kind",
            ),
        ] {
            let error = Decoder::default().next(&mut bytes, 1).unwrap_err();
            assert_eq!(error.label(), label);
            assert_eq!(
                error.control_prefix().is_some(),
                label.starts_with("control-")
            );
        }
        let too_large = (framing::MAX_FRAME + 1) as u32;
        let bytes = [
            &(too_large + 7).to_be_bytes()[..],
            &HASH,
            &too_large.to_be_bytes(),
        ]
        .concat();
        assert_eq!(
            Decoder::default().next(&mut bytes.as_slice(), too_large as usize),
            Err(DecodeError::Oversized)
        );
    }

    #[test]
    fn control_diagnostics_limit_kind_and_exclude_opaque_bytes() {
        for (body, expected_kind, hex) in [
            (
                &b"\x08\x04\x22\x09\x0a\x03\xfc\x9f\x5e\x10\x80\x80\x01\x08\x04"[..],
                Some(4),
                "000000080422090a03fc9f5e10808001",
            ),
            (b"\x08\xff\x01", Some(255), "00000008ff01"),
            (b"\x08\x80\x02", None, "000000"),
            (b"\x08\x04\x12\x06\x1a\x04test", Some(4), "00000008041206"),
            (b"\x12\x06\x1a\x04test\x08\x04", Some(4), "0000001206"),
        ] {
            let DecodeError::ControlKind(kind, prefix) = control(body).unwrap_err() else {
                panic!("expected control-kind");
            };
            assert_eq!(kind, expected_kind);
            assert_eq!(prefix.to_string(), hex);
            assert_eq!(prefix.outer_size, 3 + body.len());
        }
        let DecodeError::ControlDecode(prefix) =
            control(b"\x08\x04\x12\x07\x1a\x04test").unwrap_err()
        else {
            panic!("expected control-decode");
        };
        assert_eq!(prefix.to_string(), "00000008041207");
        assert_eq!(prefix.outer_size, 13);

        let mut ack = ack(91).unwrap();
        ack[3] += 1;
        ack.push(0);
        let error = Decoder::default()
            .next(&mut ack.as_slice(), 91)
            .unwrap_err();
        assert_eq!(error.label(), "control-decode");
        let prefix = error.control_prefix().unwrap();
        assert_eq!(prefix.to_string(), "000000080322070a03fc9f5e105b");
        assert_eq!(prefix.outer_size, 15);
    }
}
