//! BWU wire facts: Nearby 770a030, offline_frames.cc:471-540 and
//! mediums/wifi_lan_bwu_handler.cc:60-140. Protocol only; no reference code copied.
use crate::{proto::location_nearby_connections as n, wire, Error, Result};
use n::bandwidth_upgrade_negotiation_frame::{
    upgrade_path_info::{Medium, UpgradePathRequest, WifiLanSocket},
    EventType, UpgradePathInfo,
};
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4},
};

// Bound protobuf allocations separately from the session's dial budget.
pub const MAX_CANDIDATES: usize = 16;
pub const MAX_ATTEMPTS: usize = 8;

pub struct LanOffer {
    pub candidates: Vec<SocketAddr>,
    pub ack: bool,
}
impl LanOffer {
    pub fn parse(path: &UpgradePathInfo) -> Result<Self> {
        if path.medium != Some(Medium::WifiLan.into()) {
            return Err(Error("unsupported upgrade"));
        }
        let lan = path
            .wifi_lan_socket
            .as_ref()
            .ok_or(Error("missing LAN socket"))?;
        if lan.address_candidates.len() > MAX_CANDIDATES {
            return Err(Error("too many LAN candidates"));
        }
        let candidates = if lan.address_candidates.is_empty() {
            let bytes = lan
                .ip_address
                .as_deref()
                .ok_or(Error("missing LAN address"))?;
            if bytes.len() != 4 {
                return Err(Error("invalid legacy LAN address"));
            }
            vec![address(bytes, lan.wifi_port)?]
        } else {
            // An advertised list takes precedence even when no candidate is usable.
            lan.address_candidates
                .iter()
                .filter_map(|candidate| {
                    address(candidate.ip_address.as_deref()?, candidate.port).ok()
                })
                .collect()
        };
        if candidates.is_empty() {
            return Err(Error("no LAN candidates"));
        }
        Ok(Self {
            candidates,
            ack: path.supports_client_introduction_ack(),
        })
    }
    pub fn restrict(
        mut self,
        peer: Option<IpAddr>,
        local: &HashSet<IpAddr>,
        on_lan: impl Fn(Ipv4Addr) -> bool,
    ) -> Result<Self> {
        let peer = peer.map(normalize_ip);
        self.candidates.retain(|candidate| {
            let ip = normalize_ip(candidate.ip());
            !local.iter().any(|local| normalize_ip(*local) == ip)
                && match peer {
                    Some(peer) => ip == peer,
                    None => matches!(ip, IpAddr::V4(ip) if on_lan(ip)),
                }
        });
        self.candidates.truncate(MAX_ATTEMPTS);
        if self.candidates.is_empty() {
            return Err(Error("no permitted LAN candidates"));
        }
        Ok(self)
    }
}
pub fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(ip) => ip
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(ip)),
        ip => ip,
    }
}
fn address(bytes: &[u8], port: Option<i32>) -> Result<SocketAddr> {
    let port = port
        .and_then(|v| u16::try_from(v).ok())
        .filter(|v| *v >= 1024)
        .ok_or(Error("invalid LAN port"))?;
    let ip = match bytes.len() {
        4 => IpAddr::V4(Ipv4Addr::from(
            <[u8; 4]>::try_from(bytes).map_err(|_| Error("invalid LAN address"))?,
        )),
        16 => IpAddr::V6(Ipv6Addr::from(
            <[u8; 16]>::try_from(bytes).map_err(|_| Error("invalid LAN address"))?,
        )),
        _ => return Err(Error("invalid LAN address")),
    };
    // Apply IPv4 rules to mapped IPv6 too; it must not bypass the LAN boundary.
    let valid = match ip {
        IpAddr::V4(ip) => valid_v4(ip),
        IpAddr::V6(ip) => ip.to_ipv4_mapped().map(valid_v4).unwrap_or_else(|| {
            !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && ip.segments().first().is_some_and(|v| v & 0xffc0 != 0xfe80)
        }),
    };
    if !valid {
        return Err(Error("invalid LAN address"));
    }
    Ok(SocketAddr::new(ip, port))
}
pub fn valid_v4(ip: Ipv4Addr) -> bool {
    ip.octets()[0] != 0
        && ip.octets()[0] < 224
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && !ip.is_broadcast()
}
pub fn lan_path(addresses: &[SocketAddrV4]) -> Option<UpgradePathInfo> {
    let legacy = addresses.last()?;
    Some(UpgradePathInfo {
        medium: Some(Medium::WifiLan.into()),
        supports_client_introduction_ack: Some(true),
        supports_disabling_encryption: Some(false),
        wifi_lan_socket: Some(WifiLanSocket {
            ip_address: Some(legacy.ip().octets().to_vec()),
            wifi_port: Some(i32::from(legacy.port())),
            address_candidates: addresses
                .iter()
                .map(|addr| n::ServiceAddress {
                    ip_address: Some(addr.ip().octets().to_vec()),
                    port: Some(i32::from(addr.port())),
                })
                .collect(),
        }),
        ..Default::default()
    })
}
pub fn negotiation(event: EventType, path: Option<UpgradePathInfo>) -> n::OfflineFrame {
    wire::offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::BandwidthUpgradeNegotiation.into()),
        bandwidth_upgrade_negotiation: Some(n::BandwidthUpgradeNegotiationFrame {
            event_type: Some(event.into()),
            upgrade_path_info: path,
            ..Default::default()
        }),
        ..Default::default()
    })
}
// Nearby d531eb2, offline_frames.cc:543-568.
pub fn request_wifi_direct(mut metadata: n::MediumMetadata) -> n::OfflineFrame {
    metadata.medium_role = Some(n::MediumRole {
        support_wifi_direct_group_owner: Some(false),
        support_wifi_direct_group_client: Some(true),
    });
    metadata.supported_wifi_direct_auth_types =
        vec![n::medium_metadata::WifiDirectAuthType::WifiDirectWithPassword.into()];
    negotiation(
        EventType::UpgradePathRequest,
        Some(UpgradePathInfo {
            medium: Some(Medium::WifiDirect.into()),
            upgrade_path_request: Some(Box::new(UpgradePathRequest {
                mediums: vec![Medium::WifiDirect.into()],
                medium_meta_data: Some(metadata),
            })),
            ..Default::default()
        }),
    )
}
pub fn introduction(id: [u8; 4]) -> Result<n::OfflineFrame> {
    introduction_with_mode(id, false)
}
pub fn introduction_with_mode(id: [u8; 4], plaintext: bool) -> Result<n::OfflineFrame> {
    let id = String::from_utf8(id.to_vec()).map_err(|_| Error("invalid endpoint id"))?;
    let mut frame = negotiation(EventType::ClientIntroduction, None);
    frame
        .v1
        .as_mut()
        .and_then(|v| v.bandwidth_upgrade_negotiation.as_mut())
        .ok_or(Error("missing negotiation"))?
        .client_introduction = Some(n::bandwidth_upgrade_negotiation_frame::ClientIntroduction {
        endpoint_id: Some(id.clone()),
        last_endpoint_id: Some(id),
        supports_disabling_encryption: Some(plaintext),
    });
    Ok(frame)
}
fn parse_negotiation(
    bytes: &[u8],
    event: EventType,
) -> Result<n::BandwidthUpgradeNegotiationFrame> {
    let frame = wire::parse_offline(bytes)?;
    if frame.r#type != Some(n::v1_frame::FrameType::BandwidthUpgradeNegotiation.into()) {
        return Err(Error("expected bandwidth upgrade negotiation"));
    }
    frame
        .bandwidth_upgrade_negotiation
        .filter(|frame| frame.event_type == Some(event.into()))
        .ok_or(Error("unexpected bandwidth upgrade event"))
}
pub fn check_introduction(bytes: &[u8], peer_id: &str) -> Result<()> {
    let intro = parse_negotiation(bytes, EventType::ClientIntroduction)?
        .client_introduction
        .ok_or(Error("missing client introduction"))?;
    if intro.endpoint_id.as_deref() != Some(peer_id) || intro.supports_disabling_encryption() {
        return Err(Error("invalid client introduction"));
    }
    Ok(())
}
pub fn parse_ack(bytes: &[u8]) -> Result<()> {
    parse_negotiation(bytes, EventType::ClientIntroductionAck).map(|_| ())
}
pub fn last_write() -> n::OfflineFrame {
    negotiation(EventType::LastWriteToPriorChannel, None)
}
pub fn safe_to_close() -> n::OfflineFrame {
    negotiation(EventType::SafeToClosePriorChannel, None)
}
pub fn disconnect() -> n::OfflineFrame {
    wire::offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::Disconnection.into()),
        disconnection: Some(n::DisconnectionFrame {
            request_safe_to_disconnect: Some(false),
            ack_safe_to_disconnect: Some(false),
        }),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use prost::Message;

    #[test]
    fn wifi_direct_request_wire_metadata() {
        for (supports_5_ghz, ap_frequency) in [(false, None), (true, Some(2437))] {
            let frame = request_wifi_direct(n::MediumMetadata {
                supports_5_ghz: Some(supports_5_ghz),
                ap_frequency,
                ..Default::default()
            });
            let path = parse_negotiation(&frame.encode_to_vec(), EventType::UpgradePathRequest)
                .unwrap()
                .upgrade_path_info
                .unwrap();
            assert_eq!(path.medium, Some(Medium::WifiDirect.into()));
            let request = path.upgrade_path_request.unwrap();
            assert_eq!(request.mediums, [Medium::WifiDirect as i32]);
            let metadata = request.medium_meta_data.unwrap();
            assert_eq!(metadata.supports_5_ghz, Some(supports_5_ghz));
            assert_eq!(metadata.ap_frequency, ap_frequency);
            assert!(metadata.available_channels.is_none());
            assert!(metadata.wifi_direct_cli_usable_channels.is_none());
            assert!(metadata.bssid.is_none() && metadata.ip_address.is_none());
            let role = metadata.medium_role.unwrap();
            assert_eq!(role.support_wifi_direct_group_owner, Some(false));
            assert_eq!(role.support_wifi_direct_group_client, Some(true));
            assert_eq!(
                metadata.supported_wifi_direct_auth_types,
                [n::medium_metadata::WifiDirectAuthType::WifiDirectWithPassword as i32]
            );
        }
    }
    fn path() -> UpgradePathInfo {
        UpgradePathInfo {
            medium: Some(Medium::WifiLan.into()),
            wifi_lan_socket: Some(
                n::bandwidth_upgrade_negotiation_frame::upgrade_path_info::WifiLanSocket {
                    ip_address: Some(vec![10, 0, 0, 1]),
                    wifi_port: Some(1234),
                    ..Default::default()
                },
            ),
            ..Default::default()
        }
    }
    #[test]
    fn candidates_and_legacy() {
        let mut path = path();
        assert_eq!(
            LanOffer::parse(&path).unwrap().candidates,
            vec!["10.0.0.1:1234".parse().unwrap()]
        );
        let lan = path.wifi_lan_socket.as_mut().unwrap();
        lan.address_candidates = vec![
            n::ServiceAddress {
                ip_address: Some("fd00::1".parse::<Ipv6Addr>().unwrap().octets().to_vec()),
                port: Some(5678),
            },
            n::ServiceAddress {
                ip_address: Some(vec![10, 0, 0, 2]),
                port: Some(2345),
            },
        ];
        assert_eq!(
            LanOffer::parse(&path).unwrap().candidates,
            vec![
                "[fd00::1]:5678".parse().unwrap(),
                "10.0.0.2:2345".parse().unwrap()
            ]
        );
        path.wifi_lan_socket.as_mut().unwrap().address_candidates[0].ip_address = Some(vec![1, 2]);
        assert_eq!(LanOffer::parse(&path).unwrap().candidates.len(), 1);
        path.wifi_lan_socket.as_mut().unwrap().address_candidates[1].port = Some(0);
        assert!(LanOffer::parse(&path).is_err()); // Never fall back to the valid legacy address.
    }
    #[test]
    fn rejects_invalid_addresses_and_ports() {
        for ip in [
            "127.0.0.1",
            "169.254.1.2",
            "0.0.0.0",
            "0.0.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "240.0.0.1",
            "::1",
            "::",
            "fe80::1",
            "febf::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.1.2",
            "::ffff:255.255.255.255",
        ] {
            let bytes = match ip.parse::<IpAddr>().unwrap() {
                IpAddr::V4(ip) => ip.octets().to_vec(),
                IpAddr::V6(ip) => ip.octets().to_vec(),
            };
            assert!(address(&bytes, Some(1234)).is_err(), "{ip}");
        }
        for size in [0, 1, 3, 5, 15, 17] {
            assert!(address(&vec![1; size], Some(1234)).is_err());
        }
        for port in [None, Some(-1), Some(0), Some(1023), Some(65536)] {
            assert!(address(&[10, 0, 0, 1], port).is_err());
        }
        assert!(address(&[10, 0, 0, 1], Some(65535)).is_ok());
        assert!(address(&[10, 0, 0, 1], Some(1024)).is_ok());
        let mut path = path();
        path.wifi_lan_socket.as_mut().unwrap().ip_address = Some(vec![1; 16]);
        assert!(LanOffer::parse(&path).is_err());
    }
    #[test]
    fn destination_policy_pins_lan_normalizes_mapped_and_excludes_every_local_address() {
        let candidates: Vec<SocketAddr> = [
            "10.0.0.1:1234",
            "10.0.0.2:1234",
            "[::ffff:10.0.0.2]:1234",
            "[fd00::1]:1234",
            "[fd00::2]:1234",
            "10.0.0.255:1234",
        ]
        .iter()
        .map(|v| v.parse().unwrap())
        .collect();
        let local = ["10.0.0.1", "::ffff:10.0.0.1", "fd00::1", "10.0.0.255"]
            .iter()
            .map(|v| v.parse().unwrap())
            .collect();
        let offer = || LanOffer {
            candidates: candidates.clone(),
            ack: true,
        };
        for peer in ["10.0.0.2", "::ffff:10.0.0.2"] {
            let allowed = offer()
                .restrict(Some(peer.parse().unwrap()), &local, |_| false)
                .unwrap();
            assert_eq!(allowed.candidates, candidates[1..3]);
        }
        let allowed = offer().restrict(None, &local, |_| true).unwrap();
        assert_eq!(allowed.candidates, candidates[1..3]);
        assert!(offer().restrict(None, &local, |_| false).is_err());
        assert_eq!(
            offer()
                .restrict(Some("fd00::2".parse().unwrap()), &local, |_| false)
                .unwrap()
                .candidates,
            vec![candidates[4]]
        );
        assert!(offer()
            .restrict(Some("10.0.0.1".parse().unwrap()), &local, |_| true)
            .is_err());
        assert!(offer()
            .restrict(Some("10.0.0.3".parse().unwrap()), &local, |_| true)
            .is_err());
    }
    #[test]
    fn at_most_eight_permitted_candidates_are_tried() {
        let mut path = path();
        let lan = path.wifi_lan_socket.as_mut().unwrap();
        lan.address_candidates = vec![
            n::ServiceAddress {
                ip_address: Some(vec![10, 0, 0, 2]),
                port: Some(1024),
            };
            MAX_CANDIDATES
        ];
        assert_eq!(
            LanOffer::parse(&path)
                .unwrap()
                .restrict(None, &HashSet::new(), |_| true)
                .unwrap()
                .candidates
                .len(),
            8
        );
        path.wifi_lan_socket
            .as_mut()
            .unwrap()
            .address_candidates
            .push(n::ServiceAddress::default());
        assert!(LanOffer::parse(&path).is_err());
    }
    #[test]
    fn frames() {
        let intro = wire::parse_offline(&introduction(*b"Ab12").unwrap().encode_to_vec())
            .unwrap()
            .bandwidth_upgrade_negotiation
            .unwrap()
            .client_introduction
            .unwrap();
        assert_eq!(intro.endpoint_id, Some("Ab12".into()));
        assert_eq!(intro.last_endpoint_id, intro.endpoint_id);
        assert_eq!(intro.supports_disabling_encryption, Some(false));
        for (frame, event) in [
            (last_write(), EventType::LastWriteToPriorChannel),
            (safe_to_close(), EventType::SafeToClosePriorChannel),
        ] {
            assert_eq!(
                wire::parse_offline(&frame.encode_to_vec())
                    .unwrap()
                    .bandwidth_upgrade_negotiation
                    .unwrap()
                    .event_type,
                Some(event.into())
            );
        }
        let ack = negotiation(EventType::ClientIntroductionAck, None).encode_to_vec();
        assert!(parse_ack(&ack).is_ok()); // Empty optional ACK message need not be present.
        assert!(parse_ack(&last_write().encode_to_vec()).is_err());
        assert!(parse_ack(&[0xff]).is_err());
        let disconnect = wire::parse_offline(&disconnect().encode_to_vec())
            .unwrap()
            .disconnection
            .unwrap();
        assert_eq!(disconnect.request_safe_to_disconnect, Some(false));
        assert_eq!(disconnect.ack_safe_to_disconnect, Some(false));
    }

    #[test]
    fn offered_lan_path_includes_all_addresses_and_uses_last_as_legacy() {
        let addresses = [
            "10.0.1.2:1234".parse().unwrap(),
            "192.168.1.2:5678".parse().unwrap(),
        ];
        let path = lan_path(&addresses).unwrap();
        assert_eq!(path.supports_client_introduction_ack, Some(true));
        assert_eq!(path.supports_disabling_encryption, Some(false));
        let lan = path.wifi_lan_socket.as_ref().unwrap();
        assert_eq!(lan.ip_address.as_deref(), Some(&[192, 168, 1, 2][..]));
        assert_eq!(lan.wifi_port, Some(5678));
        assert_eq!(
            LanOffer::parse(&path).unwrap().candidates,
            addresses.map(SocketAddr::V4)
        );
        assert!(lan_path(&[]).is_none());
    }

    #[test]
    fn introduction_requires_matching_endpoint_id_and_encryption() {
        let mut frame = introduction(*b"Phon").unwrap();
        let valid = frame.encode_to_vec();
        assert!(check_introduction(&valid, "Phon").is_ok());
        assert!(check_introduction(&valid, "Rand").is_err());
        fn fields(frame: &mut n::OfflineFrame) -> &mut n::BandwidthUpgradeNegotiationFrame {
            frame
                .v1
                .as_mut()
                .unwrap()
                .bandwidth_upgrade_negotiation
                .as_mut()
                .unwrap()
        }
        let plaintext = introduction_with_mode(*b"Phon", true).unwrap();
        assert!(check_introduction(&plaintext.encode_to_vec(), "Phon").is_err());
        let intro = fields(&mut frame).client_introduction.as_mut().unwrap();
        intro.supports_disabling_encryption = None;
        intro.last_endpoint_id = Some("Rand".into());
        assert!(check_introduction(&frame.encode_to_vec(), "Phon").is_ok());
        fields(&mut frame)
            .client_introduction
            .as_mut()
            .unwrap()
            .endpoint_id = None;
        assert!(check_introduction(&frame.encode_to_vec(), "Phon").is_err());
        fields(&mut frame).client_introduction = None;
        assert!(check_introduction(&frame.encode_to_vec(), "Phon").is_err());
        assert!(check_introduction(&last_write().encode_to_vec(), "Phon").is_err());
        assert!(check_introduction(&[0xff], "Phon").is_err());
    }
}
