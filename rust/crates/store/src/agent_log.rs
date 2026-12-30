//! What agents did, for the person whose mail it is, and what is needed to take it back.

use crate::{MailStore, StoreError};
use nuvora_core::view::{Change, Deed, LogEntry};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

const MINUTE: i64 = 60_000;
/// As long as this passes between two looks, they are one line of the log.
const PAUSE: i64 = 10 * MINUTE;
const KEPT: i64 = 30 * 24 * 60 * MINUTE;
/// The most lines that are shown.
const SHOWN: i64 = 500;

/// How an agent looked into the mail.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Look {
    Lists,
    Search(String),
    Message,
}

/// A message before an agent changed it, or the number of an event that it has added.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Before {
    pub message: i64,
    /// Its Message-ID. After a move the message has another number here.
    header: Option<String>,
    account: i64,
    pub folder: i64,
    pub snoozed: Option<i64>,
}

impl Before {
    /// There was nothing before a new event either.
    pub fn event(account: i64, id: i64) -> Self {
        Self {
            message: id,
            header: None,
            account,
            folder: 0,
            snoozed: None,
        }
    }

    /// There was nothing before a draft: taken back, it is gone.
    pub fn draft(account: i64, header: String) -> Self {
        Self {
            message: 0,
            header: Some(header),
            account,
            folder: 0,
            snoozed: None,
        }
    }
}

impl MailStore {
    /// How a message is before this change. `None` when there would be nothing to change.
    pub fn before(&self, message: i64, change: &Change) -> Result<Option<Before>, StoreError> {
        let row = self.db.query_row(
            "SELECT message_id, account_id, folder_id, snooze_until, seen, flagged
             FROM messages WHERE id = ?1 AND deleted = 0",
            [message],
            |row| {
                let before = Before {
                    message,
                    header: row.get(0)?,
                    account: row.get(1)?,
                    folder: row.get(2)?,
                    snoozed: row.get(3)?,
                };
                Ok((before, row.get::<_, bool>(4)?, row.get::<_, bool>(5)?))
            },
        );
        let Some((before, seen, starred)) = row.optional()? else {
            return Ok(None);
        };
        let already = match change {
            Change::Read { on } => seen == *on,
            Change::Star { on } => starred == *on,
            Change::Label { name, on } => {
                let row = self.message_row(message)?;
                row.is_some_and(|row| row.labels.contains(name)) == *on
            }
            Change::Move { folder, .. } => before.folder == *folder,
            Change::Snooze { until } => before.snoozed == *until,
        };
        Ok((!already).then_some(before))
    }

    /// Where a message is that an agent has changed, if it is still there. `folder` is where a
    /// move has brought it.
    pub fn after(&self, before: &Before, folder: Option<i64>) -> Result<Option<i64>, StoreError> {
        let found = self.db.query_row(
            "SELECT id FROM messages
             WHERE account_id = ?1 AND deleted = 0 AND (?2 IS NULL OR folder_id = ?2)
                 AND (message_id = ?3 OR (id = ?4 AND message_id IS ?3))
             ORDER BY id = ?4 DESC, id LIMIT 1",
            params![before.account, folder, before.header, before.message],
            |row| row.get(0),
        );
        Ok(found.optional()?)
    }

    pub fn note_change(
        &self,
        agent: &str,
        now: i64,
        change: &Change,
        before: &[Before],
    ) -> Result<(), StoreError> {
        let deed = Deed::Changed {
            change: change.clone(),
            count: before.len(),
        };
        self.note_deed(agent, now, &deed, Some(before))
    }

    /// Looks that follow each other are one line: `Searched for "invoice" and read 8 messages`.
    pub fn note_look(&self, agent: &str, now: i64, look: Look) -> Result<(), StoreError> {
        let last = self.db.query_row(
            "SELECT id, deed FROM agent_log WHERE agent = ?1 AND at > ?2 ORDER BY id DESC LIMIT 1",
            params![agent, now - PAUSE],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        );
        let last =
            last.optional()?
                .and_then(|(id, deed)| match serde_json::from_str(&deed).ok()? {
                    Deed::Looked { query, read } => Some((id, query, read)),
                    _ => None,
                });
        let (line, query, read) = match (last, look) {
            (Some((id, query, read)), Look::Message) => (Some(id), query, read + 1),
            (Some((id, query, read)), Look::Lists) => (Some(id), query, read),
            (Some((id, query, read)), Look::Search(words)) if query.as_ref() == Some(&words) => {
                (Some(id), query, read)
            }
            (_, Look::Search(words)) => (None, Some(words), 0),
            (None, Look::Message) => (None, None, 1),
            (None, Look::Lists) => (None, None, 0),
        };
        let deed = Deed::Looked { query, read };
        let Some(line) = line else {
            return self.note_deed(agent, now, &deed, None);
        };
        self.db.execute(
            "UPDATE agent_log SET at = ?2, deed = ?3 WHERE id = ?1",
            params![line, now, serde_json::json!(deed).to_string()],
        )?;
        Ok(())
    }

    /// `before` is what is needed to take it back.
    pub fn note_deed(
        &self,
        agent: &str,
        now: i64,
        deed: &Deed,
        before: Option<&[Before]>,
    ) -> Result<(), StoreError> {
        self.db
            .execute("DELETE FROM agent_log WHERE at < ?1", [now - KEPT])?;
        self.db.execute(
            "INSERT INTO agent_log(agent, at, deed, before) VALUES (?1, ?2, ?3, ?4)",
            params![
                agent,
                now,
                serde_json::json!(deed).to_string(),
                before.map(|before| serde_json::json!(before).to_string()),
            ],
        )?;
        Ok(())
    }

