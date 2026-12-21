//! Mailbox actions: the local change and the queued server command commit together, so the
//! list reacts at once and no change is lost when the app is offline or stops.

use crate::{LocalFlags, MailStore, StoreError};
use nuvora_core::FolderRole;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

/// A command waiting for the server. `uid_validity` guards against a renumbered folder: a UID
/// from an older epoch names some other message, and the command must be dropped, not run.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Operation {
    #[serde(rename_all = "camelCase")]
    Move {
        source_folder: String,
        uid: u32,
        target_folder: String,
        #[serde(default)]
        uid_validity: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    Flag {
        folder: String,
        uid: u32,
        add: Vec<String>,
        remove: Vec<String>,
        #[serde(default)]
        uid_validity: Option<u32>,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueuedOperation {
    pub id: i64,
    pub attempts: i64,
    pub operation: Operation,
}

/// A queued command stops after this many failed attempts and stays visible as failed.
const MAX_ATTEMPTS: i64 = 8;

impl MailStore {
    /// Change read and star state. Returns the new state, or `None` when nothing changed.
    pub fn set_flags(
        &mut self,
        message: i64,
        seen: Option<bool>,
        flagged: Option<bool>,
    ) -> Result<Option<LocalFlags>, StoreError> {
        let tx = self.db.transaction()?;
        let row = tx
            .query_row(
                "SELECT m.account_id, f.name, m.uid, f.uid_validity, m.seen, m.flagged
                 FROM messages m JOIN folders f ON f.id = m.folder_id
                 WHERE m.id = ?1 AND m.uid IS NOT NULL",
                [message],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u32>(2)?,
                        row.get::<_, Option<u32>>(3)?,
                        row.get::<_, bool>(4)?,
                        row.get::<_, bool>(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((account, folder, uid, uid_validity, was_seen, was_flagged)) = row else {
            return Ok(None);
        };
        let now = LocalFlags {
            seen: seen.unwrap_or(was_seen),
            flagged: flagged.unwrap_or(was_flagged),
        };
        let (mut add, mut remove) = (Vec::new(), Vec::new());
        for (name, before, after) in [
            ("\\Seen", was_seen, now.seen),
            ("\\Flagged", was_flagged, now.flagged),
        ] {
            if before != after {
                if after { &mut add } else { &mut remove }.push(name.to_owned());
            }
        }
        if add.is_empty() && remove.is_empty() {
            return Ok(None);
        }
        tx.execute(
            "UPDATE messages SET seen = ?2, flagged = ?3 WHERE id = ?1",
            params![message, now.seen, now.flagged],
        )?;
        enqueue(
            &tx,
            account,
            "flag",
            &Operation::Flag {
                folder,
                uid,
                add,
                remove,
                uid_validity,
            },
        )?;
        tx.commit()?;
        Ok(Some(now))
    }

    /// Move a message to the account's folder for `role`. `false` when there is no such folder.
    pub fn move_to_role(&mut self, message: i64, role: FolderRole) -> Result<bool, StoreError> {
        let target: Option<i64> = self
            .db
            .query_row(
                "SELECT f.id FROM messages m JOIN folders f ON f.account_id = m.account_id
                 WHERE m.id = ?1 AND f.role = ?2 ORDER BY f.id LIMIT 1",
                params![message, role.as_str()],
                |row| row.get(0),
            )
            .optional()?;
        match target {
            Some(folder) => self.move_to_folder(message, folder),
            None => Ok(false),
        }
    }

    /// Move a message to another folder of the same account. The row disappears now; the
    /// target folder's next synchronization brings it back under its new UID.
    pub fn move_to_folder(&mut self, message: i64, target: i64) -> Result<bool, StoreError> {
        let tx = self.db.transaction()?;
        let row = tx
            .query_row(
                "SELECT m.account_id, src.name, m.uid, src.uid_validity, dst.name
                 FROM messages m JOIN folders src ON src.id = m.folder_id
                 JOIN folders dst ON dst.id = ?2 AND dst.account_id = m.account_id
                 WHERE m.id = ?1 AND m.uid IS NOT NULL AND dst.id <> src.id",
                params![message, target],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u32>(2)?,
                        row.get::<_, Option<u32>>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()?;
        let Some((account, source_folder, uid, uid_validity, target_folder)) = row else {
            return Ok(false);
        };
        tx.execute("DELETE FROM messages WHERE id = ?1", [message])?;
        enqueue(
            &tx,
            account,
            "move",
            &Operation::Move {
                source_folder,
                uid,
                target_folder,
                uid_validity,
            },
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Commands to run, oldest first: later ones may depend on earlier ones.
    pub fn pending_operations(&self, account: i64) -> Result<Vec<QueuedOperation>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, attempts, payload FROM outbox_queue
             WHERE account_id = ?1 AND type IN ('flag', 'move') AND status = 'pending' ORDER BY id",
        )?;
        let rows = stmt.query_map([account], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?))
        })?;
        let mut operations = Vec::new();
        for row in rows {
            let (id, attempts, payload) = row?;
            match serde_json::from_str(&payload) {
                Ok(operation) => operations.push(QueuedOperation {
                    id,
                    attempts,
                    operation,
                }),
                // Unreadable work can never run; keep the row for diagnosis, out of the way.
                Err(_) => {
                    self.db.execute(
                        "UPDATE outbox_queue SET status = 'failed', last_error = 'unreadable payload'
                         WHERE id = ?1",
                        [id],
                    )?;
                }
            }
        }
        Ok(operations)
    }

    pub fn finish_operation(&self, id: i64) -> Result<(), StoreError> {
        self.db.execute(
            "DELETE FROM outbox_queue WHERE id = ?1 AND type IN ('flag', 'move')",
            [id],
        )?;
        Ok(())
    }

    /// Record a failed attempt. `reason` is shown to people and must hold no secret.
    pub fn fail_operation(&self, id: i64, reason: &str, permanent: bool) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE outbox_queue SET attempts = attempts + 1, last_error = ?2,
                 status = CASE WHEN ?3 OR attempts + 1 >= ?4 THEN 'failed' ELSE 'pending' END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?1 AND type IN ('flag', 'move')",
            params![id, reason, permanent, MAX_ATTEMPTS],
        )?;
        // The server never got this flag change, so its state is the true one again. Without
        // a sync point the next pass reads every flag, not only those changed since.
        self.db.execute(
            "UPDATE folders SET highest_modseq = NULL WHERE EXISTS (
                 SELECT 1 FROM outbox_queue q WHERE q.id = ?1 AND q.type = 'flag'
                     AND q.status = 'failed' AND q.account_id = folders.account_id
                     AND json_extract(q.payload, '$.folder') = folders.name)",
            [id],
        )?;
        Ok(())
    }
}

fn enqueue(
    db: &rusqlite::Connection,
    account: i64,
    kind: &str,
    operation: &Operation,
) -> Result<(), StoreError> {
    let payload = serde_json::to_string(operation).map_err(|_| StoreError::Missing)?;
    db.execute(
        "INSERT INTO outbox_queue(account_id, type, payload) VALUES (?1, ?2, ?3)",
        params![account, kind, payload],
    )?;
    Ok(())
}
