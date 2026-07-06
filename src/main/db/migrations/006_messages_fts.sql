-- Migration v6 — full-text search index over messages (#33).
--
-- An FTS5 external-content index: the searchable text still lives in `messages`
-- (no duplicated bodies), and `messages_fts` holds only the inverted index, keyed
-- 1:1 to a message by rowid = messages.id. Queried with `MATCH`, ranked by `bm25()`,
-- excerpted with `snippet()` (src/main/db/dao.ts → messages.search, #33).
--
-- unicode61 splits Cyrillic/Latin words correctly (the UI is Ukrainian); the
-- diacritic fold makes "café" match "cafe". FTS5 ships in both engines we run —
-- better-sqlite3 (prod) and node:sqlite (tests) — proven by scripts/db-smoke.mjs
-- and test/search.test.ts.

CREATE VIRTUAL TABLE messages_fts USING fts5(
  subject,
  from_name,
  from_address,
  to_addresses,
  body_text,
  content='messages',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

-- Backfill the index from every message already stored (a fresh migration runs on
-- an existing mailbox). 'rebuild' re-derives the whole index from the content table.
INSERT INTO messages_fts (messages_fts) VALUES ('rebuild');

-- Keep the index in step with `messages` — the external-content contract. Because
-- every write to messages routes through the DAO (sync, body-fetch, moves), these
-- triggers ARE the incremental indexing (#33 acceptance): no sync-engine changes.
CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts (rowid, subject, from_name, from_address, to_addresses, body_text)
  VALUES (new.id, new.subject, new.from_name, new.from_address, new.to_addresses, new.body_text);
END;

CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, subject, from_name, from_address, to_addresses, body_text)
  VALUES ('delete', old.id, old.subject, old.from_name, old.from_address, old.to_addresses, old.body_text);
END;

-- Fire only when an INDEXED column changes — a flag-only UPDATE (seen/flagged, the
-- common case: mark-read, star) touches none of these, so it skips re-indexing. The
-- lazy body-fetch (#29/#80) sets body_text, which DOES re-index the now-populated row.
CREATE TRIGGER messages_fts_au
AFTER UPDATE OF subject, from_name, from_address, to_addresses, body_text ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, subject, from_name, from_address, to_addresses, body_text)
  VALUES ('delete', old.id, old.subject, old.from_name, old.from_address, old.to_addresses, old.body_text);
  INSERT INTO messages_fts (rowid, subject, from_name, from_address, to_addresses, body_text)
  VALUES (new.id, new.subject, new.from_name, new.from_address, new.to_addresses, new.body_text);
END;
