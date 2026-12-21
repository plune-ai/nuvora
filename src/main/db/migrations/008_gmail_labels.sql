-- Migration v8 — Gmail labels (#35).
--
-- A message's Gmail labels are a property of the MESSAGE, not of a per-folder row, but the
-- store keeps messages per folder (messages.folder_id is single-valued). X-GM-LABELS is
-- message-global, so every local row of a Gmail message carries the same label set;
-- `message_labels` attaches labels to the local row we already show, so chips are a JOIN on
-- that row and no canonical message identity is needed. `labels` is the per-account catalog,
-- populated from labels seen during sync (system \-labels filtered out in the sync layer).
-- Both FKs cascade, so deleting a message (or pruning its folder, #35.3) reaps its memberships.

CREATE TABLE labels (
  id         INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,          -- user label, e.g. 'Work', 'Receipts/2026'
  created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (account_id, name)
);

CREATE TABLE message_labels (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  label_id   INTEGER NOT NULL REFERENCES labels(id)   ON DELETE CASCADE,
  PRIMARY KEY (message_id, label_id)
);

CREATE INDEX idx_message_labels_label_id ON message_labels (label_id);
