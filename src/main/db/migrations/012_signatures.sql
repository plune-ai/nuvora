-- Migration v12 — mail signatures (#39).
--
-- Several signatures per account, one of them the default that a new message starts with.
--
-- Both forms are stored, not derived: `body_html` is what the editor produces, `body_text` its
-- plain-text counterpart. A message goes out as multipart (see src/renderer/src/inbox/compose.ts),
-- so a plain-text reader gets the text form rather than stripped tags — and deriving one from the
-- other at send time would either lose the author's line breaks or leave markup in the text part.
--
-- `is_default` is a plain flag rather than a per-account foreign key on `accounts`: the invariant
-- ("at most one default per account") is enforced where defaults are set, and this keeps the
-- accounts table out of a feature it doesn't otherwise know about.

CREATE TABLE signatures (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  body_html   TEXT    NOT NULL DEFAULT '',
  body_text   TEXT    NOT NULL DEFAULT '',
  is_default  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The two reads: every signature of an account (the picker) and its default (a new compose).
CREATE INDEX idx_signatures_account ON signatures (account_id, is_default);
