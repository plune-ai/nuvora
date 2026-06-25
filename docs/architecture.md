# Project structure — what lives where

Mailbird is an [electron-vite](https://electron-vite.org/) app split into the three
standard Electron processes plus a shared contract layer. This document defines the
boundaries each process owns so later work (#10 sandbox hardening, #11 IPC surface,
#19) can build on stable seams.

> Scope: this is the structural map only. README polish (#16) and ADRs (#98) live
> elsewhere.

## Processes

| Dir            | Process            | Runs in                          | Owns                                                                 |
| -------------- | ------------------ | -------------------------------- | ------------------------------------------------------------------- |
| `src/main`     | Main               | Node.js (full OS access)         | App lifecycle, `BrowserWindow`s, native APIs, `ipcMain` handlers.    |
| `src/preload`  | Preload            | Isolated bridge (no DOM, no app) | The **only** sanctioned bridge: exposes a typed `window.api` via `contextBridge`. |
| `src/renderer` | Renderer           | Chromium (DOM, React UI)         | The React UI. Talks to main **only** through `window.api`.          |
| `src/shared`   | — (compiled to all)| Both node + web targets          | Cross-process contracts (IPC channel names, shared types). No `electron`/Node/DOM imports. |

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

| Alias       | Resolves to        | Available in            |
| ----------- | ------------------ | ----------------------- |
| `@main/*`   | `src/main/*`       | main                    |
| `@preload/*`| `src/preload/*`    | preload                 |
| `@renderer/*`| `src/renderer/src/*` | renderer              |
| `@shared/*` | `src/shared/*`     | main, preload, renderer |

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
