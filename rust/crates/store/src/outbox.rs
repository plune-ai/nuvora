use super::{MailStore, StoreError};
use nuvora_core::{
    ComposedMessage,
    view::{SendState, UnsentSend},
};
use rusqlite::{OptionalExtension, params};

#[derive(Debug, Eq, PartialEq)]
pub struct ScheduledSendSummary {
    pub id: i64,
    pub account_id: i64,
    pub send_at: i64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SendClaim {
    id: i64,
    account_id: i64,
    attempt: i64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeliveryOutcome {
    /// The server positively acknowledged acceptance, not just receipt of bytes.
    Accepted,
    /// The transport proved the server did not accept the message; retry is allowed.
    ConfirmedUnsentRetryable,
    /// The transport proved the server did not accept the message; do not retry.
    ConfirmedUnsentPermanent,
    /// Includes disconnect or timeout after possible server acceptance. Never auto-retry.
    Unknown,
}

#[derive(Debug, Default, Eq, PartialEq)]
pub struct RecoveredSends {
    pub safe_to_retry: Vec<i64>,
    pub delivery_unknown: Vec<i64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueuedSend {
    pub id: i64,
    pub account_id: i64,
    /// Epoch milliseconds; zero when the message is due now.
    pub send_at: i64,
    pub message: ComposedMessage,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct OutboxCounts {
    pub queued: i64,
    pub sending: i64,
    pub failed: i64,
}

/// The messages that `message` answers, as a JSON list. The one before it may be deleted by now, so
/// any earlier one will do.
fn answered_ids(message: &ComposedMessage) -> Result<String, StoreError> {
    let ids = [&message.in_reply_to, &message.references];
    let ids = ids.into_iter().flatten();
    let ids: Vec<&str> = ids.flat_map(|ids| ids.split_whitespace()).collect();
    serde_json::to_string(&ids).map_err(|_| StoreError::Missing)
}

impl MailStore {
    /// Queue a message: for `send_at`, or for now. It is on disk before anything is sent.
    pub fn queue_send(
        &self,
        account: i64,
        message: &ComposedMessage,
        send_at: Option<i64>,
    ) -> Result<i64, StoreError> {
        let payload = serde_json::to_string(message).map_err(|_| StoreError::Missing)?;
        let status = if send_at.is_some() {
            "scheduled"
        } else {
            "pending"
        };
        Ok(self.db.query_row(
            "INSERT INTO outbox_queue(account_id, type, payload, status, send_at)
             VALUES (?1, 'send', ?2, ?3, ?4) RETURNING id",
            params![account, payload, status, send_at],
            |row| row.get(0),
        )?)
    }

    /// Sends in `status`, oldest first. A row whose content cannot be read is marked failed.
    fn sends(&self, status: &str) -> Result<Vec<QueuedSend>, StoreError> {
        let rows = self
            .db
            .prepare(
                "SELECT id, account_id, coalesce(send_at, 0), payload FROM outbox_queue
                 WHERE type = 'send' AND status = ?1 ORDER BY send_at, id",
            )?
            .query_map([status], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut sends = Vec::with_capacity(rows.len());
        for (id, account_id, send_at, payload) in rows {
            match serde_json::from_str(&payload) {
                Ok(message) => sends.push(QueuedSend {
                    id,
                    account_id,
                    send_at,
                    message,
                }),
                Err(_) => {
                    self.db.execute(
                        "UPDATE outbox_queue SET status = 'failed',
                             last_error = 'unreadable payload' WHERE id = ?1",
                        [id],
                    )?;
                }
            }
        }
        Ok(sends)
    }

    pub fn pending_sends(&self) -> Result<Vec<QueuedSend>, StoreError> {
        self.sends("pending")
    }

    pub fn scheduled_sends(&self) -> Result<Vec<QueuedSend>, StoreError> {
        self.sends("scheduled")
    }

    /// Accepted by the server, but not yet copied to the Sent folder.
    pub fn delivered_sends(&self, account: i64) -> Result<Vec<QueuedSend>, StoreError> {
        let mut sends = self.sends("delivered")?;
        sends.retain(|send| send.account_id == account);
        Ok(sends)
    }

    /// Everything that is not delivered: first what needs a person, then by time.
    pub fn unsent_sends(&self) -> Result<Vec<UnsentSend>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, account_id, coalesce(send_at, 0), status, last_error, payload
             FROM outbox_queue WHERE type = 'send' AND status <> 'delivered'
             ORDER BY status NOT IN ('failed', 'delivery_unknown', 'answered'), send_at, id",
        )?;
        let rows = stmt.query_map([], |row| {
            let payload: String = row.get(5)?;
            Ok(UnsentSend {
                id: row.get(0)?,
                account_id: row.get(1)?,
                send_at: row.get(2)?,
                state: match row.get::<_, String>(3)?.as_str() {
                    "scheduled" => SendState::Scheduled,
                    "pending" => SendState::Waiting,
                    "claimed_unsent" | "sending" => SendState::Sending,
                    "failed" => SendState::Failed,
                    "answered" => SendState::Answered,
                    _ => SendState::Unknown,
                },
                error: row.get(4)?,
                thread_id: None,
                // An unreadable message still has to be seen, to be dismissed.
                message: serde_json::from_str(&payload).unwrap_or_default(),
            })
        })?;
        let mut sends = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        for send in &mut sends {
            if send.state == SendState::Answered {
                send.thread_id = self.conversation(send.account_id, &send.message)?;
            }
        }
        Ok(sends)
    }

    fn conversation(
        &self,
        account: i64,
        message: &ComposedMessage,
    ) -> Result<Option<i64>, StoreError> {
        Ok(self
            .db
            .query_row(
                "SELECT thread_id FROM messages
                 WHERE account_id = ?1 AND thread_id IS NOT NULL
                     AND message_id IN (SELECT value FROM json_each(?2))
                 ORDER BY date DESC, id DESC LIMIT 1",
                params![account, answered_ids(message)?],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Take a message out of the queue, for editing. `None` when it is being sent or gone.
    pub fn take_back_send(&self, id: i64) -> Result<Option<UnsentSend>, StoreError> {
        let sends = self.unsent_sends()?;
        let Some(send) = sends.into_iter().find(|send| send.id == id) else {
            return Ok(None);
        };
        // The status is checked again: an attempt may have begun a moment ago.
        let removed = self.db.execute(
            "DELETE FROM outbox_queue WHERE id = ?1 AND type = 'send'
               AND status IN ('scheduled', 'pending', 'failed', 'delivery_unknown', 'answered')",
            [id],
        )?;
        Ok((removed == 1).then_some(send))
    }

    /// Queue a message again that needs a person. Only a person may ask for this: an unknown
    /// delivery may arrive twice.
    pub fn retry_send(&self, id: i64) -> Result<bool, StoreError> {
        Ok(self.db.execute(
            "UPDATE outbox_queue SET status = 'pending', last_error = NULL,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?1 AND type = 'send'
               AND status IN ('failed', 'delivery_unknown', 'answered')",
            [id],
        )? == 1)
    }

    pub fn delete_send(&self, id: i64) -> Result<(), StoreError> {
        self.db.execute(
            "DELETE FROM outbox_queue WHERE id = ?1 AND type = 'send'",
            [id],
        )?;
        Ok(())
    }

    /// Remember why an attempt failed. The text is shown to people and must hold no secret.
    pub fn note_send_error(&self, id: i64, reason: &str) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE outbox_queue SET last_error = ?2 WHERE id = ?1 AND type = 'send'",
            params![id, reason],
        )?;
        Ok(())
    }

    pub fn outbox_counts(&self) -> Result<OutboxCounts, StoreError> {
        Ok(self.db.query_row(
            "SELECT count(*) FILTER (WHERE status = 'pending'),
                    count(*) FILTER (WHERE status IN ('claimed_unsent', 'sending')),
                    count(*) FILTER (WHERE status IN ('failed', 'delivery_unknown', 'answered'))
             FROM outbox_queue WHERE type = 'send'",
            [],
            |row| {
                Ok(OutboxCounts {
                    queued: row.get(0)?,
                    sending: row.get(1)?,
                    failed: row.get(2)?,
                })
            },
        )?)
    }

    /// Read up to 100 scheduled sends ordered by due time and ID, without returning
    /// recipient/body payloads or claiming, retrying, or modifying anything in the queue.
    pub fn list_scheduled_sends(
        &self,
        account: Option<i64>,
    ) -> Result<Vec<ScheduledSendSummary>, StoreError> {
        let mut stmt = self.db.prepare(
            "SELECT id, account_id, send_at
             FROM outbox_queue
             WHERE status = 'scheduled' AND type = 'send' AND typeof(send_at) = 'integer'
               AND (?1 IS NULL OR account_id = ?1)
               AND CASE WHEN json_valid(payload) THEN json_type(payload) <> 'null' ELSE 0 END
             ORDER BY send_at, id LIMIT 100",
        )?;
        let rows = stmt.query_map(params![account], |row| {
            Ok(ScheduledSendSummary {
                id: row.get(0)?,
                account_id: row.get(1)?,
                send_at: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    /// Move due sends to pending in one SQLite statement. A missing time follows
    /// the legacy scheduler's epoch-zero fallback. This never invokes transport.
    /// A send that a reply can stop is left out: see [`Self::release_unanswered`].
    pub fn release_due_sends(&self, now_ms: i64) -> Result<Vec<i64>, StoreError> {
        self.transition_sends(
            "UPDATE outbox_queue SET status = 'pending', updated_at = CURRENT_TIMESTAMP
             WHERE type = 'send' AND status = 'scheduled' AND coalesce(send_at, 0) <= ?1
               AND CASE WHEN json_valid(payload)
                   THEN json_extract(payload, '$.unlessReply') IS NULL ELSE 1 END
             RETURNING id",
            params![now_ms],
        )
    }

    /// Let a scheduled send go although a reply could have stopped it: there is none.
    pub fn release_unanswered(&self, id: i64) -> Result<(), StoreError> {
        self.transition_sends(
            "UPDATE outbox_queue SET status = 'pending', updated_at = CURRENT_TIMESTAMP
             WHERE id = ?1 AND type = 'send' AND status = 'scheduled' RETURNING id",
            [id],
        )?;
        Ok(())
    }

    /// Keep a scheduled send back, because `who` replied first. Only a person can send it now.
    pub fn hold_answered(&self, id: i64, who: &str) -> Result<bool, StoreError> {
        Ok(self.db.execute(
            "UPDATE outbox_queue SET status = 'answered', last_error = ?2,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?1 AND type = 'send' AND status = 'scheduled'",
            params![id, format!("{who} replied first")],
        )? == 1)
    }

    /// The newest message from somebody else in the conversation that `message` continues: its
    /// date and its sender. Drafts and what the account wrote itself are no reply.
    // ponytail: the date is the sender's clock. One that is behind the previous message hides a
    // reply; remember the known Message-IDs instead if that happens to someone.
    pub fn newest_reply(
        &self,
        account: i64,
        message: &ComposedMessage,
    ) -> Result<Option<(i64, String)>, StoreError> {
        Ok(self
            .db
            .query_row(
                "SELECT r.date, coalesce(nullif(r.from_name, ''), r.from_address, 'Somebody')
                 FROM messages r JOIN folders rf ON rf.id = r.folder_id
                     JOIN accounts me ON me.id = r.account_id
                 WHERE r.thread_id IN (SELECT m.thread_id FROM messages m
                         WHERE m.account_id = ?1
                             AND m.message_id IN (SELECT value FROM json_each(?2)))
                     AND r.deleted = 0 AND r.date IS NOT NULL
                     AND (rf.role IS NULL OR rf.role NOT IN ('sent', 'drafts'))
                     AND lower(coalesce(r.from_address, '')) <> lower(me.email)
                 ORDER BY r.date DESC, r.id DESC LIMIT 1",
                params![account, answered_ids(message)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }

    /// Reserve a pending send without granting permission to contact the provider.
    /// This records a new attempt token; an older worker can no longer mutate it.
    pub fn claim_send(&self, account_id: i64, id: i64) -> Result<Option<SendClaim>, StoreError> {
        Ok(self
            .db
            .query_row(
                "UPDATE outbox_queue SET status = 'claimed_unsent', attempts = attempts + 1,
                    updated_at = CURRENT_TIMESTAMP
             WHERE account_id = ?1 AND id = ?2 AND type = 'send' AND status = 'pending'
               AND attempts < 9223372036854775807
             RETURNING id, account_id, attempts",
                params![account_id, id],
                |row| {
                    Ok(SendClaim {
                        id: row.get(0)?,
                        account_id: row.get(1)?,
                        attempt: row.get(2)?,
                    })
                },
            )
            .optional()?)
    }

    /// Commit this transition before beginning any transport action that could
    /// deliver the message. A false result is never authorization to transmit.
    /// Mark before starting transport if its irreversible point is not observable.
    pub fn arm_send_delivery(&self, claim: SendClaim) -> Result<bool, StoreError> {
        self.transition_claim(claim, "claimed_unsent", "sending")
    }

    /// Release a reservation that was never armed for delivery.
    pub fn release_unsent_claim(&self, claim: SendClaim) -> Result<bool, StoreError> {
        self.transition_claim(claim, "claimed_unsent", "pending")
    }

    /// Complete an armed attempt. A bare transport error is not proof of
    /// non-acceptance: only an explicit ConfirmedUnsentRetryable allows replay.
    pub fn record_delivery_outcome(
        &self,
        claim: SendClaim,
        outcome: DeliveryOutcome,
    ) -> Result<bool, StoreError> {
        let status = match outcome {
            DeliveryOutcome::Accepted => "delivered",
            DeliveryOutcome::ConfirmedUnsentRetryable => "pending",
            DeliveryOutcome::ConfirmedUnsentPermanent => "failed",
            DeliveryOutcome::Unknown => "delivery_unknown",
        };
        self.transition_claim(claim, "sending", status)
    }

    fn transition_claim(&self, claim: SendClaim, from: &str, to: &str) -> Result<bool, StoreError> {
        Ok(self.db.execute(
            "UPDATE outbox_queue SET status = ?5, updated_at = CURRENT_TIMESTAMP
             WHERE id = ?1 AND account_id = ?2 AND attempts = ?3 AND status = ?4 AND type = 'send'",
            params![claim.id, claim.account_id, claim.attempt, from, to],
        )? == 1)
    }

    /// Only run at exclusive startup, before any sender starts. An unarmed
    /// claim is definitely unsent. A send that may have reached its provider
    /// is held as unknown, including legacy 'sending' rows without an outcome.
    pub fn recover_interrupted_sends(&self) -> Result<RecoveredSends, StoreError> {
        let mut stmt = self.db.prepare(
            "UPDATE outbox_queue
             SET status = CASE status WHEN 'claimed_unsent' THEN 'pending' ELSE 'delivery_unknown' END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE type = 'send' AND status IN ('claimed_unsent', 'sending')
             RETURNING id, status",
        )?;
        let mut recovery = RecoveredSends::default();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            match row.get::<_, String>(1)?.as_str() {
                "pending" => recovery.safe_to_retry.push(id),
                _ => recovery.delivery_unknown.push(id),
            }
        }
        recovery.safe_to_retry.sort_unstable();
        recovery.delivery_unknown.sort_unstable();
        Ok(recovery)
    }

    fn transition_sends(
        &self,
        sql: &str,
        parameters: impl rusqlite::Params,
    ) -> Result<Vec<i64>, StoreError> {
        let mut stmt = self.db.prepare(sql)?;
        let mut ids = stmt
            .query_map(parameters, |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        // SQLite does not promise RETURNING row order.
        ids.sort_unstable();
        Ok(ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixture;
    use rusqlite::Connection;

    #[test]
    fn a_person_decides_about_what_was_not_sent() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                    (1,'alpha@example.test','imap','password');
                 INSERT INTO outbox_queue(id,account_id,type,payload,status,send_at,last_error)
                 VALUES
                    (1,1,'send','{\"subject\":\"later\"}','scheduled',200,NULL),
                    (2,1,'send','{\"subject\":\"now\"}','sending',NULL,NULL),
                    (3,1,'send','{\"subject\":\"no\"}','failed',NULL,'refused'),
                    (4,1,'send','{\"subject\":\"maybe\"}','delivery_unknown',NULL,NULL),
                    (5,1,'send','{\"subject\":\"done\"}','delivered',NULL,NULL);",
            )
            .unwrap();
        let states = |store: &MailStore| -> Vec<_> {
            let sends = store.unsent_sends().unwrap();
            sends.iter().map(|send| (send.id, send.state)).collect()
        };
        assert_eq!(
            states(&store),
            [
                (3, SendState::Failed),
                (4, SendState::Unknown),
                (2, SendState::Sending),
                (1, SendState::Scheduled)
            ]
        );
        // What is on its way or delivered cannot be taken back or sent again.
        for id in [2, 5, 9] {
            assert_eq!(store.take_back_send(id).unwrap(), None);
            assert!(!store.retry_send(id).unwrap());
        }
        let back = store.take_back_send(3).unwrap().unwrap();
        assert_eq!(back.message.subject, "no");
        assert_eq!(back.error.as_deref(), Some("refused"));
        assert!(store.retry_send(4).unwrap());
        assert_eq!(
            states(&store),
            [
                (2, SendState::Sending),
                (4, SendState::Waiting),
                (1, SendState::Scheduled)
            ]
        );
    }

    #[test]
    fn scheduled_projection_only_lists_valid_due_times_and_does_not_modify_queue() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store.db.execute_batch(
            "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
             INSERT INTO outbox_queue(id,account_id,type,payload,status,send_at) VALUES
                (1,1,'send','{}','scheduled',200),(2,2,'send','{}','scheduled',100),
                (3,1,'send','{}','scheduled',100),(4,1,'send','{}','pending',50),
                (5,1,'send','not-json','scheduled',50),(6,1,'send','null','scheduled',50),
                (7,1,'send','{}','scheduled',NULL),(8,1,'move','{}','scheduled',50),
                (9,1,'send','{}','failed',50);"
        ).unwrap();
        store.db.pragma_update(None, "query_only", true).unwrap();
        let ids = |rows: Vec<ScheduledSendSummary>| {
            rows.into_iter().map(|row| row.id).collect::<Vec<_>>()
        };
        assert_eq!(ids(store.list_scheduled_sends(None).unwrap()), [2, 3, 1]);
        assert_eq!(ids(store.list_scheduled_sends(Some(1)).unwrap()), [3, 1]);
        assert_eq!(ids(store.list_scheduled_sends(Some(2)).unwrap()), [2]);
        assert!(store.list_scheduled_sends(Some(99)).unwrap().is_empty());
        let count: i64 = store
            .db
            .query_row("SELECT count(*) FROM outbox_queue", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 9);
    }

    #[test]
    fn release_and_recover_are_idempotent_and_keep_delivery_metadata() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store.db.execute_batch(
            "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
             INSERT INTO outbox_queue(id,account_id,type,payload,status,send_at,attempts,last_error) VALUES
                (1,1,'send','{}','scheduled',100,0,NULL),(2,2,'send','{}','scheduled',101,0,NULL),
                (3,2,'send','{}','scheduled',NULL,0,NULL),(4,1,'send','{\"fixture\":true}','sending',50,2,'fixture'),
                (5,1,'send','{}','failed',50,5,'fixture'),(6,1,'move','{}','sending',NULL,1,NULL),
                (7,2,'send','{}','pending',NULL,0,NULL),(8,1,'send','{}','scheduled',100,0,NULL);"
        ).unwrap();
        assert!(store.release_due_sends(-1).unwrap().is_empty());
        assert_eq!(store.release_due_sends(100).unwrap(), [1, 3, 8]);
        assert!(store.release_due_sends(100).unwrap().is_empty());
        assert_eq!(store.release_due_sends(101).unwrap(), [2]);
        assert_eq!(
            store.recover_interrupted_sends().unwrap(),
            RecoveredSends {
                safe_to_retry: vec![],
                delivery_unknown: vec![4],
            }
        );
        assert_eq!(
            store.recover_interrupted_sends().unwrap(),
            RecoveredSends::default()
        );
        assert_eq!(store.claim_send(1, 4).unwrap(), None);
        let mut stmt = store
            .db
            .prepare("SELECT status FROM outbox_queue ORDER BY id")
            .unwrap();
        let statuses = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            statuses,
            [
                "pending",
                "pending",
                "pending",
                "delivery_unknown",
                "failed",
                "sending",
                "pending",
                "pending"
            ]
        );
        let metadata = store
            .db
            .query_row(
                "SELECT payload, send_at, attempts, last_error FROM outbox_queue WHERE id = 4",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            metadata,
            (r#"{"fixture":true}"#.into(), 50, 2, "fixture".into())
        );
    }

    #[test]
    fn keeps_ambiguous_delivery_separate_from_confirmed_unsent_and_fences_stale_claims() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
               (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
             INSERT INTO outbox_queue(id,account_id,type,payload,status) VALUES
               (1,1,'send','{}','pending'),(2,1,'send','{}','pending'),
               (3,1,'send','{}','pending'),(4,1,'send','{}','pending'),
               (5,1,'send','{}','pending'),(6,1,'send','{}','pending'),
               (7,1,'move','{}','pending');",
            )
            .unwrap();
        assert_eq!(store.claim_send(2, 1).unwrap(), None);
        assert_eq!(store.claim_send(1, 7).unwrap(), None);
        let unarmed = store.claim_send(1, 1).unwrap().unwrap();
        let armed = store.claim_send(1, 2).unwrap().unwrap();
        assert_eq!(store.claim_send(1, 2).unwrap(), None);
        assert!(
            !store
                .record_delivery_outcome(unarmed, DeliveryOutcome::Accepted)
                .unwrap()
        );
        assert!(store.arm_send_delivery(armed).unwrap());
        assert!(!store.arm_send_delivery(armed).unwrap());
        assert!(!store.release_unsent_claim(armed).unwrap());
        assert_eq!(
            store.recover_interrupted_sends().unwrap(),
            RecoveredSends {
                safe_to_retry: vec![1],
                delivery_unknown: vec![2],
            }
        );
        let newer = store.claim_send(1, 1).unwrap().unwrap();
        assert!(!store.arm_send_delivery(unarmed).unwrap());
        assert!(store.arm_send_delivery(newer).unwrap());
        assert!(
            !store
                .record_delivery_outcome(unarmed, DeliveryOutcome::Accepted)
                .unwrap()
        );
        assert!(
            store
                .record_delivery_outcome(newer, DeliveryOutcome::Unknown)
                .unwrap()
        );
        assert_eq!(store.claim_send(1, 1).unwrap(), None);
        assert_eq!(store.claim_send(1, 2).unwrap(), None);

        let known = |id, outcome| {
            let attempt = store.claim_send(1, id).unwrap().unwrap();
            assert!(store.arm_send_delivery(attempt).unwrap());
            assert!(store.record_delivery_outcome(attempt, outcome).unwrap());
            assert!(!store.record_delivery_outcome(attempt, outcome).unwrap());
            attempt
        };
        let failed = known(3, DeliveryOutcome::ConfirmedUnsentRetryable);
        let retry = store.claim_send(1, 3).unwrap().unwrap();
        assert_ne!(failed, retry);
        assert!(store.release_unsent_claim(retry).unwrap()); // no provider action
        known(4, DeliveryOutcome::Accepted);
        known(5, DeliveryOutcome::ConfirmedUnsentPermanent);
        known(6, DeliveryOutcome::Unknown);
        for id in [1, 2, 4, 5, 6] {
            assert_eq!(store.claim_send(1, id).unwrap(), None);
        }
        assert_eq!(
            store.recover_interrupted_sends().unwrap(),
            RecoveredSends::default()
        );
    }

    #[test]
    fn reopening_a_profile_holds_a_send_if_acceptance_was_not_recorded() {
        use std::fs;
        let folder = std::env::temp_dir().join(format!(
            "nuvora-outbox-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        fs::create_dir(&folder).unwrap();
        let file = folder.join("profile.sqlite");
        {
            let store = MailStore::open_profile(&file).unwrap();
            store
                .db
                .execute_batch(
                    "INSERT INTO accounts(id, email, provider, auth_type)
                     VALUES (1, 'me@example.test', 'imap', 'password');",
                )
                .unwrap();
            for id in [1, 2] {
                let message = ComposedMessage::default();
                assert_eq!(store.queue_send(1, &message, None).unwrap(), id);
            }
            store.claim_send(1, 1).unwrap().unwrap(); // no transport permission issued
            let armed = store.claim_send(1, 2).unwrap().unwrap();
            assert!(store.arm_send_delivery(armed).unwrap());
            // Model shutdown before the acceptance acknowledgement could be
            // committed locally. This test never contacts any provider.
        }
        {
            let store = MailStore::open_profile(&file).unwrap();
            assert_eq!(
                store.recover_interrupted_sends().unwrap(),
                RecoveredSends {
                    safe_to_retry: vec![1],
                    delivery_unknown: vec![2],
                }
            );
            assert!(store.claim_send(1, 1).unwrap().is_some());
            assert_eq!(store.claim_send(1, 2).unwrap(), None);
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn state_changes_fail_on_read_only_store() {
        let store = fixture(Connection::open_in_memory().unwrap()).unwrap();
        store.db.pragma_update(None, "query_only", true).unwrap();
        assert!(store.release_due_sends(100).is_err());
        assert!(store.recover_interrupted_sends().is_err());
    }
}
