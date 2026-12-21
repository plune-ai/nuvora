# 0010 — Rust core: what to reuse from Hyperbox (GPL-3.0-or-later)

**Status:** Proposed (spike outcome for #337, 2026-12-21)
**Related:** ADR 0009 (GPL-3.0-or-later), `docs/analysis/2026-12-21-hyperbox-investigation-and-opensource-plan.md`

## Context

With GPL-3.0-or-later chosen, Hyperbox (`daedlock/hyperbox`, GPL-3.0-or-later)
code may legally be adapted with attribution and GPL compliance. The question is
which crates actually help versus which would drag in a different schema,
domain model and UI stack and break Nuvora's existing contract:

- Nuvora must keep its shipped SQLite schema (migrations 001–016) and existing
  React UI contract as the behavioural authority (`docs/rust-migration.md`).
- The current Rust branch is a small offline preview (~4k lines) that already
  passes schema/parity/loopback tests — a good base, not a blank sheet.
- Hyperbox is 31 crates, ~285k lines of Rust + 731 QML files, built around its
  own `hyperbox-core` model and Qt/QML UI (`cxx-qt`, litehtml GPU renderer).

## Assessment per Hyperbox crate

| Hyperbox crate                                                                                                            | Reuse?                                                 | Why                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ical` (14.5k)                                                                                                            | **Candidate to adapt**                                 | Pure parse/build/recurrence/timezones, no network/store/Qt. Fills a real gap in Nuvora (current Electron iCal is a hand-rolled subset). Keep attribution.                                                                                 |
| `mime` (3.9k)                                                                                                             | **Evaluate**                                           | RFC 5322 parsing, automated-message heuristics, draft building. Small and Qt-free; check coupling to `hyperbox-core` types.                                                                                                               |
| `auth` (6.3k)                                                                                                             | **Evaluate**                                           | Google OAuth PKCE loopback + Secret Service keyring. Keyring backend is Linux-specific; Nuvora needs Windows/macOS too. Useful reference for flows/tests, possibly adapt parts.                                                           |
| `net` (1.4k)                                                                                                              | **Evaluate**                                           | Shared transport, limiter, backoff, gate — small and Qt-free, good policy reference.                                                                                                                                                      |
| `ai` (5.3k)                                                                                                               | **Candidate to adapt**                                 | Local agent drivers (Claude Code, Codex, ACP), streaming, limits, JSON-schema answers. Qt-free; Nuvora wants the same capability for "agent parses mail / reminders".                                                                     |
| `mcp` (5.8k)                                                                                                              | **Candidate to adapt (tools layer must be rewritten)** | Stdio MCP server, access matrix, activity log, undo, approval semantics. Tool implementations are wired to Hyperbox commands; Nuvora's must call Nuvora commands.                                                                         |
| `providers` (3.5k)                                                                                                        | **Evaluate**                                           | Provider profiles + autoconfig ladder. Nuvora already has bundled providers + Thunderbird ISPDB; compare data before adopting.                                                                                                            |
| `caldav` (7.9k), `graph` (12.6k), `gmail` (9.8k), `jmap` (5.4k)                                                           | **Later / reference**                                  | Valuable protocol backends, but coupled to Hyperbox's backend traits and data model. Revisit after Nuvora's core traits exist, or when implementing Mailbird parity (calendar/Graph).                                                     |
| `imap` (14.7k), `sync` (31.4k)                                                                                            | **Reference, not wholesale reuse**                     | Built around Hyperbox's store/action queue and schema. Nuvora must preserve its own schema and message/thread semantics; mine their tests, IDLE/CONDSTORE/QRESYNC edge cases and crash-safety patterns, implement against Nuvora's store. |
| `store` (17.1k), `core` (4.7k)                                                                                            | **Do not reuse**                                       | Different schema/domain model; Nuvora's migrations 001–016 are the schema authority. Take ideas (FTS/threading/command-undo) only.                                                                                                        |
| `tokens`, `ui`, `app`, `render`, `desktop`                                                                                | **Not now**                                            | Qt/QML + cxx-qt + Qt scene graph. Only relevant if E6 picks Qt/QML; `render` depends on Qt. `litehtml` itself is BSD-3 and may be used independently later.                                                                               |
| `conformance` (23.4k)                                                                                                     | **Concept yes, code maybe**                            | Fakes for IMAP/SMTP/Gmail/CalDAV/Graph/JMAP + failing store are exactly the test strategy Nuvora needs; check trait coupling before adapting.                                                                                             |
| `spell` (0.8k), `keymap` (3.1k), `avatars` (1.4k), `signature` (6.7k), `booking`, `analytics`, `crash`, `migrate`, `demo` | **Optional**                                           | Small/independent pieces; take per-need (e.g. Hunspell spell suggestions, signature sanitizer ideas).                                                                                                                                     |

## Decision

1. **Selective reuse, not a fork.** Adopt self-contained Qt-free leaf crates
   where they clearly save time (`ical` first; then evaluate `mime`, `ai`,
   `mcp` patterns, `net`, `auth` parts) via a time-boxed spike per crate:
   check dependency closure, fit to Nuvora types, license notices.
2. **Own implementation for the Nuvora spine:** `store`, `sync` manager,
   command/action model, outbox wiring, React/Tauri contract. Preserve
   migrations 001–016 and parity tests.
3. **Attribution policy:** every adapted Hyperbox file gets its original
   copyright header; add `NOTICE` listing files/crates and their origin; the
   combined work stays GPL-3.0-or-later (ADR 0009). Do not paste code without
   a tracked origin.
4. **No Qt/QML dependency** in the Rust core; UI stack decision stays in E6.
5. Next concrete step: spike `hyperbox-ical` adaptation (or clean-room port
   guided by its tests) as part of the calendar task (#352), and record the
   outcome in this ADR.

## Consequences

- Fastest path to robust calendar/iCal and AI-agent pieces without waiting to
  reinvent them; the risky, Nuvora-specific spine (schema/sync/UI contract)
  stays under our control.
- GPL obligations become concrete: `NOTICE` file, preserved headers, published
  sources, and `cargo deny` license checks in CI (#347).
- Any Hyperbox code must be reviewed for its own dependencies' licenses and
  for coupling to `hyperbox-core` before adoption; a spike can still conclude
  "implement ourselves" when the adaptation cost exceeds the gain.
