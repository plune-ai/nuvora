/**
 * Cross-process contract for IPC.
 *
 * Lives in `src/shared` because the same channel names and payload types must be
 * referenced from three processes — main (`ipcMain.handle` / `webContents.send`),
 * preload (`ipcRenderer` bridge) and, transitively, the renderer. This module is
 * the single source of truth that keeps the boundaries in sync.
 *
 * Keep this module free of `electron`, Node and DOM imports: it is compiled into
 * every target (node + web).
 */

/** IPC channel names. Reference these constants instead of bare strings. */
export const IpcChannel = {
  /** Request/response: renderer asks main for static app/runtime facts. */
  GetInfo: 'app:getInfo',
  /** Request/response: resolve server settings from an email domain (#90). */
  AccountAutoconfig: 'account:autoconfig',
  /** Request/response: probe IMAP + SMTP login for a manual account (#20). */
  AccountTestConnection: 'account:testConnection',
  /** Request/response: persist a validated manual account (#20). */
  AccountAdd: 'account:add',
  /** Request/response: run the OAuth2 sign-in flow for a provider and add the account (#21). */
  AccountStartOauth: 'account:startOAuth',
  /** Request/response: the unified inbox feed — INBOX messages across accounts, or one (#28). */
  MailListInbox: 'mail:listInbox',
  /** Request/response: accounts + folders + unread counts for the sidebar (#28). */
  MailAccounts: 'mail:accounts',
  /** Request/response: a thread's messages (headers, latest first) for the reading pane (#29). */
  MailThread: 'mail:thread',
  /** Request/response: a message's body + attachments, live-fetched on demand when opened (#29). */
  MailMessageBody: 'mail:messageBody',
  /** Request/response: save an attachment to a user-chosen path (#29). */
  MailDownloadAttachment: 'mail:downloadAttachment',
  /** Request/response: an attachment's bytes as a data: URL for inline preview (#34). */
  MailAttachmentBytes: 'mail:attachmentBytes',
  /** Request/response: send a composed message via SMTP for an account (#157, Compose/send #30). */
  MailSend: 'mail:send',
  /** Request/response: open a native file picker, returning the chosen attachments (#157). */
  MailPickAttachments: 'mail:pickAttachments',
  /** Request/response: the addressing + threading context to reply to / forward a message (#158). */
  MailReplyContext: 'mail:replyContext',
  /** Request/response: save a composed message as an IMAP draft — APPEND to the Drafts folder (#159). */
  MailSaveDraft: 'mail:saveDraft',
  /** Request/response: delete a stored draft — server expunge + local remove (#159). */
  MailDeleteDraft: 'mail:deleteDraft',
  /** Request/response: queue a composed message for delivery at a chosen time (#37). */
  MailScheduleSend: 'mail:scheduleSend',
  /** Request/response: messages waiting to be sent, soonest first (#37). */
  MailListScheduled: 'mail:listScheduled',
  /** Request/response: cancel a scheduled message, handing its content back for editing (#37). */
  MailCancelScheduled: 'mail:cancelScheduled',
  /** Request/response: the drafts feed — Drafts-folder messages across accounts (#159). */
  MailListDrafts: 'mail:listDrafts',
  /** Request/response: the label feed — messages carrying a given Gmail label, across folders (#35). */
  MailListByLabel: 'mail:listByLabel',
  /** Request/response: one folder's contents, newest first — the sidebar's per-folder feed (#217). */
  MailListFolder: 'mail:listFolder',
  /** Request/response: one smart lane's feed — the lane's predicate over stored mail. */
  MailListLane: 'mail:listLane',
  /** Request/response: unread count per smart lane, for the sidebar badges. */
  MailLaneCounts: 'mail:laneCounts',
  /** Request/response: full-text search across all stored mail (FTS5), with filters (#33). */
  MailSearch: 'mail:search',
  /** Request/response: full-text search over attachment filename + MIME type (FTS5), with filters (#34). */
  MailSearchAttachments: 'mail:searchAttachments',
  /** Request/response: set a message's read/star flags — optimistic local write + queued IMAP STORE (#32). */
  MailSetFlags: 'mail:setFlags',
  /** Request/response: add/remove a Gmail label on a message — optimistic local write + queued IMAP STORE (#35). */
  MailSetLabel: 'mail:setLabel',
  /** Request/response: hide a message from the inbox until a given time, or bring it back (#36). */
  MailSnooze: 'mail:snooze',
  /** Request/response: the snoozed feed — messages waiting to return, soonest first (#36). */
  MailListSnoozed: 'mail:listSnoozed',
  /** Request/response: delete (→ Trash) or archive a message — optimistic local drop + queued IMAP MOVE (#32). */
  MailMove: 'mail:move',
  /** Request/response: move a message to any folder, same account or another (cross-account) (#32). */
  MailMoveToFolder: 'mail:moveToFolder',
  /** Request/response: every inbox rule, in evaluation order (#38). */
  RulesList: 'rules:list',
  /** Request/response: create an inbox rule; it appends to the end of the order (#38). */
  RulesCreate: 'rules:create',
  /** Request/response: update a rule — its conditions/actions, its name, enabled, or position (#38). */
  RulesUpdate: 'rules:update',
  /** Request/response: delete an inbox rule (#38). */
  RulesDelete: 'rules:delete',
  /** Request/response: run the rules over existing inbox mail, on demand (#38). */
  RulesRun: 'rules:run',
  /** Request/response: the integrations available to embed in the sidebar (#43). */
  IntegrationsList: 'integration:list',
  /** Request/response: show an integration in the given panel bounds, loading it on first use (#43). */
  IntegrationsShow: 'integration:show',
  /** Request/response: hide the visible integration without unloading it (#43). */
  IntegrationsHide: 'integration:hide',
  /** Request/response: move/resize the visible integration as its panel changes (#43). */
  IntegrationsSetBounds: 'integration:setBounds',
  /** Request/response: unload an integration completely, freeing its process (#43). */
  IntegrationsUnload: 'integration:unload',
  /** Request/response: which Google services an account has granted (#45). */
  GoogleGrants: 'google:grants',
  /** Request/response: run consent for a Google service on an account (#45). */
  GoogleConnect: 'google:connect',
  /** Request/response: forget a Google service grant, keeping the mailbox signed in (#45). */
  GoogleDisconnect: 'google:disconnect',
  /** Request/response: the account's upcoming calendar events (#45). */
  GoogleCalendarEvents: 'google:calendarEvents',
  /** Request/response: search the account's Drive files (#45). */
  GoogleDriveFiles: 'google:driveFiles',
  /** Request/response: download a Drive file so it can be attached to a message (#45). */
  GoogleDriveAttach: 'google:driveAttach',
  /** Request/response: the whole catalog, enabled or not, for the manager (#44). */
  IntegrationsCatalog: 'integration:catalog',
  /** Request/response: add or edit a custom integration (#44). */
  IntegrationsSave: 'integration:save',
  /** Request/response: enable or disable an integration (#44). */
  IntegrationsSetEnabled: 'integration:setEnabled',
  /** Request/response: remove a custom integration; a built-in is refused (#44). */
  IntegrationsRemove: 'integration:remove',
  /** Request/response: every contact with its correspondence stats and groups (#40). */
  ContactsList: 'contact:list',
  /** Request/response: create or update a contact by hand (#40). */
  ContactsSave: 'contact:save',
  /** Request/response: delete a contact (#40). */
  ContactsDelete: 'contact:delete',
  /** Request/response: address-completion candidates for the composer, best-known first (#40). */
  ContactsComplete: 'contact:complete',
  /** Request/response: every contact group, per account (#40). */
  ContactGroupsList: 'contactGroup:list',
  /** Request/response: create a contact group (#40). */
  ContactGroupsCreate: 'contactGroup:create',
  /** Request/response: delete a contact group (its memberships cascade) (#40). */
  ContactGroupsDelete: 'contactGroup:delete',
  /** Request/response: add or remove a contact's membership of a group (#40). */
  ContactGroupsSetMember: 'contactGroup:setMember',
  /** Request/response: every signature, grouped per account, default first (#39). */
  SignaturesList: 'signature:list',
  /** Request/response: create a signature for an account (#39). */
  SignaturesCreate: 'signature:create',
  /** Request/response: update a signature — its name, bodies, or default flag (#39). */
  SignaturesUpdate: 'signature:update',
  /** Request/response: delete a signature (#39). */
  SignaturesDelete: 'signature:delete',
  /** Request/response: create a mailbox on the server + record it locally (#35). */
  FolderCreate: 'folder:create',
  /** Request/response: rename a mailbox on the server + update the local row (#35). */
  FolderRename: 'folder:rename',
  /** Request/response: delete a mailbox on the server + drop the local row (cascades its mail) (#35). */
  FolderDelete: 'folder:delete',
  /** Request/response: the local calendar's events overlapping a window (#50). */
  CalendarList: 'calendar:list',
  /** Request/response: create a local calendar event (#50). */
  CalendarCreate: 'calendar:create',
  /** Request/response: patch a local calendar event (#50). */
  CalendarUpdate: 'calendar:update',
  /** Request/response: delete a local calendar event (#50). */
  CalendarDelete: 'calendar:delete',
  /** Request/response: read an .ics attachment without importing it — the invite card's preview (#50). */
  CalendarInspectInvite: 'calendar:inspectInvite',
  /** Request/response: import an .ics attachment as an event, optionally RSVP-ing (#50). */
  CalendarImportInvite: 'calendar:importInvite',
  /** Request/response: answer an invitation — accept / tentative / decline, replying to the organizer (#50). */
  CalendarSetRsvp: 'calendar:setRsvp',
  /** Request/response: copy the local store (DB + attachments) into a chosen folder (#94). */
  BackupRun: 'backup:run',
  /** Request/response: set what closing the window does — quit or hide to the tray (#280). */
  ShellSetCloseBehavior: 'shell:setCloseBehavior',
  /** Request/response: stage a backup restore; the app quits and applies on next launch (#94). */
  RestoreStart: 'restore:start',
  /** Fire-and-forget: open a message in its own window (#97). */
  ShellOpenMessageWindow: 'shell:openMessageWindow',
  /** Request/response: an AI summary of the thread containing the message (#52). */
  AiSummarize: 'ai:summarize',
  /** Request/response: an AI-drafted reply to the thread (#51/#52). */
  AiDraftReply: 'ai:draftReply',
  /** Request/response: is the AI configured (a provider + key + model present)? */
  AiAvailable: 'ai:available',
  /** Request/response: export a message's raw RFC 822 source as .eml (#230). */
  MailExportMessage: 'mail:exportMessage',
  /** Request/response: print a message via the system dialog (#275). */
  MailPrintMessage: 'mail:printMessage',
  /** Request/response: the stored body a print window should render (#275). */
  MailPrintBody: 'mail:printBody',
  /** Request/response: import .eml files (picked natively) into an account (#95/#234). */
  MailImportEml: 'mail:importEml',
  /** Push (main → renderer): new message(s) arrived for an account. */
  MailNew: 'mail:new',
  /** Push (main → renderer): flags changed on a message (read/starred/…) (#89). */
  MailFlags: 'mail:flags',
  /** Push (main → renderer): a message's Gmail label set changed (#35) — patch its chips in place. */
  MailLabels: 'mail:labels',
  /** Push (main → renderer): a message left the feed (deleted/archived/moved/snoozed) — drop its row (#32). */
  MailRemoved: 'mail:removed',
  /** Push (main → renderer): snoozed messages returned to the inbox — refetch the feed (#36). */
  MailUnsnoozed: 'mail:unsnoozed',
  /** Push (main → renderer): sync progress for an account/folder (#89). */
  SyncProgress: 'sync:progress',
  /** Push (main → renderer): an account's connection state changed (#89). */
  SyncConnection: 'sync:connection',
  /** Push (main → renderer): the outbox queue changed — counts of unsent/sending/failed mail (#31). */
  OutboxChanged: 'outbox:changed',
  /** Push (main → renderer): an embedded integration's unread badge changed (#46). */
  IntegrationBadge: 'integration:badge',
  /** Request/response: cancel an account's in-flight initial sync (#82). */
  SyncCancel: 'sync:cancel',
  /** Request/response: renderer reports a network online/offline transition so main can
   * re-arm the IMAP-IDLE push watchers on restore (#86). */
  NetworkChanged: 'network:changed'
} as const

