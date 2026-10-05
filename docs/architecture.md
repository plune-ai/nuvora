# Project structure — what lives where

> The _why_ behind the load-bearing decisions is recorded as ADRs in
> [`docs/adr/`](./adr/) — storage, the IPC boundary, secrets, OAuth, embedded-app
> isolation, sandboxed HTML, the offline outbox, iCal. This document stays the
> normative _how-it-works_ map.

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
| `src/preload`  | Preload             | Isolated bridge (no DOM, no app) | The **only** sanctioned bridge: exposes a typed `window.mailAPI` via `contextBridge`.      |
| `src/renderer` | Renderer            | Chromium (DOM, React UI)         | The React UI. Talks to main **only** through `window.mailAPI`.                             |
| `src/shared`   | — (compiled to all) | Both node + web targets          | Cross-process contracts (IPC channel names, shared types). No `electron`/Node/DOM imports. |

### Boundaries

- **Renderer never reaches into main or Node directly.** It uses `window.mailAPI`
  (the preload bridge). Aliases enforce this at build time: the renderer build can
  resolve `@renderer` and `@shared`, but **not** `@main` / `@preload`.
- **Preload stays thin.** It only wires renderer-facing calls to IPC; no business
  logic. Request/response goes through `invoke`; push events are exposed as a generic
  `on(channel, listener)` subscription — restricted to the `IpcEventChannels` allow-list,
  with `onMailNew` kept as an alias — and it grows as feature channels land.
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

The renderer never speaks IPC directly — it calls the typed `window.mailAPI`
bridge, which references channel names from the shared contract. Two directions:

**Request/response** — renderer asks, main answers (`invoke` ⇄ `handle`):

```
renderer  window.mailAPI.getInfo()
   │            (src/renderer/src/App.tsx)
   ▼
preload   ipcRenderer.invoke(IpcChannel.GetInfo)
   │            (src/preload/index.ts → @shared/ipc)
   ▼
main      ipcMain.handle(IpcChannel.GetInfo, …) ⟶ Promise<AppInfo>
                (src/main/ipc.ts → @shared/ipc)
```

**Push** — main notifies, renderer subscribes (`webContents.send` ⇄ `on`):

```
main      emitToWindow(win, IpcChannel.MailNew, …)  →  webContents.send
   │            (src/main/ipc.ts)
   ▼
preload   ipcRenderer.on(channel, …)  ⟶  window.mailAPI.on(channel, cb)
                (src/preload/index.ts → @shared/ipc)
```

