-- Migration v1 — initial local mail store schema (#17).
--
-- Single source of truth for the baseline schema: applied at runtime via the
-- migration runner (src/main/db/migrations.ts) and exercised against a real
-- engine by scripts/db-smoke.mjs. The `schema_migrations` bookkeeping table is
-- owned by the runner, not this file.
--
-- Conventions:
--   * every table has an INTEGER PRIMARY KEY rowid alias (`id`);
--   * child rows are removed with their account/message via ON DELETE CASCADE
--     (requires `PRAGMA foreign_keys = ON`, set in src/main/db/index.ts);
--   * bookkeeping timestamps are TEXT (CURRENT_TIMESTAMP); domain instants that
--     need sorting/range scans are INTEGER epoch milliseconds set by the app.

-- Mail accounts (one per configured mailbox).
CREATE TABLE accounts (
  id           INTEGER PRIMARY KEY,
  email        TEXT    NOT NULL UNIQUE,
  display_name TEXT,
  provider     TEXT    NOT NULL,                  -- 'imap' | 'gmail' | 'outlook' | 'yahoo'
  auth_type    TEXT    NOT NULL,                  -- 'password' | 'oauth2'
  imap_host    TEXT,
  imap_port    INTEGER,
  imap_secure  INTEGER NOT NULL DEFAULT 1,
  smtp_host    TEXT,
  smtp_port    INTEGER,
  smtp_secure  INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- IMAP mailboxes/folders per account.
CREATE TABLE folders (
  id           INTEGER PRIMARY KEY,
  account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name         TEXT    NOT NULL,                  -- full IMAP path, e.g. 'INBOX/Receipts'
  role         TEXT,                              -- 'inbox'|'sent'|'drafts'|'trash'|'junk'|'archive'|NULL
  uid_validity INTEGER,                           -- IMAP UIDVALIDITY (populated by sync, #77)
  uid_next     INTEGER,
  unread_count INTEGER NOT NULL DEFAULT 0,
  total_count  INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, name)
);

-- Conversation threads (grouped messages, #81).
CREATE TABLE threads (
  id              INTEGER PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subject         TEXT,
  last_message_at INTEGER,                        -- epoch ms of newest message, for inbox sort
  message_count   INTEGER NOT NULL DEFAULT 0,
  unread_count    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Individual messages. Bodies are lazy-loaded (#80): body_fetched flips to 1
-- once body_text/body_html are populated.
CREATE TABLE messages (
  id              INTEGER PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id       INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  thread_id       INTEGER REFERENCES threads(id) ON DELETE SET NULL,
  uid             INTEGER,                        -- IMAP UID within the folder
  message_id      TEXT,                           -- RFC 5322 Message-ID header
  in_reply_to     TEXT,
  reference_ids   TEXT,                           -- space-separated Message-IDs (threading)
  subject         TEXT,
  from_name       TEXT,
  from_address    TEXT,
  to_addresses    TEXT,                           -- JSON array snapshot for display
  date            INTEGER,                        -- epoch ms (message sent date)
  seen            INTEGER NOT NULL DEFAULT 0,
  flagged         INTEGER NOT NULL DEFAULT 0,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  snippet         TEXT,                           -- short plaintext preview
  body_text       TEXT,
  body_html       TEXT,
  body_fetched    INTEGER NOT NULL DEFAULT 0,
  size            INTEGER,                        -- RFC822 size in bytes
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (folder_id, uid)
);

-- Address book, seeded from message participants (#40).
CREATE TABLE contacts (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email      TEXT    NOT NULL,
  name       TEXT,
  created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, email)
);

-- Message attachments. storage_path is NULL until the part is downloaded.
CREATE TABLE attachments (
  id         INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename   TEXT,
  mime_type  TEXT,
  size       INTEGER,
  content_id TEXT,                                -- inline reference (cid:)
  part_id    TEXT,                                -- IMAP body part id for lazy fetch
  storage_path TEXT,
  created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Outbound actions queued while offline, replayed on reconnect (#31).
CREATE TABLE outbox_queue (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type       TEXT    NOT NULL,                    -- 'send'|'move'|'delete'|'flag'
  payload    TEXT    NOT NULL,                    -- JSON operation body
  status     TEXT    NOT NULL DEFAULT 'pending',  -- 'pending'|'sending'|'failed'
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indexes: the account_id / folder_id / thread_id / date access paths from the
-- issue, plus the join/sort/lookup paths the sync engine and inbox UI rely on.
-- (uid is covered by the UNIQUE(folder_id, uid) index above.)
CREATE INDEX idx_folders_account_id      ON folders (account_id);
CREATE INDEX idx_threads_account_id      ON threads (account_id);
CREATE INDEX idx_threads_last_message_at ON threads (last_message_at);
CREATE INDEX idx_messages_account_id     ON messages (account_id);
CREATE INDEX idx_messages_folder_id      ON messages (folder_id);
CREATE INDEX idx_messages_thread_id      ON messages (thread_id);
CREATE INDEX idx_messages_date           ON messages (date);
CREATE INDEX idx_messages_message_id     ON messages (message_id);
CREATE INDEX idx_contacts_account_id     ON contacts (account_id);
CREATE INDEX idx_attachments_message_id  ON attachments (message_id);
CREATE INDEX idx_outbox_status           ON outbox_queue (status);