/** Union of all known IPC channel names. */
export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel]

/** App/runtime facts the renderer may show (e.g. an about box). */
export interface AppInfo {
  appVersion: string
  electronVersion: string
  /** `process.platform` value (kept a plain string — this module is Node/DOM-free). */
  platform: string
}

/**
 * Payload for {@link IpcChannel.MailNew}.
 *
 * ponytail: provisional shape — enough to wire the push pipe end to end. The final
 * new-mail envelope is owned by the sync issues (#79 parse/upsert, #85 IMAP IDLE);
 * widen it there rather than guessing the full message model now.
 */
export interface MailNewEvent {
  accountId: string
  /** How many new messages the sync just surfaced. */
  count: number
}

/**
 * Payload for {@link IpcChannel.MailFlags}: a message's read/star flags changed (#32). Emitted
 * after a user action (mark read/unread, star) or a mark-read-on-open, carrying the message's new
 * flag state so open views patch that one row in place instead of refetching the whole feed.
 *
 * `messageId` is the local row id (globally unique), so no `accountId` is needed to locate the row.
 * Sweep-driven flag changes (#83) surface via the `sync:progress`-triggered reload, not this push.
 */
export interface MailFlagsEvent {
  messageId: number
  seen: boolean
  flagged: boolean
}

/**
 * Payload for {@link IpcChannel.MailLabels}: a message's Gmail label set changed (#35). Emitted after
 * an add/remove action carrying the message's *whole* new label set, so open views (feed + reading
 * pane) replace that one row's chips in place instead of refetching. `labels` is the same
 * name-ordered array the read DTOs carry. `messageId` is the local row id (globally unique).
 */
export interface MailLabelsEvent {
  messageId: number
  labels: string[]
}

/**
 * The read/star flags a user can toggle on a message (#32), the request body for
 * {@link IpcChannel.MailSetFlags}. Each field is the *desired* state (not a toggle), so the change
 * is idempotent and order-independent; an omitted field is left unchanged. `answered`/`deleted` are
 * sync/delete concerns (#83/#32 later slices), not user-set here.
 */
export interface MessageFlagChanges {
  seen?: boolean
  flagged?: boolean
}

