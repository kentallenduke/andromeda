use crate::tray::{button, Notification};
use andromeda_connect_proto::Packet;
#[derive(Default)]
pub struct Telephony {
    pub current: Option<(String, String)>,
}
impl Telephony {
    pub fn receive(&mut self, packet: &Packet, device: &str) -> Option<Option<Notification>> {
        let event = packet.body.get("event")?.as_str()?;
        if !matches!(event, "ringing" | "talking") {
            return None;
        }
        if packet.body.get("isCancel").and_then(|v| v.as_bool()) == Some(true) {
            self.current = None;
            return Some(None);
        }
        let display = |key| {
            let name = packet.body.get(key).and_then(|v| v.as_str()).unwrap_or("");
            super::display_name(name, 256)
        };
        let contact = display("contactName");
        let number = display("phoneNumber");
        let contact = if !contact.is_empty() {
            contact
        } else if !number.is_empty() {
            number
        } else {
            "Unknown Contact".into()
        };
        self.current = Some((event.into(), contact.clone()));
        Some(self.notification(device))
    }
    pub fn notification(&self, device: &str) -> Option<Notification> {
        let (event, contact) = self.current.as_ref()?;
        let mut n = Notification::new(
            device,
            "call",
            contact,
            if event == "ringing" {
                "Incoming call"
            } else {
                "Ongoing call"
            },
            "Calls",
            if event == "ringing" {
                "urgent"
            } else {
                "normal"
            },
        );
        n.buttons(if event == "ringing" {
            vec![button("Mute", device, "muteCall", None)]
        } else {
            vec![]
        });
        Some(n)
    }
    pub fn state(&self) -> (&str, &str) {
        self.current
            .as_ref()
            .map(|(state, contact)| (state.as_str(), contact.as_str()))
            .unwrap_or(("idle", ""))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn call_transitions_and_ignored_events() {
        let mut calls = Telephony::default();
        for event in ["ringing", "talking"] {
            let n = calls
                .receive(
                    &super::super::packet(
                        "telephony",
                        json!({"event":event,"phoneNumber":"123","contactName":"N\u{202e}a\u{200d}mé\u{0000}"}),
                    ),
                    "d",
                )
                .unwrap()
                .unwrap();
            assert_eq!(calls.state(), (event, "Namé"));
            assert_eq!(<&str>::try_from(&n.fields["title"]).unwrap(), "Namé");
            assert_eq!(n.id, "d|call");
        }
        assert!(calls
            .receive(
                &super::super::packet("telephony", json!({"event":"sms","isCancel":true})),
                "d"
            )
            .is_none());
        assert_eq!(calls.state().0, "talking");
        assert!(calls
            .receive(
                &super::super::packet("telephony", json!({"event":"talking","isCancel":true})),
                "d"
            )
            .unwrap()
            .is_none());
        assert_eq!(calls.state(), ("idle", ""));
        calls.receive(
            &super::super::packet("telephony", json!({"event":"ringing","phoneNumber":"1\u{ad}23","contactName":"\u{200b}\u{2066}"})),
            "d",
        );
        assert_eq!(calls.state().1, "123");
        calls.receive(
            &super::super::packet("telephony", json!({"event":"ringing"})),
            "d",
        );
        assert_eq!(calls.state().1, "Unknown Contact");
        let n = calls
            .receive(
                &super::super::packet(
                    "telephony",
                    json!({"event":"ringing","contactName":"\u{2028}","phoneNumber":"\t"}),
                ),
                "d",
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            <&str>::try_from(&n.fields["title"]).unwrap(),
            "Unknown Contact"
        );
        calls.receive(
            &super::super::packet(
                "telephony",
                json!({"event":"talking","contactName":"🪐".repeat(300)}),
            ),
            "d",
        );
        assert_eq!(calls.state().1.chars().count(), 256);
    }
}