    /// The newest first. A line that cannot be read is left out.
    pub fn agent_log(&self, now: i64) -> Result<Vec<LogEntry>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, agent, at, deed, before IS NOT NULL, undone FROM agent_log
             WHERE at >= ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map([now - KEPT, SHOWN], |row| {
            let deed: String = row.get(3)?;
            let changed: bool = row.get(4)?;
            let undone: bool = row.get(5)?;
            Ok(serde_json::from_str(&deed).ok().map(|deed| {
                Ok::<_, rusqlite::Error>(LogEntry {
                    id: row.get(0)?,
                    agent: row.get(1)?,
                    at: row.get(2)?,
                    deed,
                    undone: changed.then_some(undone),
                })
            }))
        })?;
        let mut log = Vec::new();
        for row in rows {
            log.extend(row?.transpose()?);
        }
        Ok(log)
    }

    /// What to take back. `None` when that was done already, or when nothing was changed.
    pub fn changed_by(&self, entry: i64) -> Result<Option<(Deed, Vec<Before>)>, StoreError> {
        let row = self.db.query_row(
            "SELECT deed, before FROM agent_log
             WHERE id = ?1 AND undone = 0 AND before IS NOT NULL",
            [entry],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        );
        Ok(row.optional()?.and_then(|(deed, before)| {
            let deed = serde_json::from_str(&deed).ok()?;
            Some((deed, serde_json::from_str(&before).ok()?))
        }))
    }

    /// The change is taken back, but for the messages that are `left`.
    pub fn note_undone(&self, entry: i64, left: &[Before]) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE agent_log SET undone = ?2, before = ?3 WHERE id = ?1",
            params![entry, left.is_empty(), serde_json::json!(left).to_string()],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> MailStore {
        let store = MailStore::in_memory().unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password'),(2,'b@example.test','imap','password');
                 INSERT INTO folders(id,account_id,name) VALUES
                   (1,1,'INBOX'),(2,1,'Receipts'),(3,2,'INBOX');
                 INSERT INTO messages(id,account_id,folder_id,uid,message_id) VALUES
                   (1,1,1,1,'<a>'),(2,1,1,2,NULL),(3,2,3,1,'<a>');",
            )
            .unwrap();
        store
    }

    #[test]
    fn a_moved_message_is_found_under_its_new_number() {
        let store = store();
        let there = Change::Move {
            folder: 2,
            name: "Receipts".into(),
        };
        let named = store.before(1, &there).unwrap().unwrap();
        let nameless = store.before(2, &there).unwrap().unwrap();
        // The server has moved both: the rows are new, and the old numbers are given out again.
        store
            .db
            .execute_batch(
                "DELETE FROM messages WHERE id < 3;
                 INSERT INTO messages(id,account_id,folder_id,uid,message_id) VALUES
                   (1,1,1,9,'<other>'),(2,1,2,8,'<b>'),(7,1,2,7,'<a>');",
            )
            .unwrap();
        assert_eq!(store.after(&named, Some(2)).unwrap(), Some(7));
        assert_eq!(store.after(&named, Some(1)).unwrap(), None);
        assert_eq!(store.after(&nameless, None).unwrap(), None);
        assert_eq!(store.before(7, &there).unwrap(), None, "it is there");
    }

    #[test]
    fn only_what_changes_is_kept_to_be_taken_back() {
        let store = store();
        let on = Change::Read { on: true };
        let before = store.before(1, &on).unwrap().unwrap();
        assert_eq!(store.before(1, &Change::Read { on: false }).unwrap(), None);
        assert_eq!(store.before(99, &on).unwrap(), None);
        store
            .note_change("One", 5, &on, std::slice::from_ref(&before))
            .unwrap();
        let entry = &store.agent_log(6).unwrap()[0];
        assert_eq!((entry.agent.as_str(), entry.undone), ("One", Some(false)));
        let back = store.changed_by(entry.id).unwrap();
        let deed = Deed::Changed {
            change: on,
            count: 1,
        };
        assert_eq!(back, Some((deed, vec![before.clone()])));
        store.note_undone(entry.id, &[before]).unwrap();
        assert!(store.changed_by(entry.id).unwrap().is_some());
        store.note_undone(entry.id, &[]).unwrap();
        assert_eq!(store.changed_by(entry.id).unwrap(), None);
        assert_eq!(store.agent_log(6).unwrap()[0].undone, Some(true));
    }

    #[test]
    fn looks_that_follow_each_other_are_one_line() {
        let store = store();
        let look = |agent, at, look| store.note_look(agent, at, look).unwrap();
        let search = || Look::Search("invoice".into());
        look("One", 0, Look::Lists);
        look("One", 1, search());
        look("Two", 2, Look::Message);
        look("One", 3, search());
        look("One", 4, Look::Message);
        look("One", 5, Look::Message);
        look("One", 5 + PAUSE, Look::Message);
        let log = store.agent_log(6 + PAUSE).unwrap();
        let found: Vec<_> = log
            .into_iter()
            .map(|line| match line.deed {
                Deed::Looked { query, read } => (line.agent, line.at, query, read),
                _ => unreachable!(),
            })
            .collect();
        let line = |agent: &str, at, query: Option<&str>, read| {
            (agent.to_owned(), at, query.map(str::to_owned), read)
        };
        assert_eq!(
            found,
            [
                line("One", 5 + PAUSE, None, 1),
                line("Two", 2, None, 1),
                line("One", 5, Some("invoice"), 2),
                line("One", 0, None, 0),
            ]
        );
        assert_eq!(store.agent_log(KEPT + 6).unwrap().len(), 1, "30 days");
        look("One", KEPT + 6, Look::Lists);
        let rows = "SELECT count(*) FROM agent_log";
        let rows: i64 = store.db.query_row(rows, [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 2);
    }
}