/**
 * Where a message goes when it leaves the inbox (#32), the `target` of {@link IpcChannel.MailMove}:
 * `'trash'` (delete) or `'archive'`. Resolved main-side to the account's SPECIAL-USE folder for that
 * role (`folders.role`, populated by sync #159) — the renderer never names a folder path.
 */
export type MailMoveTarget = 'trash' | 'archive'

/**
 * Payload for {@link IpcChannel.MailRemoved}: a message left the feed (#32) — deleted, archived or
 * moved. The renderer drops that one row (and closes the reading pane if it was open) without a
 * refetch. `messageId` is the local row id; the destination folder's next sweep re-materializes it
 * there, so this is an optimistic removal from the *current* view, not a hard delete.
 */
export interface MailRemovedEvent {
  messageId: number
}

/**
 * Payload for {@link IpcChannel.MailUnsnoozed}: snoozed messages came back (#36) — either
 * because their time arrived (the sweep) or because the user un-snoozed one. The inverse of
 * {@link MailRemovedEvent}, which is what a *snooze* pushes: rows can only be dropped from a
 * feed in place, never inserted into the right sorted position, so a return is a refetch cue.
 */
export interface MailUnsnoozedEvent {
  messageIds: number[]
}

/**
 * Payload for {@link IpcChannel.SyncProgress}: initial sync advanced for an account.
 * High-frequency — renderers should throttle it (see `useIpcEvent`).
 *
 * Shape settled in #82 (the first slice that drives the loop). `accountId` is the DB
 * row id (number, matching {@link AddAccountResult}); a folder-of-folders counter plus a
 * per-folder message tally are enough for the progress indicator without a second SEARCH.
 */
export interface SyncProgressEvent {
  accountId: number
  /** Folder being swept now; null on the terminal `done` event. */
  folder: string | null
  /** 1-based index of the current folder within {@link folderCount}. */
  folderIndex: number
  /** Total selectable folders queued for this account. */
  folderCount: number
  /** Messages stored in the current folder so far. */
  stored: number
  /** True only on the terminal event: the account's initial sweep finished. */
  done: boolean
}

/**
 * Payload for {@link IpcChannel.SyncConnection}: the app-wide sync-state rollup (#86).
 *
 * A single **global** indicator, not per-account: the manager collapses every account's
 * sweep + push-connection health into one tri-state — `syncing` while any initial/incremental
 * sweep is in flight, `error` when the latest sweep or push connection failed and has not
 * recovered, else `idle`. Per-account sweep detail rides the separate `sync:progress` banner.
 */
export interface ConnectionStateEvent {
  state: 'idle' | 'syncing' | 'error'
  /** Optional human detail (e.g. an error reason) for the status line / tooltip. */
  detail?: string
}

/** Result of {@link IpcChannel.SyncCancel}: whether an in-flight sync was found and aborted. */
export interface SyncCancelResult {
  cancelled: boolean
}

/**
 * Payload for {@link IpcChannel.OutboxChanged}: the outbox queue's health, rolled up across all
 * accounts (#31). The renderer collapses it to a single indicator — `sending` while a message is
 * actively going out, else `queued` while unsent mail waits for connectivity, else `error` when a
 * queued message gave up (or hit a hard reject), else hidden. A message queued offline leaves a
 * visible trace here after the composer closes, so it isn't silently forgotten.
 *
 * Counts outbound *mail* only. Read/star flag STOREs (#32) share the outbox queue but are best-effort
 * background (the #83 sweep reconciles them), so they never appear here — a star toggled offline is
 * not "unsent mail".
 */
export interface OutboxCounts {
  /** Unsent messages waiting to retry (offline / transient failure) — the "queued" state. */
  queued: number
  /** Messages currently being delivered — the "sending" state. */
  sending: number
  /** Messages that exhausted retries or hit a hard reject and need attention — the "error" state. */
  failed: number
}

/**
 * Payload for {@link IpcChannel.IntegrationBadge}: an embedded app's unread count changed (#46).
 * `count` is read off the page's tab title — the one signal the host gets from outside the
 * isolation boundary — and `null` clears the badge (the view was unloaded, its process gone).
 * Only changes cross the wire, and a title with no count pushes nothing at all.
 */
export interface IntegrationBadgeEvent {
  /** The integration's catalog id (the session-partition namespace). */
  id: string
  /** The unread count from the page title; null = clear the badge. */
  count: number | null
}

/**
 * Payload for {@link IpcChannel.NetworkChanged}: the renderer's `navigator.onLine` flipped.
 * Main re-arms the push watchers on an `online: true` transition (#86).
 */
export interface NetworkChangedInput {
  online: boolean
}

/** Result of {@link IpcChannel.NetworkChanged}: whether the transition triggered a re-arm. */
export interface NetworkChangedResult {
  rearmed: boolean
}

/** An IMAP or SMTP endpoint the user entered (or autoconfig resolved). */
export interface ServerConfig {
  host: string
  port: number
  /** Implicit TLS (IMAPS/SMTPS). In the DB this maps to imap_secure/smtp_secure (1|0). */
  secure: boolean
}

/**
 * What the onboarding form submits for a manual (password) account.
 *
 * `password` travels to main only for the live login probe and the safeStorage
 * stub — it is never written to the `accounts` row (secret persistence is #24/#72).
 */
export interface ManualAccountInput {
  email: string
  displayName?: string
  /** Login username; usually equal to `email`, but providers vary. */
  username: string
  password: string
  imap: ServerConfig
  smtp: ServerConfig
  /**
   * Receive protocol (#91): IMAP by default. POP3 accounts store no server flags and
   * sync by UIDL download — the imap* fields carry the POP3 server for them.
   */
  protocol?: 'imap' | 'pop3'
}

/** Outcome of probing a single server. Expected failures are data, not throws. */
export type ServerProbe = { ok: true } | { ok: false; code: string; message: string }

/** Result of {@link IpcChannel.AccountTestConnection}: one probe per server. */
export interface ConnectionTestResult {
  imap: ServerProbe
  smtp: ServerProbe
}

/** Result of {@link IpcChannel.AccountAdd}. Duplicate email is a data outcome. */
export type AddAccountResult =
  { ok: true; accountId: number } | { ok: false; code: string; message: string }

/**
 * Result of {@link IpcChannel.AccountStartOauth}. The email is discovered from the
 * provider (Google's OpenID `id_token`; Microsoft's msal account), so it rides back
 * for the "added <email>" screen. A cancelled flow or an unconfigured client is a
 * data outcome (`ok: false` with a code), not a thrown IPC error.
 */
export type OAuthAccountResult =
  { ok: true; accountId: number; email: string } | { ok: false; code: string; message: string }

/**
 * Result of {@link IpcChannel.AccountAutoconfig}: server settings guessed from the
 * email domain, plus whether the provider mandates OAuth. The OAuth flow itself is
 * Sprint 1.2 — here we only surface the branch so the form can steer the user.
 */
export interface AutoconfigResult {
  found: boolean
  /** Where the settings came from: bundled table, Thunderbird ISPDB, or nothing. */
  source: 'builtin' | 'ispdb' | 'none'
  imap?: ServerConfig
  smtp?: ServerConfig
  /** Provider expects OAuth2 rather than a password (flow handled in #1.2). */
  oauthRequired: boolean
  /** Human-facing provider name when known (e.g. 'Gmail'). */
  displayName?: string
}

