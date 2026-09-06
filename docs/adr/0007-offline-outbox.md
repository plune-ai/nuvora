# 0007 — Every action persists first: the offline outbox

**Status:** Accepted · **Details:** architecture.md → Sync / Scheduled send

## Context

Desktop mail is used on trains and in tunnels. A send that dies with the
connection is a lost message; a star that dies is a lie about state.

## Decision

Outgoing actions — sends, moves, deletes, flag and label stores — persist to a
local queue **first** and replay against the server with backoff on reconnect;
delivery failures the user must see surface in an outbox indicator. Local-only
state machines follow the same shape: snooze, scheduled send, undo send (#225,
send-later with a 10-second window) and calendar reminders are column + sweep
designs with injected clocks — no server counterpart required.

## Consequences

- The queue is the recovery mechanism: a crash loses nothing queued.
- One engine serves many verbs; undo send is a scheduled row, not new machinery.
- Best-effort operations (flag stores) reconcile through sweeps instead of
  nagging the user — a deliberate split between "must deliver" and "will settle".
