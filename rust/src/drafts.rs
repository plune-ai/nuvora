//! Rust-only offline drafts in the tagged synthetic preview profile.
//! Legacy snapshots keep their original schema and are never writable here.

use crate::{MailStore, demo::DEMO_APPLICATION_ID};
use rusqlite::{Connection, OptionalExtension, params};

const MAX_RECIPIENTS_PER_FIELD: usize = 128;
const MAX_ADDRESS_BYTES: usize = 2048;
const MAX_SUBJECT_BYTES: usize = 4096;
const MAX_BODY_BYTES: usize = 1024 * 1024;

pub(crate) fn init_schema(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "BEGIN;
         CREATE TABLE IF NOT EXISTS rust_drafts(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            subject TEXT NOT NULL, body_text TEXT NOT NULL, body_html TEXT,
            updated_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS rust_drafts_account_update_idx
            ON rust_drafts(account_id, updated_at DESC, id DESC);
         CREATE TABLE IF NOT EXISTS rust_draft_recipients(
            draft_id INTEGER NOT NULL REFERENCES rust_drafts(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK(kind IN ('to', 'cc', 'bcc')),
            position INTEGER NOT NULL,
            address TEXT NOT NULL,
            PRIMARY KEY(draft_id, kind, position)
         );
         COMMIT;",
    )
}

#[derive(Debug)]
pub enum DraftError {
    NotSynthetic,
    InvalidContent,
    Storage(rusqlite::Error),
}

impl std::fmt::Display for DraftError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::NotSynthetic => "Local drafts require the synthetic Rust profile",
            Self::InvalidContent => "Draft exceeds the local preview limits",
            Self::Storage(_) => "Local draft storage operation failed",
        })
    }
}

impl std::error::Error for DraftError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Storage(error) => Some(error),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for DraftError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Storage(error)
    }
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct DraftContent {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body_text: String,
    pub body_html: Option<String>,
}

