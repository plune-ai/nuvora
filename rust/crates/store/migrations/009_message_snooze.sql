-- Migration v9 — message snooze (#36).
--
-- `snooze_until` holds the epoch-ms moment a snoozed message should come back to the
-- inbox; NULL means "not snoozed", which is every message until a user snoozes one.
-- Snooze is a LOCAL-ONLY feature: IMAP has no equivalent, so nothing here is mirrored
-- to the server and no outbox change type backs it (unlike flags/moves/labels).
--
-- The inbox feed hides a row while this is non-NULL (src/main/db/dao.ts → listInbox);
-- the scheduler (src/main/mail/snooze.ts → sweep) clears it once due, which is what
-- makes the message reappear. So the column is the whole state machine: set = hidden,
-- NULL = visible.
--
-- No new table: the smoke test's table inventory is unchanged. The FTS index is not
-- touched either — `messages_fts_au` fires only `AFTER UPDATE OF` the indexed text
-- columns (migration 006), so writing `snooze_until` skips re-indexing entirely.

ALTER TABLE messages ADD COLUMN snooze_until INTEGER;

-- Partial index: the two hot reads are "what's due now" (the 30s sweep) and "the
-- Snoozed view", both of which only ever look at non-NULL rows. Keeping NULLs out
-- means the index stays proportional to the snoozed set, not the whole mailbox.
CREATE INDEX idx_messages_snooze_until
  ON messages (snooze_until)
  WHERE snooze_until IS NOT NULL;