/**
 * One row in the unified inbox feed (#28) — a lean projection the message list renders.
 * The message body/headers are deliberately absent (a "thousands of messages" feed must
 * stay cheap over IPC); fetch those on demand when a reading pane opens (a later issue).
 * The DB's 0|1 flag columns are normalized to booleans at the IPC boundary.
 */
export interface InboxMessage {
  id: number
  accountId: number
  threadId: number | null
  subject: string | null
  fromName: string | null
  fromAddress: string | null
  /** Epoch milliseconds (message sent date / INTERNALDATE); null when the server gave none. */
  date: number | null
  seen: boolean
  flagged: boolean
  hasAttachments: boolean
  /** Short plaintext preview. */
  snippet: string | null
  /** Gmail user labels on this message (#35); empty for non-Gmail accounts or unlabelled mail. */
  labels: string[]
}

/**
 * A snoozed message (#36) — an inbox row plus when it comes back. The "Snoozed" view renders
 * these; ordering is by `snoozeUntil` (soonest first), not by date, since the question the view
 * answers is "what's waiting, and when".
 */
export interface SnoozedMessage extends InboxMessage {
  /** Epoch ms this message returns to the inbox. */
  snoozeUntil: number
}

/**
 * The eleven smart lanes, in sidebar order — fixed by the product concept (§13.3) and by the
 * design system's desktop kit, not user-extensible. A lane id is the only thing that crosses
 * the process boundary: the renderer maps it to a label + icon, main maps it to the SQL
 * predicate that defines it (`src/main/mail/lanes.ts`). Which lanes a user shows is a
 * visibility preference over this list, never a different list.
 */
export const LANE_IDS = [
  'inbox',
  'today',
  'waiting',
  'sent',
  'drafts',
  'snoozed',
  'mentions',
  'attachments',
  'newsletters',
  'purchases',
  'travel'
] as const

/** One of {@link LANE_IDS}. */
export type LaneId = (typeof LANE_IDS)[number]

/** Unread count per lane for the sidebar badges; every lane is present (0 when it has none). */
export type LaneCounts = Record<LaneId, number>

/** Filters narrowing a full-text search (#33) — every field optional; omitted = no constraint. */
export interface SearchFilters {
  /** Restrict to one account (else all accounts). */
  accountId?: number
  /** Restrict to one folder. */
  folderId?: number
  /** Inclusive lower bound on message date (epoch ms). */
  dateFrom?: number
  /** Inclusive upper bound on message date (epoch ms). */
  dateTo?: number
  /** When true, only messages that carry attachments. */
  hasAttachments?: boolean
}

/**
 * A full-text search hit (#33): a normal {@link InboxMessage} plus a `highlight` — the
 * FTS5 `snippet()` excerpt with `<mark>…</mark>` around the matched terms. The renderer
 * shows `highlight` in place of `snippet` on a search result row.
 */
export interface SearchResultMessage extends InboxMessage {
  highlight: string
}

/** Filters narrowing an attachment search (#34) via the containing message — every field optional. */
export interface AttachmentSearchFilters {
  accountId?: number
  folderId?: number
  /** Inclusive lower bound on the containing message's date (epoch ms). */
  dateFrom?: number
  /** Inclusive upper bound on the containing message's date (epoch ms). */
  dateTo?: number
}

/**
 * An attachment search hit (#34): the attachment (its `id` is the download/preview handle;
 * `hasFile` is true once the bytes are on disk, #80) plus a lean projection of the message it
 * belongs to — `messageId` opens that message (jump-to), the rest labels the result row.
 */
export interface AttachmentSearchResult {
  id: number
  messageId: number
  filename: string | null
  mimeType: string | null
  size: number | null
  hasFile: boolean
  accountId: number
  subject: string | null
  fromName: string | null
  fromAddress: string | null
  date: number | null
}

/** A folder shown under its account in the sidebar (#28), with its own unread count. */
export interface FolderSummary {
  id: number
  /** Full IMAP path, e.g. `INBOX` or `INBOX/Receipts`. */
  name: string
  unread: number
}

/** A Gmail label shown under its account in the sidebar (#35); selecting it filters the feed. */
export interface LabelSummary {
  id: number
  name: string
}

/**
 * An account row for the sidebar (#28): identity, unread INBOX count (the badge), and its
 * folders. The renderer derives the account's colour indicator from its `id` (no stored
 * colour yet — a picker is a follow-up).
 */
export interface AccountSummary {
  id: number
  email: string
  /**
   * `'imap' | 'gmail' | 'outlook' | ...` — what kind of account this is. The renderer needs it to
   * know which provider-specific affordances apply (#45: Drive is Google-only), and the address
   * can't answer that: a Google Workspace account has its own domain, not `@gmail.com`.
   */
  provider: string
  displayName: string | null
  /** Unread messages in this account's INBOX — the sum across accounts is the unified badge. */
  unread: number
  folders: FolderSummary[]
  /** The account's Gmail labels (#35); empty for non-Gmail accounts. Each is a feed-mode filter. */
  labels: LabelSummary[]
}

/**
 * An open thread for the reading pane (#29): its messages newest-first, each a lean
 * {@link InboxMessage} header (no body). Bodies are heavy and lazy (#80), so a message's
 * body + attachments load on demand via {@link IpcChannel.MailMessageBody} when it expands.
 */
export interface ThreadView {
  /** Subject of the thread (taken from the newest message). */
  subject: string | null
  /** The thread's messages, newest first — the collapse order the reading pane renders. */
  messages: InboxMessage[]
}

/** One attachment shown under a message in the reading pane (#29). */
export interface AttachmentMeta {
  id: number
  filename: string | null
  mimeType: string | null
  /** Size in bytes (the encoded octet count from BODYSTRUCTURE, #79); null when unknown. */
  size: number | null
}

/**
 * A message's fetched body + attachments (#29), loaded when the message is expanded.
 *
 * The HTML is rendered inside a sandboxed iframe with a strict CSP (never injected into the
 * app DOM), so it crosses the wire as-is. `fetched` is false when the live body fetch could
 * not run (offline, or the message has no server UID) — the pane then shows what it has.
 */
export interface MessageBody {
  /** Transfer completed, but this reader does not support the body format. */
  bodyUnavailable?: boolean
  id: number
  /** Raw HTML body; null when the message is plaintext-only. */
  bodyHtml: string | null
  /** Plaintext body; the fallback rendered when there is no HTML part. */
  bodyText: string | null
  /** True once the source has been fetched and cached (#80). */
  fetched: boolean
  attachments: AttachmentMeta[]
}

/** Result of {@link IpcChannel.MailDownloadAttachment}: where the file was saved, or a cancel. */
export interface DownloadResult {
  saved: boolean
  /** Absolute path the attachment was written to; absent when the user cancelled the dialog. */
  path?: string
}

/**
 * An attachment's bytes for inline preview (#34), delivered as a `data:` URL because the app CSP
 * allows `img-src data:` but not `blob:` (see src/main/security/csp.ts). `null` when there is
 * nothing to preview — no stored file even after a body fetch, or the file exceeds the preview
 * size cap — in which case the UI falls back to a metadata card + download.
 */
export interface AttachmentBytes {
  /** The attachment's MIME type (`application/octet-stream` when the row had none). */
  mimeType: string
  /** `data:<mimeType>;base64,<...>` — used verbatim as an `<img>` src, or decoded for text. */
  dataUrl: string
}

