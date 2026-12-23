//! Web apps that open beside the mail: the ones that come with Nuvora and a person's own.

use crate::{MailStore, StoreError};
use nuvora_core::view::WebApp;
use rusqlite::params;

/// Id, name, address, and the name of the icon. The earlier app uses the same rows.
const KNOWN: [[&str; 4]; 6] = [
    ["slack", "Slack", "https://app.slack.com/client", "hash"],
    ["telegram", "Telegram", "https://web.telegram.org/", "send"],
    [
        "whatsapp",
        "WhatsApp",
        "https://web.whatsapp.com/",
        "messageCircle",
    ],
    ["asana", "Asana", "https://app.asana.com/", "triangle"],
    [
        "todoist",
        "Todoist",
        "https://app.todoist.com/",
        "squareCheck",
    ],
    ["trello", "Trello", "https://trello.com/", "trello"],
];

impl MailStore {
    /// Put the known apps in, switched off. For one that is there, only what belongs to this
    /// app is brought up to date: a person's choice stays.
    pub fn add_known_apps(&self) -> Result<(), StoreError> {
        for (position, [id, name, url, icon]) in (0_i64..).zip(KNOWN) {
            self.db.execute(
                "INSERT INTO integrations(id, name, url, icon, enabled, built_in, position)
                 VALUES (?1, ?2, ?3, ?4, 0, 1, ?5)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url,
                     icon = excluded.icon WHERE built_in = 1",
                params![id, name, url, icon, position],
            )?;
        }
        Ok(())
    }

    pub fn web_apps(&self) -> Result<Vec<WebApp>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, name, url, icon, enabled, built_in FROM integrations
             ORDER BY position, id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(WebApp {
                id: Some(row.get(0)?),
                name: row.get(1)?,
                url: row.get(2)?,
                icon: row.get(3)?,
                enabled: row.get(4)?,
                built_in: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Add an app, or change the one with the same id. A known app can only be switched.
    pub fn save_web_app(&self, app: &WebApp) -> Result<(), StoreError> {
        let Some(id) = &app.id else {
            // The id names the place of the app's cookies. A random one is never used again, so
            // a new app cannot find the session of a deleted one.
            self.db.execute(
                "INSERT INTO integrations(id, name, url, icon, enabled, position)
                 VALUES (lower(hex(randomblob(16))), ?1, ?2, ?3, ?4,
                     (SELECT coalesce(max(position), -1) + 1 FROM integrations))",
                params![app.name, app.url, app.icon, app.enabled],
            )?;
            return Ok(());
        };
        let changed = self.db.execute(
            "UPDATE integrations SET enabled = ?2, name = iif(built_in, name, ?3),
                 url = iif(built_in, url, ?4), icon = iif(built_in, icon, ?5),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?1",
            params![id, app.enabled, app.name, app.url, app.icon],
        )?;
        if changed == 0 {
            return Err(StoreError::Missing);
        }
        Ok(())
    }

    /// Delete a person's own app. A known one stays: it would come back at the next start.
    pub fn delete_web_app(&self, id: &str) -> Result<(), StoreError> {
        let query = "DELETE FROM integrations WHERE id = ?1 AND built_in = 0";
        self.db.execute(query, [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_apps_keep_a_choice_and_own_apps_can_change() {
        let store = MailStore::in_memory().unwrap();
        store.add_known_apps().unwrap();
        let mut slack = store.web_apps().unwrap().remove(0);
        assert_eq!((slack.enabled, slack.built_in), (false, true));
        slack.enabled = true;
        slack.url = "https://example.test/".into();
        store.save_web_app(&slack).unwrap();
        let own = WebApp {
            name: "Notes".into(),
            url: "https://notes.example.test/".into(),
            enabled: true,
            ..WebApp::default()
        };
        store.save_web_app(&own).unwrap();
        store.save_web_app(&own).unwrap();
        store.add_known_apps().unwrap();

        let apps = store.web_apps().unwrap();
        assert!(apps[0].enabled && apps[0].url.contains("slack.com"));
        let [.., one, two] = &apps[..] else {
            panic!("{apps:?}");
        };
        assert_eq!(two.name, "Notes");
        assert_ne!(one.id, two.id, "each app has its own cookies");

        let mut renamed = two.clone();
        renamed.name = "Ideas".into();
        store.save_web_app(&renamed).unwrap();
        store.delete_web_app(one.id.as_ref().unwrap()).unwrap();
        store.delete_web_app("slack").unwrap();
        let apps = store.web_apps().unwrap();
        assert_eq!(apps.len(), KNOWN.len() + 1);
        assert_eq!(apps.last(), Some(&renamed));
        assert!(matches!(store.save_web_app(one), Err(StoreError::Missing)));
    }
}
