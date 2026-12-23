-- Migration v10 — scheduled send (#37).
--
-- `send_at` is the epoch-ms moment a queued message should go out; NULL means "now", which
-- is every row the outbox has written so far (#31/#32/#35 enqueue for immediate delivery).
--
-- A scheduled row is stored with `status = 'scheduled'` rather than `'pending'`, which keeps
-- it out of `drain()` entirely — including the "anything still pending → arm a backoff retry"
-- check at the end of a drain, which would otherwise keep a retry timer armed for a message
-- due next week. The scheduler flips it to `'pending'` once due and lets the existing delivery
-- path take over from there (src/main/mail/outbox.ts → sweepScheduled).
--
-- No new table: the smoke test's table inventory is unchanged.

ALTER TABLE outbox_queue ADD COLUMN send_at INTEGER;

-- Partial index over the scheduled set only: the hot read is "what's due now", run every 30s,
-- and the Scheduled view lists the same rows in the same order.
CREATE INDEX idx_outbox_send_at
  ON outbox_queue (send_at)
  WHERE send_at IS NOT NULL;