/**
 * A message the user composed (#157), sent via {@link IpcChannel.MailSend}. Transport-agnostic
 * on purpose — it crosses IPC, so no nodemailer/Node types leak in (attachments are file *paths*,
 * not Buffers). `from` is intentionally absent: the sender is the chosen account's own identity,
 * resolved in main from `accountId`, never picked by the payload (no from-spoofing).
 */
export interface ComposedMessage {
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  text?: string
  html?: string
  attachments?: ComposedAttachment[]
  /** RFC 5322 `In-Reply-To` — the original's Message-ID when this is a reply (#158). */
  inReplyTo?: string
  /** RFC 5322 `References` chain (space-separated Message-IDs) for threading a reply (#158). */
  references?: string
}

/** A part to attach. A file on disk (`path`) or literal text (`content`); `cid` marks an inline image. */
export interface ComposedAttachment {
  filename: string
  path?: string
  content?: string
  contentType?: string
  cid?: string
}

/** An attachment the user picked via {@link IpcChannel.MailPickAttachments}. */
export interface PickedAttachment {
  /** Absolute path on disk — becomes {@link ComposedAttachment.path} on send. */
  path: string
  filename: string
  /** Size in bytes for display; null if it couldn't be stat'd. */
  size: number | null
}

/**
 * Result of {@link IpcChannel.MailSend}. Every send is first persisted to the outbox (#31), so a
 * message is never lost, then delivery is attempted at once:
 * - `ok:true, queued:false` — delivered now; carries the accepted/rejected recipients.
 * - `ok:true, queued:true` — offline / a transient failure; the message stays in the outbox and
 *   replays with backoff. The composer confirms "queued" rather than "sent".
 * - `ok:false` — a hard failure (bad credentials, rejected recipient) that retrying won't fix; the
 *   {@link SendErrorKind} steers the user (re-auth vs give up) and the outbox row is dropped (the
 *   composer keeps the draft to resend).
 */
export type SendMessageResult =
  | { ok: true; queued?: false; messageId: string; accepted: string[]; rejected: string[] }
  | { ok: true; queued: true }
  | { ok: false; kind: SendErrorKind; message: string }

/** How a send failed — mirrors `main/mail/send.ts` (re-declared here to keep this module Node-free). */
export type SendErrorKind = 'auth' | 'transient' | 'permanent'

/**
 * Result of {@link IpcChannel.MailSaveDraft} (#159). A save can fail for expected reasons — no
 * Drafts folder has synced for the account yet, offline, or an auth lapse — so like
 * {@link SendMessageResult} the failure is data (`ok: false` + a human message), not a thrown IPC
 * error, letting the composer show why the draft couldn't be stored.
 */
export type SaveDraftResult = { ok: true } | { ok: false; message: string }

/** What an inbox rule's condition looks at (#38). */
export type MailRuleField = 'from' | 'to' | 'subject' | 'hasAttachment'

/** How it compares — `is` is the boolean test (`hasAttachment`); the rest are text tests (#38). */
export type MailRuleOperator = 'contains' | 'equals' | 'is'

export interface MailRuleCondition {
  field: MailRuleField
  op: MailRuleOperator
  value: string | boolean
}

/**
 * What a matching message gets done to it (#38). Each maps onto an existing action service, which
 * is why the set is closed rather than a scripting hook.
 */
export type MailRuleAction =
  | { type: 'move'; folderId: number }
  | { type: 'label'; name: string }
  | { type: 'markRead' }
  | { type: 'delete' }

/** An inbox rule as the builder edits it (#38). `accountId` null = applies to every account. */
export interface MailRuleInput {
  name: string
  accountId: number | null
  enabled: boolean
  conditions: MailRuleCondition[]
  actions: MailRuleAction[]
  /** Evaluation order; omitted on create (a new rule appends to the end). */
  position?: number
}

/** A stored inbox rule (#38) — its input shape plus the id and its settled position. */
export interface MailRule extends MailRuleInput {
  id: number
  position: number
}

/**
 * An integration the sidebar can offer (#43). The URL isn't sent: the renderer never navigates to
 * it — the embedded view lives in the main process, so the page a panel shows is main's decision.
 */
export interface IntegrationSummary {
  id: string
  name: string
  /** Emoji for the sidebar button; no remote image is fetched to render one. */
  icon: string
  /** What it may be granted, for a "this app can…" line in the UI. */
  permissions: string[]
}

/**
 * An event as the calendar panel shows it (#45). Times are epoch ms; an all-day event's `start` is
 * local midnight, because the day it falls on is the day on the user's wall calendar.
 */
export interface GoogleCalendarEvent {
  id: string
  summary: string
  start: number
  end: number
  allDay: boolean
  location: string | null
  calendar: string | null
  htmlLink: string | null
}

/**
 * The result of asking for a Google service (#45). `consent-required` is not an error — it's the
 * ordinary first-use state, and the UI answers it with a "connect" button.
 */
export type GoogleAccessResult =
  | { ok: true }
  | { ok: false; reason: 'consent-required' }
  | { ok: false; reason: 'error'; message: string }

/** Calendar events, or the same access outcome that prevented reading them (#45). */
export type GoogleCalendarResult =
  | { ok: true; events: GoogleCalendarEvent[] }
  | { ok: false; reason: 'consent-required' }
  | { ok: false; reason: 'error'; message: string }

/** A Drive file as the picker shows it (#45). */
export interface GoogleDriveFile {
  id: string
  name: string
  mimeType: string
  size: number | null
  modifiedAt: number | null
  /** A Google-native doc has no bytes of its own; it is exported (usually to PDF) when attached. */
  isGoogleDoc: boolean
  /** False when there is no way to turn it into a file at all (a Form, say). */
  attachable: boolean
}

/** Drive listing, or the access outcome that prevented it (#45). */
export type GoogleDriveResult =
  | { ok: true; files: GoogleDriveFile[] }
  | { ok: false; reason: 'consent-required' }
  | { ok: false; reason: 'error'; message: string }

/** A downloaded Drive file, in the shape the composer already attaches (#45). */
export type GoogleAttachResult =
  | { ok: true; attachment: PickedAttachment }
  | { ok: false; reason: 'consent-required' }
  | { ok: false; reason: 'error'; message: string }

/**
 * A catalog entry (#44): an integration plus whether it's enabled and whether it shipped built in.
 * The URL *is* included here, unlike {@link IntegrationSummary} — the manager shows and edits it.
 */
export interface CatalogIntegration {
  id: string
  name: string
  url: string
  icon: string
  permissions: string[]
  enabled: boolean
  /** A built-in can be disabled but not removed, and its URL is fixed. */
  builtIn: boolean
}

/** What the manager sends when adding or editing (#44). Absent `id` means "add". */
export interface CatalogIntegrationInput {
  id?: string
  name: string
  url: string
  icon?: string
  permissions?: string[]
}

/** Outcome of a catalog write (#44) — a refusal is data, not a thrown error. */
export type CatalogSaveResult = { ok: true } | { ok: false; message: string }