Push channels today: `mail:new`, `mail:flags`, `sync:progress`, `sync:connection`
(#89). The renderer subscribes with the `useIpcEvent(channel, handler, { throttleMs })`
hook (`src/renderer/src/hooks/`), which unsubscribes on unmount and can throttle
high-frequency channels (leading+trailing, latest wins) so bursts don't overwhelm
re-renders. `onMailNew` remains a thin alias of `on(IpcChannel.MailNew, …)`.

`IpcChannel` (in `src/shared/ipc.ts`) is the single source of truth for channel
names; `IpcRequestMap` / `IpcEventMap` there type each channel's request/response
and push payloads, so all three processes stay in sync. A compile-time guard
(`IpcChannelsAreTyped`) fails `npm run typecheck` if a channel is added to the
registry without a matching map entry, so new channels can't skip the contract.

Request/response goes through typed wrappers rather than raw Electron calls
(#88): `handleIpc(ipcMain, channel, handler)` on the main side and `invokeIpc` in
the preload bridge both take their request/response types from `IpcRequestMap`, so
a channel/payload mismatch is a compile error. Any error a handler _throws_ (a bug,
a downstream failure) is normalized to a uniform `IpcError` envelope
(`{ code, message, details? }`) — serialized on the way out and decoded back on the
renderer side — so callers always catch the same shape. This is distinct from a
channel's own _expected_ failure results (e.g. `AddAccountResult`'s
`{ ok: false, code: 'DUPLICATE' }`), which are ordinary resolved data, not errors.

## Data (local database)

Nuvora is **local-first**: mail is stored on disk in a single SQLite database,
owned entirely by the **main** process via [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3).
The renderer never touches the database directly — it reads and writes through
IPC, so all persistence stays behind the process boundary.

- **Engine** (`src/main/db`, #11) — opens one connection under the OS `userData`
  dir (`mailbird.db`) with WAL journaling (readers don't block the single writer)
  and `foreign_keys = ON` (so `ON DELETE CASCADE` fires), and owns its lifecycle
  (`initDatabase` / `closeDatabase`).
- **Schema + migrations** (#17) — versioned tables applied on startup by the
  migration runner (see below).
- **DAO** (`src/main/db/dao.ts`, #18) — the typed data-access layer the rest of
  main calls; IPC handlers go through the DAO, never raw SQL.

`better-sqlite3` is a native addon: it is rebuilt against Electron's ABI on
install (`@electron/rebuild` in `postinstall`), kept out of the bundle
(`externalizeDepsPlugin`), and must only ever be imported from the main process.

### DAO

`createDao(db)` binds one connection and returns a per-entity API
(`dao.accounts`, `dao.folders`, `dao.messages`, …), each exposing
`create` / `get` / `update` / `remove` plus the finders for its natural access
paths (`getByEmail`, `listByAccount`, `listByFolder`, `listByStatus`, …). Typed
row and `New*` models live in `src/main/db/models.ts`; the generic
create/get/update/delete primitives in `src/main/db/crud.ts`.

- **Parameterised, always** — values are bound (`?`), never interpolated. Table
  and column identifiers are interpolated but only ever come from the DAO's typed
  models. The DAO trusts its inputs; **untrusted (renderer) data must be
  validated at the IPC boundary (#19) before it reaches the DAO.**
- **Transactions** — `dao.transaction(fn)` runs a set of writes atomically
  (`BEGIN` / `COMMIT`, rollback on throw). It is single-level, not reentrant.
- **Testing** — the native driver can't load under Vitest, so the DAO is written
  to the SQL subset shared with Node's built-in `node:sqlite`, and
  `test/dao.test.ts` exercises real CRUD/cascade/transaction behaviour against an
  in-memory `node:sqlite` seeded from the shipped migration SQL. (Node 22 keeps
  `node:sqlite` behind `--experimental-sqlite`, passed via `vitest.config.ts`.)

### Schema (v1)

```mermaid
erDiagram
  accounts     ||--o{ folders      : has
  accounts     ||--o{ threads      : has
  accounts     ||--o{ messages     : has
  accounts     ||--o{ contacts     : has
  accounts     ||--o{ outbox_queue : queues
  folders      ||--o{ messages     : contains
  threads      ||--o{ messages     : groups
  messages     ||--o{ attachments  : has

  accounts {
    integer id PK
    text    email UK
    text    provider
    text    auth_type
  }
  folders {
    integer id PK
    integer account_id FK
    text    name
    integer uid_validity
  }
  threads {
    integer id PK
    integer account_id FK
    integer last_message_at
  }
  messages {
    integer id PK
    integer account_id FK
    integer folder_id FK
    integer thread_id FK
    integer uid
    text    message_id
    integer date
    integer seen
  }
  contacts {
    integer id PK
    integer account_id FK
    text    email
  }
  attachments {
    integer id PK
    integer message_id FK
    text    filename
    text    storage_path
  }
  outbox_queue {
    integer id PK
    integer account_id FK
    text    type
    text    status
  }
```

Deleting an account cascades to all of its folders, threads, messages, contacts
and queued actions; deleting a message cascades to its attachments. The full
column set and indexes live in `src/main/db/migrations/001_init.sql`.

### Migrations

Schema changes are versioned, forward-only SQL steps in `src/main/db/migrations.ts`.
On startup `initDatabase()` calls `runMigrations()`, which:

- creates the `schema_migrations` bookkeeping table if absent;
- applies every migration whose version is newer than the recorded one, in
  ascending order, **each in its own transaction** — a failing step rolls back
  whole and aborts the run, so the database is never left half-migrated;
- is idempotent, so it is safe to run on every launch.

**Adding a migration:**

1. Add a new `.sql` file under `src/main/db/migrations/` (e.g. `002_<slug>.sql`)
   with the schema change. Never edit a shipped migration or `001_init.sql`.
2. Import it (`?raw`) in `src/main/db/migrations.ts` and append an entry to the
   `MIGRATIONS` array with the next version number and a short `name`.
3. Add the filename to the migration list in `scripts/db-smoke.mjs` — that loop is the only
   place the DDL runs against the real (better-sqlite3) engine. If it adds a table, extend
   `expectedTables` there too.

The runner is unit-tested in `test/migrations.test.ts` (ordering, skip-applied,
rollback); the real DDL is applied against the engine by `npm run smoke:db`.

### Full-text search (#33)

Search runs on an FTS5 **external-content** index, `messages_fts` (migration v6),
mirroring each message's `subject`, `from_name`, `from_address`, `to_addresses` and
`body_text`. External content means the searchable text is not duplicated — the
virtual table holds only the inverted index, keyed to a message by
`rowid = messages.id`. Three triggers (`AFTER INSERT / UPDATE / DELETE ON messages`)
keep it in step, so indexing rides the existing sync and body-fetch writes with no
sync-engine changes; the `UPDATE` trigger fires only when an indexed column changes,
so a flag-only write (mark-read, star) skips re-indexing.

`dao.messages.search()` runs the query. `buildMatchQuery` (`src/main/mail/search.ts`)
turns raw user text into a safe FTS5 `MATCH` expression — each term quoted and
prefixed — so operators or quotes in the input can't inject FTS syntax or raise a
syntax error (an all-punctuation query simply matches nothing). Hits are ranked by
`bm25()` and returned with a `<mark>`-highlighted `snippet()`, narrowed by optional
account / folder / date-range / attachment filters (bound params). The `mail:search`
IPC exposes it.

The inbox drives it: a non-blank query in the header search box switches the feed to
results (the same virtualized `MessageList`, since a hit is just an `InboxMessage` plus
a `highlight`), with a filter bar for account / folder / date range / attachments.
`src/renderer/src/inbox/search.ts` holds the pure pieces — `buildFilters` maps the form
to the IPC filters (blank fields omitted, dates to an inclusive local-day ms window), and
`splitHighlight` splits the `snippet()` excerpt into plain / matched runs the row renders
as React text nodes and `<mark>`. That last part is a security boundary: the excerpt is
**not** HTML-escaped by FTS5, so it is never fed to `dangerouslySetInnerHTML` — React
escapes each run, so a subject like `<img onerror=…>` renders as text. Results are a
read-only snapshot (triage / multi-select are off; re-running the query refreshes them).

### Attachment search (#34)

A second FTS5 external-content index, `attachments_fts` (migration v7), mirrors each
attachment's `filename` and `mime_type`, keyed `rowid = attachments.id`. The same
trigger pattern as `messages_fts` (`AFTER INSERT / UPDATE / DELETE ON attachments`)
keeps it in step — and since the sync sweep already writes an `attachments` row per
part from BODYSTRUCTURE (metadata is eager; only the bytes are lazy, #80), the index
covers every synced message with no sync-engine changes.

`dao.attachments.search()` runs the query, reusing the same `buildMatchQuery`
sanitiser as #33 (it is generic, not message-specific). It ranks by `bm25()` and joins
each hit through `attachments → messages`, so a result carries its message's subject /
sender / date for the "jump to message" context. Two kinds of row never surface:
unnamed inline parts (a signature's cid logo has no filename) are excluded by
`filename IS NOT NULL`, and attachments of locally-deleted messages by the join's
`messages.deleted = 0`. Optional account / folder / date-range filters narrow on the
containing message. The `mail:searchAttachments` IPC exposes it.

The renderer drives it from a sidebar **"Attachments"** scope (`InboxSelection = 'attachments'`).
`AttachmentsFeed` owns the query + filter form and the `searchAttachments` call (debounced, like
mail search); `AttachmentList` renders each hit as an icon-by-MIME / name / size row with its
message context, virtualized (react-window) like the message feed. Opening a hit jumps to its
message — it sets the shared reading pane's `openMessageId` — and a download button reuses the #29
`downloadAttachment` path. The pure bits (`inbox/attachments.ts`: `mimeCategory`,
`buildAttachmentFilters`, `previewKind`, `decodeTextDataUrl`) are unit-tested; the `.tsx` is glue.

**Inline preview.** A preview button on a hit opens `AttachmentPreview` in the same right-hand slot
as the reading pane (the two are mutually exclusive — `previewAttachment` vs `openMessageId`). It
renders images inline and text files in a `<pre>`; everything else — PDF, media, archives, oversized
parts, or bytes that couldn't be fetched — shows a metadata card, and every case keeps "Open message"

- "Download". Bytes come from a new `mail:attachmentBytes` handler that mirrors download's
  materialise-first path (a body fetch on first open, #80) but returns the file as a **`data:` URL**
  rather than copying it out — the app CSP allows `img-src data:` but not `blob:`, so `<img>` needs a
  data URL (`src/main/security/csp.ts`). `previewKind` gates by MIME + size so only images and text are
  requested, capped at 25 MB (mirrored in the handler as `PREVIEW_MAX_BYTES`). Inline PDF preview is
  blocked by the CSP (`object-src`/`frame-src 'none'`) and would need a CSP change — a follow-up.

### Integrations (#43)

Third-party web apps embedded beside the mail UI. `src/main/integrations/` splits into a pure
`contract.ts` (what an integration declares and what the host will grant) and a `manager.ts` that
acts on it — so the security policy is unit-tested without a window, while the runtime stays a thin
layer over Electron.

Built on **`WebContentsView`**, not the `BrowserView` the issue names: that has been deprecated
since Electron 30 and this app runs 43. A `<webview>` tag would let the renderer own the layout,
but Electron advises against it, so the cost is that bounds cross IPC from the renderer — the side
that knows where the panel is. `IntegrationPanel.tsx` reserves an empty box and reports its
rectangle (via `ResizeObserver`, plus a window-resize listener for moves that don't change size);
the native view is layered over it and is deliberately _not_ part of the React tree.

The isolation is the point of the module:

- **One persistent session partition per integration** (`persist:integration-<slug>`). A login
  survives a restart, cookies never cross between integrations, and none of them can see the
  session the mail accounts use. The id is slugged, because a partition name is a namespace and an
  id carrying a separator would land in someone else's.
- **No preload at all**, plus `sandbox`, `contextIsolation` and no `nodeIntegration` — the embedded
  page gets none of the app's API surface, not even a narrowed one.
- **Default-deny permissions.** A request is granted only if the integration declared it _and_ it
  is on the host's allow-list (`notifications`, `clipboard-read`, `fullscreen`). Camera and
  microphone are absent from that list entirely: a mail client has no business granting them
  silently. Both the request and the synchronous check handlers are wired, so
  `navigator.permissions` can't answer differently from an actual prompt.
- **`https:` only**, enforced at embed _and_ at navigation — a redirect to http would otherwise
  downgrade a live session. `window.open` opens in the OS browser rather than an Electron window
  the app would own and have to secure separately, the same rule the main window follows (#10).

Lifecycle is lazy-load, keep-on-hide, LRU-unload: hiding detaches the view (switching apps
shouldn't reload a chat client), and the least recently shown is closed once more than three are
live. `webContents.close()` is what frees the process — dropping the reference alone leaves it
running. Views are children of the window but not owned by it, so `window-all-closed` tears them
down explicitly, on macOS too.

**Unread badges (#46).** The sidebar shows each embedded app's unread count, and it crosses the
isolation boundary the only way it can: through the page's **tab title**. Slack (and the other
chat web apps) maintain `(N) Title` for the browser tab they assume they live in; the host listens
to `page-title-updated`, and `parseUnreadBadge` (in `contract.ts`, pure) reads the leading count.
No preload exists inside the page — that is the point of the module — so there is no richer channel
without giving up the isolation. The contract: only _changes_ push (`integration:badge`), a title
with no count carries no information and leaves the last known badge alone, `0` is a real answer
that clears the chip, and unloading the view (close, evict, disable) clears it — the process whose
title said it is gone. The sidebar hides the badge while that app is open on screen: you're
looking at it.

### Google services (#45)

Calendar (and later Drive) are **not** embedded web apps: they read Google's API with the account's
own tokens, which is what the acceptance item asks for and what makes them feel like part of the
client rather than a browser tab in a sidebar.

That runs into a scope problem. Sign-in (#21) requests `https://mail.google.com/`, `openid` and
`email` — what XOAUTH2 needs. Calendar and Drive need their own scopes, and adding them to that
first request would make **everyone** who connects a Gmail account approve calendar and file
access whether or not they ever open either. So the grant is asked for **when the feature is first
used** — Google's incremental authorization — reusing the same loopback flow #21 already runs, with
different scopes. `buildGoogleAuthUrl` already forces `access_type=offline` and `prompt=consent`,
which matters doubly here: without the forced prompt Google may skip consent for an app it
considers already authorized and return **no refresh token**, leaving a grant that dies at first
expiry.

The extra tokens live **inside the existing credential bundle** (`grants` on the stored JSON)
rather than a new table: the bundle is already an encrypted blob per account and already loaded on
every refresh. `writeGrant` **merges** rather than replaces — overwriting it would sign the account
out of its own mailbox — and `clearGrant` removes one service's grant while leaving mail
authenticated, which is what "disconnect calendar" should mean.

`consent-required` crosses IPC as **data, not an exception**: it's the ordinary first-use state,
answered with a Connect button, and making it a thrown error would force the renderer to parse a
message to tell it apart from "the network is down". A refresh that fails drops the grant and
returns the same state, so a revoked authorization offers to reconnect instead of retrying forever.

Parsing lives apart from fetching because Calendar models all-day events differently from timed
ones (`start.date` vs `start.dateTime`). An all-day date is built in **local** time — parsing
`2026-08-03` with `new Date()` yields UTC midnight and shows the event a day early west of
Greenwich. Cancelled events are skipped (`singleEvents` expansion still returns them), and an event
with no usable start is dropped rather than defaulted: a wrong time on a calendar is a missed
meeting.

**Drive attachments** needed no change to sending at all: a message attachment is already a path
on disk (`PickedAttachment`, #157), so a Drive file is downloaded to a temp directory and handed
over in exactly that shape. The one Drive-specific trap is that **Google-native documents have no
bytes** — `alt=media` fails on a Doc — so those are exported instead (a Doc to PDF, since that is
what a recipient can definitely open; a Sheet to xlsx), with the export's extension appended,
because Drive names a native doc without one. A native type with no export mapping (a Form) is
listed but not attachable, decided in main since that is a Drive fact rather than a display one.
The search term is escaped: a stray apostrophe would terminate the query string Drive parses.

The Drive button appears only for Google accounts, identified by `AccountSummary.provider` rather
than an `@gmail.com` address — a Workspace account has its own domain, and offering the button
elsewhere would lead to a consent prompt that cannot succeed.

### Importing .eml (#95/#234)

The migration door from other clients: a sidebar modal picks a target account and any number of
`.eml` files, and `src/main/mail/import.ts` turns each into an ordinary stored message — envelope,
body through the #80 store path (with attachment metadata rows created first so `storeBody` can
link the bytes), inside a per-account **Imported** folder. Dedupe is by RFC 822 Message-ID within
the folder; a malformed file is skipped and counted, never fatal. Threading rebuilds once at the
end, so an exported reply chain lands together. Imported rows are marked read and are ordinary
messages to every other feature — search, rules, export.

### The local calendar (#50)

The calendar panel is no longer only a window into Google: `calendar_events` (migration v15) is
Nuvora's **own** event store, and the panel's day/week/month views render it with a Google
account's read-only events merged beside it (#45's API path is unchanged; Google events carry no
local row and no editor). The store is deliberately native-only — no provider mirrors into it —
which is what makes it writable without writing through someone's server.

**iCal parsing** (`src/main/calendar/ical.ts`) is a hand-rolled RFC 5545 subset, not a library: an
email invitation is one VCALENDAR with one VEVENT, and what the importer needs is the event's
facts plus its participants — not recurrence (a recurring invite imports its first occurrence;
RRULE expansion is a conscious follow-up) or alarms. Everything not understood is skipped, the
way a parser facing the open internet must be. Four date shapes are handled: `VALUE=DATE`
(all-day, local midnight, **exclusive** end — the next midnight), UTC (`Z`), zoned
(`TZID=…` converted through `Intl`, the platform's own IANA database — two offset passes to land
the right side of a DST edge) and floating (no zone — the user's local time, the only guess that
doesn't move someone else's meeting onto the wrong wall). An all-punctuation or backwards file
yields "no readable event" — a data result, and the attachment stays downloadable.

**Invite import** upserts by `(account_id, uid)` — the UNIQUE index is the whole mechanism; SQLite
treats NULLs as distinct, so a UID-less import always inserts. The update path rewrites the
event's _facts_ and never touches `my_rsvp`, `remind_at` or `reminded`: an organizer's SEQUENCE
bump must not erase what the user already answered or scheduled. `message_id` (FK to `messages`,
SET NULL on mail delete) keeps the "open the invitation" link.

**RSVP** records the answer locally and queues an ordinary outbox message to the organizer — no
new send machinery — whose `text/calendar; method=REPLY` attachment carries the invite's UID +
SEQUENCE and the responder's `PARTSTAT` on their own ATTENDEE line; that is what makes the reply
machine-readable to the organizer's client rather than just a mail that looks like an answer.
Answering your own event is refused with an explanation (the REPLY would loop back to its own
sender), and an invite with no organizer still records the answer locally — "nobody to send to"
is success, not failure.

**Reminders** are snooze's calendar twin (#36): `remind_at` + a `reminded` flag is the state
machine, the sweep rides the shared 30-second tick (startup catch-up + `powerMonitor` resume),
and the notifier is injected so the module tests against a frozen clock. One notification per
_batch_, not per event; a cancelled or already-over event consumes its reminder silently.

### The integration catalog (#44)

#43 declared its integrations in code. The catalog moves that into a table (migration v14) and
seeds the built-ins into it on every launch — idempotently — so enabling a built-in and adding a
custom web app are the same operation on the same rows, rather than a code list plus an override
list that have to be reconciled.

It has to be the database rather than a renderer store (unlike the keymap, #42) because the _main_
process builds the embedded view and needs the URL and permission list to do it.

`id` is the table's primary key as TEXT, not a rowid alias, because **it names the session
partition**. That single fact drives several rules:

- A custom app's id is **slugged from its name and suffixed on collision** — two apps sharing an id
  would share cookies.
- `dao.integrations.update` goes through the shared `updateById` primitive precisely because that's
  where `id` and `created_at` are guarded out of a patch; a patched id would hand an app someone
  else's session.
- A **built-in's URL is fixed**. Editing it would point a trusted-looking entry somewhere else
  while keeping the session it has already established.

The seed refreshes shipped metadata (name, URL, icon, permissions) so a fix reaches an existing
install, but deliberately leaves `enabled` and `position` alone: those belong to the user, and a
launch must not silently re-enable something they turned off. A built-in can be disabled but not
removed — the seed would restore it on the next launch, so the refusal is honest rather than a
button that appears to work.

Disabling **unloads** the running view rather than only dropping it from the sidebar; otherwise its
process would linger, still logged in, with no way to reach it. Both the host and the IPC handlers
read the catalog per call, so a change takes effect without a restart.

### Configurable shortcuts (#42)

#41 mapped keystrokes to actions in code; `inbox/shortcuts.ts` turns that mapping into **data** — a
`KeyMap` the user can change, with a Gmail-like preset beside the default. Everything in it is
pure: resolving a keystroke, detecting a conflict, rebinding, and labelling a key for display.

Three rules are load-bearing:

- **The arrow keys always move**, whatever the scheme says, unless the scheme claims them for
  something else. A scheme that can strand you with no way to navigate is one that locks you out.
- **Rebinding clears the previous holder.** One key can't mean two things, and silently leaving a
  duplicate would make the loser look broken rather than unbound — the editor says which action it
  displaced.
- **Unknown entries are dropped on load.** The stored value outlives app upgrades, so an action
  that was renamed must not have its old binding resurrected.

Storage is `localStorage`, not the database: a keymap is a renderer preference that the mail
process never reads, so a migration, a DAO and an IPC channel would be infrastructure for nothing.
A storage failure degrades to the default rather than breaking the app.

`ShortcutHelp.tsx` is both cheat-sheet and editor, because the list of what every key does _is_ the
list of what to rebind — two surfaces would mean maintaining the same table twice. Clicking a key
arms capture and the next keystroke becomes the binding; a text field would have the user type the
_name_ of a key rather than press it.

### Inline reply and keyboard navigation (#41)

The inline reply box (`InlineReply.tsx`) reuses the entire #158 reply path — `mail:replyContext`
for addressing and quoting, `buildReplyDraft` to assemble the draft, `mail:send` to deliver. Only
the shell differs from the modal composer, which is why the component is short: recipients,
subject, threading headers and quoting are all decided by code that already existed. The one new
decision is `withReplyText`, which top-posts the typed text above the quote.

The reply context is fetched **on send, not on open**: opening the box is a cheap, frequent gesture
that often gets abandoned, so the round trip belongs on the action that needs it. "Open composer"
carries the typed text across rather than dropping it. Canned replies are a fixed list — a stored,
user-editable set would mean a table, a manager and a migration to answer "ok, thanks".

Feed keyboard navigation lives in the pure `inbox/keyboard.ts`: `moveFocus` (clamping at the ends
rather than wrapping, since a wrapped list makes "how far down am I" unknowable by feel) and
`feedAction` (arrows or `j`/`k` move, Enter opens, `r` replies; modified keystrokes are left to the
OS). This is also the arrow-key navigation #32.4 deferred.

`isTypingTarget` is what makes single-key shortcuts survivable: it suppresses them whenever the
event came from an input, textarea, select, contenteditable, or anything inside a `[role="dialog"]`.
Without it, `r` would be unusable in every text field in the app. It's checked structurally rather
than by tracking focus, so it can't fall out of step with the DOM. The listener is on `document`
because the feed is virtualized — rows come and go, so there's no stable element to hang it off.

### Contacts (#40)

Contacts are collected from the mail itself: `storeEnvelopes` upserts each envelope's sender and
`To:` recipients as the page is written — inside the transaction that's already running, on an
envelope that's already parsed, so it costs an idempotent upsert per address and no extra pass.
The `contacts` table has existed since v1 and needed no change.

In particular it has **no frequency or last-seen columns**. Both are derived from `messages`
(`COUNT` and `MAX(date)` per address) at read time, because that collection path re-runs on every
re-sync of the same message — a stored counter would double-count, while a derived value cannot
disagree with the mail it describes. The join matches `lower(from_address)`, so migration v13 adds
an **expression index** on it; a plain column index wouldn't be used and the contact list would
scan every message. Addresses are lower-cased on both paths, so a hand-added contact lands on the
row auto-collection already made rather than a case-differing duplicate. The auto-collect upsert
fills in a name it learns later but never blanks one already known — a `From:` without a display
name must not erase what an earlier message told us.

Groups are the only genuinely new storage: a plain many-to-many cascading from both sides.

Address completion (`dao.contacts.complete`) ranks by how often someone has written — whoever you
correspond with is who you mean to type — and a blank query returns the best-known contacts rather
than nothing, which is the useful behaviour when a recipient field is first focused. In the
composer, `RecipientField` queries only the fragment after the last separator, so a half-typed
third address doesn't search on the two already entered, and choosing a suggestion replaces just
that fragment.

**Avatars are initials, not Gravatar.** Fetching one would send a hash of every correspondent's
address to a third party each time the contact list opens — a poor trade in a local-first client.
(The CSP would permit it; this is a privacy decision, not a technical limit.)

### Signatures (#39)

Several signatures per account, one of them the account's default (migration v12). Both body forms
are **stored, not derived**: a signed message is multipart, so a plain-text reader gets `body_text`
rather than stripped tags, and deriving one from the other at send time would either lose the
author's line breaks or leave markup in the text part. The "at most one default per account"
invariant spans two rows, so `dao.signatures.setDefault` applies it in one transaction rather than
leaving callers to do two updates and hope.

This is the shape the feature took because the composer is deliberately **plain-text** — rich-text
body and inline images are a deferred follow-up of #30. So the HTML lives _only_ in the signature:
`toHtmlBody` escapes the typed body, converts its newlines to `<br>`, and appends the signature's
markup. Nothing a user types can reach the HTML part unescaped, and a message with no signature has
no HTML part at all — it stays plain text, exactly as before.

The signature itself is edited on a `contenteditable` surface (`SignatureEditor.tsx`) — the
platform's own rich-text editor, so selection, undo and IME come free and no dependency is added.
Formatting goes through `document.execCommand`, deprecated but with no replacement short of hand-
written selection surgery, and this app only ever runs on Chromium. The surface is **uncontrolled**:
`innerHTML` is written once to seed it, because writing it every render is what makes a
contenteditable caret jump to the start on each keystroke.

Two things there are security, not polish. **Paste is forced to plain text**, so the only markup a
signature can hold is what the toolbar produced — nothing arbitrary (a script tag, an event
handler, a tracking pixel) can arrive from a copied web page and then be mailed out under the
user's name, and nothing needs sanitizing on save. And **link/image URLs are restricted to
`http(s)`** (plus `mailto:` for links): a `javascript:` href in a signature would be a script the
user sends to other people.

In the composer the signature sits below the body, read-only, with its own picker. Keeping it out
of the textarea is the point: switching signatures can't disturb what was typed, and the HTML form
survives to make the message multipart. Which signature applies is **derived**, not stored by an
effect — `draft.signature` is `undefined` until the user picks one, and that gap is what the
account's default fills; `null` means "no signature", which is a decision and is honoured. A pick
belonging to another account is treated as stale when the sender changes, so a message is never
signed with the wrong identity.

### Inbox rules (#38)

A rule is "when a message matches these conditions, do these things to it". The `rules` table
(migration v11) stores each half as **JSON** rather than normalizing into condition/action tables:
rules number in the tens, each condition field has its own operators and value type, and the code
that reads them is a pure function over the parsed object — so a three-table join would buy nothing
and cost a migration per new field. `account_id` NULL means every account; `position` orders
evaluation; `enabled` switches a rule off without losing it.

`src/main/mail/rules.ts` owns the model and the matcher, both pure — the decision layer unit-tests
with plain objects, no database and no IMAP. Conditions are **AND-only**: no OR, no grouping, no
nesting, because that is a rule _language_ and nothing has asked for one (two rules cover "A or B").
Text matching is case-insensitive and trimmed, `from` searches display name and address together,
and an empty needle is refused rather than matching everything.

Two failure directions are deliberate. A rule with **no conditions never matches** — the other
reading, "matches everything", turns a half-finished rule into one that deletes the inbox. And
`parseRule` **drops** any malformed condition or action instead of throwing, so one bad row (a
hand-edited database, an older shipped shape) can't break the pass over the others; a rule stripped
of every condition simply goes inert.

The action set — move / label / mark read / delete — is closed rather than a scripting hook because
each maps one-to-one onto a service that already exists (`createMailFlags`, `createMailMoves`,
`createMailLabels`). `src/main/mail/rules-runner.ts` therefore only _chooses_ which service to
call: a rule inherits each one's optimistic write, renderer push and offline replay for free, and
no action logic exists twice. A `delete` action moves to Trash rather than expunging, so a
misfiring rule is recoverable. Every matching rule runs, in order — no "first match wins".

Rules run on two triggers. **Arriving mail** comes through an injected `onNewMessages` hook:
`storeEnvelopes` returns the ids it stored, `incrementalSyncFolder` passes them up as
`newMessageIds`, and `syncAccount` hands the sweep's whole set to the callback once, after
threading. The sync layer never imports the rule engine. Crucially this is the _incremental_ path
only — an initial sweep imports mail that already existed, and running rules over a mailbox's
history on first sync would file thousands of messages nobody asked to have filed. **Existing
mail** is covered on demand by `rules:run`, which walks the stored inbox.

Wiring note: the rule runner needs the action services, which need the sync manager, which needs
the rule runner's arrival hook. `src/main/index.ts` breaks that cycle with a closure that resolves
the runner at call time — a finished sweep, long after wiring completes.

The builder (`RulesManager.tsx`) is a **modal**, not a sidebar feed scope: every scope answers
"which messages am I looking at", and rules aren't mail. Its decisions live in `inbox/rules.ts` and
are unit-tested — the blank-rule shape, which operators each field accepts, the save validation,
the one-line summary, and the reorder arithmetic. Two of those exist to close specific traps:
switching a condition's field rebuilds the whole condition (a text operator left on the boolean
`hasAttachment` would store happily and then never match), and reordering rewrites every position
from the array index rather than swapping two values (dense positions, no tie-breaking to reason
about). Saving is refused for a rule with nothing to match on or nothing to do — mirroring the
main-side guards rather than trusting them, since the user is better told than left with a rule
that looks saved and isn't working.

### Scheduled send (#37)

Send-later is snooze's outbound twin, and it needed no new queue: `outbox_queue` (#31) is already
persistent, already retries with backoff, and already recovers rows stranded by a crash. A
scheduled message is just a `'send'` row carrying `send_at` (migration v10) and parked in a
`'scheduled'` status.

The status — rather than a time filter over `'pending'` — is what keeps it out of `drain()`
**including** drain's closing "anything still pending → arm a backoff retry" check, which would
otherwise hold a retry timer armed for a message due next week. `sweepScheduled()` flips every due
row to `'pending'` and drains; from there the ordinary delivery path applies, so a scheduled send
that meets a dead network is simply a retry, not a lost message. It rides the same 30-second tick
as the snooze sweep, with the same startup catch-up (a send due while the app was closed goes out
on the next launch) and the same wake trigger.

A scheduled row never counts toward the outbox indicator: `countSends` only tallies
pending/sending/failed, and mail deliberately parked for tomorrow is not "unsent mail" needing
attention. `cancelScheduled(id)` removes the row and hands its `ComposedMessage` back — editing a
scheduled send is cancel + reopen in the composer — and it refuses once the sweep has released the
row for delivery, since by then "cancelled" would be a lie.

In the renderer, the composer's "Send later…" reveals the same native `datetime-local` picker the
snooze bar uses (the parser/formatter live in `inbox/util.ts`, shared by both features). Scheduling
runs the _same_ `validateDraft` as sending: a message that would be rejected today would be
rejected on Friday too, and finding that out on Friday is worse. `draftFromComposed` in
`inbox/compose.ts` is the inverse of `toComposedMessage`, which is what makes cancel-then-reopen a
faithful edit — attachment sizes are the one thing lost to the round trip (the wire form carries
filename + path, all a re-send needs).

The **"Scheduled"** scope renders `ScheduledList`, not `MessageList`: a queued send has no stored
message row behind it — no message id, sender, flags or labels — so it doesn't fit `InboxMessage`
without lying about it, and a handful of rows doesn't need windowing. The list refetches on
`outbox:changed`, which is what a released scheduled send looks like from the renderer; other
scopes ignore that channel, where it would just be churn from ordinary send traffic.

### Message snooze (#36)

Snooze is the one mail action with **no IMAP counterpart** — the protocol cannot express "hide
this until Tuesday". So unlike flags, moves and labels, it never touches the offline outbox and
is never reconciled against a server sweep: the single `messages.snooze_until` column (epoch ms,
migration v9) is the whole state machine. Non-NULL = hidden; NULL = visible. The partial index
`WHERE snooze_until IS NOT NULL` keeps it proportional to the snoozed set rather than the mailbox.

`dao.messages.listInbox()` filters on `snooze_until IS NULL`, and so do both unread tallies — a
message the user can't see must not keep lighting up a badge. `listSnoozed()` drives the Snoozed
view, ordered by return time (soonest first) rather than by date, and is not folder-scoped: the
row stays wherever it lives, only the inbox feed hides it.

`src/main/mail/snooze.ts` owns the semantics. Snoozing writes the return time and pushes
`mail:removed` — the same push a delete/archive uses, because from the feed's point of view the
outcome is identical. `sweep()` clears every return time that has come due, pushes `mail:unsnoozed`
(a refetch cue: rows can be dropped from a feed in place but not re-inserted in sorted position)
and raises one OS notification for the batch. The clock and the notifier are injected, so the
scheduler unit-tests against a frozen time with no timers and no Electron.

The scheduler itself is a flat 30-second poll in `src/main/index.ts`, plus a sweep at startup
(catching everything that came due while the app was closed) and one on `powerMonitor` resume
(a slept machine doesn't run the interval). Worst case a message returns 30 s late.

In the renderer, `inbox/snooze.ts` holds the pure bits — `snoozePresets` (later today / tomorrow
morning / next Monday, **already filtered to the future**, so a preset is never offered that the
service would refuse), `parseCustomSnooze`, `toDateTimeLocal` and `formatSnoozeReturn` — all
taking an injected `now`, and all unit-tested. Presets and the custom picker hang off the row
context menu (#32.4), so snoozing a multi-select works like every other triage action. The custom
time is a native `<input type="datetime-local">` with a `min` floor: the platform already ships a
validated, localized, keyboard-accessible picker. The clock is read when the menu (or the bar)
_opens_ and carried in state — reading it during render is both impure and stale, since the feed's
`now` only advances on a reload.

A sidebar **"Snoozed"** scope (`InboxSelection = 'snoozed'`) reads `mail:listSnoozed`; each row
shows its return time in place of its date. The menu there offers only _Unsnooze_: re-snoozing
would push `mail:removed` and drop the row out of the very feed displaying it, and
"unsnooze, then snooze again" reschedules without that.

### Secret storage (#24)

Account credentials (IMAP/SMTP passwords, OAuth token bundles) are encrypted with
Electron `safeStorage` (DPAPI on Windows, Keychain on macOS) and stored as a BLOB in
`account_secrets`, one row per account (`account_id` PK, `ON DELETE CASCADE`) — so a
deleted account's secret is removed automatically. The decryption key lives in the OS
keychain, never in the DB file. Layering: `dao.secrets` (SQL) → `SecretStore`
(crypto, `accounts/secrets.ts`) → the `account:add` / `account:startOAuth` handlers.
When `safeStorage` is unavailable (headless Linux / CI) secrets are held in a
session-only in-memory tier — never written to disk in plaintext. `keytar` is not used.

## Onboarding (accounts)

Adding an account is the first thing that fills the database. It lives in
`src/main/accounts` (main) and `src/renderer/src/onboarding` (the React picker +
form), talking over four request/response channels in the shared contract:

- `account:autoconfig` — given an email, `autoconfig.ts` guesses server settings:
  a bundled provider table (Gmail/Outlook/Yahoo/iCloud + aliases) first, then a
  network fallback to Thunderbird's public ISPDB. It also flags providers that
  mandate OAuth (`oauthRequired` + `displayName`); for Gmail and Outlook the form
  then offers the `account:startOAuth` button below. Any miss drops the form to
  manual entry — autoconfig is a convenience, never required.
- `account:testConnection` — `probe.ts` attempts a real login with the entered
  credentials (`imapflow` for IMAP, `nodemailer.verify()` for SMTP). Expected
  failures (bad password, wrong host) come back as **data** (`{ ok: false, code,
message }`), not thrown errors, so the form can show them per server.
- `account:add` — re-validates the input on the trusted side
  (`@shared/account-validation`, shared with the renderer), rejects duplicates,
  then writes the row through `dao.accounts.create`.
- `account:startOAuth` — takes a `provider` (`'google' | 'microsoft'`), runs that
  sign-in flow (below) and, on success, creates a `gmail`/`oauth2` or `outlook`/
  `oauth2` account keyed on the email discovered from the provider. A cancelled flow
  or an unconfigured client is a **data** result (`{ ok: false, code }`), like
  `account:add`'s duplicate — not a thrown error.

The password never lands in the `accounts` row: `SecretStore` (`secrets.ts`) encrypts
it with `safeStorage` and persists only the ciphertext in `account_secrets` (see
**Secret storage** above) — never plaintext, and removed when the account is deleted.

### Onboarding UI: provider picker (#136)

The renderer opens on a provider-first picker (`onboarding/AddAccount.tsx`) rather than a
single form. `provider-actions.ts` is a pure routing table (`actionFor`) unit-tested in
isolation (the renderer has no DOM test env, so the decision logic is extracted);
`ProviderPicker.tsx` renders it. Google/Microsoft rows call the existing
`startGoogleOAuth` / `startMicrosoftOAuth` bridges; "Other / Import" drops to the manual
IMAP/SMTP form (`AddAccountForm.tsx`, autoconfig-driven). Yahoo (#23) and Exchange (#92)
are disabled "coming soon" rows. No new IPC — the picker is pure renderer re-organisation
over the flows below.

### Google OAuth (#21)

`oauth.ts` implements the OAuth2 flow the way a native app must (RFC 8252): the
**Authorization Code grant with PKCE** (RFC 7636, S256), not an embedded web view.

1. Generate a PKCE `verifier`/`challenge` and an anti-CSRF `state`.
2. Start a throwaway HTTP server on `127.0.0.1:0` (an ephemeral loopback port) to
   catch the redirect. Binding to loopback, not `0.0.0.0`, keeps it off the network.
3. Open the consent page in the user's **system browser** (`shell.openExternal`) —
   the app never sees the Google password.
4. Google redirects back to the loopback URL with a one-time `code`; the server
   validates `state` and hands the code back.
5. Exchange the code (plus the PKCE `verifier`) for tokens at Google's token
   endpoint. The account email is read from the OpenID `id_token` — no extra call.

Tokens are persisted through the same `SecretStore` as passwords — encrypted at rest in
`account_secrets`. Every side effect — `fetch`, the browser opener, the env — is
injectable, so `test/oauth.test.ts` runs the whole flow with no real Google.

**Configuration.** The Google client ID is not shipped in the repo; supply it via
the environment (read by `loadGoogleOAuthConfig`):

| Variable                     | Required | Notes                                                                                                                   |
| ---------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_OAUTH_CLIENT_ID`     | yes      | OAuth 2.0 **Desktop app** client ID from the [Google Cloud Console](https://console.cloud.google.com/apis/credentials). |
| `GOOGLE_OAUTH_CLIENT_SECRET` | no       | Only if the client type issues one; the PKCE flow does not require it.                                                  |

To create the client: Google Cloud Console → APIs & Services → Credentials →
_Create credentials_ → _OAuth client ID_ → application type **Desktop app**. Enable
the **Gmail API** for the project and add your address as a test user while the
consent screen is unverified. Until `GOOGLE_OAUTH_CLIENT_ID` is set, the flow
returns `{ ok: false, code: 'OAUTH_NOT_CONFIGURED' }` and the button surfaces that.

**Dev vs packaged (#131).** In `npm run dev` the client comes from `.env`, loaded into
`process.env` by `process.loadEnvFile()` (`src/main/index.ts`, dev-only). A **packaged build
can't read `.env`** — it's excluded from the bundle (`electron-builder.yml`), so no secret ever
ships in the repo or installer. Instead the release build **bakes the client in at compile time**:
`electron.vite.config.ts` `define`s `__GOOGLE_OAUTH_CLIENT_ID__` / `__GOOGLE_OAUTH_CLIENT_SECRET__`
from the **build machine's environment** (set them in CI as secrets before `npm run build`), and
Rollup replaces the tokens with string literals in the main bundle. `bundled-config.ts` reads them
and `loadGoogleOAuthConfig` uses them **only as a fallback behind the live environment** — so the
dev `.env` (and any real deployment env) still wins, and a build with no client set behaves exactly
as before (`OAUTH_NOT_CONFIGURED`). The read stays in the one place, `loadGoogleOAuthConfig`.

### Microsoft OAuth (#22)

`oauth-microsoft.ts` runs the **same** native-app flow as Google — steps 1–4 above
(PKCE + `state`, the loopback catcher, the system browser) are the shared primitives
from `oauth.ts` (`generatePkce`, `generateState`, `runLoopbackAuth`). Only the token
plumbing differs: it is delegated to **`@azure/msal-node`** rather than a hand-rolled
POST.

- msal's `getAuthCodeUrl` builds the consent URL (against the `common` authority, so
  both personal Outlook.com and work/school accounts work), and `acquireTokenByCode`
  redeems the loopback `code` — reusing our externally-generated PKCE `verifier`.
- The loopback redirect uses the host **`localhost`** (not `127.0.0.1`): Entra ignores
  the ephemeral port only for a `localhost` redirect URI (a `127.0.0.1` URI would need
  the exact port pre-registered → `AADSTS50011`). The listener still binds 127.0.0.1;
  `runLoopbackAuth`'s `redirectHost` param carries this per-provider difference (Google
  is the opposite — it mandates `127.0.0.1`).
- The account email is msal's `account.username` (the `preferred_username` claim).
- **Refresh tokens are not returned.** msal keeps them inside its own token cache, so
  the durable blob we persist is `getTokenCache().serialize()`, and a later refresh is
  `acquireTokenSilent` against a rehydrated cache (`refreshMicrosoftTokens`, for #25) —
  not another token POST. The stored secret is that serialized cache.

The msal client is injected behind a narrow structural `MsalClient` interface, so
`test/oauth-microsoft.test.ts` runs the whole flow (happy path + refresh + every coded
error) with no real Microsoft, browser, Electron or msal.

**Configuration.** Supply the client ID via the environment (read by
`loadMicrosoftOAuthConfig`):

| Variable                    | Required | Notes                                                                                                                                         |
| --------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `MICROSOFT_OAUTH_CLIENT_ID` | yes      | Application (client) ID of an [Entra](https://entra.microsoft.com) app registration, platform **Mobile and desktop applications**. No secret. |

To create the client: Entra admin center → App registrations → _New registration_ →
set **Supported account types** to include personal Microsoft accounts (_"any
organizational directory and personal Microsoft accounts"_ — required for consumer
Outlook.com/hotmail/live sign-in, else `AADSTS50020`). Add a **Mobile and desktop
applications** redirect platform with the loopback URI **`http://localhost`** (the
`localhost` host is what lets Entra ignore the dynamic port; do not use `127.0.0.1`).
Grant the delegated **Office 365 Exchange Online** scopes `IMAP.AccessAsUser.All` and
`SMTP.Send` (plus `offline_access`). Until `MICROSOFT_OAUTH_CLIENT_ID` is set, the flow
returns `{ ok: false, code: 'OAUTH_NOT_CONFIGURED' }` and the button surfaces that.

### XOAUTH2 & token refresh (#25)

Stored OAuth credentials become working IMAP/SMTP logins through two small modules, both
with every side effect injected so they run under Vitest with no live tokens.

**Normalized credential.** Onboarding and refresh persist one shape via `SecretStore`
(#24): `StoredCredential { accessToken, refreshToken?, expiresAt /* epoch ms */, cache? }`.
Google's token response carries a _relative_ `expires_in`, so `credentialFromGoogle` stamps
an absolute `expiresAt = now + expires_in*1000`; Microsoft's `expiresOn` is already absolute
(`credentialFromMicrosoft`). The refresh decision is then a single `expiresAt − now`
comparison regardless of provider.

**AuthProvider (`auth-provider.ts`).** `getAccessToken(account, store)` returns a valid
`{ user, accessToken }`: if the stored token is more than a 60s skew from expiry it is
returned as-is; otherwise it is refreshed by provider — Google via `refreshGoogleTokens`
(a `grant_type=refresh_token` POST; Google usually omits a new refresh token, so the old one
is preserved), Outlook via `refreshMicrosoftTokens` (`acquireTokenSilent` against the
rehydrated msal cache) — then normalized, re-persisted, and returned. `forceRefresh` skips
the freshness check. Yahoo and unknown providers return a coded `NOT_IMPLEMENTED` (#23).

**Verify path (`oauth-connect.ts`).** `verifyOAuthConnection(account, store)` builds XOAUTH2
`imapflow` / `nodemailer` clients (`auth: { user, accessToken }` and `auth: { type: 'OAuth2',
… }`) and probes both concurrently, exactly like the password-path `probe.ts`, returning a
`ConnectionTestResult` (outcomes are data). Each leg runs through `withRefreshRetry`: on an
authentication failure (imapflow `authenticationFailed`, SMTP 535/`EAUTH`) it calls
`forceRefresh` and retries once; a non-auth host/network error is surfaced without a refresh.
This is the tested template the sync engine (#26) will consume for live connections; there is
no verify IPC channel yet (no UI consumer).

`test/auth-provider.test.ts` and `test/oauth-connect.test.ts` cover the freshness gate,
per-provider refresh, refresh-token preservation, the `NO_CREDENTIAL` / `NOT_IMPLEMENTED`
codes and the reactive retry with injected fakes. **No CI smoke:** a real XOAUTH2 handshake
needs live Google/Microsoft tokens, which CI cannot hold — verification is the unit tests
plus manual dev testing once a real account is signed in.

## Sync

Email sync is a Phase 1 concern (epic #2), built **bottom-up**: each piece landed as a
tested module in `src/main/sync/` before being wired into the live **initial-sync loop**
(#82), so the seams above were built to fit.

A **sync engine** in the main process keeps the local database in step with each
account's IMAP server:

- **Initial sync** (#26) — SELECT each folder, page through envelopes, parse and
  upsert into the DB, lazy-load message bodies, and group messages into threads.
- **Incremental sync** (#27) — pull only changes since the last state
  (CONDSTORE / QRESYNC) and receive new mail pushed in real time via **IMAP IDLE**.
- **Outbox** (#31) — outgoing actions (send, move, delete) are queued locally and
  replayed to the server, so the client works offline and reconciles on reconnect.

Landed so far — the bottom-up modules, now driven by the **initial-sync loop** (#82):

- **Authenticated connection** (`sync/connection.ts`, #77) — `openImap(account, store)`
  opens a held-open `ImapFlow`, branching on auth type: a XOAUTH2 access token from the
  `AuthProvider` (#25) for OAuth accounts, the stored password (#90) otherwise. Unlike the
  credential probes (`oauth-connect` / `probe`), it does **not** log out — the caller owns
  the connection's lifecycle.
- **Folder sync points** (`sync/folders.ts`, #77) — `syncFolder(client, dao, account, name)`
  EXAMINEs a folder and records its UIDVALIDITY / UIDNEXT / HIGHESTMODSEQ into `folders`
  (migration v3 adds `highest_modseq` as TEXT — a 64-bit modseq — and a `needs_resync`
  flag). A changed UIDVALIDITY voids the cached UIDs, so the folder is flagged for a full
  resync; a full resync acts on the flag once the loop drives it (#82).
- **Envelope pagination** (`sync/envelopes.ts`, #78) — `fetchEnvelopes(client, opts)`, an async
  generator that lists a mailbox's UIDs (`UID SEARCH ALL`) and FETCHes their envelope-level
  fields (UID, FLAGS, ENVELOPE, BODYSTRUCTURE, INTERNALDATE, RFC822.SIZE) in newest-first pages
  of 500. Pulling the generator throttles the fetch (backpressure — the next page waits for the
  current one to be consumed); resume is by UID checkpoint (each page's lowest UID is the
  `cursor` to pass back as `fromUid`). Fetch-only — parsing + upsert are #79, persisting the
  cursor is the loop (#82).
- **Envelope persistence** (`sync/messages.ts`, #79) — `storeEnvelopes(dao, accountId, folderId,
messages)` maps each fetched envelope into a `messages` row and **upserts by (folder_id, uid)**
  (generic `crud.upsert` — INSERT … ON CONFLICT … RETURNING id), preserving columns later slices
  own (`thread_id` #81, bodies #80). BODYSTRUCTURE is walked into `attachments` rows — metadata
  only (filename, MIME, size, Content-ID, part id); an inline-only cid image is stored for the
  renderer without lighting up `has_attachments`.
- **Lazy bodies** (`sync/bodies.ts`, #80) — `ensureBody(client, dao, store, message)` fetches a
  message's full source on demand (`FETCH BODY[]`) when `body_fetched` is 0, parses the MIME with
  **mailparser**, and caches the plaintext/HTML body + snippet on the row while writing real
  attachments' bytes to file storage (`storage_path`); a re-synced envelope carries that path
  forward instead of orphaning the file. Inline cid images ride along in the HTML as data: URIs, so
  they need no file. The message-open trigger and background prefetch of the last N bodies are the
  loop's job (#82).
- **Threading** (`sync/threading.ts`, #81) — `rebuildThreads(dao, accountId)` groups the account's
  messages into `threads` with a union-find over the reply graph: it unites messages by
  `In-Reply-To` / `References` (JWZ-style, tolerating a missing intermediate) and by a shared
  Message-ID across folders, then falls back to a normalized subject within a 7-day window. It
  rewrites the account's `threads` rows (subject, `last_message_at`, counts) idempotently. ENVELOPE
  carries no `References` header, so `reference_ids` is unpopulated today — threading runs on
  `In-Reply-To` + subject and strengthens once a follow-up fills it.
- **Initial-sync loop** (`sync/engine.ts` + `sync/manager.ts`, #82) — the driver that wires the
  modules above into a running sweep. `syncAccount` (pure orchestrator) lists an account's folders and,
  per folder, records sync points (#77), pages envelopes (#78) and upserts them (#79) — advancing a
  **resume checkpoint** after every committed page — then threads the account (#81), emitting progress
  and honouring an `AbortSignal`. Migration **v4** adds `folders.sync_cursor` (the resume floor) and
  `initial_synced` (a completed folder is skipped); the cursor advances only _after_ a page is fully
  committed, so an abort or crash resumes strictly below a persisted page — a cancel can't corrupt
  state. `createSyncManager` is the IO glue: a **queue with a concurrency limit** (one account at a
  time) that opens the connection (#77), streams progress to the window, and cancels an in-flight or
  queued sweep via per-account `AbortController`s (a new `sync:cancel` IPC). It auto-starts when an
  account is added (manual or OAuth); a renderer banner (`components/SyncProgress.tsx`) is the first
  consumer of the #89 progress pipe. Catching up on _new_ mail after the first sweep is incremental
  sync (#27).

Sync runs entirely in main; progress and new-mail events reach the renderer over
push IPC channels (#89), and the UI reads the resulting state from the database
through the DAO.

### POP3 support (#91)

POP3 lands bottom-up, like the IMAP sync did. The **client** (`src/main/pop3/client.ts`) is a
hand-rolled line-protocol implementation — greeting, CAPA (best-effort), USER/PASS and
`AUTH PLAIN` carrying the XOAUTH2 blob (Gmail's POP3 OAuth path), STAT/UIDL/LIST/RETR/TOP/DELE/
NOOP/RSET/QUIT — with byte-unstuffing and a reply queue; the socket factory is injected so tests
drive a scripted fake server over loopback. The **sync** (`src/main/pop3/sync.ts`) is UIDL-driven:
hash the UIDL token to an unsigned-32-bit `uid` (FNV-1a; the (folder, uid) upsert makes the
collision mode "one mail lost", never corrupt state), RETR only what isn't stored, write into the
account's synthetic INBOX through the #80 body path, and **never DELE** — POP3 has no undelete,
so the server copy is sacred.

**Wiring** rides with it: the manual account form gains a receive-protocol choice (IMAP /
POP3) — a POP3 account's receive server rides the `imap_*` columns while SMTP keeps its own —
and the probe branches to the POP3 client for the incoming check. In the sync manager, a
`provider === 'pop3'` account takes the UIDL-download path in place of the IMAP sweep, the IDLE
watch is a no-op for it (no push in POP3), and a per-account five-minute poll timer drives
`start()` again (a cancelled account disarms its poll). Credentials resolve through `openPop3` —
the twin of `openImap`: password from the SecretStore, or a fresh access token from the
AuthProvider wrapped into the base64 XOAUTH2 blob.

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
