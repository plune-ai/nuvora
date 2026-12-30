-- What an agent may do: `read`, or `organize` as well.
ALTER TABLE agents ADD COLUMN rights TEXT NOT NULL DEFAULT 'read';

-- What agents did. The name stays when the agent is removed.
CREATE TABLE agent_log (
  id INTEGER PRIMARY KEY,
  agent TEXT NOT NULL,
  at INTEGER NOT NULL,              -- epoch ms
  deed TEXT NOT NULL,               -- JSON
  before TEXT,                      -- JSON: how the changed messages were; NULL for reading
  undone INTEGER NOT NULL DEFAULT 0
);