/** Where the integration panel sits, in renderer CSS pixels (#43). */
export interface PanelBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A contact (#40). `messageCount` and `lastSeen` are **derived from stored mail**, not tracked
 * counters — so they can't disagree with the mailbox, and re-syncing a message can't inflate them.
 */
export interface MailContact {
  id: number
  accountId: number
  email: string
  name: string | null
  /** How many stored messages came from this address. */
  messageCount: number
  /** Epoch ms of the most recent one; null when none is stored. */
  lastSeen: number | null
  groupIds: number[]
}

/** A hand-edited contact (#40). With an `id` it updates that row; without, it creates one. */
export interface MailContactInput {
  id?: number
  accountId: number
  email: string
  name: string | null
}

/** A named group of contacts (#40), scoped to one account. */
export interface MailContactGroup {
  id: number
  accountId: number
  name: string
}

/**
 * A mail signature as the editor works with it (#39). Both bodies are carried, not derived: a sent
 * message is multipart, so a plain-text reader gets `bodyText` rather than stripped markup.
 */
export interface MailSignatureInput {
  accountId: number
  name: string
  bodyHtml: string
  bodyText: string
  /** At most one per account; setting it clears the previous default. */
  isDefault: boolean
}

/** A stored signature (#39). */
export interface MailSignature extends MailSignatureInput {
  id: number
}

/** What a manual rule run did (#38) — how many messages a rule acted on, and how many actions ran. */
export interface MailRuleRunResult {
  matched: number
  applied: number
}

/** Our answer to an invitation (#50): the RFC 5545 PARTSTAT values an attendee can set. */
export type CalendarRsvp = 'accepted' | 'tentative' | 'declined'

/** One participant of a calendar event (#50), as invitations carry them. */
export interface CalendarAttendee {
  email: string
  name: string | null
  /** Lowercased RFC 5545 PARTSTAT ('accepted' | 'declined' | 'tentative' | 'needs-action' | …). */
  partStat: string | null
}

/** The event status an organizer can set — mirrored from RFC 5545 STATUS (#50). */
export type CalendarEventStatus = 'confirmed' | 'tentative' | 'cancelled'

/**
 * A local calendar event (#50) as the calendar view renders it. Times are epoch ms; an all-day
 * event's `start` is local midnight and its `end` is *exclusive* (the next midnight), matching
 * how iCal models VALUE=DATE — an event spanning Mon–Tue ends Tue 00:00, not Mon 24:00.
 * `myRsvp` is set only for invitations; `uid`/`sequence` are the iCal identity an updated
 * invite re-import matches on.
 */
export interface CalendarEventDto {
  id: number
  accountId: number
  uid: string | null
  title: string
  description: string | null
  location: string | null
  start: number
  end: number
  allDay: boolean
  status: CalendarEventStatus
  organizerEmail: string | null
  organizerName: string | null
  attendees: CalendarAttendee[]
  myRsvp: CalendarRsvp | null
  /** Epoch ms the reminder fires at; null = none. */
  remindAt: number | null
  /** The invitation's message (for "open the invitation"); null for hand-created events. */
  messageId: number | null
}

/** A hand-created or edited calendar event (#50). */
export interface CalendarEventInput {
  accountId: number
  title: string
  description?: string | null
  location?: string | null
  start: number
  end: number
  allDay?: boolean
  /** When to remind (epoch ms), or null for no reminder. */
  remindAt?: number | null
}

/** A partial edit of a calendar event (#50) — only the fields present are touched. */
export interface CalendarEventPatch {
  title?: string
  description?: string | null
  location?: string | null
  start?: number
  end?: number
  allDay?: boolean
  remindAt?: number | null
}

/**
 * What the invite card shows before importing (#50) — the parsed invitation's
 * headline facts plus whether it's an invitation *to this account* (its message's
 * account is "me"). `existing` is set when this UID is already on the calendar,
 * carrying the RSVP we already gave, if any.
 */
export interface InvitePreview {
  /** The VCALENDAR METHOD ('REQUEST' | 'REPLY' | 'PUBLISH' | 'CANCEL' | …), null when absent. */
  method: string | null
  title: string
  start: number
  end: number
  allDay: boolean
  location: string | null
  description: string | null
  status: CalendarEventStatus
  organizerEmail: string | null
  organizerName: string | null
  amOrganizer: boolean
  /** True when this account's address is among the ATTENDEEs (or the invite is plainly addressed to it). */
  isAttendee: boolean
}

/**
 * Result of running a local backup (#94): the created folder, or why it failed. Failures
 * (unwritable target, disk full) are data — the modal shows the reason, nothing crashes.
 */
export type BackupResult = { ok: true; path: string } | { ok: false; message: string }

/**
 * Result of an AI call (#51/#52): the generated text, or why it failed (no config,
 * provider refusal, rate limit, network). Failures are data — the UI shows the reason.
 */
export type AiTextResult = { ok: true; text: string } | { ok: false; message: string }

/**
 * Result of staging a backup restore (#94): `staged` means the app will close and apply
 * the restore on next launch; a refusal (not a backup folder, staging failure) is data.
 */
export type RestoreStartResult = { ok: true; staged: boolean } | { ok: false; message: string }

/**
 * Result of an .eml import (#95/#234): how many files became messages, how many were
 * skipped (malformed or already imported — a cancel also lands here with zeros), and
 * which folder received them.
 */
export interface ImportEmlResult {
  ok: true
  imported: number
  skipped: number
  folderId: number
  /** Contacts imported from .vcf files in the same pick (#95); 0 when none were picked. */
  importedContacts?: number
}

/** Result of creating a calendar event (#50) — a refusal (blank title, backwards window) is data. */
export type CalendarCreateResult =
  { ok: true; event: CalendarEventDto } | { ok: false; message: string }

/** Result of {@link IpcChannel.CalendarInspectInvite}: a preview, or why the attachment isn't one. */
export type InspectInviteResult =
  | {
      ok: true
      preview: InvitePreview
      existing: { id: number; myRsvp: CalendarRsvp | null } | null
    }
  | { ok: false; message: string }

/**
 * Result of importing an invitation (#50). `replied` is true when an RSVP mail was actually
 * queued to the organizer — false when there was nobody to reply to (the event was imported
 * without an organizer), which is success, not failure.
 */
export type ImportInviteResult =
  | { ok: true; event: CalendarEventDto; created: boolean; replied: boolean }
  | { ok: false; message: string }

/** Result of answering an invitation (#50); a refusal (organizing your own event) is data. */
export type CalendarRsvpResult =
  { ok: true; event: CalendarEventDto; replied: boolean } | { ok: false; message: string }

/**
 * A message queued for later delivery (#37). `id` is the outbox row id — the handle for cancelling
 * or editing it. The full {@link ComposedMessage} rides along so the composer can reopen it without
 * a second round-trip (editing a scheduled send is cancel + reopen).
 */
export interface ScheduledMessage {
  id: number
  accountId: number
  /** Epoch ms it goes out. */
  sendAt: number
  message: ComposedMessage
}

/**
 * Outcome of scheduling a send (#37). The failure case is a rejected *request* (an unknown account,
 * or a time already past), not a delivery failure — delivery happens later and reports through the
 * outbox indicator like any other queued mail.
 */
export type ScheduleSendResult = { ok: true; id: number } | { ok: false; message: string }

/** A parsed mail address (name may be absent). Used by the reply context (#158). */
export interface EmailAddress {
  name: string | null
  address: string
}

/**
 * Everything the renderer needs to compose a Reply / Reply All / Forward of one message (#158).
 *
 * The addressing fields (`from`/`replyTo`/`to`/`cc`) come from the original's IMAP ENVELOPE,
 * fetched on demand when the user hits reply — the local store only keeps `from` + a `to`
 * snapshot, so `cc` and `reply-to` (which Reply All / Reply need) are dofetched fresh. When that
 * fetch can't run (offline, no server UID) main falls back to the stored fields (`cc` empty) so a
 * reply is still possible, just without the original Cc. The threading fields (`messageId` /
 * `references`) and the quoted `bodyText` come from the local row. Recipient calculation, subject
 * prefixing and quoting are the renderer's pure job (`inbox/reply.ts`).
 */
export interface ReplyContext {
  /** Account the original belongs to — the reply is sent from it, and its email is excluded from Reply All. */
  accountId: number
  accountEmail: string
  from: EmailAddress[]
  replyTo: EmailAddress[]
  to: EmailAddress[]
  cc: EmailAddress[]
  /** Original's Bcc — empty for a received message (the server strips it); populated for a stored
   *  draft the user is resuming, so restoring a draft doesn't silently drop its Bcc (#159). */
  bcc: EmailAddress[]
  subject: string | null
  /** Epoch ms of the original (for the "On <date>, <sender> wrote:" attribution). */
  date: number | null
  /** The original's Message-ID → the reply's `In-Reply-To`. */
  messageId: string | null
  /** The original's `References` chain (space-separated Message-IDs); the reply appends its Message-ID. */
  references: string | null
  /** Cached plaintext body for quoting; null when the body was never fetched (offline / not opened). */
  bodyText: string | null
}

/**
 * Request/response contract: channel → `{ request, response }`.
 *
 * Drives the typed `invoke` on the renderer side and `handle` on the main side.
 * Keys mirror the request/response entries of {@link IpcChannel}.
 */
export interface IpcRequestMap {
  'app:getInfo': { request: void; response: AppInfo }
  'account:autoconfig': { request: { email: string }; response: AutoconfigResult }
  'account:testConnection': { request: ManualAccountInput; response: ConnectionTestResult }
  'account:add': { request: ManualAccountInput; response: AddAccountResult }
  'account:startOAuth': {
    request: { provider: 'google' | 'microsoft' }
    response: OAuthAccountResult
  }
  'mail:listInbox': { request: { accountId?: number }; response: InboxMessage[] }
  'mail:accounts': { request: void; response: AccountSummary[] }
  'mail:thread': { request: { messageId: number }; response: ThreadView }
  'mail:messageBody': { request: { messageId: number }; response: MessageBody }
  'mail:downloadAttachment': { request: { attachmentId: number }; response: DownloadResult }
  'mail:attachmentBytes': { request: { attachmentId: number }; response: AttachmentBytes | null }
  'mail:send': {
    request: { accountId: number; message: ComposedMessage }
    response: SendMessageResult
  }
  'mail:pickAttachments': { request: void; response: PickedAttachment[] }
  'mail:replyContext': { request: { messageId: number }; response: ReplyContext | null }
  'mail:saveDraft': {
    request: { accountId: number; message: ComposedMessage }
    response: SaveDraftResult
  }
  'mail:deleteDraft': { request: { messageId: number }; response: void }
  'mail:scheduleSend': {
    request: { accountId: number; message: ComposedMessage; sendAt: number }
    response: ScheduleSendResult
  }
  'mail:listScheduled': { request: void; response: ScheduledMessage[] }
  'mail:cancelScheduled': { request: { id: number }; response: ScheduledMessage | null }
  'mail:listDrafts': { request: void; response: InboxMessage[] }
  'mail:listByLabel': { request: { labelId: number }; response: InboxMessage[] }
  'mail:listFolder': { request: { folderId: number }; response: InboxMessage[] }
  'mail:listLane': { request: { lane: LaneId; accountId?: number }; response: InboxMessage[] }
  'mail:laneCounts': { request: void; response: LaneCounts }
  'mail:search': {
    request: { query: string; filters?: SearchFilters }
    response: SearchResultMessage[]
  }
  'mail:searchAttachments': {
    request: { query: string; filters?: AttachmentSearchFilters }
    response: AttachmentSearchResult[]
  }
  'mail:setFlags': { request: { messageId: number; changes: MessageFlagChanges }; response: void }
  'mail:setLabel': {
    request: { messageId: number; name: string; op: 'add' | 'remove' }
    response: void
  }
  /** `until` is epoch ms; `null` brings the message back now (un-snooze). */
  'mail:snooze': { request: { messageId: number; until: number | null }; response: void }
  'mail:listSnoozed': { request: void; response: SnoozedMessage[] }
  'mail:move': { request: { messageId: number; target: MailMoveTarget }; response: void }
  'mail:moveToFolder': { request: { messageId: number; folderId: number }; response: void }
  'rules:list': { request: void; response: MailRule[] }
  'rules:create': { request: { rule: MailRuleInput }; response: MailRule }
  'rules:update': {
    request: { id: number; patch: Partial<MailRuleInput> }
    response: MailRule | null
  }
  'rules:delete': { request: { id: number }; response: void }
  'rules:run': { request: { accountId?: number }; response: MailRuleRunResult }
  'integration:list': { request: void; response: IntegrationSummary[] }
  'integration:show': { request: { id: string; bounds: PanelBounds }; response: void }
  'integration:hide': { request: void; response: void }
  'integration:setBounds': { request: { bounds: PanelBounds }; response: void }
  'integration:unload': { request: { id: string }; response: void }
  'google:grants': { request: { accountId: number }; response: string[] }
  'google:connect': {
    request: { accountId: number; service: string }
    response: GoogleAccessResult
  }
  'google:disconnect': { request: { accountId: number; service: string }; response: void }
  'google:calendarEvents': {
    request: { accountId: number; timeMin: number; timeMax: number }
    response: GoogleCalendarResult
  }
  'google:driveFiles': {
    request: { accountId: number; query?: string }
    response: GoogleDriveResult
  }
  'google:driveAttach': {
    request: { accountId: number; fileId: string }
    response: GoogleAttachResult
  }
  'integration:catalog': { request: void; response: CatalogIntegration[] }
  'integration:save': {
    request: { integration: CatalogIntegrationInput }
    response: CatalogSaveResult
  }
  'integration:setEnabled': { request: { id: string; enabled: boolean }; response: void }
  'integration:remove': { request: { id: string }; response: CatalogSaveResult }
  'contact:list': { request: void; response: MailContact[] }
  'contact:save': { request: { contact: MailContactInput }; response: MailContact | null }
  'contact:delete': { request: { id: number }; response: void }
  'contact:complete': { request: { query: string; limit?: number }; response: MailContact[] }
  'contactGroup:list': { request: void; response: MailContactGroup[] }
  'contactGroup:create': {
    request: { accountId: number; name: string }
    response: MailContactGroup | null
  }
  'contactGroup:delete': { request: { id: number }; response: void }
  'contactGroup:setMember': {
    request: { groupId: number; contactId: number; member: boolean }
    response: void
  }
  'signature:list': { request: void; response: MailSignature[] }
  'signature:create': { request: { signature: MailSignatureInput }; response: MailSignature }
  'signature:update': {
    request: { id: number; patch: Partial<MailSignatureInput> }
    response: MailSignature | null
  }
  'signature:delete': { request: { id: number }; response: void }
  'folder:create': { request: { accountId: number; name: string }; response: void }
  'folder:rename': { request: { folderId: number; name: string }; response: void }
  'folder:delete': { request: { folderId: number }; response: void }
  'calendar:list': {
    request: { from: number; to: number; accountId?: number }
    response: CalendarEventDto[]
  }
  'calendar:create': { request: { event: CalendarEventInput }; response: CalendarCreateResult }
  'calendar:update': {
    request: { id: number; patch: CalendarEventPatch }
    response: CalendarEventDto | null
  }
  'calendar:delete': { request: { id: number }; response: void }
  'calendar:inspectInvite': {
    request: { attachmentId: number }
    response: InspectInviteResult
  }
  'calendar:importInvite': {
    request: { attachmentId: number; reply?: CalendarRsvp }
    response: ImportInviteResult
  }
  'calendar:setRsvp': {
    request: { id: number; reply: CalendarRsvp }
    response: CalendarRsvpResult
  }
  'backup:run': { request: void; response: BackupResult }
  'shell:setCloseBehavior': { request: { close: 'quit' | 'tray' }; response: void }
  'shell:openMessageWindow': { request: { messageId: number }; response: void }
  'restore:start': { request: void; response: RestoreStartResult }
  'ai:summarize': { request: { messageId: number }; response: AiTextResult }
  'ai:draftReply': {
    request: { messageId: number; tone?: string; continueFrom?: string }
    response: AiTextResult
  }
  'ai:available': { request: void; response: { available: boolean; reason: string | null } }
  'mail:exportMessage': { request: { messageId: number }; response: DownloadResult }
  'mail:printMessage': { request: { messageId: number }; response: { printed: boolean } }
  'mail:printBody': { request: { messageId: number }; response: MessageBody | null }
  'mail:importEml': { request: { accountId: number }; response: ImportEmlResult }
  'sync:cancel': { request: { accountId: number }; response: SyncCancelResult }
  'network:changed': { request: NetworkChangedInput; response: NetworkChangedResult }
}

/**
 * Push contract: channel → payload sent from main to the renderer.
 *
 * Keys mirror the push entries of {@link IpcChannel}.
 */
export interface IpcEventMap {
  'mail:new': MailNewEvent
  'mail:flags': MailFlagsEvent
  'mail:labels': MailLabelsEvent
  'mail:removed': MailRemovedEvent
  'mail:unsnoozed': MailUnsnoozedEvent
  'sync:progress': SyncProgressEvent
  'sync:connection': ConnectionStateEvent
  'outbox:changed': OutboxCounts
  'integration:badge': IntegrationBadgeEvent
}

/**
 * Compile-time guard: every channel in {@link IpcChannel} must be typed in exactly
 * one of the request/response or push maps. Adding a channel constant without a
 * matching {@link IpcRequestMap} / {@link IpcEventMap} entry makes this a type error
 * — that is the "new channels stay typed" check the framework enforces (no custom
 * lint rule needed; it fails `npm run typecheck`, which CI already runs).
 */
type AssertTrue<T extends true> = T
type UntypedChannels = Exclude<IpcChannelName, keyof IpcRequestMap | keyof IpcEventMap>
// If a channel is missing from both maps, `UntypedChannels` is not `never`, the
// conditional resolves to `false`, and `AssertTrue<false>` fails to compile.
export type IpcChannelsAreTyped = AssertTrue<[UntypedChannels] extends [never] ? true : false>

/**
 * Uniform error envelope for IPC *failures*.
 *
 * Every unexpected failure that crosses a request/response channel — a handler that
 * threw, a downstream that rejected — is normalized to this shape, so the renderer
 * always catches the same thing regardless of channel. This is deliberately distinct
 * from a channel's own *expected* failure results (e.g. {@link AddAccountResult}'s
 * `{ ok: false; code: 'DUPLICATE' }`), which are ordinary resolved data, not errors.
 */
export interface IpcError {
  /** Stable, machine-readable code. Framework codes live in {@link IpcErrorCode}. */
  code: string
  /** Human-readable summary (safe to log; may surface in a dev/error view). */
  message: string
  /** Optional structured context (e.g. the original error's name). */
  details?: unknown
}

/** Framework-level {@link IpcError.code} values (per-channel domain codes are separate). */
export const IpcErrorCode = {
  /** A request handler threw (or rejected) with an unexpected error. */
  Internal: 'INTERNAL'
} as const

/** Narrow an unknown value to an {@link IpcError}. */
function isIpcError(value: unknown): value is IpcError {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as IpcError).code === 'string' &&
    typeof (value as IpcError).message === 'string'
  )
}

