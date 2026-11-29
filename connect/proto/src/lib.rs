//! Bounded KDE Connect v8 JSON lines. This crate performs no I/O.
pub mod der;
mod identity;
pub use identity::{identity_packet, parse_identity, validate_device_type};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{error::Error, fmt};

/// Includes the optional final LF. Socket readers must enforce this while buffering.
pub const MAX_LINE_BYTES: usize = 512 * 1024;
/// Counts all enclosing objects/arrays, including the packet object.
pub const MAX_JSON_DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Packet {
    pub id: i64,
    #[serde(rename = "type")]
    pub packet_type: String,
    pub body: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_transfer_info: Option<Map<String, Value>>,
}

#[derive(Debug)]
pub enum ProtoError {
    LineTooLong,
    TooDeep,
    InvalidJson(serde_json::Error),
    InvalidIdentity(&'static str),
}
impl fmt::Display for ProtoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LineTooLong => f.write_str("packet exceeds 512 KiB"),
            Self::TooDeep => f.write_str("JSON exceeds 32 enclosing containers"),
            Self::InvalidJson(_) => f.write_str("invalid packet JSON"),
            Self::InvalidIdentity(reason) => f.write_str(reason),
        }
    }
}
impl Error for ProtoError {}
impl From<serde_json::Error> for ProtoError {
    fn from(value: serde_json::Error) -> Self {
        Self::InvalidJson(value)
    }
}

