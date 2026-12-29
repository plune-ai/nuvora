//! "Remind me if there is no reply": a time for a message of your own. A reply ends it.

use crate::{
    MailStore, StoreError,
    lists::{MAIL, WAITING},
};
use nuvora_core::view::InboxRow;
use rusqlite::params;

/// The reminder of the message `m`.
const ITS: &str = "r.account_id = m.account_id AND r.message_id = m.message_id";
/// Finds the few messages with a reminder by their index, before anything is asked about them.
const REMINDED: &str = "m.message_id IN (SELECT message_id FROM follow_ups)";

impl MailStore {
    /// Remind about the message with this Message-ID at `at` (epoch milliseconds), or never.
    pub fn set_follow_up(
        &self,
        account: i64,
        message_id: &str,
        at: Option<i64>,
    ) -> Result<(), StoreError> {
        match at {
            Some(at) => self.db.execute(
                "INSERT INTO follow_ups(account_id, message_id, remind_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO UPDATE SET remind_at = excluded.remind_at, due = 0",
                params![account, message_id, at],
            )?,
            None => self.db.execute(
                "DELETE FROM follow_ups WHERE account_id = ?1 AND message_id = ?2",
                params![account, message_id],
            )?,
        };
        Ok(())
    }

    /// Somebody wrote again after the message with this Message-ID. It has done its work if its
    /// time has come; one that is still ahead stays.
    pub fn end_due_follow_up(&self, account: i64, message_id: &str) -> Result<(), StoreError> {
        self.db.execute(
            "DELETE FROM follow_ups WHERE account_id = ?1 AND message_id = ?2 AND due = 1",
            params![account, message_id],
        )?;
        Ok(())
    }

    /// [`Self::set_follow_up`] for a message in Sent. `false` when it is not there, or has no Message-ID.
    pub fn remind_about(&self, message: i64, at: Option<i64>) -> Result<bool, StoreError> {
        let mut stmt = self.db.prepare(&format!(
            "SELECT m.account_id, m.message_id FROM {MAIL}
             WHERE m.id = ?1 AND f.role = 'sent' AND m.message_id IS NOT NULL"
        ))?;
        let found = stmt
            .query_map([message], |row| Ok((row.get(0)?, row.get(1)?)))?
            .next()
            .transpose()?;
        let Some((account, id)) = found else {
            return Ok(false);
        };
        let id: String = id;
        self.set_follow_up(account, &id, at)?;
        Ok(true)
    }

    /// The messages whose time came just now without a reply. Each is returned once, and stands
    /// first in the inbox from then on. A reminder that a reply has ended is forgotten.
    ///
    /// A message that is not in Sent yet waits, because nothing can be said about it.
    pub fn take_due_follow_ups(&self, now: i64) -> Result<Vec<InboxRow>, StoreError> {
        self.db.execute(
            &format!(
                "DELETE FROM follow_ups AS r
                 WHERE EXISTS (SELECT 1 FROM {MAIL}
                         WHERE {ITS} AND m.deleted = 0 AND f.role = 'sent')
                     AND NOT EXISTS (SELECT 1 FROM {MAIL}
                         WHERE {ITS} AND m.deleted = 0 AND {WAITING})"
            ),
            [],
        )?;
        let came = format!(
            "{REMINDED} AND {WAITING} AND EXISTS (SELECT 1 FROM follow_ups r
                 WHERE {ITS} AND r.due = 0 AND r.remind_at <= ?1)"
        );
        let rows = self.rows(&came, "m.date, m.id", [now])?;
        for row in &rows {
            self.db.execute(
                &format!(
                    "UPDATE follow_ups AS r SET due = 1
                     WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = ?1 AND {ITS})"
                ),
                [row.id],
            )?;
        }
        Ok(rows)
    }

    /// What nobody has replied to in time, the oldest first.
    pub fn unanswered(&self, account: Option<i64>) -> Result<Vec<InboxRow>, StoreError> {
        let condition = format!(
            "{REMINDED} AND (?1 IS NULL OR m.account_id = ?1) AND {WAITING}
             AND m.snooze_until IS NULL
             AND EXISTS (SELECT 1 FROM follow_ups r WHERE {ITS} AND r.due = 1)"
        );
        self.rows(&condition, "m.date, m.id", [account])
    }
}
