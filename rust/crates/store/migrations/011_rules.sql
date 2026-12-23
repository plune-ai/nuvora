-- Migration v11 — inbox rules (#38).
--
-- A rule is "when a message matches these conditions, do these things to it". Both halves are
-- stored as JSON rather than normalized into condition/action tables: rules are few (tens, not
-- thousands), their shape is open-ended (each condition field has its own operators and value
-- type), and the matcher that reads them is a pure function over the parsed object — so a join
-- across three tables would buy nothing and cost a migration every time a field is added.
--
-- `account_id` NULL means "every account". `position` orders evaluation; `enabled` switches a
-- rule off without deleting it, so a user can test one without losing it.

CREATE TABLE rules (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  position    INTEGER NOT NULL DEFAULT 0,
  -- JSON array of {field, op, value}; ALL must match (AND). See src/main/mail/rules.ts.
  conditions  TEXT    NOT NULL,
  -- JSON array of {type, ...}; applied in order to a matching message.
  actions     TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The one hot read: "the enabled rules, in order" — run on every new message.
CREATE INDEX idx_rules_position ON rules (position, id);
