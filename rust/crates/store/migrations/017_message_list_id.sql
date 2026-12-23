-- Migration v17 — mailing-list identity, for the Newsletters smart lane.
--
-- `list_id` holds the bulk-sender marker a message carries: its raw `List-Id` (RFC 2919)
-- value, or its `List-Unsubscribe` (RFC 2369) value when the sender omits List-Id. Those
-- headers are what a mailing list / newsletter sets and what person-to-person mail never
-- carries, so "is this a newsletter" is exactly `list_id IS NOT NULL` — no keyword guessing,
-- no classifier, nothing about the message leaves the machine.
--
-- Stored raw rather than parsed: the lane only tests for presence, and a later one-click
-- unsubscribe needs the original value anyway. NULL means "not from a list", which is most mail.
--
-- Capture happens at the two points that already read headers, so no backfill pass exists:
--   * src/main/sync/envelopes.ts (ENVELOPE_FIELDS) — every newly fetched envelope, and every
--     incrementally synced one (src/main/sync/incremental.ts reuses the same constant);
--   * src/main/sync/bodies.ts — the lazy body parse already runs simpleParser over the full
--     source, so an already-synced older message fills its own value in as the user reads it.
-- A fresh install is therefore correct from the first sync, and an existing mailbox
-- self-heals; rows nobody ever opens and nobody re-syncs simply stay NULL.
--
-- No new table: the smoke test's table inventory is unchanged. The FTS index is untouched too
-- — `messages_fts_au` fires only `AFTER UPDATE OF` the indexed text columns (migration 006),
-- so writing `list_id` skips re-indexing entirely.

ALTER TABLE messages ADD COLUMN list_id TEXT;

-- Partial index: the Newsletters lane and its unread badge only ever look at non-NULL rows,
-- so keeping NULLs out sizes the index to the newsletter set rather than to the whole mailbox
-- (same reasoning as the v9 snooze index).
CREATE INDEX idx_messages_list_id
  ON messages (list_id)
  WHERE list_id IS NOT NULL;
