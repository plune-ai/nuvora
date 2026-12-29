-- "Remind me if there is no reply" (#363). By Message-ID, because a reminder can be set while the
-- message is still being written, before its copy in Sent has a row here.
CREATE TABLE follow_ups (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  remind_at  INTEGER NOT NULL,            -- epoch milliseconds
  due        INTEGER NOT NULL DEFAULT 0,  -- 1 = the time came and nobody had replied
  PRIMARY KEY (account_id, message_id)
) WITHOUT ROWID;

-- The local day of the last summary, so that a restart does not show it again.
ALTER TABLE settings ADD COLUMN summarized_on TEXT;
