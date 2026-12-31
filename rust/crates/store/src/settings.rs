//! What a person has chosen in Settings.

use crate::{MailStore, StoreError};
use nuvora_core::view::Settings;
use rusqlite::OptionalExtension;

impl MailStore {
    /// The defaults when nothing was chosen, or when the stored text cannot be read.
    pub fn settings(&self) -> Result<Settings, StoreError> {
        let stored: Option<String> = self
            .db
            .query_row("SELECT value FROM settings WHERE id = 1", [], |row| {
                row.get(0)
            })
            .optional()?;
        let stored = stored.and_then(|text| serde_json::from_str(&text).ok());
        Ok(stored.unwrap_or_default())
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<(), StoreError> {
        let text = serde_json::json!(settings).to_string();
        self.db.execute(
            "INSERT INTO settings(id, value) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET value = excluded.value",
            [text],
        )?;
        Ok(())
    }

    /// Whether it is time for the summary of this day. `true` only once a day, and later than
    /// planned when the app was not running.
    pub fn take_summary(&self, now: i64) -> Result<bool, StoreError> {
        let settings = self.settings()?;
        if !settings.summary {
            return Ok(false);
        }
        let taken = self.db.execute(
            "UPDATE settings SET summarized_on = date(?1, 'unixepoch', 'localtime')
             WHERE summarized_on IS NOT date(?1, 'unixepoch', 'localtime')
                 AND strftime('%H', ?1, 'unixepoch', 'localtime') * 60
                     + strftime('%M', ?1, 'unixepoch', 'localtime') >= ?2",
            [now / 1000, i64::from(settings.summary_at)],
        )?;
        Ok(taken > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nuvora_core::view::{Assistant, AssistantProvider};

    #[test]
    fn a_choice_is_kept_and_the_rest_has_its_default() {
        let store = MailStore::in_memory().unwrap();
        let first = store.settings().unwrap();
        assert!(!first.keep_running && first.notify && first.updates && !first.assistant.on);
        let chosen = Settings {
            keep_running: true,
            notify: false,
            updates: false,
            summary: true,
            summary_at: 9 * 60,
            assistant: Assistant {
                on: true,
                provider: AssistantProvider::Own,
                address: "http://localhost:11434/v1".into(),
                command: "opencode acp".into(),
                model: "small".into(),
            },
            agents: true,
        };
        store.save_settings(&first).unwrap();
        store.save_settings(&chosen).unwrap();
        assert_eq!(store.settings().unwrap(), chosen);

        let write = |text: &str| store.db.execute("UPDATE settings SET value = ?1", [text]);
        write(r#"{"keepRunning":true,"later":1}"#).unwrap();
        let settings = store.settings().unwrap();
        assert!(settings.keep_running && settings.notify && settings.updates);
        write("damaged").unwrap();
        assert_eq!(store.settings().unwrap(), Settings::default());
    }

    #[test]
    fn the_summary_comes_once_a_day_and_only_when_wanted() {
        const HOUR: i64 = 3_600_000;
        let store = MailStore::in_memory().unwrap();
        let day = store.today_start().unwrap();
        assert!(
            !store.take_summary(day + 12 * HOUR).unwrap(),
            "off at first"
        );
        let summary = Settings {
            summary: true,
            ..Settings::default()
        };
        store.save_settings(&summary).unwrap();
        let taken = [8, 9, 10, 23, 24 + 7, 24 + 11, 24 + 12]
            .map(|hour| store.take_summary(day + hour * HOUR).unwrap());
        assert_eq!(taken, [false, true, false, false, false, true, false]);
        // A change of the settings does not bring it back.
        store.save_settings(&summary).unwrap();
        assert!(!store.take_summary(day + 36 * HOUR).unwrap());
    }
}
