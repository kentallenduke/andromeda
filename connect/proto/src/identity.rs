use crate::{IdentityBody, Packet, ProtoError};
use serde_json::Value;

pub fn validate_device_type(kind: &str) -> Result<(), ProtoError> {
    if !matches!(kind, "desktop" | "laptop" | "phone" | "tablet" | "tv") {
        return Err(ProtoError::InvalidIdentity("invalid device type"));
    }
    Ok(())
}

pub fn parse_identity(packet: Packet) -> Result<IdentityBody, ProtoError> {
    if packet.packet_type != "kdeconnect.identity" {
        return Err(ProtoError::InvalidIdentity("expected identity"));
    }
    let identity: IdentityBody = serde_json::from_value(Value::Object(packet.body))?;
    identity.validate()?;
    Ok(identity)
}

pub fn identity_packet(identity: &IdentityBody) -> Result<Packet, ProtoError> {
    Ok(Packet {
        id: 0,
        packet_type: "kdeconnect.identity".into(),
        body: serde_json::from_value(serde_json::to_value(identity)?)?,
        payload_size: None,
        payload_transfer_info: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capability_and_type_limits() {
        let mut identity = IdentityBody {
            device_id: "a".repeat(32),
            device_name: "Phone".into(),
            device_type: "phone".into(),
            protocol_version: 8,
            incoming_capabilities: vec!["a".repeat(64); 64],
            outgoing_capabilities: vec![],
            tcp_port: Some(1716),
        };
        assert!(identity.validate().is_ok());
        identity.incoming_capabilities.push("x".into());
        assert!(identity.validate().is_err());
        for bad in ["", "a-b", "A", "é", &"a".repeat(65)] {
            identity.incoming_capabilities = vec![bad.into()];
            assert!(identity.validate().is_err());
        }
        identity.incoming_capabilities.clear();
        for kind in ["desktop", "laptop", "phone", "tablet", "tv"] {
            identity.device_type = kind.into();
            assert!(parse_identity(identity_packet(&identity).unwrap()).is_ok());
        }
        identity.device_type = "smartphone".into();
        assert!(identity.validate().is_err());
    }
}
