pub mod battery;
pub mod findmyphone;
pub mod notifications;
pub mod sftp;
pub mod telephony;

use andromeda_connect_proto::Packet;
use serde_json::{Map, Value};

pub fn packet(kind: &str, body: Value) -> Packet {
    Packet {
        id: 0,
        packet_type: format!("kdeconnect.{kind}"),
        body: serde_json::from_value(body).unwrap(),
        payload_size: None,
        payload_transfer_info: None,
    }
}
pub fn text(body: &Map<String, Value>, key: &str, limit: usize) -> String {
    let mut result = String::new();
    for c in body
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
    {
        if result.len() + c.len_utf8() > limit {
            break;
        }
        result.push(c);
    }
    result
}

// Identifiers displayed on one line are bounded in Unicode scalar values.
pub fn plain(body: &Map<String, Value>, key: &str, limit: usize) -> String {
    body.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(limit)
        .collect()
}

pub fn display_name(name: &str, limit: usize) -> String {
    use andromeda_connect_quickshare::names::is_control_or_format;

    name.chars()
        .filter_map(|c| match c {
            '\u{2028}' | '\u{2029}' | '\n' | '\r' | '\t' => Some(' '),
            c if !is_control_or_format(c) && c != '\u{034f}' => Some(c),
            _ => None,
        })
        .take(limit)
        .collect::<String>()
        .trim()
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::display_name;

    #[test]
    fn display_names_replace_line_separators_before_truncating() {
        let name = "A\u{2028}B\u{2029}C\nD\rE\tF\u{202e}🪐\u{034f}";
        assert_eq!(display_name(name, 32), "A B C D E F🪐");
        assert_eq!(display_name(name, 10), "A B C D E");
        assert_eq!(display_name(name, 12), "A B C D E F🪐");
    }
}
