//! Mailbox actions: the local change and the queued server command commit together, so the
//! list reacts at once and no change is lost when the app is offline or stops.

use crate::{MailStore, StoreError};
use nuvora_core::{FolderRole, view::LocalFlags};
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
    /// Gmail labels. The payload looks like a flag change; the row's `type` tells them apart.
    #[serde(rename_all = "camelCase", skip_deserializing)]
    Label {
        folder: String,
        uid: u32,
        add: Vec<String>,
        remove: Vec<String>,
        uid_validity: Option<u32>,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueuedOperation {
    pub id: i64,
    pub attempts: i64,
    /// Not before this moment (epoch milliseconds): until then it can be taken back.
    pub not_before: i64,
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
                 WHERE m.id = ?1",
                [message],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<u32>>(2)?,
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
        // Mail from a file is on no server.
        if let Some(uid) = uid {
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
        }
        tx.commit()?;
        Ok(Some(now))
    }

    /// Put a Gmail label on a message or take it off. Returns the labels it has now, or `None`
    /// when nothing changed.
    pub fn set_label(
        &mut self,
        message: i64,
        name: &str,
        on: bool,
    ) -> Result<Option<Vec<String>>, StoreError> {
        let name = name.trim();
        let Some(row) = self.message_row(message)? else {
            return Ok(None);
        };
        // Names that start with a backslash are Gmail's own, such as `\\Inbox`.
        if row.labels.iter().any(|label| label == name) == on
            || name.is_empty()
            || name.starts_with('\\')
        {
            return Ok(None);
        }
        let Some(place) = self.locate(message)? else {
            return Ok(None);
        };
        let tx = self.db.transaction()?;
        let label: i64 = tx.query_row(
            "INSERT INTO labels(account_id, name) VALUES (?1, ?2)
             ON CONFLICT(account_id, name) DO UPDATE SET name = excluded.name RETURNING id",
            params![place.account_id, name],
            |row| row.get(0),
        )?;
        tx.execute(
            match on {
                true => "INSERT INTO message_labels(message_id, label_id) VALUES (?1, ?2)",
                false => "DELETE FROM message_labels WHERE message_id = ?1 AND label_id = ?2",
            },
            [message, label],
        )?;
        let (mut add, mut remove) = (Vec::new(), Vec::new());
        if on { &mut add } else { &mut remove }.push(name.to_owned());
        enqueue(
            &tx,
            place.account_id,
            "label",
            &Operation::Label {
                folder: place.folder,
                uid: place.uid,
                add,
                remove,
                uid_validity: place.uid_validity,
            },
        )?;
        tx.commit()?;
        Ok(self.message_row(message)?.map(|row| row.labels))
    }

    /// Hide a message from the inbox until `until` (epoch milliseconds), or show it again.
    /// Mail servers know nothing like it, so this stays on this computer.
    pub fn set_snooze(&self, message: i64, until: Option<i64>) -> Result<bool, StoreError> {
        Ok(self.db.execute(
            "UPDATE messages SET snooze_until = ?2
             WHERE id = ?1 AND deleted = 0 AND snooze_until IS NOT ?2",
            params![message, until],
        )? > 0)
    }

    /// Return the snoozed messages whose time has come to the inbox.
    pub fn wake_snoozed(&self, now: i64) -> Result<Vec<i64>, StoreError> {
        let mut stmt = self.db.prepare(
            "UPDATE messages SET snooze_until = NULL WHERE snooze_until <= ?1 AND deleted = 0
             RETURNING id",
        )?;
        let rows = stmt.query_map([now], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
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
        let Some(target) = target else {
            return Ok(false);
        };
        if self.move_to_folder(message, target)? {
            return Ok(true);
        }
        // Nobody else will ever empty the Trash of mail from a file.
        Ok(role == FolderRole::Trash
            && self.db.execute(
                "DELETE FROM messages WHERE id = ?1 AND uid IS NULL",
                [message],
            )? > 0)
    }

    /// Move a message to another folder of the same account. It leaves every list now, and its
    /// row goes when the server has moved it; the target folder's next synchronization brings it
    /// back under its new UID. Mail from a file is on no server and only changes its place here.
    pub fn move_to_folder(&mut self, message: i64, target: i64) -> Result<bool, StoreError> {
        let tx = self.db.transaction()?;
        let row = tx
            .query_row(
                "SELECT m.account_id, src.name, m.uid, src.uid_validity, dst.name
                 FROM messages m JOIN folders src ON src.id = m.folder_id
                 JOIN folders dst ON dst.id = ?2 AND dst.account_id = m.account_id
                 WHERE m.id = ?1 AND m.deleted = 0 AND dst.id <> src.id",
                params![message, target],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<u32>>(2)?,
                        row.get::<_, Option<u32>>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()?;
        let Some((account, source_folder, uid, uid_validity, target_folder)) = row else {
            return Ok(false);
        };
        let Some(uid) = uid else {
            tx.execute(
                "UPDATE messages SET folder_id = ?2 WHERE id = ?1",
                [message, target],
            )?;
            tx.commit()?;
            return Ok(true);
        };
        tx.execute("UPDATE messages SET deleted = 1 WHERE id = ?1", [message])?;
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
        tx.execute(
            "UPDATE outbox_queue SET message_id = ?1 WHERE id = last_insert_rowid()",
            [message],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Where a message is now, also when it is on its way to somewhere else.
    pub fn folder_of(&self, message: i64) -> Result<Option<i64>, StoreError> {
        Ok(self
            .db
            .query_row(
                "SELECT folder_id FROM messages WHERE id = ?1",
                [message],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Let the move of a message wait until `until`, so that [`Self::undo_move`] can stop it.
    pub fn hold_move(&self, message: i64, until: i64) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE outbox_queue SET send_at = ?2
             WHERE message_id = ?1 AND type = 'move' AND status = 'pending'",
            [message, until],
        )?;
        Ok(())
    }

    /// Put a moved message back into `from`. `false` when the server may know of the move.
    pub fn undo_move(&mut self, message: i64, from: i64, now: i64) -> Result<bool, StoreError> {
        let tx = self.db.transaction()?;
        let held = tx.execute(
            "DELETE FROM outbox_queue
             WHERE message_id = ?1 AND type = 'move' AND status = 'pending' AND send_at > ?2",
            [message, now],
        )?;
        let back = match held {
            0 => tx.execute(
                "UPDATE messages SET folder_id = ?2 WHERE id = ?1 AND uid IS NULL
                     AND account_id = (SELECT account_id FROM folders WHERE id = ?2)",
                [message, from],
            )?,
            _ => tx.execute("UPDATE messages SET deleted = 0 WHERE id = ?1", [message])?,
        };
        tx.commit()?;
        Ok(back > 0)
    }

    /// Commands to run, oldest first: later ones may depend on earlier ones.
    pub fn pending_operations(&self, account: i64) -> Result<Vec<QueuedOperation>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, attempts, payload, type, coalesce(send_at, 0) FROM outbox_queue
             WHERE account_id = ?1 AND type IN ('flag', 'label', 'move') AND status = 'pending' ORDER BY id",
        )?;
        let rows = stmt.query_map([account], |row| {
            let kind: String = row.get(3)?;
            let payload: String = row.get(2)?;
            Ok((row.get(0)?, row.get(1)?, payload, kind, row.get(4)?))
        })?;
        let mut operations = Vec::new();
        for row in rows {
            let (id, attempts, payload, kind, not_before) = row?;
            match serde_json::from_str(&payload) {
                Ok(operation) => operations.push(QueuedOperation {
                    id,
                    attempts,
                    not_before,
                    operation: match operation {
                        Operation::Flag {
                            folder,
                            uid,
                            add,
                            remove,
                            uid_validity,
                        } if kind == "label" => Operation::Label {
                            folder,
                            uid,
                            add,
                            remove,
                            uid_validity,
                        },
                        other => other,
                    },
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

    /// Whether a command that names this folder still waits for the server.
    pub fn folder_has_pending(&self, folder: i64) -> Result<bool, StoreError> {
        Ok(self.db.query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM outbox_queue q JOIN folders f ON f.account_id = q.account_id
                 WHERE f.id = ?1 AND q.type IN ('flag', 'label', 'move') AND q.status = 'pending'
                     AND f.name IN (
                         json_extract(q.payload, '$.folder'),
                         json_extract(q.payload, '$.sourceFolder'),
                         json_extract(q.payload, '$.targetFolder')))",
            [folder],
            |row| row.get(0),
        )?)
    }

    pub fn finish_operation(&self, id: i64) -> Result<(), StoreError> {
        // The moved message is in its new folder now, under a new UID.
        self.db.execute(
            "DELETE FROM messages WHERE deleted = 1
                 AND id = (SELECT message_id FROM outbox_queue WHERE id = ?1)",
            [id],
        )?;
        self.db.execute(
            "DELETE FROM outbox_queue WHERE id = ?1 AND type IN ('flag', 'label', 'move')",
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
             WHERE id = ?1 AND type IN ('flag', 'label', 'move')",
            params![id, reason, permanent, MAX_ATTEMPTS],
        )?;
        // The server never got this change, so its state is the true one again. Without a
        // sync point the next pass reads every flag and label, not only those changed since.
        self.db.execute(
            "UPDATE folders SET highest_modseq = NULL WHERE EXISTS (
                 SELECT 1 FROM outbox_queue q WHERE q.id = ?1 AND q.type IN ('flag', 'label')
                     AND q.status = 'failed' AND q.account_id = folders.account_id
                     AND json_extract(q.payload, '$.folder') = folders.name)",
            [id],
        )?;
        // A message that did not move is still where it was.
        self.db.execute(
            "UPDATE messages SET deleted = 0 WHERE id = (
                 SELECT message_id FROM outbox_queue WHERE id = ?1 AND status = 'failed')",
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
