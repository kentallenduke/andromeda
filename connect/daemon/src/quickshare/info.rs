//! The only conversion boundary from transfer data to D-Bus variants.
use super::Result;
use andromeda_connect_quickshare::names::is_control_or_format;
use std::{collections::HashMap, ops::Deref};
use zbus::OwnedVariant;

#[derive(Default)]
pub(super) struct Info(HashMap<String, OwnedVariant>);

pub(super) fn peer_string(field: &str, text: &str) -> String {
    match field {
        "device-name" | "text-preview" => {
            let clean: String = text.chars().filter(|c| !is_control_or_format(*c)).collect();
            let limit = if field == "device-name" { 64 } else { 128 };
            let clean: String = clean.trim().chars().take(limit).collect();
            if field == "device-name" && clean.is_empty() {
                "Unknown device".into()
            } else {
                clean
            }
        }
        _ => text.replace('\0', "\u{fffd}"),
    }
}
fn value<'a>(v: impl Into<zbus::Variant<'a>>) -> Result<OwnedVariant> {
    Ok(v.into().try_into_owned()?)
}
impl Info {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn string(&mut self, field: &'static str, text: &str) -> Result<()> {
        self.0
            .insert(field.into(), value(peer_string(field, text))?);
        Ok(())
    }
    pub fn number(&mut self, field: &'static str, number: u64) -> Result<()> {
        self.0.insert(field.into(), value(number)?);
        Ok(())
    }
    pub fn boolean(&mut self, field: &'static str, boolean: bool) -> Result<()> {
        self.0.insert(field.into(), value(boolean)?);
        Ok(())
    }
    pub fn files(&mut self, files: Vec<(String, u64)>) -> Result<()> {
        let files: Vec<_> = files
            .into_iter()
            .map(|(s, n)| (peer_string("files", &s), n))
            .collect();
        self.0.insert("files".into(), value(files)?);
        Ok(())
    }
    pub fn paths(&mut self, paths: Vec<String>) -> Result<()> {
        let paths: Vec<_> = paths
            .into_iter()
            .map(|s| peer_string("paths", &s))
            .collect();
        self.0.insert("paths".into(), value(paths)?);
        Ok(())
    }
    pub fn into_values(self) -> HashMap<String, OwnedVariant> {
        self.0
    }
}
impl Deref for Info {
    type Target = HashMap<String, OwnedVariant>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn check(field: &'static str, cases: &[(&str, &str)]) {
        for &(input, expected) in cases {
            let mut info = Info::new();
            info.string(field, input).unwrap();
            assert_eq!(<&str>::try_from(&info[field]).unwrap(), expected);
            // Exercise actual D-Bus marshalling, not only Variant construction.
            zbus::message::Message::signal("/test", "org.test.QuickShare", "Changed")
                .build(&info.into_values())
                .unwrap();
        }
    }
    #[test]
    fn device_name() {
        check(
            "device-name",
            &[
                ("a\0b", "ab"),
                ("a\u{202e}b", "ab"),
                ("\0\n\u{85}", "Unknown device"),
                (" \u{202e} ", "Unknown device"),
            ],
        );
        check(
            "device-name",
            &[(&"🪐".repeat(65), &"🪐".repeat(64)), (" Phone ", "Phone")],
        );
    }
    #[test]
    fn text_preview() {
        check(
            "text-preview",
            &[("a\0b", "ab"), ("a\u{202e}b", "ab"), ("\0\n\u{85}", "")],
        );
        check(
            "text-preview",
            &[(
                &format!("{}{}", "\u{202e}".repeat(128), "🪐".repeat(129)),
                &"🪐".repeat(128),
            )],
        );
    }
    #[test]
    fn received_text() {
        check(
            "text",
            &[
                ("a\0b", "a\u{fffd}b"),
                ("a\u{202e}b", "a\u{202e}b"),
                ("\0\n\u{85}", "\u{fffd}\n\u{85}"),
            ],
        );
    }
    #[test]
    fn received_url() {
        // URL and text intentionally share the same completion field and policy.
        check(
            "text",
            &[
                ("https://a/\0", "https://a/\u{fffd}"),
                ("a\u{202e}b", "a\u{202e}b"),
                ("\0\n\u{85}", "\u{fffd}\n\u{85}"),
            ],
        );
    }
}
