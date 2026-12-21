-- Migration v15 — the local calendar (#50).
--
-- Nuvora's own events: created by hand in the calendar, or imported from iCal
-- (.ics) attachments in the mail (#50). Google calendar events stay read-only
-- through the #45 API path and are NOT mirrored here — this table is the
-- writable native store.
--
-- `uid` is the iCal UID, the key an invite updates itself by: a later SEQUENCE
-- bump from the organizer upserts the same row. The UNIQUE index on
-- (account_id, uid) drives that upsert; SQLite treats NULLs as distinct, so a
-- UID-less import always inserts a fresh row rather than colliding.
--
-- `all_day` events store local midnight in start_ms and an EXCLUSIVE end (the
-- next day's midnight) — iCal's DTEND for VALUE=DATE is exclusive, and an
-- exclusive end makes the overlap query (`start < rangeEnd AND end >
-- rangeStart`) come out right with no special cases.
--
-- `my_rsvp` is this account's answer to an invitation ('accepted' |
-- 'tentative' | 'declined'), NULL when the event isn't an invite to us (or we
-- haven't responded). It is deliberately NOT touched when an updated invite
-- arrives — the organizer's SEQUENCE bump must not erase what we already
-- answered. `status` is the event's own state as the organizer set it.
--
-- Reminders ride the snooze pattern (#36): `remind_at` (epoch ms) schedules one
-- OS notification, `reminded` marks it fired so the sweep never repeats. The
-- partial index keeps the sweep proportional to pending reminders.

CREATE TABLE calendar_events (
  id              INTEGER PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  uid             TEXT,
  sequence        INTEGER NOT NULL DEFAULT 0,
  title           TEXT    NOT NULL,
  description     TEXT,
  location        TEXT,
  start_ms        INTEGER NOT NULL,
  end_ms          INTEGER NOT NULL,
  all_day         INTEGER NOT NULL DEFAULT 0,
  status          TEXT    NOT NULL DEFAULT 'confirmed',
  organizer_email TEXT,
  organizer_name  TEXT,
  -- JSON array of { email, name, partStat }.
  attendees       TEXT    NOT NULL DEFAULT '[]',
  my_rsvp         TEXT,
  remind_at       INTEGER,
  reminded        INTEGER NOT NULL DEFAULT 0,
  -- The message the invite came from, for "open the invitation" — SET NULL so
  -- deleting the mail keeps the calendar entry it created.
  message_id      INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_calendar_events_range ON calendar_events (start_ms, end_ms);
CREATE UNIQUE INDEX idx_calendar_events_account_uid ON calendar_events (account_id, uid);
CREATE INDEX idx_calendar_events_reminders
  ON calendar_events (remind_at)
  WHERE remind_at IS NOT NULL AND reminded = 0;
