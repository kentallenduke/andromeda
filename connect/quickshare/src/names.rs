// SPDX-License-Identifier: GPL-3.0-only

use crate::{Error, Result};
use std::collections::HashSet;
// Unicode General_Category=Cc or Cf. Keep this shared by filenames and D-Bus labels.
pub fn is_control_or_format(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{ad}' | '\u{600}'..='\u{605}' | '\u{61c}' | '\u{6dd}' | '\u{70f}' |
            '\u{890}'..='\u{891}' | '\u{8e2}' | '\u{180e}' | '\u{200b}'..='\u{200f}' |
            '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}' |
            '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{110bd}' | '\u{110cd}' |
            '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' |
            '\u{1d173}'..='\u{1d17a}' | '\u{e0001}' | '\u{e0020}'..='\u{e007f}')
}
fn truncate(s: &str, max: usize) -> &str {
    let mut end = s.len().min(max);
    while !s.is_char_boundary(end) {
        end = end.saturating_sub(1);
    }
    s.get(..end).unwrap_or("")
}
fn split(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 => (name.get(..i).unwrap_or(""), name.get(i..).unwrap_or("")),
        _ => (name, ""),
    }
}
fn fit(name: &str, suffix: &str) -> String {
    let (stem, extension) = split(name);
    let ext = truncate(
        extension,
        200usize.saturating_sub(suffix.len()).saturating_sub(1),
    );
    let budget = 200usize
        .saturating_sub(ext.len())
        .saturating_sub(suffix.len());
    format!("{}{suffix}{ext}", truncate(stem, budget))
}
pub fn sanitize(name: &str) -> String {
    let leaf = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = leaf.chars().filter(|c| !is_control_or_format(*c)).collect();
    let clean = clean.trim().trim_end_matches([' ', '.']);
    if clean.is_empty() || clean == "." || clean == ".." {
        return "file".into();
    }
    let clean = if let Some(rest) = clean.strip_prefix('.') {
        format!("_{rest}")
    } else {
        clean.to_owned()
    };
    fit(&clean, "")
}
pub fn numbered(name: &str, number: u32) -> String {
    if number == 0 {
        name.into()
    } else {
        fit(name, &format!(" ({number})"))
    }
}
#[derive(Default)]
pub struct Names(HashSet<String>);
impl Names {
    pub fn reserve(&mut self, name: &str) -> Result<String> {
        let base = sanitize(name);
        for n in 0..100_000 {
            let name = numbered(&base, n);
            if self.0.insert(name.clone()) {
                return Ok(name);
            }
        }
        Err(Error("too many name conflicts"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hostile_names_and_duplicates() {
        for (input, output) in [
            ("../x", "x"),
            ("/etc/passwd", "passwd"),
            ("a\\b", "b"),
            ("..", "file"),
            (".bashrc", "_bashrc"),
            ("\0\n", "file"),
            (" a\0b. ", "ab"),
            ("a\u{202e}b.txt", "ab.txt"),
            ("\u{202a}\u{202b}\u{202c}\u{202d}\u{202e}", "file"),
            ("a\u{2066}\u{2067}\u{2068}\u{2069}b", "ab"),
            ("a\u{200e}\u{200f}\u{feff}b", "ab"),
            ("a\u{ad}\u{1343f}\u{e007f}b", "ab"),
        ] {
            assert_eq!(sanitize(input), output);
        }
        let long = sanitize(&format!("{}.txt", "é".repeat(150)));
        assert!(long.len() <= 200);
        assert!(long.ends_with(".txt"));
        let mut names = Names::default();
        assert_eq!(names.reserve("../x.txt").unwrap(), "x.txt");
        assert_eq!(names.reserve("x.txt").unwrap(), "x (1).txt");
    }
}
