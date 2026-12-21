# Nuvora

[![CI](https://github.com/plune-ai/nuvora/actions/workflows/ci.yml/badge.svg)](https://github.com/plune-ai/nuvora/actions/workflows/ci.yml)

> Email without noise. All your accounts, calendar, and replies in one calm workspace.

**Nuvora** is a cross-platform desktop email client — a free, privacy-first,
multi-account email workspace. No ads, no tracking, no paywall on the basics.
Mail lives locally on your machine; the app is local-first by design.

## What's inside

- **Accounts** — Google (OAuth 2.0 + PKCE), Microsoft (MSAL), or manual
  IMAP/SMTP with automatic server detection (bundled providers + Thunderbird
  ISPDB fallback). Credentials are encrypted with the OS keychain
  (`safeStorage`) and never stored in plaintext.
- **Sync** — initial sync with progress and resume, incremental updates
  (CONDSTORE / QRESYNC), and live push via IMAP IDLE. Works offline: sends,
  moves and flag changes queue in a local outbox and replay on reconnect.
- **Mail** — unified inbox across accounts, threaded reading with sandboxed
  HTML, full-text search (SQLite FTS5) plus attachment search with inline
  preview, Gmail labels, custom folders, inbox rules, snooze, scheduled send,
  signatures, inline and quick replies, contact manager with auto-collection,
  and configurable keyboard shortcuts.
- **Calendar** — a local calendar with day/week/month views, event editing and
  reminders; iCal (.ics) invitations from the mail open as cards you can accept,
  tentatively accept or decline (an iTIP reply goes to the organizer through the
  offline outbox). A Google account's events merge in read-only.
- **Apps** — Slack, Telegram, WhatsApp, Asana, Todoist and Trello embed beside
  the mail, each in its own persistent session (a login survives a restart;
  cookies never cross apps or the mail session), with unread badges and support
  for adding your own web apps.

## Status

Actively developed — the core mail experience (Phases 0–3 of the
[roadmap](https://github.com/orgs/plune-ai/projects/4)) is working on real
accounts; polish, theming and release engineering (signing, auto-update,
installers) are next. There are no releases yet.

## Stack

- **[Electron](https://www.electronjs.org/)** + **[electron-vite](https://electron-vite.org/)** — desktop shell and build tooling
- **[React 19](https://react.dev/)** + **TypeScript** — renderer UI
- **[better-sqlite3](https://github.com/WiseLibs/better-sqlite3)** — local SQLite storage (main process)
- **[imapflow](https://github.com/postalsys/imapflow)** / **[nodemailer](https://nodemailer.com/)** / **[mailparser](https://github.com/nodemailer/mailparser)** — IMAP/SMTP/MIME
- **[Vitest](https://vitest.dev/)** — tests · **ESLint** + **Prettier** — lint/format
- **[electron-builder](https://electron.build/)** — Windows / macOS / Linux installers

## Requirements

- **Node.js 22** (matches CI) and npm
- Platform build toolchain for the native `better-sqlite3` addon (rebuilt on install):
  - **Windows:** Visual Studio Build Tools (C++)
  - **macOS:** Xcode Command Line Tools
  - **Linux:** `build-essential` / `python3`

## Getting started

```sh
npm install        # installs deps and rebuilds better-sqlite3 for Electron (postinstall)
npm run dev        # start the app with hot reload
```

Manual IMAP/SMTP accounts work with no further setup. For Google/Microsoft
sign-in, supply OAuth client IDs via the environment — see
[`docs/architecture.md`](docs/architecture.md) (Google: `GOOGLE_OAUTH_CLIENT_ID`;
Microsoft: `MICROSOFT_OAUTH_CLIENT_ID`) and the Google Calendar/Drive APIs
enabled on the same project for the calendar and Drive features.

## Common scripts

| Script                                            | What it does                                           |
| ------------------------------------------------- | ------------------------------------------------------ |
| `npm run dev`                                     | Run the app in development with HMR                    |
| `npm start`                                       | Preview a production build locally                     |
| `npm run build`                                   | Typecheck + build the app bundle                       |
| `npm test`                                        | Run the Vitest suite once                              |
| `npm run lint`                                    | ESLint over the repo                                   |
| `npm run format`                                  | Prettier write over the repo                           |
| `npm run typecheck`                               | TypeScript checks (node + web projects)                |
| `npm run smoke:db`                                | Open the SQLite engine under Electron as a smoke check |
| `npm run build:win` / `build:mac` / `build:linux` | Build an installer for that OS                         |

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — processes, IPC, data & sync:
  the normative map of how the app works, updated with each feature
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — branches, PR flow, code style
- [`CHANGELOG.md`](CHANGELOG.md) — notable changes per release

## Contributing

Nuvora is a community project — issues, ideas and pull requests are welcome.
The codebase is moving to Rust; see [`docs/analysis/2026-12-21-hyperbox-investigation-and-opensource-plan.md`](docs/analysis/2026-12-21-hyperbox-investigation-and-opensource-plan.md)
for the current state and roadmap, and [`CONTRIBUTING.md`](CONTRIBUTING.md) for
the workflow. By contributing you agree that your changes are licensed under
GPL-3.0-or-later.

## Support

Nuvora is free for everyone, forever — no ads, no tracking, no paid edition.
If you want to support the project, donations are accepted via
[Donatello](https://donatello.to/) (page link to be added).

## License

[GNU General Public License v3.0 or later](LICENSE) — free to use, study, share
and improve, including for commercial purposes. If you build on Nuvora, keep
the same license and preserve the copyright notices.
