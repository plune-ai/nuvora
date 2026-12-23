-- Migration v7 — full-text search index over attachments (#34).
--
-- Mirrors the messages FTS index (v6, #33): an FTS5 external-content index over each
-- attachment's `filename` and `mime_type`. The searchable text stays in `attachments`;
-- `attachments_fts` holds only the inverted index, keyed rowid = attachments.id. Queried
-- with MATCH, ranked by bm25() in src/main/db/dao.ts → attachments.search (#34).
--
-- Attachment rows are written eagerly from BODYSTRUCTURE during the message sweep
-- (src/main/sync/messages.ts storeEnvelopes), so the index covers every synced message —
-- not just those whose body was opened. Only the bytes (storage_path) are lazy (#80). An
-- unnamed inline cid part (signature logo) is indexed too, but attachments.search filters
-- it out (filename IS NOT NULL) so it never pollutes an attachment search.

CREATE VIRTUAL TABLE attachments_fts USING fts5(
  filename,
  mime_type,
  content='attachments',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

-- Backfill from every attachment already stored (a fresh migration runs on an existing mailbox).
INSERT INTO attachments_fts (attachments_fts) VALUES ('rebuild');

-- Keep the index in step with `attachments` — the external-content contract. Every write to
-- attachments routes through the DAO (the sweep's remove+create, the body-fetch storage_path
-- update), so these triggers ARE the incremental indexing: no sync-engine changes.
CREATE TRIGGER attachments_fts_ai AFTER INSERT ON attachments BEGIN
  INSERT INTO attachments_fts (rowid, filename, mime_type)
  VALUES (new.id, new.filename, new.mime_type);
END;

CREATE TRIGGER attachments_fts_ad AFTER DELETE ON attachments BEGIN
  INSERT INTO attachments_fts (attachments_fts, rowid, filename, mime_type)
  VALUES ('delete', old.id, old.filename, old.mime_type);
END;

-- The sweep replaces an envelope's attachment rows (DELETE + INSERT), so AI/AD already cover a
-- re-sync; this fires only when an indexed column changes in place. The body-fetch updates only
-- storage_path (not indexed), so it skips re-indexing — the same optimisation as messages_fts.
CREATE TRIGGER attachments_fts_au
AFTER UPDATE OF filename, mime_type ON attachments BEGIN
  INSERT INTO attachments_fts (attachments_fts, rowid, filename, mime_type)
  VALUES ('delete', old.id, old.filename, old.mime_type);
  INSERT INTO attachments_fts (rowid, filename, mime_type)
  VALUES (new.id, new.filename, new.mime_type);
END;