impl DraftContent {
    fn recipients(&self) -> [(&'static str, &[String]); 3] {
        [("to", &self.to), ("cc", &self.cc), ("bcc", &self.bcc)]
    }

    fn valid_size(&self) -> bool {
        self.subject.len() <= MAX_SUBJECT_BYTES
            && self.body_text.len() <= MAX_BODY_BYTES
            && self
                .body_html
                .as_ref()
                .is_none_or(|html| html.len() <= MAX_BODY_BYTES)
            && self.recipients().iter().all(|(_, group)| {
                group.len() <= MAX_RECIPIENTS_PER_FIELD
                    && group.iter().all(|entry| entry.len() <= MAX_ADDRESS_BYTES)
            })
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct DraftSummary {
    pub id: i64,
    pub account_id: i64,
    pub subject: String,
    pub updated_at: i64,
}

#[derive(Debug, Eq, PartialEq)]
pub struct LocalDraft {
    pub summary: DraftSummary,
    pub content: DraftContent,
}

impl MailStore {
    fn check_draft_profile(&self) -> Result<(), DraftError> {
        let id: i32 = self
            .db
            .pragma_query_value(None, "application_id", |row| row.get(0))?;
        if id == DEMO_APPLICATION_ID {
            Ok(())
        } else {
            Err(DraftError::NotSynthetic)
        }
    }

    /// Save a new draft or update the specified draft without changing its ID.
    /// A missing account or a stale/foreign existing ID never inserts a row.
    pub fn save_local_draft(
        &mut self,
        account: i64,
        existing: Option<i64>,
        input: &DraftContent,
        now: i64,
    ) -> Result<Option<i64>, DraftError> {
        self.check_draft_profile()?;
        if !input.valid_size() {
            return Err(DraftError::InvalidContent);
        }
        let tx = self.db.transaction()?;
        let id = if let Some(id) = existing {
            tx.query_row(
                "UPDATE rust_drafts SET subject = ?3, body_text = ?4, body_html = ?5, updated_at = ?6
                 WHERE account_id = ?1 AND id = ?2 RETURNING id",
                params![account, id, input.subject, input.body_text, input.body_html, now],
                |row| row.get::<_, i64>(0),
            ).optional()?
        } else {
            tx.query_row(
                "INSERT INTO rust_drafts(account_id, subject, body_text, body_html, updated_at)
                 SELECT id, ?2, ?3, ?4, ?5 FROM accounts WHERE id = ?1 RETURNING id",
                params![
                    account,
                    input.subject,
                    input.body_text,
                    input.body_html,
                    now
                ],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
        };
        let Some(id) = id else {
            return Ok(None);
        };
        tx.execute(
            "DELETE FROM rust_draft_recipients WHERE draft_id = ?1",
            [id],
        )?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO rust_draft_recipients(draft_id, kind, position, address)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (kind, group) in input.recipients() {
                for (position, address) in group.iter().enumerate() {
                    insert.execute(params![id, kind, position as i64, address])?;
                }
            }
        }
        tx.commit()?;
        Ok(Some(id))
    }

    pub fn list_local_drafts(&self, account: i64) -> Result<Vec<DraftSummary>, DraftError> {
        self.check_draft_profile()?;
        let mut stmt = self.db.prepare(
            "SELECT id, account_id, subject, updated_at FROM rust_drafts
             WHERE account_id = ?1 ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([account], |row| {
            Ok(DraftSummary {
                id: row.get(0)?,
                account_id: row.get(1)?,
                subject: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn read_local_draft(
        &self,
        account: i64,
        id: i64,
    ) -> Result<Option<LocalDraft>, DraftError> {
        self.check_draft_profile()?;
        // A single SELECT pins the message and the recipient lists to the same
        // committed version, even if another desktop process saves meanwhile.
        let mut stmt = self.db.prepare(
            "SELECT d.id, d.account_id, d.subject, d.updated_at, d.body_text, d.body_html,
                    r.kind, r.address
             FROM rust_drafts d LEFT JOIN rust_draft_recipients r ON r.draft_id = d.id
             WHERE d.account_id = ?1 AND d.id = ?2 ORDER BY r.kind, r.position",
        )?;
        let mut rows = stmt.query(params![account, id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let mut draft = LocalDraft {
            summary: DraftSummary {
                id: row.get(0)?,
                account_id: row.get(1)?,
                subject: row.get(2)?,
                updated_at: row.get(3)?,
            },
            content: DraftContent {
                to: vec![],
                cc: vec![],
                bcc: vec![],
                subject: row.get(2)?,
                body_text: row.get(4)?,
                body_html: row.get(5)?,
            },
        };
        let mut row = Some(row);
        while let Some(current) = row {
            let kind: Option<String> = current.get(6)?;
            let destination = match kind.as_deref() {
                Some("to") => Some(&mut draft.content.to),
                Some("cc") => Some(&mut draft.content.cc),
                Some("bcc") => Some(&mut draft.content.bcc),
                _ => None,
            };
            if let Some(destination) = destination {
                destination.push(current.get(7)?);
            }
            row = rows.next()?;
        }
        Ok(Some(draft))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::demo::{open_synthetic_profile, write_synthetic_snapshot};
    use std::fs;

    fn draft() -> DraftContent {
        DraftContent {
            to: vec!["one@example.test".into(), "two@example.test".into()],
            cc: vec!["cc@example.test".into()],
            bcc: vec!["bcc@example.test".into()],
            subject: "Чернетка".into(),
            body_text: "Лист без відправлення".into(),
            body_html: Some("<p>Лист без відправлення</p>".into()),
        }
    }

    #[test]
    fn all_fields_survive_restart_and_updates_preserve_identity() {
        let directory = std::env::temp_dir().join(format!(
            "nuvora-drafts-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&directory).unwrap();
        let legacy = directory.join("legacy.sqlite");
        let rust = directory.join("rust.sqlite");
        write_synthetic_snapshot(&legacy).unwrap();
        let before = fs::read(&legacy).unwrap();
        let mut source = MailStore::open_snapshot(&legacy).unwrap();
        assert!(matches!(
            source.save_local_draft(1, None, &draft(), 1),
            Err(DraftError::NotSynthetic)
        ));
        drop(source);

        let mut input = draft();
        let id;
        {
            let mut store = open_synthetic_profile(&rust).unwrap();
            assert_eq!(store.save_local_draft(99, None, &input, 1).unwrap(), None);
            id = store.save_local_draft(1, None, &input, 2).unwrap().unwrap();
            assert_eq!(
                store.read_local_draft(1, id).unwrap().unwrap().content,
                input
            );
            assert_eq!(
                store.save_local_draft(2, Some(id), &input, 3).unwrap(),
                None
            );
            assert_eq!(store.read_local_draft(2, id).unwrap(), None);

            // Force a normal local storage error after changing the draft row
            // and deleting its previous recipients; both must be rolled back.
            store.db.execute_batch(
                "CREATE TEMP TRIGGER reject_test_recipient BEFORE INSERT ON rust_draft_recipients
                 WHEN new.address = 'reject@example.test' BEGIN SELECT RAISE(ABORT, 'test write failure'); END;"
            ).unwrap();
            let mut failing = input.clone();
            failing.subject = "Must not overwrite".into();
            failing.bcc = vec!["reject@example.test".into()];
            assert!(store.save_local_draft(1, Some(id), &failing, 3).is_err());
            assert_eq!(
                store.read_local_draft(1, id).unwrap().unwrap().content,
                input
            );

            input.to.reverse();
            input.cc.clear();
            input.bcc.push("another@example.test".into());
            input.body_text.push_str(" — оновлено");
            assert_eq!(
                store.save_local_draft(1, Some(id), &input, 4).unwrap(),
                Some(id)
            );
        }
        {
            let store = open_synthetic_profile(&rust).unwrap();
            let drafts = store.list_local_drafts(1).unwrap();
            assert_eq!(drafts.len(), 1);
            assert_eq!((drafts[0].id, drafts[0].updated_at), (id, 4));
            assert!(store.list_local_drafts(2).unwrap().is_empty());
            assert_eq!(
                store.read_local_draft(1, id).unwrap().unwrap().content,
                input
            );
            assert_eq!(
                store
                    .db
                    .query_row("SELECT count(*) FROM outbox_queue", [], |row| row
                        .get::<_, i64>(0))
                    .unwrap(),
                3
            );
        }
        assert_eq!(fs::read(&legacy).unwrap(), before);
        fs::remove_file(rust).unwrap();
        fs::remove_file(legacy).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
