-- Migration v3 — per-folder sync-state columns for initial sync (#77).
--
-- SELECT/EXAMINE during sync records a folder's IMAP sync points. UIDVALIDITY and
-- UIDNEXT already exist (001); this adds HIGHESTMODSEQ (CONDSTORE, used by #83) and
-- a resync flag set when UIDVALIDITY changes — the server renumbered the mailbox,
-- so every cached UID is void and the folder must be re-fetched from scratch (#79).
--
-- HIGHESTMODSEQ is a 64-bit unsigned modseq; stored as TEXT to avoid the precision
-- loss of a JS number / SQLite REAL. NULL when the server lacks CONDSTORE.

ALTER TABLE folders ADD COLUMN highest_modseq TEXT;
ALTER TABLE folders ADD COLUMN needs_resync   INTEGER NOT NULL DEFAULT 0;
