//! One link-scoped request; credentials are returned only to waiting method callers.
use andromeda_connect_proto::Packet;
use std::{net::IpAddr, time::Duration};
use tokio::{sync::watch, time::Instant};

pub type Answer = Result<(String, String), &'static str>;
pub type Receiver = (Instant, watch::Receiver<Option<Answer>>);
pub struct Pending {
    pub deadline: Instant,
    sender: watch::Sender<Option<Answer>>,
}
impl Pending {
    pub fn new() -> Self {
        Self {
            deadline: Instant::now() + Duration::from_secs(10),
            sender: watch::channel(None).0,
        }
    }
    pub fn subscribe(&self) -> Receiver {
        (self.deadline, self.sender.subscribe())
    }
    pub fn finish(self, answer: Answer) {
        self.sender.send_replace(Some(answer));
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        if self.sender.borrow().is_none() {
            self.sender.send_replace(Some(Err("not connected")));
        }
    }
}

pub fn is_answer(packet: &Packet) -> bool {
    packet
        .body
        .get("errorMessage")
        .is_some_and(|v| v.is_string())
        || ["user", "password", "port", "path"]
            .iter()
            .any(|key| packet.body.contains_key(*key))
}

pub fn validate(packet: &Packet, peer: IpAddr) -> Answer {
    if packet
        .body
        .get("errorMessage")
        .is_some_and(|v| v.is_string())
    {
        return Err("phone refused to share files");
    }
    let invalid = || "invalid answer";
    let string = |key| {
        packet
            .body
            .get(key)
            .and_then(|v| v.as_str())
            .ok_or_else(invalid)
    };
    let port = packet
        .body
        .get("port")
        .and_then(|v| v.as_u64())
        .filter(|p| (1739..=1764).contains(p))
        .ok_or_else(invalid)?;
    let user = string("user")?;
    let password = string("password")?;
    let path = string("path")?;
    if user.is_empty()
        || user.len() > 64
        || !user
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || password.is_empty()
        || password.len() > 256
        || !password.bytes().all(|b| (32..=126).contains(&b))
        || !path.starts_with('/')
        || path.chars().count() > 1024
        || path.chars().any(char::is_control)
        || path.split('/').any(|part| part == "..")
    {
        return Err(invalid());
    }
    let host = match peer.to_canonical() {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };
    let mut encoded = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            use std::fmt::Write;
            write!(encoded, "%{byte:02X}").unwrap();
        }
    }
    Ok((
        format!("sftp://{user}@{host}:{port}{encoded}"),
        password.into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn reply() -> Packet {
        super::super::packet(
            "sftp",
            json!({"ip":"10.99.0.1", "port":1739, "user":"kdeconnect", "password":"one time!", "path":"/storage/a #?%/📁", "multiPaths":["/ignored"]}),
        )
    }
    #[test]
    fn validates_and_encodes_without_interpreting_path_as_uri() {
        let peer = "10.99.0.1".parse().unwrap();
        let (uri, password) = validate(&reply(), peer).unwrap();
        assert_eq!(
            uri,
            "sftp://kdeconnect@10.99.0.1:1739/storage/a%20%23%3F%25/%F0%9F%93%81"
        );
        assert_eq!(password, "one time!");
        for (key, value) in [
            ("port", json!(1738)),
            ("port", json!(1765)),
            ("port", json!(1739.5)),
            ("user", json!("")),
            ("user", json!("x@y")),
            ("user", json!("a".repeat(65))),
            ("password", json!("")),
            ("password", json!("a".repeat(257))),
            ("password", json!("a\n")),
            ("password", json!("é")),
            ("path", json!("relative")),
            ("path", json!("/a/../b")),
            ("path", json!("/a\u{0000}")),
            ("path", json!("/a\u{0085}")),
            ("path", json!(format!("/{}", "a".repeat(1024)))),
        ] {
            let mut packet = reply();
            packet.body.insert(key.into(), value);
            assert_eq!(validate(&packet, peer), Err("invalid answer"), "{key}");
        }
    }
    #[test]
    fn uri_uses_canonical_peer_without_relying_on_packet_ip() {
        for (peer, host) in [
            ("10.0.0.53", "10.0.0.53"),
            ("2001:0db8::1", "[2001:db8::1]"),
            ("::ffff:10.0.0.53", "10.0.0.53"),
        ] {
            let mut packet = reply();
            for with_ip in [true, false] {
                if !with_ip {
                    packet.body.remove("ip");
                }
                let (uri, password) = validate(&packet, peer.parse().unwrap()).unwrap();
                assert_eq!(
                    uri,
                    format!("sftp://kdeconnect@{host}:1739/storage/a%20%23%3F%25/%F0%9F%93%81"),
                    "{peer}, with_ip={with_ip}"
                );
                assert_eq!(password, "one time!");
            }
        }
    }
    #[test]
    fn distinguishes_answers_from_status_packets() {
        assert!(!is_answer(&super::super::packet(
            "sftp",
            json!({"serverRunning":true})
        )));
        assert!(!is_answer(&super::super::packet("sftp", json!({}))));
        assert!(!is_answer(&super::super::packet(
            "sftp",
            json!({"errorMessage":false})
        )));
        assert!(is_answer(&reply()));
        assert!(is_answer(&super::super::packet(
            "sftp",
            json!({"errorMessage":"x"})
        )));
        for key in ["user", "password", "port", "path"] {
            let mut packet = super::super::packet("sftp", json!({}));
            packet.body.insert(key.into(), json!(null));
            assert!(is_answer(&packet), "{key}");
        }
    }
    #[test]
    fn phone_refusal_does_not_echo_its_message() {
        let peer = "10.0.0.53".parse().unwrap();
        let mut packet = super::super::packet("sftp", json!({"errorMessage":"private details"}));
        assert_eq!(validate(&packet, peer), Err("phone refused to share files"));
        packet = reply();
        packet
            .body
            .insert("errorMessage".into(), json!("private details"));
        assert_eq!(validate(&packet, peer), Err("phone refused to share files"));
    }
    #[tokio::test]
    async fn shares_result_and_drop_cancels_waiters() {
        let pending = Pending::new();
        let (_, mut a) = pending.subscribe();
        let (_, mut b) = pending.subscribe();
        pending.finish(Ok(("uri".into(), "password".into())));
        a.changed().await.unwrap();
        b.changed().await.unwrap();
        assert_eq!(*a.borrow(), *b.borrow());
        let pending = Pending::new();
        let (_, mut receiver) = pending.subscribe();
        drop(pending);
        receiver.changed().await.unwrap();
        assert_eq!(*receiver.borrow(), Some(Err("not connected")));
    }
}
