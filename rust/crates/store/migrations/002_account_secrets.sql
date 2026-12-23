-- Migration v2 — per-account encrypted secret store (#24).
--
-- One row per account holding the safeStorage ciphertext of the credential blob
-- (IMAP/SMTP password or the OAuth token bundle). The decryption key lives in the
-- OS keychain, never here. account_id is the PRIMARY KEY (1:1 with accounts) and
-- an INTEGER PRIMARY KEY rowid alias, so writes upsert and deletes cascade with
-- the parent account (requires PRAGMA foreign_keys = ON, set in db/index.ts).
CREATE TABLE account_secrets (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  ciphertext BLOB    NOT NULL,
  updated_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
