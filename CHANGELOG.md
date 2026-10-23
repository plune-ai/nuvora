# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- AI tone controls and continue (#51, the remaining slices). The quick-reply box gains a
  tone select (neutral / formal / casual / friendly / concise) that restyles a fresh draft, and
  a ✨ Continue button that extends half-written text instead of starting over — the model picks
  up exactly where the writing stops.
- Performance benchmark (#58, the measurement slice). `npm run bench` seeds 40 000 synthetic
  messages (FTS triggers included) and times the hot queries — inbox feed, FTS search, attachment
  search, contacts stats, thread assembly, unread counts — reporting min/median/max over five
  runs. On the current schema everything lands well under 20 ms at that scale; the numbers are
  the baseline future optimizations diff against. The one known scaling path (the inbox feed
  materializes a whole folder; a windowed read is the fix if accounts ever grow past it) is
  documented in the script.
- Privacy Hub preferences (#54). The "Show images" opt-in now remembers per message —
  re-opening the same message loads its images without asking again — and offers "Always for
  <sender>", an allow-list of trusted senders whose images always load. Both live in
  localStorage; the CSP remains the gate, and tracking-pixel detection still reports what was
  blocked whenever images stay blocked.
- Speed Reader (#55). A "Speed read" action in the reading pane opens a full-screen RSVP
  overlay that flashes the message one word at a time — the pacing is weighted, so sentence
  ends pause and long words hold longer, with paragraph breaks as beats of their own. Quoted
  replies, quote lead-ins and signature blocks are stripped before reading. Space toggles
  play/pause, Escape closes, the slider sets 200–800 words per minute, and the progress bar
  tracks the pass.
- AI assistance (#51/#52). A provider layer reads `AI_PROVIDER` (anthropic, openai, or
  openrouter — the OpenAI-compatible format), the matching key and model from the environment;
  the key stays in the main process and never crosses to the renderer. Two affordances, violet
  (the DS reserves it for AI): **✨ Summarize** in the reading pane condenses the whole thread
  into a few sentences, and **✨ Draft reply** in the quick-reply box writes a draft the user
  edits before sending. Both answer in the thread's language, run against the user's own
  configured provider, and treat every failure — refused key, rate limit, network — as plain
  text in place. Without a config the affordances simply don't exist.
- Backup restore (#296, closing #94). The backup modal gains a restore half: pick a backup
  folder, and Nuvora stages it — copying the database and attachments into a pending directory
  — then closes; the next launch applies the staging _before_ the database opens (replacing a
  live SQLite file is how you corrupt a store). The current store is kept in a timestamped
  safety folder, so a restore is reversible; a bare backup leaves no attachments behind (the
  restored state matches the backup exactly), and a broken hand-off clears itself and boots
  normally. The safeStorage caveat carries over: backups restore on the machine that made them.
- In-app Help and a written user guide (#63/#64 slice). A sidebar "Help…" opens a modal with the
  quick answers — accounts and re-auth, mail and import, calendar and invitations, privacy and
  backups — written in the product's voice. The full guide lives at docs/user-guide.md: first
  run, reading and replying, organization, accounts/backup, and a troubleshooting section
  (expired Google sign-in, queued mail, calendar API errors, where the logs live).
- E2E smoke tests with Playwright (#62, the foundation slice). Three Electron tests launch the
  real app against a throwaway profile and assert what the unit suite structurally cannot: the
  window boots to the provider-first onboarding (catching the "white rectangle" and broken-preload
  classes of regression), the theme toggle walks its cycle through the document root, and the
  manual account form validates before storing anything — targeted by row label so a test never
  starts a real OAuth flow. The main process honors a `NUVORA_E2E_USER_DATA` redirect set before
  launch. Runs as `npm run test:e2e` locally and as an xvfb job in CI on Linux.
- Line icons for the app catalog (#259, scope 3). The design system forbids emoji as icons; the
  built-in apps (Slack, Telegram, WhatsApp, Asana, Todoist, Trello) now carry Lucide line-icon
  names in the catalog seed — five shapes added to the icon set — and the sidebar, panels and the
  catalog manager draw a known name through the icon set, falling back to raw text for custom
  apps that carry a user-chosen glyph. The seed refresh updates existing installs on launch.
- Line icons for the app catalog (#259, scope 3). The design system forbids emoji as icons; the
  built-in apps (Slack, Telegram, WhatsApp, Asana, Todoist, Trello) now carry Lucide line-icon
  names in the catalog seed — five shapes added to the icon set — and the sidebar, panels and the
  catalog manager draw a known name through the icon set, falling back to raw text for custom
  apps that carry a user-chosen glyph. The seed refresh updates existing installs on launch.
- Open a message in its own window (#282, the last slice of #97). An "Open in window" action in
  the reading pane pops the message out — keep one mail visible while scanning others. The window
  runs the same renderer (hash-routed to a standalone reading view, so tokens, themes and the
  font all apply), renders the thread like the pane — bodies, attachments, invite cards, and
  working Print/Export — and is deliberately read-focused: replying stays in the main window's
  composer, which owns drafts, signatures and the outbox surface. Disposable by design: closing
  it loses nothing.
- Close-to-tray setting (#280, closing #93). A sidebar toggle cycles "Close: quit" /
  "Close: to tray" — with tray mode, closing the window hides it (the tray's Show restores it),
  while real quits (menu Quit, Cmd+Q) are never intercepted. The choice persists across
  restarts; the default stays "quit", the semantics the app always had.
- POP3 accounts (#91). The manual account form gains a receive-protocol choice — IMAP
  (recommended) or POP3 — and POP3 accounts sync by UIDL download: a hand-rolled protocol client
  (password or OAuth via `AUTH PLAIN` carrying the XOAUTH2 blob, Gmail's POP3 path), new mail
  fetched into the account's INBOX with bodies and attachments, dedupe by the server's unique-id.
  The server copy is never deleted — POP3 has no undelete, so "leave mail on server" is the only
  safe default — and there is no live push in POP3, so these accounts poll every five minutes
  (plus the usual catch-up on launch). Local deletes keep working: they move mail to the local
  Trash without touching the server.
- Cross-cutting error handling and file logging (#59). The main process now keeps a structured
  JSON log at `<userData>/logs/nuvora.log` — every module's errors (sync, outbox, calendar,
  imports, Google) land there with scope, message and stack, mirrored to the console for
  DevTools. Rotation is size-based: 1 MB active file, three backups, oldest dropped. Global
  `unhandledRejection` / `uncaughtException` handlers log and keep the app alive — the
  persistence model (outbox, sweeps) means a wedged operation retries on the next tick. The
  renderer logs its own uncaught errors/rejections for DevTools. Crash reporting (Sentry) is
  deliberately skipped: a privacy-first client does not ship stack traces to a third party.
- Print a message (#275, another slice of #97). A "Print" action in the reading pane opens the
  system print dialog over a hidden window rendering the same document the pane shows — one
  source of truth (`buildPrintDocument`, now a shared module), with the images-allowed policy
  since printing is an explicit act on an already-fetched body — and paper margins via `@page`.
  A no-HTML message prints its escaped plaintext; nothing can execute in the print window
  (sandbox, no preload, inner CSP).
- Tracking-pixel detection (#273, the detection slice of #53/#54). The reading pane now names
  what it blocks: an invisible-by-construction remote image (0–1 px, hidden styling) or one from
  a known open-tracking host gets reported as "Blocked N tracking pixels (hosts)" with the reason
  it matters — loading images would tell the sender you opened the mail. Ordinary remote images
  stay "remote images blocked", not crying wolf. The CSP remains the real gate; this is honest
  classification over it. A Privacy Hub settings surface remains open on #54.
- The Inter typeface, vendored (#56 polish). The design system names Inter as the product's
  only face; the renderer now ships it self-hosted — latin and Cyrillic subsets at the four
  weights the DS uses — so the app looks like the mockups on every platform and a local-first
  mail client never phones a font CDN. Chromium pulls a subset file only when a glyph needs it,
  so an English UI loads ~10 KB and Ukrainian text adds the ~8 KB Cyrillic file.
- Smart lanes (#249). The sidebar gained the eleven-lane inbox the concept has always described —
  Inbox, Today, Waiting, Sent, Drafts, Snoozed, Mentions, Attachments, Newsletters, Purchases,
  Travel — above the accounts and their folders, which stay exactly where they were. Seven show by
  default and "More lanes" pins or unpins the rest; the choice is a renderer preference in
  localStorage, like the theme. A lane is one SQL predicate in `src/main/mail/lanes.ts` and nothing
  else: **Waiting** is mail you sent whose thread holds no newer answer (a draft reply of yours does
  not clear it, and a server that files one sent message twice does not fake one), **Mentions** tests
  the stored `To:` snapshot so list mail falls out, **Newsletters** keys off a new `list_id` column
  fed by the `List-Id` header, and Purchases and Travel are the only heuristic lanes — a keyword list
  in one constant, matched in SQL, never leaving the machine. Sent-side badges count rows rather than
  unread rows, because outbound mail arrives already flagged Seen.
- The Nuvora design system, implemented across the app. Every colour, radius, shadow and motion value
  now comes from one token set (`src/renderer/src/assets/tokens.css`) with a real dark counterpart,
  and the five delivered mockups in `docs/Nuvora-design/` are built: the calendar panel (segmented
  day/week/month, event editor, past/cancelled/all-day states, Google events marked read-only by a
  lock and a label rather than by colour), the invitation card with its five RSVP states, the
  first-run onboarding (provider rows, autoconfigured manual form, per-server connection results,
  a privacy callout), and an accounts panel whose expired-sign-in row and the composer's error line
  tell the same story in the same sentence. ~28 Lucide-geometry line icons replace the emoji and
  typed glyphs the design system forbids.

- System tray (#248, the tray slice of #93). Nuvora lives in the tray area with a left-click
  that shows and focuses the window and a Show/Quit menu. Deliberately conservative: closing the
  window keeps its existing semantics (quits on Windows/Linux, stays on macOS) — minimize-to-tray
  would be a settings decision and stays out. (Native notifications themselves already shipped
  via snooze, reminders and the outbox.)
- Dark theme (#56). A sidebar toggle cycles **system → light → dark**; `system` follows the OS
  live, the choice persists in localStorage, the resolved theme is stamped before the first render
  so nothing flashes, and the onboarding screen carries the toggle too — a dark-OS user meets it
  before any account exists. The palette is a value block, not a fork: layered blue-graphite
  surfaces rather than true black, text lifted off pure white, accents lifted to keep contrast, and
  `color-scheme` declared so the native date, time, select and scrollbar controls follow. A designer
  retunes token values in one file and nothing else changes.
- Import .vcf contacts (#246, closing #95). The import modal also accepts vCard exports: FN/N
  names plus the first email per card merge into the account's address book — idempotent by
  account+email, so a re-import or a contact already auto-collected from mail just refreshes the
  name, and cards without an email are skipped. One picker now covers mail (.eml/.mbox) and
  contacts (.vcf).
- Import .mbox files (#244, another slice of #95). Thunderbird's export format joins .eml in the
  same "Import mail…" modal: an .mbox is split into its messages (the classic `From <sender>`
  separators, with delivery-escaped `>From ` body lines unescaped) and each flows through the
  existing import pipeline. The splitter follows the mbox rule strictly — a `From ` line only
  counts at a message boundary — which is exactly why senders escape, and the tests pin both.
- Import .eml files (#234, the .eml slice of #95). A sidebar "Import mail…" modal picks a target
  account and any number of .eml files — the format every client exports — and each becomes a real
  stored message: envelope, body, snippet, real attachments on disk, reply chains threaded together,
  all inside a per-account **Imported** folder. Already-imported Message-IDs are skipped, a
  malformed file is skipped and counted rather than losing the rest of the batch, and imported mail
  is marked read (it came from an archive the user already handled). `.mbox` and `.vcf` remain
  follow-ups on #95.
- Export a message as .eml (#230, another slice of #97). An "Export" action in the reading pane
  fetches the message's raw RFC 822 source straight from the server (on demand, whether or not the
  body was ever opened) and saves it under the subject's name through the usual save dialog —
  a faithful archive any other client can open. Drafts and offline fetches save nothing rather
  than writing a broken file.
- Local backup (#227, the backup slice of #94). A sidebar "Backup…" modal copies the mail
  database and the attachment tree into a timestamped folder you choose — for a local-first
  product, that copy is the whole history, and nothing made one. The modal states the two honest
  caveats: sign-ins are keychain-encrypted, so a backup restores on this machine (on a new one,
  sign in again), and restore is manual (quit, replace the files) — an in-app restore would fight
  the open database handle it is trying to protect. Failures come back as readable reasons.
- Undo send (#225, the first slice of #97). Every send now parks in the outbox for a ten-second
  grace window with a visible countdown and an **Undo** button — mechanically send-later with a
  tiny delay, riding the existing offline outbox: nothing new is queued or swept. Undo cancels the
  parked row and reopens it in the composer prefilled; after the window the message goes out and
  the ordinary outbox indicator takes over. If scheduling ever fails, the send degrades to the old
  immediate path rather than losing the message. A duration picker is a conscious follow-up.
- Asana, Todoist and Trello as embeddable apps (#49). The three task trackers join the built-in
  catalog beside Slack, Telegram and WhatsApp — each in its own persistent session partition
  (a login survives a restart; cookies never cross apps), with unread badges read off their page
  titles like every embedded app. They appear in the sidebar's Apps section on the next launch;
  the catalog seeds idempotently, and a user who never opens one never loads it.
- Unread badges for embedded apps (#46). A sidebar app button now shows how much is waiting inside
  it — Slack's unread count, WhatsApp's, Telegram's. The count crosses the embedded page's isolation
  boundary the only way it honestly can: through its tab title, the one channel a web app already
  maintains for the browser tab it assumes it lives in, with no preload inside the page to invent a
  richer one. Only changes are pushed; a title without a count changes nothing; zero clears the
  badge; closing or evicting the app clears it too, since the process whose title said so is gone.
  The badge hides while that app is open on screen — you're looking at it. Slack itself is a
  built-in of the integration framework (#43), which already gives it its own persistent session
  (a login survives a restart; cookies never cross to other apps or the mail accounts).
- Local calendar with invitations (#50). The sidebar "Calendar" panel is now Nuvora's own calendar —
  day, week and month views over a writable event store (migration v15), with a Google account's
  events merged in read-only when its calendar grant exists. Events can be created, edited, deleted
  and reminded (one OS notification per event, swept on the shared 30-second tick like snooze —
  a batch fires one toast, and a cancelled or already-over meeting never nags). An `.ics` attachment
  in an open message renders as an invitation card: parsed and offered as Accept / Maybe / Decline
  (or a plain "Add to calendar" when it isn't addressed to you), with nothing written to the
  calendar merely by opening the mail. Answering records your RSVP and queues an iTIP REPLY —
  the standard `text/calendar; method=REPLY` attachment carrying the invite's UID and SEQUENCE —
  to the organizer through the ordinary offline outbox, so an answer written offline still goes
  out on reconnect; re-answering sends a fresh reply. An organizer's updated invite (same UID)
  rewrites the event in place without erasing what you already answered or scheduled. The parser
  is a hand-rolled RFC 5545 subset (UTC, zoned — through the platform's own IANA database —
  floating and date-only times; folded lines; quoted parameters) with no new dependency; recurring
  invites import their first occurrence, with RRULE expansion a conscious follow-up. Outlook
  calendar sync remains future work ("за можливості" in the issue): it needs an MS Graph client,
  which nothing in the app has yet.
- Google Calendar (#45, calendar slice). A sidebar "Calendar" panel shows the next week of a Google
  account's events, read from the Calendar API with the account's own tokens rather than by
  embedding the web app. Signing in for mail asks only for the mailbox scope, so calendar access is
  requested **the first time the panel is opened** — Google's incremental authorization — and a
  user who never opens it never approves it. The extra grant is stored beside the mail credential
  and refreshes itself; a revoked grant is dropped so the panel offers to reconnect instead of
  retrying forever, and disconnecting it leaves the mailbox signed in. "Not approved yet" is
  treated as an ordinary state with a Connect button, not an error. All-day events are parsed as
  local midnight, so they land on the day the user's wall calendar says.
- Google Drive attachments (#45, drive slice). The composer can attach a file straight from Drive:
  a search picker lists recent files, and choosing one downloads it and adds it as an ordinary
  attachment — nothing in the send path changed, because a message attachment was already "a file
  on disk". Google-native documents have no bytes to download, so a Doc is exported (to PDF, a
  Sheet to xlsx) and the picker says so before you attach it; a file with no exportable form is
  offered but disabled rather than failing on click. Drive access uses the same on-demand grant as
  the calendar, and the button only appears for Google accounts — identified by provider, not by
  an `@gmail.com` address, since a Workspace account has its own domain.

- Integration catalog (#44). The apps that can be embedded are now rows in a table (migration v14)
  rather than a list in code: the built-ins are seeded into it on first run, so enabling one and
  adding a web app of your own are the same operation on the same rows. A sidebar "Manage apps…"
  modal lists everything with a search box, a per-app enable toggle, and a form for adding a custom
  URL. The seed is idempotent and refreshes shipped metadata on an existing install, but never
  touches `enabled` — a launch must not quietly bring back an app the user turned off. Disabling
  unloads the running view rather than just hiding it from the sidebar. A built-in can be disabled
  but not removed (the seed would restore it), and its URL is fixed: editing it would point a
  trusted-looking entry somewhere else while keeping its established session. The same https-only
  rule the framework enforces at embed time is applied at save time too, so a bad address is
  reported while it can still be fixed.

- Integration framework (#43). Third-party web apps can now be embedded beside the mail UI, each
  in its own **persistent session partition** — a Slack login survives a restart and is invisible
  to Telegram, and neither can see the session the mail accounts use. Embedded pages run with
  `sandbox`, `contextIsolation`, no `nodeIntegration` and **no preload at all**, so none of the
  app's API surface exists inside them. Permissions are **default-deny**: a request is granted only
  if the integration declared it _and_ it's on a short host allow-list, which excludes camera and
  microphone entirely. Only `https:` URLs may be embedded or navigated to, and `window.open` goes
  to the OS browser rather than an Electron window the app would then have to secure. Views load
  lazily on first use, stay loaded when hidden (switching apps shouldn't reload a chat client) and
  the least recently used is unloaded once more than three are live. Built on `WebContentsView`;
  `BrowserView`, named in the original issue, has been deprecated since Electron 30. A user-editable
  catalog is the next issue; four built-ins ship to prove the framework.

- Configurable keyboard shortcuts (#42). The keystroke-to-action mapping introduced in #41 is now
  data rather than code: a scheme covering navigation, open, reply / reply-all / forward, archive,
  delete, read and star toggles, compose, search, account switching and help. `?` opens a
  cheat-sheet that doubles as the editor — clicking a row's key arms capture, and the next
  keystroke becomes the binding, clearing whatever else held it so one key never means two things.
  A Gmail-like preset sits alongside the default. Whatever the scheme says, the arrow keys always
  move: a scheme that could strand you with no way to navigate would be a scheme that locks you
  out. The scheme lives in `localStorage` — it's a renderer preference, not mail, so it needs no
  migration, DAO or IPC — and entries for actions that no longer exist are dropped on load, so a
  stale stored key can't resurrect a binding after an upgrade.

- Inline reply and keyboard navigation (#41). "Reply" on a message in the reading pane now opens a
  compact box under it instead of the full composer — one field, a row of canned replies, and
  Ctrl+Enter to send. It reuses the whole existing reply path (addressing, subject, quoting,
  threading headers), so only the shell is new; "Open composer" hands over whatever has been typed
  rather than discarding it. Quick reply is also reachable from the feed's context menu, which
  opens the thread with the box already up. The feed now navigates by keyboard: arrows or `j`/`k`
  move between messages, Enter opens, `r` replies — closing the arrow-key navigation left over
  from #32.4. Shortcuts are suppressed whenever focus is in a text field or a dialog, so single-key
  bindings never eat what is being typed.

- Contact manager (#40). Contacts are collected automatically from the mail itself — every stored
  envelope's sender and recipients — and the `contacts` table needed no new columns for it: how
  often someone has written and when they last did are derived from stored mail at read time, so
  they can't drift the way a counter would when sync re-upserts a message. Migration v13 adds only
  what isn't derivable (groups), plus an expression index that keeps the derivation a lookup rather
  than a scan. A sidebar "Contacts…" modal lists everyone with their stats, an initials avatar and
  toggleable group chips, and supports hand-editing. Recipient fields in the composer now complete
  from the contact store, ranked by how often someone has written, replacing only the address being
  typed. Avatars are initials rather than Gravatar deliberately: fetching one would send a hash of
  every correspondent's address to a third party whenever the list opens.

- Mail signatures (#39, store + plain-text slice). Several signatures per account, one of them
  the default a new message starts with (migration v12). Both body forms are stored rather than
  derived — a sent message goes out as multipart, so a plain-text reader gets the text form
  instead of stripped markup. The composer appends the sending account's default automatically,
  offers a picker to switch or remove it, and keeps it out of the body textarea so switching can't
  disturb what was typed. Only a signature makes a message multipart: without one it stays plain
  text as before, and the body is always escaped on its way into the HTML part, so nothing typed
  can inject markup. New `signature:*` CRUD IPC, with the "at most one default per account"
  invariant applied in one transaction. The signature is edited as plain text here; the HTML
  editor (formatting, images) is the next slice, and needs no storage change.
- HTML signature editor (#39, editor slice). The signature is now edited on a `contenteditable`
  surface with a small toolbar — bold, italic, underline, link, image, clear formatting — which
  produces both stored forms directly (its markup, and its text), so neither can drift from the
  other. Paste is forced to plain text: the only markup a signature can contain is what the
  toolbar built, so nothing arbitrary can arrive from a copied web page and then be mailed out
  under the user's name. Link and image URLs are restricted to `http(s)` (and `mailto:` for
  links), since a `javascript:` href in a signature would be a script sent to other people.

- Inbox rules (#38, store + matching slice). A rule is "when a message matches these conditions,
  do these things to it" — stored in a new `rules` table (migration v11) with its conditions and
  actions as JSON rather than normalized into side tables: rules are few, their shape is
  open-ended, and the matcher that reads them is a pure function. Conditions look at sender,
  recipients, subject or the attachment flag, and are AND-only — a user who needs "A or B" writes
  two rules. Actions (move / label / mark read / delete) map one-to-one onto the services that
  already implement them, so no new action logic exists anywhere. A rule with no conditions never
  matches, and a stored row whose JSON is malformed degrades to an inert rule instead of breaking
  the pass — the failure direction that can't destroy mail. New `rules:*` CRUD IPC; a rule can be
  disabled without deleting it, and evaluation order is explicit. Applying rules to mail is the
  next slice.
- Applying inbox rules (#38, application slice). Rules now run on arriving mail and on demand
  over existing mail (`rules:run`). The arrival hook is the _incremental_ sync path only: an
  initial sweep imports mail that already existed, and filing a whole mailbox's history on first
  sync would move thousands of messages nobody asked to have moved. Every action routes to the
  service that already implements it — mark read (#32), move to folder (#32.3), add label (#35) —
  so a rule inherits each one's optimistic write, renderer push and offline replay for free, and
  there is no new action logic anywhere. A `delete` action moves to Trash rather than expunging,
  so a misfiring rule is recoverable. Every matching rule runs, in order, rather than stopping at
  the first.
- Rule builder (#38, UI slice). A "Rules…" entry at the foot of the sidebar opens a modal listing
  the rules in evaluation order, each with a one-line summary (`When Subject contains "invoice"
→ mark as read`), a checkbox to disable it without deleting, and arrows to reorder. The editor
  builds conditions and actions from dropdowns; switching a condition's field resets its operator
  and value, so a text operator can't be left on the attachment flag where it would store fine and
  then never match. A rule with nothing to match on, or nothing to do, is refused at save rather
  than silently doing nothing. "Run on existing mail" applies the rules to what's already in the
  inbox and reports how many messages were touched.

- Scheduled send (#37, backend slice). A composed message can be queued for a chosen moment
  instead of going out now. It needed no new queue: the offline outbox (#31) is already
  persistent and already retries, so a scheduled message is just a send row carrying `send_at`
  (migration v10) parked in a new `scheduled` status. That status — rather than a time filter
  over `pending` — keeps it out of `drain()`, including drain's "still pending → arm a retry"
  check, which would otherwise hold a backoff timer armed for a message due next week. The
  sweep releases due rows into the normal delivery path, so a scheduled send that meets a dead
  network retries like any other queued mail, and it survives a restart (a send due while the
  app was closed goes out on the next launch). Scheduled mail never lights the outbox
  indicator. New `mail:scheduleSend` / `mail:listScheduled` / `mail:cancelScheduled` IPC;
  cancelling hands the message back so the composer can reopen it.
- Send-later UI (#37, UI slice). A "Send later…" action in the composer footer reveals a native
  `datetime-local` picker; scheduling runs the same validation as sending, since a message that
  would be rejected today would be rejected on Friday too. A sidebar "Scheduled" entry lists
  what's queued, soonest first, with per-row Cancel and Edit — editing is cancel-then-reopen in
  the composer, and both refuse gracefully once the message has already gone out. The list
  refreshes when the outbox changes, so a send that fires while you're watching disappears from
  it on its own.

- Message snooze (#36, backend slice). A message can be hidden from the inbox until a chosen
  time and comes back on its own. Snooze is the one mail action with no IMAP counterpart, so
  it never goes through the offline outbox: a single `messages.snooze_until` column (migration
  v9, with a partial index over the snoozed set) is the whole state machine. The inbox feed and
  both unread tallies skip snoozed rows, so a hidden message stops lighting up its badge.
  Snoozing reuses the existing `mail:removed` push to drop the row from open feeds; a return
  pushes the new `mail:unsnoozed` and raises one OS notification for the batch. The scheduler
  sweeps at startup (catching up on anything due while the app was closed), every 30 seconds,
  and on OS wake. New `mail:snooze` / `mail:listSnoozed` IPC; the presets and the "Snoozed"
  view are the UI slice.
- Snooze UI (#36, UI slice). The row context menu offers three presets — later today (18:00),
  tomorrow morning (08:00) and next Monday — plus "pick a time…", which opens a native
  `datetime-local` picker whose floor is the current moment. A preset whose moment has already
  passed isn't offered at all. A sidebar "Snoozed" entry lists what's waiting, soonest return
  first, each row showing when it comes back instead of when it arrived; the menu there offers
  "Unsnooze". Like every other triage action, snooze works on a whole multi-select at once.

- Full-text mail search (#33, backend slice). An FTS5 index (`messages_fts`) over every
  message's subject, sender, recipients and body text, kept in step with the store by
  external-content triggers — so indexing rides the existing sync/body-fetch writes with
  no changes to the sync engine. A new `mail:search` IPC sanitises the query (user text
  can't inject FTS syntax), ranks hits by relevance (`bm25`), and returns a
  `<mark>`-highlighted `snippet()` per result, with filters for account, folder, date
  range and attachments.
- Search UI (#33, UI slice). A header search box switches the inbox feed to ranked results
  (reusing the virtualized message list), with a filter bar for account, folder, date range
  and attachments. Matched terms are highlighted; the `snippet()` excerpt is rendered as
  escaped React text nodes (never `dangerouslySetInnerHTML`), so message content can't inject
  HTML. Results are a read-only snapshot — opening a hit opens the reading pane; per-row triage
  and multi-select are a follow-up.
- Attachment search (#34, backend slice). A second FTS5 index (`attachments_fts`, migration v7)
  over every attachment's filename and MIME type, kept in step by the same external-content
  triggers — so it indexes the attachment rows the sync already writes from BODYSTRUCTURE, with
  no sync-engine changes. A new `mail:searchAttachments` IPC reuses the #33 query sanitiser, ranks
  hits by `bm25`, and joins each to its message (subject, sender, date) for "jump to message"
  context; unnamed inline parts (cid logos) and attachments of deleted messages are excluded.
  Optional account, folder and date-range filters. The results UI is a follow-up.
- Attachments mode (#34, UI slice). A new "Attachments" entry in the sidebar switches the feed to
  an attachment search: type a name or type, and each hit shows the file (icon by MIME, name, size)
  with its message context (subject, sender, date). Clicking a hit jumps to that message in the
  reading pane; a download button saves the file (reusing the #29 path). Account/folder/date filters,
  as in mail search.
- Attachment inline preview (#34, UI slice). A preview button on each hit opens the file in the side
  pane: images render inline and text files as-is; other types (PDF, media, archives, or bytes that
  couldn't be loaded) show a metadata card. The preview offers "Open message" and "Download". Bytes
  are delivered by a new `mail:attachmentBytes` handler as a `data:` URL (the app CSP allows
  `img-src data:` but not `blob:`), materialising the body on first open like download (#80). Inline
  PDF preview is blocked by the CSP (`object-src`/`frame-src 'none'`) and remains a follow-up.
- Drag-and-drop messages into folders (#35, slice 1). Drag a message row from the feed onto a folder
  in the sidebar to move it there; dragging one of several selected rows moves the whole selection
  (the same rule as the context menu). It reuses the move path end to end — the same `moveToFolder`
  behind the #32.3 picker — so there are no backend, IPC or database changes. Drop targets are the
  selected account's folders in the sidebar, and the accessible picker/context-menu move stays. A
  dedicated drag MIME type means only a real row drag is accepted, never stray text or files.
- Folder create / rename / delete (#35, slice 2, backend). New `folder:create`, `folder:rename` and
  `folder:delete` IPC run the server mailbox command (`CREATE` / `RENAME` / `DELETE`) over the sync
  manager's connection pool and then mirror it into the local store. Server-first ordering means a
  rejected create leaves no phantom local folder and a delete the server refuses never drops the local
  mail; a failure rejects the renderer call with the reason to show. Deleting a folder cascades to its
  messages and attachments (and their search index). The folder-management UI (sidebar affordances) is
  the next slice.
- Folder management from the sidebar (#35, slice 2, UI). A "+ New folder" button under each account
  adds a folder inline; right-clicking a folder opens a context menu (the same surface as the message
  rows) with Rename — which turns the name into an inline input — and a destructive Delete, which asks
  for confirmation inline (naming that deleting the folder also removes its mail) before running. Each
  action drives the `folder:create` / `folder:rename` / `folder:delete` IPC from the backend slice and
  refreshes the sidebar; a failure shows the reason under that account. Renderer-only — no new IPC.
- Folder structure sync (#35, slice 3). Each sweep now reconciles the local folder set against the
  server's authoritative `LIST`: a folder deleted (or renamed away) on the server is pruned locally
  instead of lingering forever as a ghost in the move picker and a `UNIQUE(account_id, name)` trap for
  a later re-create. Pruning cascades to the folder's messages, attachments and their search index. A
  folder created locally that the sweep hasn't synced yet is exempt, so a just-made folder is never
  reaped mid-sweep. Folder hierarchy (a nested tree) is a follow-up.
- Gmail labels — read path (#35, slice 4a, backend). Sync now captures each Gmail message's
  `X-GM-LABELS` at the existing envelope-store seam: user labels are mirrored into a new many-to-many
  store (`labels` + `message_labels`, migration v8), and `\`-prefixed system labels (`\Inbox`,
  `\Starred`, …) are filtered out — those are folders or the flagged bit already. Capture is gated on
  the server actually sending the label set (Gmail only), so no other account type touches the new
  tables. The inbox, drafts, search and thread payloads now carry a `labels` array, folded in with a
  single batched lookup rather than a per-row query. Label chips and filter-by-label are the next slices.
- Gmail labels — read UI (#35, slice 4b). Each account's label catalogue now appears as a "Labels"
  section in the sidebar (folded into the accounts payload, so it refreshes with every sweep); picking
  a label switches the feed to just its messages across every folder, reusing the virtualized message
  list. Messages carry their labels as coloured chips in both the list row and the reading pane, with a
  stable per-name hue. Read-only — applying and removing labels is the final slice.
- Gmail labels — apply / remove (#35, slice 4c). The reading pane's expanded message gains a label
  editor: remove a label from its chip, or add one from a picker of the account's catalogue labels it
  doesn't already carry. Each action is optimistic — the `message_labels` write and a `mail:labels`
  push update the chips in the feed and pane at once — and the server-side `X-GM-LABELS` STORE is
  queued through the offline outbox (a new `'label'` op mirroring `'flag'`), so it survives being
  offline and replays with backoff; a give-up is dropped, not surfaced as an error, since the sync
  sweep re-captures labels as the source of truth. Delivered through imapflow's `useLabels`, so it
  targets Gmail's labels, not IMAP flags. Completes custom folders & labels (#35).

### Changed

- Package identity renamed to Nuvora: `package.json` `name` (`mailbird` → `nuvora`,
  mirrored in `package-lock.json`), the product `description`, the `homepage` URL, and
  the preload bridge type (`MailbirdApi` → `NuvoraApi`). The installer identity in
  `electron-builder.yml` (`appId: ai.plune.mailbird`, `productName: Mailbird`,
  `executableName`) and the on-disk database filename (`mailbird.db`) are deliberately
  unchanged — both are release-time concerns (code signing, existing installs).
- Dependency updates (Dependabot): Electron 39 → 43, TypeScript 5 → 6,
  `@types/node` 22 → 26, plus `@electron/rebuild`, `prettier`,
  `eslint-plugin-react-refresh` and the CI actions (`actions/checkout` v4 → v7,
  `actions/setup-node` v4 → v6). TypeScript 6 deprecates `baseUrl`, so the
  `tsconfig` path aliases were switched to explicit relative (`./src/...`)
  mappings. Held back: `vite` 8, `@vitejs/plugin-react` 6 (both need
  `electron-vite` to support Vite 8) and `eslint` 10 (awaiting
  `eslint-plugin-react` support).

### Removed

- The embedded "Google Calendar" app from the sidebar's built-ins (#222). Signed out — every
  integration runs in its own isolated session — calendar.google.com opens Google's sign-in and
  Workspace onboarding inside the app's main pane, which is a dead end; and it duplicated the
  first-party Calendar panel, which reads the same events with the account's own tokens and no
  sign-in dance. Migration v16 deletes the row on existing installs. Anyone who genuinely wants
  the web app can re-add it in "Manage apps…" as a custom integration.

### Fixed

- The light theme resolved no tokens at all. The token sheet's header comment spelled a glob whose
  `*/` closed the comment early, so the prose after it swallowed the light `:root` block into an
  invalid selector and the CSS parser dropped the whole rule — every light value fell back to
  inherited or initial while dark, declared lower down, worked. A text search for "is this token
  defined" cannot see this; the file is now pinned by a test that strips comments and asserts the
  sheet still starts with `:root {`.
- Four custom properties were referenced by the stylesheets and defined nowhere
  (`--nv-accent`, `--nv-danger`, `--nv-highlight`, `--nv-on-accent`), so the colours that used them —
  error text among them — silently inherited instead. All four now resolve, and the token set carries
  no dead entries either.
- Onboarding rendered essentially unstyled. It reads the `--nv-*` tokens but they were declared inside
  `.inbox-app`, a subtree onboarding never enters, so every value was empty and the leftover scaffold
  background showed through. Tokens now live on `:root`.
- Imported mail stored `[object Object]` as its recipients. The .eml/.mbox importer wrote
  `String(parsed.to)` into `to_addresses`; mailparser's address object has no `toString`, so the
  column held that literal for every imported message — which the rules engine's `to` condition, the
  full-text recipients index and the new Mentions lane all then failed to match.
- White text on the account hues ran between 2.25:1 and 3.66:1 — below AA at every size it was used —
  while a comment in the sheet asserted the opposite. The eight hues moved into the token set,
  darkened to clear 4.5:1, and the two that borrowed the semantic AI violet and alert red were
  replaced; that was also the last colour path in the renderer outside the token contract.
- The sync and outbox status pills sat `position: fixed` in the top-right corner, which is where both
  the inbox and the calendar put their primary action — the pills covered "New message" and
  "New event". Passive status moved to the bottom-right, under the sync banner that supersedes it.
- Every navigation label in the sidebar was quietly muted and shrunk: the Gmail-label row and the nav
  row's text span both answered to `.sidebar__label`, and the second rule won.

- An embedded app trapped the rest of the UI (#219). The view is a native layer above all renderer
  content, so with an app open, clicking "Manage apps…" (or any other modal) opened the dialog
  _invisibly beneath it_ — the window read as frozen — and switching mail scope (account, folder,
  drafts) changed the feed behind the view while it kept covering the pane. The main pane now
  shows mail or an app, never both: opening any modal, and switching to any mail scope, closes the
  open panels; reopening an app from the sidebar is one click.

- Clicking a folder in the sidebar did nothing (#217). Folder rows were display-only — the feed
  supported every scope except the folders it was listing. A folder now opens its contents,
  newest first, with the same row behavior as the inbox (read/star, archive/delete, move,
  multi-select, the reading pane), and the folder name titles the feed. Snoozed rows stay visible
  in their folder: snooze hides a message from the inbox feed, not from where it lives.

- A dead Google refresh token surfaced as a raw token-endpoint dump
  (`Google token endpoint returned 400: {"error": "invalid_grant"…}`) in the composer or wherever
  a token was needed, and there was no way in the UI to recover (#214). `invalid_grant` — a revoked
  approval, or Google expiring the token (consent screens in Testing status issue 7-day ones) — now
  reads "Your Google sign-in has expired or was revoked — reconnect the account to continue."
  Reconnecting is reachable again: a sidebar "Add account…" entry opens the provider wizard even
  when accounts exist, and re-running the OAuth flow for a known email refreshes that account's
  tokens in place (the mechanism already existed; no UI could reach it).

- An embedded app's view could **outlive the panel that opened it** (#212). A renderer reload
  (dev hot reload, Ctrl+R) resets the React state to "no integration open" and the inbox renders
  again — but the main-process host kept the view attached: the third-party page floated over the
  mail UI with no header and no ✕, and the only escapes were disabling the app or restarting.
  The renderer now reconciles on mount — a freshly booted renderer always starts with no
  integration open, so any lingering view detaches immediately.

- The calendar's Google connect flow was a dead end when something failed (#210). While the system
  browser sat on Google's consent page, the panel showed "Waiting for Google…" for up to three
  minutes (the flow's internal timeout) with **no cancel** — and after granting access, any failing
  events fetch landed in a Retry loop that couldn't ever succeed or explain itself: the thrown
  error was just `Calendar request failed (403)`, with Google's actual reason (a Calendar API not
  enabled on the OAuth client's project, a workspace admin block, a revoked grant) thrown away.
  Google's error message now reaches the panel verbatim, the failure is logged, "Waiting for
  Google…" has a **Cancel** that stops waiting, and the error line gains **Reconnect** — drop the
  grant and start the consent over — so a broken grant no longer requires restarting the app.

- Google OAuth sign-in was impossible in a **packaged build** (#131). A shipped app can't read
  `.env` — it's excluded from the bundle — so `loadGoogleOAuthConfig` never saw
  `GOOGLE_OAUTH_CLIENT_ID` and Google sign-in stayed `OAUTH_NOT_CONFIGURED` outside `npm run dev`.
  The release build now **bakes the client in at compile time**: `electron.vite.config.ts` `define`s
  the id/secret from the build machine's environment (CI secrets), Rollup replaces the tokens with
  string literals, and a new `bundled-config.ts` reads them. `loadGoogleOAuthConfig` uses them only
  as a fallback **behind** the live environment, so the dev `.env` path is unchanged and a build with
  no client set still behaves as before. No secret is committed or shipped in the repo. (Microsoft
  OAuth #22 has the same env-only limitation but stays out of scope — it's inert until Entra
  registration.)

- Google OAuth sign-in was unusable in `npm run dev` even with a valid
  `GOOGLE_OAUTH_CLIENT_ID` in `.env` (#21 follow-up). Neither Node nor Electron
  auto-loads a `.env` file, so the main process never saw the variable and the flow
  kept returning `OAUTH_NOT_CONFIGURED`. The dev entry (`src/main/index.ts`) now
  loads `.env` into `process.env` via the stdlib `process.loadEnvFile()` — dev-only
  and fail-safe (a missing `.env` is fine). Packaged builds keep reading OAuth config
  from the real environment.

- Sandboxed preload failed to load, leaving `window.mailAPI` undefined in the renderer
  (#127). `secureWebPreferences` runs the preload with `sandbox: true` (#10), where it may
  only `require('electron')` at runtime, but the preload build externalized
  `@electron-toolkit/preload` — so `out/preload/index.js` did a bare
  `require("@electron-toolkit/preload")` the sandbox couldn't resolve, and the whole
  bridge (onboarding IPC and push events) silently broke in dev and packaged builds. Fixed
  by bundling the toolkit into the preload
  (`externalizeDepsPlugin({ exclude: ['@electron-toolkit/preload'] })`); `pack-smoke` now
  asserts the built preload requires nothing but `electron`.

### Added

- **Context menu & bulk actions** (#32, fourth slice — completes #32): the inbox feed gains
  **multi-select** and a **right-click menu**, so triage no longer has to be one row at a time. A
  per-row **checkbox** (shift-click extends a range from the last one) selects messages; while any are
  selected a **bulk action bar** offers Mark read / Mark unread / Archive / Delete / Move to folder /
  Clear over the whole selection. **Right-clicking** a row opens a context menu with the same actions
  for that row — or, if it's part of the selection, for all selected rows (the labels show the count).
  There is deliberately **no bulk IPC**: a mass action is just a loop of the same single-row calls the
  row buttons already make (#32.1–32.3), and main's per-message `mail:flags` / `mail:removed` pushes
  patch the feed — so nothing new had to be added to the main process. The selection reducer (toggle /
  shift-range / prune) is a pure module and unit-tested; the checkboxes and menu that drive it are
  renderer glue. The menu is `position: fixed` at the click point so it draws over the virtualized list
  instead of being clipped, dismisses on Escape or an outside click, and is keyboard/AT-accessible
  (ARIA menu roles). Off in the Drafts feed (drafts are edited, not triaged). Follow-ups: the context
  menu has no Move-to-folder item (the per-row picker and bulk bar cover moves); no arrow-key menu
  navigation; a stray selected id can linger if a background resync drops a row without a `mail:removed`
  push.

- **Move to any folder, incl. across accounts** (#32, third slice): each inbox row gains a **📁 folder
  picker** (a native dropdown, its list grouped by account) to move a message to any folder. A folder on
  the **same account** is a single atomic IMAP `MOVE`; a folder on **another account** — servers can't
  `MOVE` between them — is a copy-then-delete: fetch the source message's full RFC822, `APPEND` it to the
  target, then expunge the source. The order is deliberate — the source copy is never touched until the
  target has it, so a mid-way failure at worst duplicates the message, never loses it. Rides the same
  offline outbox as delete/archive (survives being offline, replays with backoff). Follow-ups: a
  cross-account move resets the copy's read/star flags (it reads as a fresh arrival on the target); a
  given-up move is recovered locally only on a full folder resync; the picker lists the message's own
  folder too (picking it is a no-op); the reading pane has no move affordance yet. The context menu +
  multi-select are the last slice (#32.4).

- **Delete & archive** (#32, second slice): inbox rows gain **Delete** and **Archive** actions that
  move a message to the account's Trash or Archive folder. Each applies in three moves, mirroring the
  read/star slice — an optimistic local **remove** so the row disappears at once, a `mail:removed`
  **push** so every open view drops it (and the reading pane closes if it was showing that message),
  and a **queued IMAP MOVE** through the offline outbox so the move survives being offline and replays
  with the shared backoff. The destination is resolved from the account's SPECIAL-USE role
  (`folders.role`, from sync #159); the renderer never names a folder path. Like a flag change, a move
  is best-effort and never loses mail: the server copy isn't touched until the MOVE lands, so a
  give-up (offline past the retry cap) simply leaves the message where it was on the server. The move
  rides the same `outbox_queue` type-dispatch added for flags (`'move'` alongside `'send'`/`'flag'`),
  executed by a new `applyMove` on the sync manager (open the source folder read-write, `messageMove`
  by UID); the executor and the move semantics are unit-tested with a fake IMAP client and a fake DAO.
  Actions are hidden in the Drafts feed (drafts are edited, not triaged). Scope: this slice is
  **same-account** delete/archive only; move to an arbitrary folder and **cross-account** move are
  #32.3, and the context menu + multi-select are #32.4. Follow-ups: an account with no Trash/Archive
  folder no-ops the action (a no-target fallback — expunge-in-place for delete — is deferred); a
  given-up move is recovered locally only on a full folder resync (the incremental sweep won't re-add
  a locally-removed, server-unchanged message — a durable-move follow-up); and the reading pane has no
  delete/archive affordance of its own yet (list-row only).

- **Read / star, synced through the outbox** (#32, first slice): messages can now be marked
  read/unread and starred/unstarred, and opening a message to read it marks it read automatically.
  Each action applies in three moves — an **optimistic local write** so the list updates instantly, a
  `mail:flags` **push** so every open view patches that one row without a refetch, and a **queued IMAP
  `STORE`** through the offline outbox (#31) so the change survives being offline and replays with the
  shared backoff. Mark-read-on-open is a deliberate main-side action in the body-fetch handler (the
  #29 fetch stays read-only `EXAMINE`, so reading a body never implicitly sets `\Seen`); it no-ops for
  an already-read message or a UID-less local draft. Flag sync is **best-effort**: the #83 CONDSTORE
  sweep is the server-of-truth, so a `STORE` that never lands (offline past the retry cap) is dropped —
  never surfaced as failed mail — and the next sweep reconciles local state to the server's, which is
  the read-state conflict resolution the #31 outbox slice deferred here. The outbox pill stays about
  outbound _mail_ only: flag rows share the queue for persistence + retry but never light it up. The
  inbox list gains per-row **star** and **read-toggle** controls (keyboard-accessible, hidden in the
  Drafts feed). The flag semantics (desired-state → local write + IMAP deltas) and the outbox's new
  flag branch are unit-tested with a fake DAO and injected `applyFlags`; the `STORE` executor (a
  read-write mailbox open on a pooled connection) is covered against a fake IMAP client. Scope: this
  slice is **read/star + sync** only; delete/archive → Trash (#32.2), move incl. cross-account (#32.3),
  and the context menu + multi-select (#32.4) are the remaining slices of #32. Follow-ups: sweep-driven
  flag changes still surface via a list reload (not the `mail:flags` push), the reading pane has no
  star/read affordance of its own yet, and mark-read-on-open opens a second short-lived connection for
  the `STORE` after the body fetch.

- **Offline outbox for outbound mail** (#31): sending is now resilient to a dropped connection.
  Every send is persisted to `outbox_queue` first, then delivered at once — so a send is never lost.
  Online, it delivers immediately and the composer confirms "sent" as before; offline (or on a
  transient network failure) the message stays queued and the composer confirms **"queued — will
  send when you're back online"**, keeping the draft as a safety net. Queued mail replays
  automatically with an exponential backoff (5 s → ×2 → 5 min cap, capped at 5 attempts), and a
  restored connection — OS wake or the renderer's `online` transition — drains the queue at once
  with the backoff reset (mirroring the #86 push re-arm). A crash mid-send is recovered on the next
  launch (rows stuck in `sending` reset to `pending` and replay; delivery is at-least-once — a rare
  duplicate is preferred to a lost message). A new always-available **outbox pill** (top-right,
  under the sync-state pill) surfaces the queue as `sending` / `queued` / `error`, so mail queued
  offline leaves a visible trace after the composer closes. `mail:send` now routes through the
  outbox (`main/mail/outbox.ts`, an SMTP path independent of the IMAP connection pool); the engine
  — persist, deliver, classify, retry/backoff, give-up — is unit-tested with an injected transport
  and clock. Scope: this slice queues **sending** only; queueing flag/move/delete operations and the
  server-is-truth read-state conflict resolution ride with the mailbox-actions work (#32), for which
  the `outbox_queue.type` column and the generic drain are already in place. Follow-ups: no
  view/retry/discard UI for a failed queued message yet (it stays a visible `error` row), and the
  origin draft of a queued send is kept until a delivery-confirmation signal exists.

- **Drafts** (#159, final slice of Compose/send #30): the composer gains a **Save draft** button and
  the sidebar a global **Drafts** feed. Saving compiles the message to MIME without sending
  (`nodemailer` `MailComposer`, `keepBcc` so a draft keeps its Bcc) and IMAP-`APPEND`s it (with the
  `\Draft` flag) to the account's Drafts folder, then kicks a sweep so it lands in the feed. A draft
  needn't be complete — only a sending account is required — so Save bypasses the send validation.
  The Drafts feed is a cross-account read (`mail:listDrafts`) scoped by a new `folders.role`, which
  sync now populates from each mailbox's SPECIAL-USE flag (`\Drafts`/`\Sent`/`\Junk`/`\Trash`/
  `\Archive`); clicking a draft reopens the composer prefilled — To/Cc/**Bcc**, subject and the
  freshly-fetched body restored verbatim (reusing #29's on-open body fetch and #158's ENVELOPE
  dofetch, which now also carries Bcc). A draft is deleted (server expunge + local row) once it is
  **sent** or re-**saved**, so editing a draft replaces it instead of leaving a duplicate; the delete
  is best-effort and idempotent (a server failure keeps the row for a later sync to reconcile, never
  losing a draft still on the server). Two new sync-manager ops (`saveDraft`/`deleteDraft`) run under
  the per-account connection cap; the pure draft→draft mapping (`inbox/reply.ts` `draftFromContext`)
  and the role resolver (`sync/engine.ts` `folderRole`) are unit-tested. Follow-ups: no autosave (the
  Save button is manual), attachments are **not** restored when resuming a draft (shared with
  reply/forward — a resumed draft that had attachments drops them on re-save), plain-text body only,
  and no drafts count badge in the sidebar.

- **Reply / Reply All / Forward** (#158, third slice of Compose/send #30): the reading pane's open
  message gains Reply, Reply all and Forward actions that open the composer prefilled. Recipients
  follow RFC 5322 — Reply targets the original's `Reply-To` (falling back to `From`); Reply All also
  Cc's the other recipients minus your own address, deduped; Forward leaves recipients blank. The
  reply is sent **from the account the original arrived on**, the original is quoted (a `>`-prefixed
  attribution for replies, a forwarded-message header block for forwards), and `In-Reply-To` /
  `References` are set so replies thread. Because the local store keeps only `from` + a `to` snapshot,
  the original's `Cc` / `Reply-To` are dofetched from its IMAP ENVELOPE on demand (a new
  `mail:replyContext` IPC over the sync manager, under the per-account connection cap); offline or a
  fetch failure degrades to the stored row (accurate To, no fresh Cc) so a reply is never blocked. The
  recipient math, subject prefixing, quoting and threading are pure, unit-tested modules
  (`inbox/reply.ts`, `sync/reply-context.ts`); the composer gained an optional prefilled draft.
  Follow-ups: no re-attaching of a forwarded message's attachments, plain-text quoting only
  (HTML-only originals quote empty), Reply All excludes only the account's primary address (not
  aliases), and no pending indicator during the ENVELOPE dofetch.

- **Plain-text composer** (#157, second slice of Compose/send #30): a "New message" button on the
  inbox header opens a modal composer — pick the sending account, address To/Cc/Bcc (comma-,
  semicolon- or newline-separated), write a subject and a plain-text body, attach files via a native
  picker, and send. Sending goes through a new `mail:send` IPC to the SMTP transport (#156); the
  handler resolves the account server-side so `from` is always the account's own identity, never the
  payload's. A send failure comes back as a typed _data_ result (`{ ok:false, kind }`), so the UI
  steers the user by failure kind — re-authenticate (`auth`), try again (`transient`) or give up
  (`permanent`) — rather than surfacing a raw error. Recipient parsing, validation and the
  draft→wire mapping live in a pure module (`inbox/compose.ts`), unit-tested directly; the React
  modal is thin glue. Attachments are sent by path (picked via `mail:pickAttachments`), so no file
  bytes cross the IPC boundary. Follow-ups: rich-text body + inline images, reply/forward
  threading (#158), drafts (#159) and offline outbox replay (#31).

- **Outbound SMTP transport** (#156, first slice of Compose/send #30): a new `sendMessage`
  (`src/main/mail/send.ts`) delivers one composed message for an account over SMTP via
  `nodemailer`. Credentials resolve exactly like the IMAP side (`sync/connection.ts`): an OAuth
  account gets a fresh XOAUTH2 access token from the `AuthProvider` (#25/#76), a password account
  uses the stored `SecretStore` secret. The sending identity is the account's own — never chosen
  by the payload, so a message can't be spoofed from another account — and `requireTLS` is forced
  so credentials are never sent over a stripped/downgraded connection. Failures are classified
  `auth` / `transient` / `permanent` so a caller can re-authenticate, retry, or give up. The
  client factory is injected, so the auth branching, envelope mapping and error classification are
  unit-tested with no real SMTP socket. Transport-only for now: the compose UI + IPC (#157),
  reply/forward threading (#158), drafts (#159) and offline outbox replay (#31) build on it.

- **Reading a thread — sandboxed HTML rendering** (#29): clicking a message opens a reading
  pane beside the list. The thread is a newest-first accordion (`ThreadView`), one message
  expanded at a time ("останній лист першим"). A message's body + attachments load on demand
  when it expands, via a new read-path that also wires up the previously-inert lazy body fetch
  (#80): `mail:messageBody` calls the sync manager's `fetchBody`, which opens a short-lived,
  connection-limited (#86), **read-only** IMAP connection (opening a body never marks it `\Seen`)
  and delegates to `ensureBody` — so bodies are fetched and cached the first time they're read,
  not up front. HTML bodies render inside an `<iframe sandbox="" srcdoc>`: an opaque origin with
  scripts, forms and navigation disabled by the sandbox, under a strict per-document `<meta>`
  CSP — untrusted email markup never touches the app DOM, and no HTML sanitizer is needed.
  **Remote images are blocked by default** (privacy — no tracking pixels) via that CSP
  (`img-src data:`), with a "Show images" banner that widens it to `data: https:` on demand; the
  app-level CSP now permits `https:` images so the opt-in can take effect (a srcdoc frame's
  effective policy is the intersection of the parent's and its own). Attachments are listed under
  the message with human-readable sizes and a **Download** action (`mail:downloadAttachment` →
  a native save dialog, materializing the body first if the bytes aren't cached yet). The pure
  rendering logic (`reading.ts`) and the new handlers are unit-tested; auto-sizing the frame,
  multi-message expansion and marking-read on open are follow-ups.
- **Unified inbox — the app's first real screen** (#28): once an account exists, onboarding
  hands off to a two-pane inbox instead of the add-account form. A read-only IPC surface
  (`mail:listInbox`, `mail:accounts` in `src/main/mail/ipc.ts`) exposes a lean cross-account
  feed from the local store — every account's `INBOX`, newest-first, projected down to the
  columns a list row needs (no message bodies over the wire), plus per-account / per-folder
  unread tallies (`dao.messages.listInbox` / `inboxUnreadByAccount` / `unreadByFolder`). The
  renderer (`src/renderer/src/inbox/`) is a sidebar + virtualized message list: **react-window**
  keeps the list smooth at thousands of rows, each row carries its account's colour (a stripe
  and an avatar monogram derived from the account id), and the sidebar switches between the
  unified "All accounts" view and a single account (whose folders expand inline). Loading /
  empty / error states are handled, and the feed refreshes live off `sync:progress` so new mail
  surfaces during the initial sweep. Colours are derived from the account id (no stored colour
  yet); the reading pane, folder filtering, and an in-sidebar "add account" re-entry are
  follow-ups.
- Sync engine, first slice — initial sync (#77): a held-open **authenticated IMAP
  connection** (`sync/connection.ts` `openImap` — a SASL XOAUTH2 token from the
  `AuthProvider` for OAuth accounts, the stored password otherwise; unlike the credential
  probes it stays logged in for the caller to drive) and **folder sync-point recording**
  (`sync/folders.ts` `syncFolder` — EXAMINE a folder and persist its UIDVALIDITY / UIDNEXT
  / HIGHESTMODSEQ into `folders`, flagging the folder for a full resync when UIDVALIDITY
  changes). Migration v3 adds `folders.highest_modseq` (64-bit modseq stored as TEXT) and a
  `needs_resync` flag. Built as tested modules under `src/main/sync/`, not yet wired into a
  live loop (#78+).
- Sync engine — paginated **envelope FETCH** (#78): `sync/envelopes.ts` `fetchEnvelopes`, an
  async generator that lists a mailbox's UIDs (`UID SEARCH ALL`) and FETCHes their
  envelope-level fields (UID, FLAGS, ENVELOPE, BODYSTRUCTURE, INTERNALDATE, RFC822.SIZE) in
  **newest-first pages of 500**. Pulling the generator is the backpressure — the next page
  is not fetched until the current one is consumed — with an optional inter-page throttle;
  **resume is by UID checkpoint** (each page reports its lowest UID as the `cursor` to pass
  back as `fromUid`). Fetch-only: parsing + DB upsert are #79, persisting the cursor is the
  sync loop (#82). Still a tested module under `src/main/sync/`, not wired into a live loop.
- Sync engine — **envelope parsing + persistence** (#79): `sync/messages.ts` `storeEnvelopes`
  maps each fetched envelope (#78) into a `messages` row and **upserts by (folder_id, uid)**, so
  re-fetching a page updates in place instead of duplicating — while preserving columns later
  slices own (`thread_id` #81, bodies #80). ImapFlow already parses ENVELOPE, so this maps
  fields (subject, From/To, date with an INTERNALDATE fallback, Message-ID, flags) rather than
  re-parsing raw headers. **BODYSTRUCTURE** is walked into `attachments` rows — metadata only
  (filename, MIME type, size, Content-ID, part id); bodies are downloaded lazily in #80 — and an
  inline-only cid image is stored for the renderer without lighting up `has_attachments`. Backed
  by a generic `crud.upsert` (INSERT … ON CONFLICT … RETURNING id). Still a tested module under
  `src/main/sync/`, not yet wired into a live loop (#82).
- Sync engine — **lazy message bodies** (#80): `sync/bodies.ts` `ensureBody` fetches a message's
  full source on demand (`FETCH BODY[]`) when its body isn't cached, parses the MIME with
  **mailparser**, and caches the plaintext/HTML body + snippet on the `messages` row (`body_fetched`
  flips to 1) while writing real attachments' bytes to file storage and linking them back onto the
  #79 `attachments` rows (`storage_path`). Inline cid images ride along in the HTML as data: URIs,
  so they need no separate file; a re-synced envelope carries a downloaded `storage_path` forward
  instead of orphaning the file. The message-open trigger and background prefetch of the last N
  bodies are the sync loop (#82). Still a tested module under `src/main/sync/`, not wired into a
  live loop.
- Sync engine — **message threading** (#81): `sync/threading.ts` groups an account's messages into
  `threads` with a union-find over the reply graph — a JWZ-style pass that unites messages by
  `In-Reply-To` / `References` (tolerating a missing intermediate) and by a shared Message-ID across
  folders, then falls back to a normalized subject (Re:/Fwd:/… stripped) within a 7-day window so a
  reply whose headers were dropped still lands on its conversation. `rebuildThreads` rewrites the
  account's `threads` rows (subject, `last_message_at`, `message_count`, `unread_count`) idempotently.
  Note: ENVELOPE has no `References` header, so `reference_ids` is unpopulated today — threading runs
  on `In-Reply-To` + subject and strengthens once a follow-up fills `reference_ids`. Still a tested
  module under `src/main/sync/`, not wired into a live loop (#82).
- Sync engine — **live initial-sync loop: progress, cancel, resume** (#82): the slice that finally
  wires the bottom-up modules (#77–#81) into a **running loop**. `sync/engine.ts` `syncAccount` sweeps
  an account's folders — record sync points (#77), page envelopes (#78), upsert (#79), thread (#81) —
  emitting **event-driven progress** (current folder, folder X of Y, messages stored) over the #89 push
  pipe and honouring an **AbortSignal**. `sync/manager.ts` is the main-process driver: a **queue with a
  concurrency limit** (one account at a time) that opens the authenticated connection (#77), streams
  progress to the window, and exposes **cancel** (a new `sync:cancel` IPC). **Resume is durable** —
  migration v4 adds `folders.sync_cursor` (the resume floor, advanced only _after_ a page is fully
  committed) and `initial_synced` (a completed folder is skipped wholesale); an abort or crash resumes
  strictly below a persisted page, never mid-page, so a cancel can't corrupt state. Auto-starts when an
  account is added (manual or OAuth). A renderer banner (`components/SyncProgress.tsx`, the first
  consumer of the #89 pipe) shows per-account progress with a Cancel button. The orchestrator stays pure
  (unit-tested with a fake client + node:sqlite); opening the socket and the queue/cancel registry are
  the manager's job. Catching up on _new_ mail after the first sweep is incremental sync (#83).
- Sync engine — **incremental sync via CONDSTORE** (#83), the first slice of incremental sync (#27).
  A folder whose initial sweep already finished is no longer skipped wholesale: `syncAccount` runs
  `sync/incremental.ts` `incrementalSyncFolder`, which asks the server only for what moved since the
  stored checkpoint. `FETCH 1:* (UID FLAGS) (CHANGEDSINCE <HIGHESTMODSEQ>)` returns just the messages
  whose MODSEQ advanced — their `\Seen`/`\Flagged`/`\Answered`/`\Deleted` are written back
  (`dao.messages.setFlags`) — while any UID at or above the stored UIDNEXT is new mail whose envelope
  is fetched and stored (reusing #78/#79). The checkpoint (`highest_modseq`, `uid_next`) advances only
  _after_ a clean pass, so an abort simply re-runs the same CHANGEDSINCE window next time (flag writes
  are idempotent). A server without CONDSTORE — or a folder synced before a MODSEQ was recorded — falls
  back to a full flag scan; a UIDVALIDITY change demotes the folder to a fresh initial sweep. Migration
  v5 adds the `messages.answered` / `messages.deleted` columns the sweep reconciles. Pure orchestration,
  unit-tested with a fake client + node:sqlite.
- Sync engine — **deletion detection: QRESYNC VANISHED + fallback UID scan** (#84), extending
  incremental sync (#27). An expunged message just disappears from the mailbox, so #83's CHANGEDSINCE
  flag sweep never sees it. Two paths recover them: on a **QRESYNC** connection (`sync/connection.ts`
  now opens IMAP with `qresync: true`) imapflow appends `VANISHED` to the same CHANGEDSINCE fetch and
  the server's `VANISHED (EARLIER)` UIDs arrive as `'expunge'` events, which `incrementalSyncFolder`
  collects; without QRESYNC (Gmail, Yahoo, or no CONDSTORE at all) one `UID SEARCH ALL` lists the
  mailbox's current UIDs and any locally-stored UID the server no longer has is treated as expunged.
  Either way the vanished rows are **hard-deleted** (`dao.messages.removeByUids`, chunked past SQLite's
  bound-variable limit for a large expunge; attachments cascade) — distinct from the `\Deleted` _flag_
  the sweep mirrors — and a deletion pass now triggers the thread rebuild so thread aggregates stay
  correct. Deletes run _before_ the checkpoint advances, so an abort re-detects the same set next pass
  (idempotent). Pure orchestration, unit-tested with a fake client (both VANISHED and scan paths) +
  node:sqlite.
- Sync engine — **live push via IMAP IDLE** (#85), extending incremental sync (#27). Once an account
  is synced, new mail no longer waits for a poll: a **dedicated** held-open IMAP connection sits in
  IMAP IDLE on INBOX (`sync/idle.ts` `watchFolder`) and each server push — `'exists'` (a message-count
  rise = new mail) or `'expunge'` (a deletion) — triggers an **incremental catch-up** (#83/#84), so the
  push path reuses the same reconcile logic rather than fetching inline. The connection is separate from
  the sweep's command connection so IDLE never blocks it, and the manager's `start()` dedupe **coalesces
  a burst** of pushes into a single pass. `sync/manager.ts` gains `watch(accountId)` / `unwatch(accountId)`
  (a per-account IDLE-connection registry mirroring the sweep's queue); an account added (manual or OAuth)
  now both syncs and starts watching. imapflow's auto-IDLE keeps the folder in IDLE and re-enters after
  each break; a dropped socket ends the watch (reconnect/backoff is #86). The watcher is pure event
  plumbing over a structural client, unit-tested with a fake emitter — no socket. _Follow-ups:_ resuming
  watch for pre-existing accounts on launch (pairs with a startup sweep), IDLE on secondary folders, and
  re-triggering a push that lands mid-sweep.
- Sync engine — **self-healing push: IDLE keepalive + reconnect with backoff** (#86, first slice),
  making the #85 watcher resilient. Two timeouts are handled: the server's **~29-min IDLE limit** — the
  IMAP connection now sets imapflow's **`maxIdleTime`** (`sync/connection.ts`, ~9 min) so IDLE is broken
  and re-issued well before it, inert on the sweep connection which never idles that long — and a
  **dropped socket / failed connect**, where `sync/manager.ts`'s watcher is now a **reconnect loop**:
  on any drop that wasn't a user `unwatch`, it waits an **exponential backoff** (1 s → ×2 → capped at
  5 min) and reconnects, resetting the backoff on each successful connect so a long-lived connection
  that finally drops retries fast while an unreachable server backs off. The backoff wait is abortable —
  `unwatch` mid-backoff stops the loop at once. Deterministic unit tests inject the connect/backoff seams
  (no real timers or socket). _Remaining #86 slices:_ react to OS sleep/wake + network loss/restore,
  per-account concurrent-connection limits, and a global sync-state (idle/syncing/error) indicator in the
  UI.
- Sync engine — **push recovery on OS wake + network restore** (#86, second slice). A slept or
  network-dropped socket can sit half-open with no clean `'close'` until a slow TCP timeout, and a
  watcher already mid-backoff won't retry until its wait ends — either way live push stalls. The sync
  manager gains **`rearmWatchers()`**, which drops every active watcher's connection and reconnects it
  immediately with the backoff reset. It is wired to two triggers: Electron **`powerMonitor`'s `resume`**
  event (main process) and the renderer forwarding the browser's **`online`/`offline`** transitions over a
  new typed `network:changed` IPC channel. Both just re-arm — the reconnect loop (first slice) does the
  actual recovery. `rearmWatchers` is unit-tested (re-arms every watcher on a fresh connection, no-op when
  nothing is watched, and rescues a watcher parked in backoff).
- Sync engine — **per-account connection limit** (#86, third slice). A new `sync/connection-limit.ts`
  semaphore caps how many IMAP connections one account may hold open at once, so an overlapping sweep,
  IDLE watch and reconnect can never trip a provider's per-account connection cap. Every `openImap` for
  an account — sweep (`runOne`) or watch — first `acquire`s a permit and frees it on logout; at the cap
  a caller **waits** (a sweep must never fail merely because the watch holds a slot) rather than
  rejecting, and a caller that aborts while queued simply skips opening. The default cap is **3** (one
  held-open watch + one sweep + reconnect/re-arm headroom, well under Gmail's ~15) with a hard floor of
  2, since the watch holds its permit for its whole life. Unit-tested at the limiter (cap / FIFO wait /
  abort-while-queued / idempotent release / per-account isolation) and the manager (watch + sweep hold
  at once, each sweep permit freed — no leak).
- Sync engine — **global sync-state indicator** (#86, final slice — closes #86). The sync manager now
  rolls every account's sweep + push-connection health into one **app-wide** tri-state and pushes it over
  the previously-emitterless `sync:connection` channel: **`syncing`** while any initial/incremental sweep
  is in flight, **`error`** when the latest sweep or a push reconnect failed and hasn't recovered, else
  **`idle`**. It is deduped (emitted only on a change, so a busy sweep's per-page progress doesn't spam
  identical states) and a cancel counts as a clean stop, never an error. A small always-present
  `SyncStatus` pill (top-right) renders it — the sole consumer of `sync:connection`, sitting apart from
  the per-account `SyncProgress` banner. The provisional per-account `ConnectionStateEvent` shape is
  finalized to this global `{ state: 'idle' | 'syncing' | 'error'; detail? }`. The rollup is unit-tested
  in the manager (idle→syncing→idle, sweep-failure→error, cancel-stays-idle, push-reconnect error→idle,
  dedupe); the thin renderer pill follows the untested-glue pattern (no DOM test infra).
- **Single-flight** OAuth token refresh (#76): when several callers hit an expired access
  token at once — a sync sweep opening many folders, or a burst of reactive 401s — they now
  share **one** in-flight refresh per account instead of each firing its own. `getAccessToken`
  and `forceRefresh` (`accounts/auth-provider.ts`) route through a per-account promise registry
  (a process-wide default, injectable for tests); concurrent callers await the same
  freshly-minted token and it is persisted once. The slot is cleared when the refresh settles —
  success _or_ failure — so a revoked-token rejection doesn't poison the account: the next
  attempt (after re-auth) starts clean rather than replaying a dead promise. Made real by the
  live sync loop (#82), which is the first code to refresh concurrently.
- **Full-graph message threading via the References header** (#143): initial sync now fetches
  `BODY.PEEK[HEADER.FIELDS (REFERENCES)]` alongside the envelope (`sync/envelopes.ts`) and parses
  it into `messages.reference_ids` (`sync/messages.ts`). The IMAP ENVELOPE carries Message-ID and
  In-Reply-To but **not** References, so threading (#81) had been running on In-Reply-To + subject
  alone; its reference-graph branch — already implemented and tested but dormant for lack of data —
  now activates, so replies thread by the full JWZ chain (tolerating missing intermediates and deep
  quoting) with **no threading-code change**. The header is bundled into the existing FETCH (one
  round-trip, header-only) and is a PEEK, so syncing never marks mail `\Seen`.
- Provider-first onboarding picker: choose Google / Microsoft / Other, with Yahoo and
  Exchange shown as coming-soon. Reuses the existing OAuth and manual IMAP/SMTP flows;
  the picker's routing is a pure, unit-tested module (#136).
- SASL **XOAUTH2** authentication for IMAP (imapflow) and SMTP (nodemailer) plus
  automatic OAuth token refresh (#25). A unified `AuthProvider`
  (`accounts/auth-provider.ts`) reads the durable `SecretStore` (#24) and returns a
  currently-valid access token — refreshing and re-persisting when it is within a minute
  of expiry — dispatching per provider: Google via a new `refreshGoogleTokens` token POST,
  Microsoft via the existing `acquireTokenSilent` cache refresh, Yahoo a documented
  not-yet-implemented slot (#23). OAuth credentials are now persisted in one normalized
  shape (`StoredCredential`, absolute `expiresAt`) at both onboarding and refresh.
  `verifyOAuthConnection` (`accounts/oauth-connect.ts`) proves the XOAUTH2 path end to end
  and force-refreshes once on an auth failure before giving up. Every side effect is
  injected, so the whole arc is unit-tested with no live tokens; the live IMAP/SMTP sync
  that consumes it is #26.
- Durable, encrypted-at-rest storage of account credentials via Electron `safeStorage`
  (`account_secrets` table, `SecretStore`); in-memory fallback when the OS keychain is
  unavailable, never plaintext on disk (#24).
- Microsoft/Outlook OAuth2 sign-in for account onboarding (#22). Reuses the #21
  native-app flow (RFC 8252: Authorization Code + **PKCE** S256, the system browser,
  a throwaway `127.0.0.1` loopback catcher and `state` CSRF check) but delegates the
  token plumbing to `@azure/msal-node`: msal builds the consent URL and redeems the
  code, and — unlike Google — keeps the refresh token in its own **serialized token
  cache** rather than returning it. So the durable blob stored for an Outlook account
  is `getTokenCache().serialize()`, and refresh is `acquireTokenSilent` against a
  rehydrated cache (`refreshMicrosoftTokens`), not a manual token POST. The
  `account:startOAuth` request now carries `provider: 'google' | 'microsoft'`; the
  handler maps a Microsoft sign-in to an `outlook` / `oauth2` account on Office 365's
  hosts (matching autoconfig), and the onboarding form shows a "Continue with
  Microsoft" button when autoconfig flags an Outlook domain (incl. hotmail/live/msn).
  The loopback redirect uses the host `localhost` (not `127.0.0.1`) because Entra only
  ignores the ephemeral port for a `localhost` redirect URI — so register
  `http://localhost`; the listener still binds 127.0.0.1 (`runLoopbackAuth` gained a
  `redirectHost` param, since Google mandates the opposite).
  The msal client is injected behind a narrow structural interface, so
  `test/oauth-microsoft.test.ts` exercises the whole flow — happy path, refresh and
  every coded error — with no real Microsoft, browser, Electron or msal. The client ID
  is supplied via `MICROSOFT_OAUTH_CLIENT_ID` (a public native client, PKCE only — no
  secret); until it is set the flow returns `OAUTH_NOT_CONFIGURED`. Follow-ups: using
  the tokens for IMAP/SMTP via XOAUTH2 and a unified `AuthProvider` (#25), durable
  cache storage (#24/#72), and the Entra app registration + packaged-build config
  (maintainer step, tracked with #131).

- Google OAuth2 sign-in for account onboarding (#21). A new `account:startOAuth`
  IPC channel runs the native-app OAuth flow (RFC 8252) in the main process:
  Authorization Code + **PKCE** (S256), the user's **system browser** via
  `shell.openExternal` (never an embedded web view), a throwaway loopback server on
  `127.0.0.1:0` to catch the redirect, and `state` CSRF validation. The code is
  exchanged for tokens at Google's endpoint and the account email is read from the
  OpenID `id_token`; the onboarding form shows a "Continue with Google" button when
  autoconfig flags Gmail. Tokens are held through the existing `safeStorage` stub
  (durable storage is SecretStore #24/#72). Every side effect (fetch, browser, env)
  is injectable, so `test/oauth.test.ts` exercises the whole flow with no real
  Google. The Google client ID is supplied via `GOOGLE_OAUTH_CLIENT_ID`
  (see `docs/architecture.md`); until it is set the flow returns
  `OAUTH_NOT_CONFIGURED`. Follow-ups: the button is offered for consumer Gmail only,
  the `provider` request field is a seam for Outlook/Yahoo OAuth (#22/#23), and the
  packaged build will read the client ID from a bundled config rather than the env.

- Typed push-event channels main → renderer (#89). Extends the `window.mailAPI` bridge
  with a single generic `on(channel, listener)` subscription — plus the existing
  `onMailNew` kept as an alias — that returns an unsubscribe function; the preload only
  wires channels on the `IpcEventChannels` allow-list, so the renderer can never listen
  on a request/response or arbitrary channel. Adds three typed push channels to
  `src/shared/ipc.ts` alongside the existing `mail:new` — `mail:flags` (`MailFlagsEvent`),
  `sync:progress` (`SyncProgressEvent`) and `sync:connection` (`ConnectionStateEvent`).
  Renderer side: a `useIpcEvent(channel, handler, { throttleMs })` React hook
  (`src/renderer/src/hooks/`) that subscribes for a component's lifetime and tears the
  listener down on unmount, backed by a leading+trailing `throttle` (latest-wins) so a
  burst of high-frequency events (e.g. sync progress) can't overwhelm React re-renders.
  The push payload shapes are provisional plumbing — their final models are owned by the
  sync/action issues (#77–#82, #83, #86, #32). Unit-tested in `test/throttle.test.ts` and
  `test/ipc-events.test.ts`; the optional MessagePort transport for very high-frequency
  streams is deferred.

- Typed IPC contract and unified error format (#88). Request/response now flows
  through typed wrappers — `handleIpc(ipcMain, channel, handler)` on main and
  `invokeIpc` in the preload bridge — that take their request/response types from the
  shared `IpcRequestMap`, so a channel/payload mismatch is a compile error. Errors a
  handler throws are normalized to a uniform `IpcError` envelope
  (`{ code, message, details? }`), serialized across IPC and decoded on the renderer,
  so callers always catch the same shape (distinct from a channel's own expected
  `{ ok: false, code }` data results). A compile-time guard (`IpcChannelsAreTyped`)
  fails `npm run typecheck` if a channel is added without a matching contract entry.

- Manual IMAP/SMTP account onboarding with autoconfig (#20, #90). A new onboarding
  form (`src/renderer/src/onboarding/`) collects email, IMAP/SMTP host/port/TLS and
  login/password, validates them (`src/shared/account-validation.ts`, re-checked on the
  main side), and can live-probe the login before saving — `imapflow` for IMAP,
  `nodemailer.verify()` for SMTP — reporting per-server results. Typing an email
  auto-fills the servers from a bundled provider table (Gmail/Outlook/Yahoo/iCloud +
  aliases) with a Thunderbird ISPDB network fallback, and flags providers that require
  OAuth (the flow itself is Sprint 1.2). The account row is persisted through the DAO;
  the password goes through a `safeStorage` stub (in-memory until SecretStore, #24/#72).
  Adds IPC channels `account:autoconfig`, `account:testConnection`, `account:add` and
  the `src/main/accounts/` module.

- Typed IPC framework over `contextBridge` (#19): the renderer now talks to main
  only through a narrow, typed `window.mailAPI` bridge (`src/preload/index.ts`).
  Request/response goes through `ipcMain.handle` / `ipcRenderer.invoke` — the seed
  channel `app:getInfo` returns `{ appVersion, electronVersion, platform }` — while
  push events flow the other way via `webContents.send`, exposed as
  `onMailNew(listener)` subscriptions that return an unsubscribe function (no leaked
  listeners). Handlers are registered by `registerIpcHandlers(ipcMain)` and pushes
  sent by `emitToWindow(window, channel, payload)` in the new `src/main/ipc.ts`. The
  cross-process contract in `src/shared/ipc.ts` now carries typed `IpcRequestMap` /
  `IpcEventMap` payload maps (`AppInfo`, `MailNewEvent`) alongside the channel-name
  constants. Unit-tested in `test/ipc.test.ts` (handler registration + return shape,
  typed `webContents.send`). Follow-ups: a unified error envelope and a lint rule
  enforcing typed channels (#88); the progress push channel and the final new-mail
  payload shape (#89/#82).
- Typed data-access layer over the mail store (#18): `createDao(db)`
  (`src/main/db/dao.ts`) returns a per-entity API — `accounts` / `folders` /
  `threads` / `messages` / `contacts` / `attachments` / `outbox` — each with
  `create` / `get` / `update` / `remove` plus natural finders (`getByEmail`,
  `listByAccount`, `listByFolder`, `listByThread`, `listByStatus`) and a
  `transaction()` helper (atomic, rolls back on throw). All queries are
  parameterised prepared statements; typed row and `New*` models live in
  `src/main/db/models.ts`, generic CRUD primitives in `src/main/db/crud.ts`.
  Unit-tested against Node's built-in `node:sqlite` (the native driver can't load
  under Vitest) covering CRUD, foreign-key cascade and transaction commit/rollback.
- Local database schema and migration engine (#17): a versioned, forward-only
  migration runner (`src/main/db/migrations.ts`) that applies pending steps on
  startup, each in its own transaction with rollback-on-failure, tracked in a
  `schema_migrations` table. The baseline `001_init.sql` migration creates the
  `accounts` / `folders` / `threads` / `messages` / `contacts` / `attachments` /
  `outbox_queue` tables with `ON DELETE CASCADE` relations and the
  account/folder/thread/date/uid indexes; the engine now enables
  `foreign_keys = ON`. Documented with an ER diagram and an "adding a migration"
  guide in `docs/architecture.md`, unit-tested in `test/migrations.test.ts`, and
  the real DDL is exercised against the engine by `npm run smoke:db`.
- Project documentation: a rewritten `README.md` (product description, stack,
  requirements, how to run, script reference) now branded **Nuvora** with a CI
  badge pointing at the correct repo; a new `CONTRIBUTING.md` (branch naming, PR
  flow, Conventional Commits, code style, architecture boundaries, labels); and a
  `docs/architecture.md` expanded with high-level **Data (local database)** and
  **Sync (planned)** sections alongside the existing processes/IPC map. (#16)
- Issue templates (YAML forms) under `.github/ISSUE_TEMPLATE/` — `feature`,
  `bug`, `task`, `chore` — plus a `config.yml` that disables blank issues and
  links Discussions. A committed label scheme (`.github/labels.yml`) codifies the
  `type-*` / `phase-*` / `sprint-*` / `role-*` / `priority-*` convention with
  colour coding and descriptions, applied/synced to the repo by
  `.github/sync-labels.sh`. (#15)
- GitHub Actions CI (`.github/workflows/ci.yml`): on every push to `main` and on
  pull requests, an OS matrix (`ubuntu-latest` + `windows-latest`) runs `npm ci`
  (which rebuilds the native `better-sqlite3` addon via `postinstall`) then
  `lint`, `typecheck`, `test` and `build`. In-flight runs for the same ref are
  cancelled (`concurrency`) and a status badge was added to the README. (#13)
- Pre-commit hook via `husky` + `lint-staged`: staged JS/TS files are run through
  `eslint --fix` then `prettier --write`, and other formats (`json`/`yaml`/`md`/
  `css`/`html`) through `prettier --write`, so commits stay lint- and format-clean.
  The hook is installed by the `prepare` (`husky`) script. A `.gitattributes`
  (`* text=auto eol=lf`) enforces the LF line endings already declared in
  `.editorconfig`/Prettier so Windows checkouts don't leak CRLF into commits.
  (ESLint, Prettier and EditorConfig configs themselves landed with the initial
  scaffold.) (#8)
- `electron-builder` packaging for the three desktop platforms — Windows
  `nsis` installer, macOS `dmg`, Linux `AppImage` — with real app metadata
  (`appId: ai.plune.mailbird`, `productName: Mailbird`) and icons from `build/`.
  The `better-sqlite3` native addon (#11) is kept out of the asar (`asarUnpack`)
  so it loads at runtime, and electron-builder's own rebuild is disabled
  (`npmRebuild: false`) to defer to the `postinstall` `electron-rebuild`. New
  `pack` (current-OS unpacked build) and `smoke:pack` scripts; the latter runs a
  `scripts/pack-smoke.mjs` check asserting the app executable and the unpacked
  native binary are present. Code signing / notarization and the full
  cross-platform build matrix are follow-ups (#13). (#12)
- Local SQLite engine in the main process via `better-sqlite3`, with a thin
  `src/main/db` bootstrap (open under `app.getPath('userData')`, `journal_mode=WAL`,
  lifecycle close on quit). The native module is rebuilt against Electron's ABI by
  `@electron/rebuild` in `postinstall` and kept out of the bundle through
  `externalizeDepsPlugin`. A `smoke:db` script (run under Electron) creates a temp
  DB and round-trips a row. Schema/DAO are deferred to #17/#18. (#11)
- Secure main `BrowserWindow` defaults: `contextIsolation`, `sandbox`,
  `webSecurity` on and `nodeIntegration` off via a tested `secureWebPreferences`
  factory; navigation guards (`will-navigate` blocks cross-origin loads,
  `setWindowOpenHandler` denies popups, external links open in the OS browser);
  and a header-delivered baseline Content-Security-Policy (strict in prod, HMR
  relaxations dev-only). (#10)
- Electron process structure (`src/main` / `src/renderer` / `src/preload`) with a
  `src/shared` cross-process contract layer, path aliases (`@main`, `@preload`,
  `@renderer`, `@shared`) wired in both electron-vite and tsconfig, and
  `docs/architecture.md` documenting the boundaries. (#9)