/** Coerce any thrown/rejected value into an {@link IpcError} envelope. */
export function toIpcError(value: unknown): IpcError {
  if (isIpcError(value)) return value
  if (value instanceof Error) {
    return { code: IpcErrorCode.Internal, message: value.message, details: { name: value.name } }
  }
  return { code: IpcErrorCode.Internal, message: String(value) }
}

// Sentinel wrapping a JSON envelope inside an Error message. Electron only transmits
// a thrown handler error to the renderer as its (prefixed) `.message` string, so the
// envelope has to ride along in there and be dug back out on the other side.
// ponytail: a natural error message containing this tag *and* valid envelope JSON
// would be mis-decoded — negligible, and it still yields a valid error; swap for a
// per-boot nonce prefix only if that collision ever bites.
const IPC_ERROR_TAG = '[ipc-error]:'

/**
 * Encode an {@link IpcError} into an `Error` whose message survives Electron's IPC
 * (main side). Throw the result from a handler; {@link parseIpcError} decodes it.
 */
export function serializeIpcError(error: IpcError): Error {
  return new Error(IPC_ERROR_TAG + JSON.stringify(error))
}

/**
 * Decode an {@link IpcError} from a rejected `invoke` reason (renderer side).
 *
 * Electron prefixes the reason's message (e.g. `Error invoking remote method ...`),
 * so the tag is matched anywhere in the string, not just at the start. A reason that
 * carries no envelope is wrapped as a generic {@link IpcErrorCode.Internal} error.
 */
