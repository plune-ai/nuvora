# 0008 — Hand-rolled RFC 5545 subset, no iCal dependency

**Status:** Accepted · **Details:** architecture.md → The local calendar

## Context

Invitations arrive as `.ics` attachments. Full RFC 5545 (recurrence, VTIMEZONE,
alarms, free/busy) is a library-sized problem — but an email invitation carries
exactly one VEVENT, and the calendar needs its facts and participants.

## Decision

Parse the subset the inbox actually receives (UTC / TZID via the platform's own
IANA database / floating / date-only; folded lines; quoted parameters), refuse
the rest honestly ("no readable event", attachment stays downloadable), and
generate iTIP REPLY payloads with UID + SEQUENCE + PARTSTAT. No new dependency.
RRULE expansion is consciously deferred — a recurring invite imports its first
occurrence.

## Consequences

- No supply-chain surface for a format most mail will use once or twice.
- Recurring meetings under-import until RRULE lands — a recorded limitation, not
  a silent wrong answer.
- Timezone correctness leans on `Intl`, so it is as good as the platform's tz
  database and never worse than the user's own clock.
