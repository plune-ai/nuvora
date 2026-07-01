# Nuvora

[![CI](https://github.com/plune-ai/nuvora/actions/workflows/ci.yml/badge.svg)](https://github.com/plune-ai/nuvora/actions/workflows/ci.yml)

> Email without noise. All your accounts, calendar, and replies in one calm workspace.

**Nuvora** is a cross-platform desktop email client — a free, privacy-first,
multi-account email workspace. No ads, no tracking, no paywall on the basics.
Mail lives locally on your machine; the app is local-first by design.

> **Status:** early development (Phase 0 — foundation). The app currently boots a
> secure window and opens its local database; email features land in later phases.
> See the [roadmap](https://github.com/orgs/plune-ai/projects/4).

## Stack

- **[Electron](https://www.electronjs.org/)** + **[electron-vite](https://electron-vite.org/)** — desktop shell and build tooling
- **[React 19](https://react.dev/)** + **TypeScript** — renderer UI
- **[better-sqlite3](https://github.com/WiseLibs/better-sqlite3)** — local SQLite storage (main process)
- **[Vitest](https://vitest.dev/)** — tests · **ESLint** + **Prettier** — lint/format
- **[electron-builder](https://www.electron.build/)** — Windows / macOS / Linux installers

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

- [`docs/architecture.md`](docs/architecture.md) — processes, IPC, data & sync (high-level)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — branches, PR flow, code style
- [`CHANGELOG.md`](CHANGELOG.md) — notable changes per release

## License

See the repository for license details.
