# Project structure — what lives where

Nuvora is an [electron-vite](https://electron-vite.org/) app split into the three
standard Electron processes plus a shared contract layer. This document defines the
boundaries each process owns so later work (#10 sandbox hardening, #11 IPC surface,
#19) can build on stable seams.

> Scope: this is the structural map only. README polish (#16) and ADRs (#98) live
> elsewhere.

## Processes

| Dir            | Process             | Runs in                          | Owns                                                                                       |
| -------------- | ------------------- | -------------------------------- | ------------------------------------------------------------------------------------------ |
| `src/main`     | Main                | Node.js (full OS access)         | App lifecycle, `BrowserWindow`s, native APIs, `ipcMain` handlers.                          |
| `src/preload`  | Preload             | Isolated bridge (no DOM, no app) | The **only** sanctioned bridge: exposes a typed `window.api` via `contextBridge`.          |
| `src/renderer` | Renderer            | Chromium (DOM, React UI)         | The React UI. Talks to main **only** through `window.api`.                                 |
| `src/shared`   | — (compiled to all) | Both node + web targets          | Cross-process contracts (IPC channel names, shared types). No `electron`/Node/DOM imports. |

### Boundaries

- **Renderer never reaches into main or Node directly.** It uses `window.api`
  (the preload bridge). Aliases enforce this at build time: the renderer build can
  resolve `@renderer` and `@shared`, but **not** `@main` / `@preload`.
- **Preload stays thin.** It only wires renderer-facing calls to IPC; no business
  logic. Today it is essentially a stub (`ping`) and grows in #10/#11.
- **`src/shared` is isomorphic.** It is compiled into every target, so it must not
  import `electron`, Node or DOM globals — only plain types and constants.

## Path aliases

Aliases are declared in **two** places that must stay in sync:

- `electron.vite.config.ts` → `resolve.alias` (scoped per process for runtime/build)
- `tsconfig.node.json` (main + preload) and `tsconfig.web.json` (renderer) →
  `compilerOptions.paths` (for the type checker)

| Alias         | Resolves to          | Available in            |
| ------------- | -------------------- | ----------------------- |
| `@main/*`     | `src/main/*`         | main                    |
| `@preload/*`  | `src/preload/*`      | preload                 |
| `@renderer/*` | `src/renderer/src/*` | renderer                |
| `@shared/*`   | `src/shared/*`       | main, preload, renderer |

## Communication flow

The renderer never speaks IPC directly — it calls the typed bridge, which uses a
channel name from the shared contract:

```
renderer  window.api.ping()
   │            (src/renderer/src/App.tsx)
   ▼
preload   ipcRenderer.send(IpcChannel.Ping)
   │            (src/preload/index.ts → @shared/ipc)
   ▼
main      ipcMain.on(IpcChannel.Ping, …)
                (src/main/index.ts → @shared/ipc)
```

`IpcChannel` (in `src/shared/ipc.ts`) is the single source of truth for channel
names, so all three processes stay in sync.

## Data (local database)

Nuvora is **local-first**: mail is stored on disk in a single SQLite database,
owned entirely by the **main** process via [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3).
The renderer never touches the database directly — it reads and writes through
IPC, so all persistence stays behind the process boundary.

- **Engine** (`src/main/db`, #11) — opens one connection under the OS `userData`
  dir (`mailbird.db`) with WAL journaling (readers don't block the single writer),
  and owns its lifecycle (`initDatabase` / `closeDatabase`). This layer is the
  engine only — no schema, migrations, or queries.
- **Schema + migrations** (#17 / #87) — versioned tables for
  `accounts` / `folders` / `messages` / `threads` / `attachments`.
- **DAO** (#18) — the typed data-access layer the rest of main calls; IPC handlers
  go through the DAO, never raw SQL.

`better-sqlite3` is a native addon: it is rebuilt against Electron's ABI on
install (`@electron/rebuild` in `postinstall`), kept out of the bundle
(`externalizeDepsPlugin`), and must only ever be imported from the main process.

## Sync (planned)

Email sync is a Phase 1 concern (epic #2) and does not exist yet; this is the
intended high-level shape so the seams above are built to fit it.

A **sync engine** in the main process keeps the local database in step with each
account's IMAP server:

- **Initial sync** (#26) — SELECT each folder, page through envelopes, parse and
  upsert into the DB, lazy-load message bodies, and group messages into threads.
- **Incremental sync** (#27) — pull only changes since the last state
  (CONDSTORE / QRESYNC) and receive new mail pushed in real time via **IMAP IDLE**.
- **Outbox** (#31) — outgoing actions (send, move, delete) are queued locally and
  replayed to the server, so the client works offline and reconciles on reconnect.

Sync runs entirely in main; progress and new-mail events reach the renderer over
push IPC channels (#89), and the UI reads the resulting state from the database
through the DAO.

## Packaging

`electron-builder.yml` configures installers for three platforms: Windows
`nsis`, macOS `dmg`, Linux `AppImage`. App identity is `appId: ai.plune.mailbird`
/ `productName: Mailbird`; icons come from `build/icon.{ico,icns,png}`
(`directories.buildResources: build`). The installer identity strings still carry
the scaffold name (`ai.plune.mailbird` / `Mailbird`); renaming them to Nuvora is a
release-time change (touches app identity / code signing) tracked separately.

Scripts:

| script                                            | what it does                                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `npm run pack`                                    | `electron-vite build` + `electron-builder --dir` (unpacked app for the current OS, no installer)      |
| `npm run smoke:pack`                              | `pack`, then `scripts/pack-smoke.mjs` asserts the app executable and the unpacked native binary exist |
| `npm run build:win` / `build:mac` / `build:linux` | full installer for that platform                                                                      |

The `better-sqlite3` native addon (#11) is rebuilt against Electron's ABI by
`@electron/rebuild` in `postinstall`, so electron-builder's own rebuild is off
(`npmRebuild: false`). The `.node` binary is excluded from the asar archive
(`asarUnpack`) — code inside an asar cannot `dlopen` a native addon — and ends up
at `resources/app.asar.unpacked/node_modules/better-sqlite3/…`.

Each OS only builds its own installers locally; the full Win/macOS/Linux matrix
runs in CI (#13). Builds are **unsigned** — Windows Authenticode and Apple
notarization need secrets and are a follow-up.
