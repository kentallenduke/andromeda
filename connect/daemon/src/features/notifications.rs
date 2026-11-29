use crate::tray::{button, value, Notification};
use andromeda_connect_proto::Packet;
use std::collections::VecDeque;
use tokio::time::Instant;

pub const MAX_LIVE: usize = 64;
pub const MAX_ICON: u64 = 512 * 1024;
pub fn uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                *c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
        && matches!(b[14], b'1'..=b'5')
        && matches!(b[19].to_ascii_lowercase(), b'8' | b'9' | b'a' | b'b')
}
pub fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.chars().count() <= 256
        && !s.chars().any(char::is_control)
        // `<device>|<remote>` must never parse as `<device>|<other>|<requestReplyId>`
        // (REPLY_REGEX in features/phone/notifications.js).
        && !s.rsplit_once('|').is_some_and(|(_, tail)| uuid(tail))
}
pub fn payload(packet: &Packet) -> Option<(usize, u16)> {
    let size = packet
        .payload_size
        .filter(|size| (1..=MAX_ICON).contains(size))?;
    let port = u16::try_from(
        packet
            .payload_transfer_info
            .as_ref()?
            .get("port")?
            .as_u64()?,
    )
    .ok()?;
    crate::lan::PAYLOAD_PORTS
        .contains(&port)
        .then_some((size as usize, port))
}
/// Largest icon side the Shell is asked to decode. Phone app icons are ≤ 192 px; a small
/// file can still declare huge dimensions and make the Shell allocate gigabytes.
pub const MAX_ICON_SIDE: u32 = 1024;
pub fn image(bytes: &[u8]) -> bool {
    image_size(bytes)
        .is_some_and(|(w, h)| (1..=MAX_ICON_SIDE).contains(&w) && (1..=MAX_ICON_SIDE).contains(&h))
}
/// Width and height from a PNG IHDR or the first JPEG SOF segment; None if malformed.
pub fn image_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let be16 = |i: usize| Some(u16::from_be_bytes(bytes.get(i..i + 2)?.try_into().ok()?) as u32);
    let be32 = |i: usize| Some(u32::from_be_bytes(bytes.get(i..i + 4)?.try_into().ok()?));
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        if bytes.get(12..16)? != b"IHDR" {
            return None;
        }
        return Some((be32(16)?, be32(20)?));
    }
    if !bytes.starts_with(b"\xff\xd8") {
        return None;
    }
    let mut i = 2;
    loop {
        // Skip fill bytes, then read the marker.
        while *bytes.get(i)? == 0xff && *bytes.get(i + 1)? == 0xff {
            i += 1;
        }
        if *bytes.get(i)? != 0xff {
            return None;
        }
        let marker = *bytes.get(i + 1)?;
        if matches!(marker, 0xd8 | 0x01 | 0xd0..=0xd7) {
            i += 2;
            continue;
        }
        if matches!(marker, 0xd9 | 0xda) {
            return None;
        }
        let length = be16(i + 2)? as usize;
        if length < 2 {
            return None;
        }
        if matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            return Some((be16(i + 7)?, be16(i + 5)?));
        }
        i += 2 + length;
    }
}
#[derive(Clone)]
pub struct Record {
    pub remote: String,
    pub notification: Notification,
    pub reply: Option<String>,
    pub actions: Vec<String>,
    pub clearable: bool,
    pub revision: u64,
}
#[derive(Default)]
pub struct Notifications {
    pub live: VecDeque<Record>,
    revision: u64,
    pub requested_until: Option<Instant>,
}
pub struct Update {
    pub record: Record,
    pub removed: Vec<Record>,
}
impl Notifications {
    pub fn remove(&mut self, remote: &str) -> Option<Record> {
        let index = self.live.iter().position(|r| r.remote == remote)?;
        self.live.remove(index)
    }
    pub fn receive(&mut self, packet: &Packet, device: &str, now: Instant) -> Option<Update> {
        let remote = packet.body.get("id")?.as_str()?;
        if !valid_id(remote) {
            return None;
        }
        let silent = packet.body.get("silent").and_then(|v| v.as_bool()) == Some(true);
        if silent && !self.requested_until.is_some_and(|until| now <= until) {
            return None;
        }
        let app = super::plain(&packet.body, "appName", 64);
        let title = super::text(&packet.body, "title", 4096);
        let text = super::text(&packet.body, "text", 4096);
        let ticker = super::text(&packet.body, "ticker", 4096);
        let reply = packet
            .body
            .get("requestReplyId")
            .and_then(|v| v.as_str())
            .filter(|s| uuid(s))
            .map(String::from);
        let mut n = Notification::new(
            device,
            remote,
            if title.is_empty() { &app } else { &title },
            if text.is_empty() { &ticker } else { &text },
            &app,
            if silent { "low" } else { "normal" },
        );
        if let Some(reply) = &reply {
            // No default action: an empty replyNotification is invalid, and the tray's own
            // Reply entry sends the text.
            n.id = format!("{device}|{remote}|{reply}");
        }
        let actions: Vec<String> = packet
            .body
            .get("actions")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .take(8)
            .filter_map(|v| v.as_str())
            .filter(|s| {
                !s.is_empty() && s.chars().count() <= 64 && !s.chars().any(char::is_control)
            })
            .map(String::from)
            .collect();
        n.buttons(
            actions
                .iter()
                .map(|a| {
                    button(
                        a,
                        device,
                        "activateNotification",
                        Some(value((remote, a.as_str()))),
                    )
                })
                .collect(),
        );
        self.revision = self.revision.wrapping_add(1);
        let record = Record {
            remote: remote.into(),
            notification: n,
            reply,
            actions,
            clearable: packet
                .body
                .get("isClearable")
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            revision: self.revision,
        };
        let mut removed = Vec::new();
        if let Some(old) = self.remove(remote) {
            removed.push(old);
        }
        if self.live.len() == MAX_LIVE {
            removed.push(self.live.pop_front().unwrap());
        }
        self.live.push_back(record.clone());
        Some(Update { record, removed })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn mapping_ids_types_caps_controls_and_eviction() {
        let now = Instant::now();
        let mut notifications = Notifications::default();
        let reply = "12345678-1234-4123-8123-123456789abc";
        let p = super::super::packet(
            "notification",
            json!({"id":"remote|id","appName":"Chat","title":"Title\u{0000}","text":"line\nbody\r","requestReplyId":reply,"actions":["Read","Mute"]}),
        );
        let n = notifications
            .receive(&p, "device", now)
            .unwrap()
            .record
            .notification;
        assert_eq!(n.id, format!("device|remote|id|{reply}"));
        assert_eq!(
            <&str>::try_from(&n.fields["category"]).unwrap(),
            "x-andromeda-phone-app:Chat"
        );
        assert_eq!(<&str>::try_from(&n.fields["body"]).unwrap(), "line\nbody");
        assert_eq!(n.fields["icon"].value_signature().to_string(), "(sv)");
        assert_eq!(n.fields["buttons"].value_signature().to_string(), "aa{sv}");
        assert!(!n.fields.contains_key("default-action"));
        let p = super::super::packet(
            "notification",
            json!({"id":"cap","appName":"🪐".repeat(80),"text":"é".repeat(5000),"actions":vec!["x".repeat(64);12],"requestReplyId":"bad"}),
        );
        let record = notifications.receive(&p, "d", now).unwrap().record;
        assert_eq!(
            <&str>::try_from(&record.notification.fields["body"])
                .unwrap()
                .len(),
            4096
        );
        assert!(record.reply.is_none());
        assert_eq!(
            <&str>::try_from(&record.notification.fields["category"])
                .unwrap()
                .strip_prefix("x-andromeda-phone-app:")
                .unwrap()
                .chars()
                .count(),
            64
        );
        assert_eq!(record.actions.len(), 8);
        assert_eq!(record.actions[0].len(), 64);
        let p = super::super::packet(
            "notification",
            json!({"id":"fallback","appName":"App","ticker":"Ticker","actions":["x".repeat(65),"bad\n","Good"]}),
        );
        let record = notifications.receive(&p, "d", now).unwrap().record;
        assert_eq!(record.actions, vec!["Good"]);
        assert_eq!(
            <&str>::try_from(&record.notification.fields["title"]).unwrap(),
            "App"
        );
        assert_eq!(
            <&str>::try_from(&record.notification.fields["body"]).unwrap(),
            "Ticker"
        );
        for id in [
            "".into(),
            "a".repeat(257),
            "bad\n".into(),
            format!("victim|{reply}"),
        ] {
            assert!(notifications
                .receive(
                    &super::super::packet("notification", json!({"id":id})),
                    "d",
                    now
                )
                .is_none());
        }
        for i in 0..64 {
            notifications
                .receive(
                    &super::super::packet("notification", json!({"id":i.to_string()})),
                    "d",
                    now,
                )
                .unwrap();
        }
        assert_eq!(notifications.live.len(), 64);
        assert!(notifications.live.iter().all(|r| r.remote != "cap"));
        let p = super::super::packet("notification", json!({"id":"silent","silent":true}));
        assert!(notifications.receive(&p, "d", now).is_none());
        notifications.requested_until = Some(now);
        let n = notifications
            .receive(&p, "d", now)
            .unwrap()
            .record
            .notification;
        assert_eq!(<&str>::try_from(&n.fields["priority"]).unwrap(), "low");
        assert!(notifications
            .receive(&p, "d", now + std::time::Duration::from_secs(1))
            .is_none());
    }
    #[test]
    fn payload_bounds_and_magic() {
        let mut p = super::super::packet("notification", json!({}));
        p.payload_size = Some(MAX_ICON);
        p.payload_transfer_info = Some(serde_json::from_value(json!({"port":1739})).unwrap());
        assert_eq!(payload(&p), Some((MAX_ICON as usize, 1739)));
        p.payload_size = Some(MAX_ICON + 1);
        assert!(payload(&p).is_none());
        p.payload_size = Some(8);
        for port in [0, 1738, 1765, 65536] {
            p.payload_transfer_info
                .as_mut()
                .unwrap()
                .insert("port".into(), json!(port));
            assert!(payload(&p).is_none());
        }
        let png = |w: u32, h: u32| {
            let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
            b.extend(w.to_be_bytes());
            b.extend(h.to_be_bytes());
            b
        };
        // SOI, APP0 (length 4), SOF0 with height then width.
        let jpeg = |w: u16, h: u16| {
            let mut b = b"\xff\xd8\xff\xe0\0\x04ab\xff\xc0\0\x11\x08".to_vec();
            b.extend(h.to_be_bytes());
            b.extend(w.to_be_bytes());
            b
        };
        assert_eq!(image_size(&png(96, 48)), Some((96, 48)));
        assert_eq!(image_size(&jpeg(192, 100)), Some((192, 100)));
        assert!(image(&png(1024, 1024)) && image(&jpeg(64, 64)));
        for bad in [
            png(20000, 20000),
            png(0, 10),
            jpeg(1025, 10),
            b"PNG".to_vec(),
            b"\x89PNG".to_vec(),
            b"\xff\xd8\xff".to_vec(),
            b"\xff\xd8\xff\xe0\0\x01".to_vec(),
            b"<svg/>".to_vec(),
        ] {
            assert!(!image(&bad));
        }
    }
}
