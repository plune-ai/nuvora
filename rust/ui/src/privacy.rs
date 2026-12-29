//! Whose remote pictures may load.

use crate::theme;
use nuvora_core::view::Trackers;
use std::collections::BTreeSet;

/// Messages whose pictures a person has asked for.
const SHOWN: &str = "nv-privacy-shown";
/// Senders whose pictures always load, in lower case.
const TRUSTED: &str = "nv-privacy-trusted";

fn list(key: &str) -> BTreeSet<String> {
    let stored = theme::storage().and_then(|storage| storage.get_item(key).ok().flatten());
    let stored = stored.unwrap_or_default();
    let values = stored.split(',').map(str::trim);
    let values = values.filter(|value| !value.is_empty());
    values.map(str::to_owned).collect()
}

fn set(key: &str, value: String, on: bool) {
    let mut values = list(key);
    let changed = if on {
        values.insert(value)
    } else {
        values.remove(&value)
    };
    if let Some(storage) = theme::storage().filter(|_| changed) {
        let _ = storage.set_item(key, &Vec::from_iter(values).join(","));
    }
}

/// The number of a deleted message goes to the next new one. That one has another time, and must
/// not load its pictures unasked.
fn key(message: i64, date: Option<i64>) -> String {
    format!("{message}@{}", date.unwrap_or_default())
}

pub fn is_shown(message: i64, date: Option<i64>) -> bool {
    list(SHOWN).contains(&key(message, date))
}

pub fn show(message: i64, date: Option<i64>) {
    set(SHOWN, key(message, date), true);
}

pub fn is_trusted(address: &str) -> bool {
    list(TRUSTED).contains(&address.trim().to_lowercase())
}

pub fn trust(address: &str, on: bool) {
    set(TRUSTED, address.trim().to_lowercase(), on);
}

/// What the reading pane says about the pictures it did not load.
pub fn blocked(trackers: &Trackers) -> String {
    let pixels = match trackers.pixels {
        0 => return "Remote images are blocked to protect your privacy.".into(),
        1 => "1 tracking pixel".to_owned(),
        pixels => format!("{pixels} tracking pixels"),
    };
    let hosts = trackers.hosts.iter().map(String::as_str);
    let hosts = hosts.collect::<Vec<_>>().join(", ");
    format!("Blocked {pixels} ({hosts}). Images would tell the sender that you opened this mail.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_message_with_an_old_number_is_not_shown() {
        assert_eq!(key(7, Some(1)), key(7, Some(1)));
        assert_ne!(key(7, Some(1)), key(7, Some(2)));
    }
}
