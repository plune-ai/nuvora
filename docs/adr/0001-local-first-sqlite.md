# 0001 — Local-first storage: SQLite in the main process

**Status:** Accepted · **Details:** architecture.md → Data

## Context

Nuvora promises privacy-first, offline-capable mail with no server of ours. The
store must hold accounts, folders, messages, bodies and attachments; search must
be fast; a UI feed must read cheaply while writes land.

## Decision

One SQLite database (better-sqlite3, WAL, `foreign_keys = ON`) owned entirely by
the main process, living under the OS user-data directory. The renderer never
touches it — every read and write crosses the IPC contract. Full-text search is
FTS5 external-content tables kept in step by triggers. Migrations are versioned,
forward-only SQL steps applied in per-step transactions on every launch.

## Consequences

- No server, no sync infrastructure, no account to breach — the user's mail is a
  file on their disk they can back up (#94).
- A single writer (better-sqlite3's model) keeps the code honest; WAL keeps
  readers cheap.
- better-sqlite3 is a native addon: it is rebuilt per Electron ABI, kept out of
  the bundle, and tests exercise the DAO against `node:sqlite` instead (a
  deliberate CI gap: the real engine is smoke-tested, not unit-tested).
