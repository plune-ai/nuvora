-- Programs that a person lets read the mail. The key itself is not here, only its SHA-256.
CREATE TABLE agents (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  used_at INTEGER
);

-- What each may see. A row goes with its account: the number of a deleted one is given out again.
CREATE TABLE agent_accounts (
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, account_id)
) WITHOUT ROWID;
