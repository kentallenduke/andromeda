use crate::Result;
use andromeda_connect_proto::{der::certificate_fields, Packet};
use ring::digest::{Context, SHA256};
use serde_json::json;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::time::Instant;

pub fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn pair_packet(pair: bool, timestamp: u64) -> Packet {
    Packet {
        id: 0,
        packet_type: "kdeconnect.pair".into(),
        body: serde_json::from_value(if pair {
            json!({"pair":true,"timestamp":timestamp})
        } else {
            json!({"pair":false})
        })
        .unwrap(),
        payload_size: None,
        payload_transfer_info: None,
    }
}
pub fn verification_key(ours: &[u8], theirs: &[u8], timestamp: u64) -> Result<String> {
    let a = certificate_fields(ours)?.spki;
    let b = certificate_fields(theirs)?.spki;
    Ok(hash_key(a, b, timestamp))
}
fn hash_key(a: &[u8], b: &[u8], timestamp: u64) -> String {
    let mut hash = Context::new(&SHA256);
    let (first, second) = if a > b { (a, b) } else { (b, a) };
    hash.update(first);
    hash.update(second);
    hash.update(timestamp.to_string().as_bytes());
    hash.finish().as_ref()[..4]
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect()
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Incoming,
    Outgoing,
}
#[derive(Clone)]
pub struct Request {
    pub direction: Direction,
    pub timestamp: u64,
    pub deadline: Instant,
}
#[derive(Default)]
pub struct Pairing {
    pub pending: Option<Request>,
    pub(crate) last_incoming: Option<Instant>,
}
#[derive(Debug, PartialEq, Eq)]
pub enum Received {
    Ignore,
    Requested,
    Confirmed,
    Unpaired,
    Reject,
    AlreadyPaired,
}
impl Pairing {
    pub fn state(&self) -> &'static str {
        match self.pending.as_ref().map(|request| request.direction) {
            Some(Direction::Incoming) => "incoming",
            Some(Direction::Outgoing) => "outgoing",
            None => "",
        }
    }

    pub fn request(&mut self, now: u64, time: Instant) -> Result<()> {
        if self.pending.is_some() {
            return Err("pairing already pending".into());
        }
        self.pending = Some(Request {
            direction: Direction::Outgoing,
            timestamp: now,
            deadline: time + Duration::from_secs(30),
        });
        Ok(())
    }
    pub fn incoming_timestamp(&self) -> Result<u64> {
        self.pending
            .as_ref()
            .filter(|r| r.direction == Direction::Incoming)
            .map(|r| r.timestamp)
            .ok_or_else(|| "no pending request".into())
    }
    pub fn expire(&mut self, time: Instant) -> bool {
        if self.pending.as_ref().is_some_and(|r| r.deadline <= time) {
            self.pending = None;
            true
        } else {
            false
        }
    }
    pub fn receive(&mut self, packet: &Packet, paired: bool, now: u64, time: Instant) -> Received {
        self.expire(time);
        match packet.body.get("pair").and_then(|v| v.as_bool()) {
            Some(false) => {
                self.pending = None;
                return Received::Unpaired;
            }
            Some(true) => {}
            None => return Received::Ignore,
        }
        let timestamp = packet.body.get("timestamp").and_then(|v| v.as_u64());
        // KDE peers may omit timestamp in a confirmation. The initiating
        // timestamp remains the verification input in either direction.
        if self
            .pending
            .as_ref()
            .is_some_and(|r| r.direction == Direction::Outgoing)
        {
            if packet.body.contains_key("timestamp") && timestamp.is_none()
                || timestamp.is_some_and(|stamp| now.abs_diff(stamp) > 1800)
            {
                return Received::Reject;
            }
            self.pending = None;
            return Received::Confirmed;
        }
        if !paired {
            if self
                .last_incoming
                .is_some_and(|last| time.duration_since(last) < Duration::from_secs(5))
            {
                return Received::Ignore;
            }
            self.last_incoming = Some(time);
        }
        let Some(timestamp) = timestamp.filter(|stamp| now.abs_diff(*stamp) <= 1800) else {
            return Received::Reject;
        };
        if paired {
            return Received::AlreadyPaired;
        }
        if self.pending.is_some() {
            return Received::Ignore;
        }
        self.pending = Some(Request {
            direction: Direction::Incoming,
            timestamp,
            deadline: time + Duration::from_secs(30),
        });
        Received::Requested
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exported_pair_state_tracks_request_direction_and_resolution() {
        let mut pairing = Pairing::default();
        let time = Instant::now();
        assert_eq!(pairing.state(), "");
        pairing.request(10000, time).unwrap();
        assert_eq!(pairing.state(), "outgoing");
        assert_eq!(
            pairing.receive(&pair_packet(true, 10000), false, 10000, time),
            Received::Confirmed
        );
        assert_eq!(pairing.state(), "");
        assert_eq!(
            pairing.receive(&pair_packet(true, 10000), false, 10000, time),
            Received::Requested
        );
        assert_eq!(pairing.state(), "incoming");
        pairing.expire(time + Duration::from_secs(30));
        assert_eq!(pairing.state(), "");
    }

    #[test]
    fn independent_verification_vector_and_order() {
        // Python hashlib.sha256(bytes.fromhex('300403020102300403020001') + b'1700000000').hexdigest()[:8].upper()
        assert_eq!(
            hash_key(
                &[0x30, 4, 3, 2, 0, 1],
                &[0x30, 4, 3, 2, 1, 2],
                1_700_000_000
            ),
            "A3177835"
        );
        assert_eq!(hash_key(b"a", b"b", 123), hash_key(b"b", b"a", 123));
        assert_ne!(hash_key(b"a", b"b", 123), hash_key(b"a", b"b", 124));
    }
    #[test]
    fn certificate_verification_key_matches_openssl_and_python_vector() {
        // SPKIs independently extracted by openssl x509 -pubkey | openssl
        // pkey -pubin -outform DER; Python hashlib hashes sorted DER + timestamp.
        let rsa = crate::link::certificate(include_str!("../tests/fixtures/rsa-cert.pem")).unwrap();
        let ec = crate::link::certificate(include_str!("../tests/fixtures/ec-cert.pem")).unwrap();
        assert_eq!(
            verification_key(rsa.as_ref(), ec.as_ref(), 1_700_000_000).unwrap(),
            "5F3E1975"
        );
        assert_eq!(
            verification_key(ec.as_ref(), rsa.as_ref(), 1_700_000_000).unwrap(),
            "5F3E1975"
        );
    }
    #[test]
    fn only_incoming_requests_can_be_accepted() {
        let mut pairing = Pairing::default();
        let time = Instant::now();
        assert!(pairing.incoming_timestamp().is_err());
        pairing.request(10000, time).unwrap();
        assert!(pairing.incoming_timestamp().is_err());
        pairing.pending = None;
        assert_eq!(
            pairing.receive(&pair_packet(true, 10000), false, 10000, time),
            Received::Requested
        );
        assert_eq!(pairing.incoming_timestamp().unwrap(), 10000);
        pairing.expire(time + Duration::from_secs(30));
        assert!(pairing.incoming_timestamp().is_err());
        for timestamp in [8199, 11801] {
            assert_eq!(
                Pairing::default().receive(&pair_packet(true, timestamp), false, 10000, time),
                Received::Reject
            );
        }
        for timestamp in [8200, 11800] {
            assert_eq!(
                Pairing::default().receive(&pair_packet(true, timestamp), false, 10000, time),
                Received::Requested
            );
        }
    }
    #[test]
    fn requests_confirmation_rate_limit_expiry_and_clock_skew() {
        let time = Instant::now();
        let mut pairing = Pairing::default();
        assert_eq!(
            pairing.receive(&pair_packet(true, 10000), false, 10000, time),
            Received::Requested
        );
        assert_eq!(
            pairing.pending.as_ref().unwrap().direction,
            Direction::Incoming
        );
        assert_eq!(
            pairing.receive(
                &pair_packet(true, 10001),
                false,
                10001,
                time + Duration::from_secs(1)
            ),
            Received::Ignore
        );
        assert_eq!(pairing.pending.as_ref().unwrap().timestamp, 10000);
        assert!(pairing.expire(time + Duration::from_secs(30)));
        assert!(!pairing.expire(time + Duration::from_secs(31)));
        assert_eq!(
            pairing.receive(
                &pair_packet(true, 1),
                false,
                10000,
                time + Duration::from_secs(31)
            ),
            Received::Reject
        );
        pairing.request(10000, time).unwrap();
        assert!(pairing.request(10000, time).is_err());
        let mut confirm = pair_packet(true, 10000);
        confirm.body.remove("timestamp");
        assert_eq!(
            pairing.receive(&confirm, false, 10000, time),
            Received::Confirmed
        );
        assert!(pairing.pending.is_none());
        assert_eq!(
            pairing.receive(&pair_packet(false, 0), true, 10000, time),
            Received::Unpaired
        );
        assert_eq!(
            pairing.receive(&pair_packet(true, 10000), true, 10000, time),
            Received::AlreadyPaired
        );
    }
}
