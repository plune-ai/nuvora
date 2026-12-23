-- Migration v14 — the integration catalog (#44).
--
-- #43 declared its integrations in code. This makes the table the single source of truth: the
-- built-ins are seeded into it on first run, so enabling one and adding a custom web app are the
-- same operation on the same rows, rather than "code, plus an override list somewhere else".
--
-- It has to be the database rather than a renderer store, because the *main* process builds the
-- embedded view and needs the URL and the permission list to do it.
--
-- `id` is the primary key rather than a rowid alias: it names the session partition (see
-- `partitionFor`), so it must be stable across restarts and reinstalls — an autoincrementing
-- integer would hand an app someone else's cookies after a reseed.

CREATE TABLE integrations (
  id          TEXT    PRIMARY KEY,
  name        TEXT    NOT NULL,
  url         TEXT    NOT NULL,
  icon        TEXT    NOT NULL DEFAULT '🌐',
  -- JSON array of permission names; validated against the host allow-list before use.
  permissions TEXT    NOT NULL DEFAULT '[]',
  enabled     INTEGER NOT NULL DEFAULT 1,
  -- 1 for a seeded built-in: it can be disabled but not deleted, since the seed would bring it back.
  built_in    INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_integrations_position ON integrations (position, id);