export function parseIpcError(reason: unknown): IpcError {
  const message = reason instanceof Error ? reason.message : String(reason)
  const at = message.indexOf(IPC_ERROR_TAG)
  if (at !== -1) {
    try {
      const parsed: unknown = JSON.parse(message.slice(at + IPC_ERROR_TAG.length))
      if (isIpcError(parsed)) return parsed
    } catch {
      // Malformed payload — fall through to a generic envelope.
    }
  }
  return { code: IpcErrorCode.Internal, message }
}

/**
 * Runtime list of push (event) channels — the allow-list the preload bridge checks
 * before wiring a renderer subscription, so the renderer can only ever listen on a
 * known event channel (never a request/response or arbitrary channel).
 *
 * The `satisfies` clause makes this a compile error if it ever lists a channel that
 * is not a key of {@link IpcEventMap} (a typo, or a request/response channel).
 */
export const IpcEventChannels = [
  IpcChannel.MailNew,
  IpcChannel.MailFlags,
  IpcChannel.MailLabels,
  IpcChannel.MailRemoved,
  IpcChannel.MailUnsnoozed,
  IpcChannel.SyncProgress,
  IpcChannel.SyncConnection,
  IpcChannel.OutboxChanged,
  IpcChannel.IntegrationBadge
] as const satisfies readonly (keyof IpcEventMap)[]
