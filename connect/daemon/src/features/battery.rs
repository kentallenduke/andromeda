use crate::tray::{button, Notification};
use andromeda_connect_proto::Packet;

pub const UNKNOWN: (bool, bool, i32) = (false, false, -1);
pub struct Battery {
    pub state: (bool, bool, i32),
    threshold: Option<i32>,
}
impl Default for Battery {
    fn default() -> Self {
        Self {
            state: UNKNOWN,
            threshold: None,
        }
    }
}
impl Battery {
    // None means malformed; Some(None) means withdraw the low alert.
    pub fn receive(
        &mut self,
        packet: &Packet,
        id: &str,
        name: &str,
    ) -> Option<Option<Notification>> {
        let level = packet.body.get("currentCharge")?.as_i64()?;
        if !(0..=100).contains(&level) {
            return None;
        }
        let charging = packet.body.get("isCharging")?.as_bool()?;
        self.state = (true, charging, level as i32);
        if charging
            || self
                .threshold
                .is_some_and(|threshold| level > i64::from(threshold))
        {
            self.threshold = None;
        }
        if !charging && packet.body.get("thresholdEvent").and_then(|v| v.as_i64()) == Some(1) {
            self.threshold = Some(level as i32);
        }
        Some(self.notification(id, name))
    }
    pub fn notification(&self, id: &str, name: &str) -> Option<Notification> {
        self.threshold?;
        let level = self.state.2;
        let mut n = Notification::new(
            id,
            "battery-low",
            &format!("{name}: Battery is low"),
            &format!("{level}% remaining"),
            "Battery",
            "normal",
        );
        n.buttons(vec![button("Ring", id, "ring", None)]);
        Some(n)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn threshold_and_charging_and_invalid_levels() {
        let mut battery = Battery::default();
        for (level, charging, threshold, low) in [
            (15, false, 1, true),
            (14, false, 0, true),
            (16, false, 0, false),
            (15, false, 1, true),
            (15, true, 1, false),
            (15, false, 0, false),
        ] {
            let packet = super::super::packet(
                "battery",
                json!({"currentCharge":level,"isCharging":charging,"thresholdEvent":threshold}),
            );
            assert_eq!(
                battery.receive(&packet, "d", "Phone").unwrap().is_some(),
                low
            );
            assert_eq!(battery.state, (true, charging, level));
        }
        for level in [-1, 101] {
            assert!(battery
                .receive(
                    &super::super::packet(
                        "battery",
                        json!({"currentCharge":level,"isCharging":false})
                    ),
                    "d",
                    "p"
                )
                .is_none());
        }
    }
}