// Scan before serde allocates a tree. Serde checks all remaining JSON syntax.
fn check_bounds(line: &[u8]) -> Result<(), ProtoError> {
    if line.len() > MAX_LINE_BYTES {
        return Err(ProtoError::LineTooLong);
    }
    let (mut depth, mut string, mut escape) = (0usize, false, false);
    for &byte in line {
        if string {
            if escape {
                escape = false;
            } else if byte == b'\\' {
                escape = true;
            } else if byte == b'"' {
                string = false;
            }
        } else {
            match byte {
                b'"' => string = true,
                b'{' | b'[' => {
                    depth += 1;
                    if depth > MAX_JSON_DEPTH {
                        return Err(ProtoError::TooDeep);
                    }
                }
                b'}' | b']' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    Ok(())
}

/// Parse exactly one line, with or without its final LF.
pub fn parse_packet(line: &[u8]) -> Result<Packet, ProtoError> {
    check_bounds(line)?;
    let json = line.strip_suffix(b"\n").unwrap_or(line);
    if json.contains(&b'\n') || json.contains(&b'\r') {
        return Err(ProtoError::InvalidJson(
            <serde_json::Error as serde::de::Error>::custom("expected one JSON line"),
        ));
    }
    Ok(serde_json::from_slice(json)?)
}

/// Encode one bounded packet with a terminating LF.
pub fn encode_packet(packet: &Packet) -> Result<Vec<u8>, ProtoError> {
    let mut line = serde_json::to_vec(packet)?;
    line.push(b'\n');
    check_bounds(&line)?;
    Ok(line)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityBody {
    pub device_id: String,
    pub device_name: String,
    pub device_type: String,
    #[serde(default = "protocol_version")]
    pub protocol_version: u32,
    pub incoming_capabilities: Vec<String>,
    pub outgoing_capabilities: Vec<String>,
    /// Only discovery (UDP) identities carry the TCP port; KDE Connect omits it on TCP/TLS.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tcp_port: Option<u16>,
}
fn protocol_version() -> u32 {
    8
}

/// Names are measured in Unicode scalar values, not UTF-8 bytes.
pub fn validate_device_name(name: &str) -> Result<(), ProtoError> {
    if !(1..=32).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err(ProtoError::InvalidIdentity("invalid device name"));
    }
    Ok(())
}
pub fn validate_device_id(id: &str) -> Result<(), ProtoError> {
    if !(32..=38).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(ProtoError::InvalidIdentity("invalid device id"));
    }
    Ok(())
}
impl IdentityBody {
    pub fn validate(&self) -> Result<(), ProtoError> {
        validate_device_id(&self.device_id)?;
        validate_device_name(&self.device_name)?;
        if self.protocol_version != 8 {
            return Err(ProtoError::InvalidIdentity("expected protocol version 8"));
        }
        validate_device_type(&self.device_type)?;
        for capabilities in [&self.incoming_capabilities, &self.outgoing_capabilities] {
            if capabilities.len() > 64
                || capabilities.iter().any(|cap| {
                    !(1..=64).contains(&cap.len())
                        || !cap.bytes().all(|b| {
                            b.is_ascii_lowercase() || b.is_ascii_digit() || b"._".contains(&b)
                        })
                })
            {
                return Err(ProtoError::InvalidIdentity("invalid capabilities"));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn packet() -> Packet {
        serde_json::from_value(json!({"id":42,"type":"kdeconnect.identity","body":{}})).unwrap()
    }
    fn nested(depth: usize) -> Vec<u8> {
        format!(
            "{{\"id\":1,\"type\":\"test\",\"body\":{{\"x\":{}0{}}}}}",
            "[".repeat(depth),
            "]".repeat(depth)
        )
        .into_bytes()
    }
    #[test]
    fn round_trips_with_optional_payload() {
        let mut p = packet();
        for payload in [false, true] {
            if payload {
                p.payload_size = Some(u64::MAX);
                p.payload_transfer_info =
                    Some(serde_json::from_value(json!({"port":1739})).unwrap());
            }
            let encoded = encode_packet(&p).unwrap();
            assert_eq!(encoded.last(), Some(&b'\n'));
            assert_eq!(parse_packet(&encoded).unwrap(), p);
            assert_eq!(parse_packet(&encoded[..encoded.len() - 1]).unwrap(), p);
            assert_eq!(
                String::from_utf8_lossy(&encoded).contains("payloadSize"),
                payload
            );
        }
    }
    #[test]
    fn exact_length_boundary_and_encode_cap() {
        let mut p = packet();
        let overhead = encode_packet(&p).unwrap().len() + "\"x\":\"\"".len();
        p.body.insert(
            "x".into(),
            Value::String("a".repeat(MAX_LINE_BYTES - overhead)),
        );
        let line = encode_packet(&p).unwrap();
        assert_eq!(line.len(), MAX_LINE_BYTES);
        assert!(parse_packet(&line).is_ok());
        let mut oversized = line;
        oversized.push(b' ');
        assert!(matches!(
            parse_packet(&oversized),
            Err(ProtoError::LineTooLong)
        ));
        p.body
            .insert("x".into(), Value::String("a".repeat(MAX_LINE_BYTES)));
        assert!(matches!(encode_packet(&p), Err(ProtoError::LineTooLong)));
        assert!(matches!(
            parse_packet(&vec![0xff; MAX_LINE_BYTES + 1]),
            Err(ProtoError::LineTooLong)
        ));
    }
    #[test]
    fn depth_boundaries() {
        assert!(parse_packet(&nested(30)).is_ok());
        for depth in [31, 10_000] {
            assert!(matches!(
                parse_packet(&nested(depth)),
                Err(ProtoError::TooDeep)
            ));
        }
        let objects = format!(
            "{{\"id\":1,\"type\":\"x\",\"body\":{}0{}}}",
            "{\"x\":".repeat(32),
            "}".repeat(32)
        );
        assert!(matches!(
            parse_packet(objects.as_bytes()),
            Err(ProtoError::TooDeep)
        ));
        assert!(encode_packet(&parse_packet(&nested(30)).unwrap()).is_ok());
        let p: Packet = serde_json::from_slice(&nested(31)).unwrap();
        assert!(matches!(encode_packet(&p), Err(ProtoError::TooDeep)));
    }
    #[test]
    fn strings_do_not_contribute_to_depth() {
        let mut p = packet();
        p.body.insert(
            "escaped".into(),
            json!(format!("{}\\\"\\\\{}", "[".repeat(100), "}".repeat(100))),
        );
        assert_eq!(parse_packet(&encode_packet(&p).unwrap()).unwrap(), p);
    }
    #[test]
    fn malformed_and_truncated() {
        for input in [
            "",
            "null",
            "[]",
            "{}",
            "{",
            "{\"id\":1}",
            "{\"id\":1,\"type\":\"x\",\"body\":{}}garbage",
            "{\"id\":1,\"type\":\"x\",\"body\":{}}\n{}",
            "{\n\"id\":1,\"type\":\"x\",\"body\":{}}",
            "{\"id\":1,\"type\":\"x\",\"body\":{},}",
        ] {
            assert!(parse_packet(input.as_bytes()).is_err(), "{input}");
        }
        for body in ["[]", "null", "true", "42", "\"text\""] {
            assert!(parse_packet(
                format!("{{\"id\":1,\"type\":\"x\",\"body\":{body}}}").as_bytes()
            )
            .is_err());
        }
        let line = encode_packet(&packet()).unwrap();
        for end in 0..line.len() - 1 {
            assert!(parse_packet(&line[..end]).is_err());
        }
        assert!(parse_packet(b"\xff").is_err());
    }
    fn identity() -> IdentityBody {
        serde_json::from_value(json!({"deviceId":"aB_0123456789012345678901234567890",
            "deviceName":"电脑 🪐", "deviceType":"desktop", "incomingCapabilities":[],
            "outgoingCapabilities":["kdeconnect.battery"], "tcpPort":1716}))
        .unwrap()
    }
    #[test]
    fn identity_round_trip_and_default_protocol() {
        let identity = identity();
        assert_eq!(identity.protocol_version, 8);
        identity.validate().unwrap();
        let mut p = packet();
        p.body = serde_json::from_value(serde_json::to_value(&identity).unwrap()).unwrap();
        let result = parse_packet(&encode_packet(&p).unwrap()).unwrap();
        assert_eq!(
            serde_json::from_value::<IdentityBody>(Value::Object(result.body)).unwrap(),
            identity
        );
        let mut wrong = identity;
        wrong.protocol_version = 7;
        assert!(wrong.validate().is_err());
    }
    #[test]
    fn identity_validation_boundaries() {
        for len in [32, 38] {
            assert!(validate_device_id(&"a".repeat(len)).is_ok());
        }
        for len in [0, 31, 39] {
            assert!(validate_device_id(&"a".repeat(len)).is_err());
        }
        for ch in ['-', '.', '/', '\0', 'é'] {
            assert!(validate_device_id(&format!("{}{ch}", "a".repeat(32))).is_err());
        }
        for name in ["a", &"🪐".repeat(32), "é电脑"] {
            assert!(validate_device_name(name).is_ok());
        }
        for name in [
            "",
            &"a".repeat(33),
            &"🪐".repeat(33),
            "a\n",
            "\0",
            "a\u{7f}",
            "a\u{85}",
        ] {
            assert!(validate_device_name(name).is_err());
        }
    }
}
