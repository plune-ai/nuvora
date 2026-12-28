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
            assistant: Assistant {
                on: true,
                provider: AssistantProvider::Own,
                address: "http://localhost:11434/v1".into(),
                model: "small".into(),
            },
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
}
