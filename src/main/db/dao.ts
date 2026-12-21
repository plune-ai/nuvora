import type { Database } from 'better-sqlite3'

import {
  LANE_IDS,
  LANE_PREDICATES,
  TOTAL_COUNT_LANES,
  startOfLocalDay,
  type LaneId,
  type LaneParams
} from '@main/mail/lanes'
import type { LaneCounts } from '@shared/ipc'
import { deleteById, getById, insert, updateById, upsert, withTransaction } from './crud'
import type {
  Account,
  AccountSecret,
  Attachment,
  CalendarEvent,
  Contact,
  ContactGroup,
  Folder,
  Label,
  Message,
  MessageFlags,
  NewAccount,
  NewAttachment,
  NewCalendarEvent,
  NewContact,
  NewContactGroup,
  NewFolder,
  NewLabel,
  NewMessage,
  NewOutboxItem,
  NewIntegrationRow,
  NewRule,
  NewSignature,
  NewThread,
  OutboxItem,
  IntegrationRow,
  Rule,
  Signature,
  Thread
} from './models'

/**
 * Typed data-access layer over the mail store (#18).
 *
 * `createDao(db)` binds one connection and returns a per-entity API. The rest of
 * the main process (IPC handlers #19, sync #26+) talks to this — never raw SQL.
 * Generic create/get/update/delete come from `./crud`; each entity adds the
 * finders for its natural access paths (by account, folder, thread, status, …).
 *
 * Patch types for `update()` are `Partial` of the row minus DB-owned columns, so
 * callers can touch any writable field. `create()` takes the entity's `New*` type.
 */

type Patch<T> = Partial<Omit<T, 'id' | 'created_at' | 'updated_at'>>

/**
 * Lean inbox-feed row (#28): the columns the unified message list renders — never
 * the message body/headers. Keeping the body out of the SELECT keeps a "thousands of
 * messages" feed cheap to read and to ship across IPC.
 */
export type InboxListRow = Pick<
  Message,
  | 'id'
  | 'account_id'
  | 'thread_id'
  | 'subject'
  | 'from_name'
  | 'from_address'
  | 'date'
  | 'seen'
  | 'flagged'
  | 'has_attachments'
  | 'snippet'
>

/**
 * A snoozed message (#36): the lean inbox row plus the moment it comes back. Drives both the
 * "Snoozed" view (ordered by when they return) and the sweep that wakes the due ones.
 */
export interface SnoozedListRow extends InboxListRow {
  snooze_until: number
}

/**
 * Narrowing for a smart-lane read. `now` exists so the Today lane's midnight boundary is a
 * value the caller owns (and a test can pin) rather than a clock read buried in the query.
 */
export interface LaneListOptions {
  /** Restrict to one account (else every account). */
  accountId?: number
  /** Epoch ms "now"; Today starts at the local midnight before it. Defaults to `Date.now()`. */
  now?: number
}

/** An `(id, unread)` count row — `id` is an account or folder id depending on the finder (#28). */
export interface UnreadTally {
  id: number
  unread: number
}

/** Optional narrowing applied on top of the text match in {@link MessageRepo.search} (#33). */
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
 * A full-text search hit (#33): the lean inbox row plus a `highlight` excerpt — the
 * FTS5 `snippet()` of the best-matching column with `<mark>…</mark>` around the terms.
 */
export interface SearchResultRow extends InboxListRow {
  highlight: string
}

/**
 * Optional narrowing for an attachment search (#34), applied via the containing message. No
 * `hasAttachments` (every attachment row implies one) — otherwise it mirrors {@link SearchFilters}.
 */
export interface AttachmentSearchFilters {
  accountId?: number
  folderId?: number
  /** Inclusive lower bound on the containing message's date (epoch ms). */
  dateFrom?: number
  /** Inclusive upper bound on the containing message's date (epoch ms). */
  dateTo?: number
}

/**
 * An attachment search hit (#34): the attachment's own fields (the download/preview handle is
 * `id`; `has_file` is 1 once the bytes are on disk, #80) plus a lean projection of the containing
 * message — `message_id` is the "jump to message" target, the rest labels the result row.
 */
export interface AttachmentSearchRow {
  id: number
  message_id: number
  filename: string | null
  mime_type: string | null
  size: number | null
  has_file: number
  account_id: number
  subject: string | null
  from_name: string | null
  from_address: string | null
  date: number | null
}

/**
 * The stats projection (#40). Correspondence frequency and last-seen are computed from `messages`
 * rather than stored: the same message is re-upserted freely by sync, so a counter column would
 * double-count, and a derived value cannot disagree with the mail it describes.
 *
 * The join is on `from_address` — mail *received* from someone. Recipients (`to_addresses`) are a
 * packed string rather than rows, so counting outbound correspondence would mean a LIKE scan over
 * every message; contacts still get collected from those addresses, they just don't rank by them.
 */
const CONTACT_STATS_SQL_BASE = `
  SELECT c.*,
         COUNT(m.id) AS message_count,
         MAX(m.date) AS last_seen,
         (SELECT group_concat(gm.group_id)
            FROM contact_group_members gm WHERE gm.contact_id = c.id) AS group_ids
  FROM contacts c
  LEFT JOIN messages m
    ON m.account_id = c.account_id AND lower(m.from_address) = lower(c.email) AND m.deleted = 0`

const CONTACT_STATS_SQL = `${CONTACT_STATS_SQL_BASE}
  GROUP BY c.id
  ORDER BY last_seen DESC, c.email`

/** The raw shape of a stats row — `group_ids` arrives comma-joined (SQLite has no array type). */
type ContactStatsRow = Omit<ContactWithStats, 'group_ids'> & { group_ids: string | null }

function withGroupIds(rows: ContactStatsRow[]): ContactWithStats[] {
  return rows.map((r) => ({
    ...r,
    group_ids: r.group_ids ? r.group_ids.split(',').map(Number) : []
  }))
}

/** Shared create/get/update/delete surface every entity exposes. */
export interface Repo<Row, New> {
  create(data: New): number
  get(id: number): Row | undefined
  update(id: number, patch: Patch<Row>): boolean
  remove(id: number): boolean
}

export interface AccountRepo extends Repo<Account, NewAccount> {
  getByEmail(email: string): Account | undefined
  list(): Account[]
}
export interface FolderRepo extends Repo<Folder, NewFolder> {
  listByAccount(accountId: number): Folder[]
  getByName(accountId: number, name: string): Folder | undefined
  /** The account's folder for a SPECIAL-USE role ('drafts' | 'sent' | …), or undefined (#159). */
  getByRole(accountId: number, role: string): Folder | undefined
}
export interface ThreadRepo extends Repo<Thread, NewThread> {
  listByAccount(accountId: number): Thread[]
}
export interface MessageRepo extends Repo<Message, NewMessage> {
  /** Insert, or update in place when (folder_id, uid) already exists. Returns the row id. */
  upsert(data: NewMessage): number
  /** Overwrite just the flag columns for a (folder, uid); returns true if a row matched (#83). */
  setFlags(folderId: number, uid: number, flags: MessageFlags): boolean
  /** Every message of an account, across all its folders — the input to threading (#81). */
  listByAccount(accountId: number): Message[]
  listByFolder(folderId: number): Message[]
  listByThread(threadId: number): Message[]
  /**
   * Unified inbox feed (#28): INBOX-folder messages across every account (or one, when
   * `accountId` is given), newest first, projected to the lean {@link InboxListRow}.
   * Excludes locally-deleted rows; the body is never selected.
   */
  listInbox(opts?: { accountId?: number }): InboxListRow[]
  /**
   * Drafts feed (#159): messages in every account's Drafts folder (`folders.role = 'drafts'`),
   * newest first, projected to the lean {@link InboxListRow}. The read-side twin of
   * {@link listInbox} — one global list behind the sidebar's "Drafts" entry.
   */
  listDrafts(): InboxListRow[]
  /**
   * Label feed (#35): messages carrying a given Gmail label, across every folder that label
   * spans, newest first, projected to the lean {@link InboxListRow}. Drives the sidebar's
   * per-label feed-mode; excludes locally-deleted rows.
   */
  listByLabel(labelId: number): InboxListRow[]
  /**
   * Snoozed feed (#36): every message with a pending return time, soonest first — the "Snoozed"
   * view. Cross-account and cross-folder (snooze hides a row wherever it lives); excludes
   * locally-deleted rows.
   */
  listSnoozed(): SnoozedListRow[] /**
   * Folder feed (#217): one folder's messages, newest first, in the lean inbox projection.
   * Excludes locally-deleted rows. Snoozed rows stay visible here — snooze hides a row from
   * the *inbox feed*, but the row still lives in its folder.
   */
  listFolder(folderId: number): InboxListRow[]
  /**
   * Smart-lane feed: the same lean projection as {@link listInbox}, filtered by the lane's
   * predicate from `src/main/mail/lanes.ts` (which is where a lane's *meaning* lives — this
   * only composes it). Newest first, except Snoozed, which the lane orders soonest-return first.
   */
  listLane(lane: LaneId, opts?: LaneListOptions): InboxListRow[]
  /** Unread count per smart lane, for the sidebar badges. Every lane is present (0 when empty). */
  laneCounts(opts?: LaneListOptions): LaneCounts
  /**
   * Set (or clear, with `null`) a message's snooze time (#36); returns true if a row matched.
   * Local-only — no IMAP counterpart, so nothing is queued for the server.
   */
  setSnooze(messageId: number, until: number | null): boolean
  /** Snoozed messages whose return time has passed — the sweep's input (#36). */
  dueSnoozed(now: number): SnoozedListRow[]
  /** Per-account unread INBOX count for the sidebar badges (#28). Accounts with none are absent. */
  inboxUnreadByAccount(): UnreadTally[]
  /** Per-folder unread count for the sidebar folder badges (#28). Folders with none are absent. */
  unreadByFolder(): UnreadTally[]
  /** UIDs currently stored for a folder — the local side of the deletion scan (#84). */
  uidsByFolder(folderId: number): number[]
  /** Hard-delete rows for the given folder UIDs (expunged on the server); returns rows removed (#84). */
  removeByUids(folderId: number, uids: number[]): number
  /**
   * Full-text search (#33): messages whose indexed text matches the FTS5 `match`
   * expression (build it with `buildMatchQuery`), newest-relevant first by `bm25()`,
   * each with a `<mark>`-highlighted `snippet()`. `filters` narrows by account/folder/
   * date-range/attachments; `limit` caps the result set. Excludes locally-deleted rows.
   */
  search(match: string, filters?: SearchFilters, limit?: number): SearchResultRow[]
}
/**
 * A contact with its correspondence stats (#40) — both **derived from `messages`**, not stored:
 * a counter column would drift, since sync re-upserts the same message freely. `group_ids` is a
 * comma-joined list (SQLite has no array type); the DAO splits it.
 */
export interface ContactWithStats extends Contact {
  /** How many stored messages came from this address. */
  message_count: number
  /** Epoch ms of the most recent one; null when none is stored. */
  last_seen: number | null
  group_ids: number[]
}

export interface ContactRepo extends Repo<Contact, NewContact> {
  listByAccount(accountId: number): Contact[]
  /** Insert, or update the name of an existing (account, email). Returns the row id (#40). */
  upsert(accountId: number, email: string, name: string | null): number
  /**
   * Every contact across accounts with its derived stats and group membership (#40), most
   * recently heard from first. The contact manager's one read.
   */
  listWithStats(): ContactWithStats[]
  /**
   * Address-completion candidates for the composer (#40): contacts whose name or address contains
   * `query`, ranked by how often they've written. `limit` caps the list.
   */
  complete(query: string, limit?: number): ContactWithStats[]
}

/** Contact groups (#40) — the membership join is the only thing beyond plain CRUD. */
export interface ContactGroupRepo extends Repo<ContactGroup, NewContactGroup> {
  listByAccount(accountId: number): ContactGroup[]
  /** Add a contact to a group; idempotent. */
  addMember(groupId: number, contactId: number): void
  /** Remove a contact from a group; returns true if it was a member. */
  removeMember(groupId: number, contactId: number): boolean
}
export interface AttachmentRepo extends Repo<Attachment, NewAttachment> {
  listByMessage(messageId: number): Attachment[]
  /** Drop every attachment of a message; returns how many rows were removed. */
  removeByMessage(messageId: number): number
  /**
   * Full-text search over attachment filename + MIME type (#34), ranked by `bm25`, joined to
   * the containing message for context. `filters` narrows by account/folder/date-range; `limit`
   * caps the set. Excludes unnamed inline parts (signature logos) and locally-deleted messages.
   */
  search(match: string, filters?: AttachmentSearchFilters, limit?: number): AttachmentSearchRow[]
}
export interface OutboxRepo extends Repo<OutboxItem, NewOutboxItem> {
  listByStatus(status: string): OutboxItem[]
}

/**
 * Inbox rules (#38). Ordering is the whole point of the finder: rules are evaluated in `position`
 * order, so the list read is always sorted — there is no unordered "all rules" access path.
 */
/**
 * Mail signatures (#39). `setDefault` is a repo method rather than a plain `update` because the
 * invariant — at most one default per account — spans two rows and must be applied atomically.
 */
export interface SignatureRepo extends Repo<Signature, NewSignature> {
  listByAccount(accountId: number): Signature[]
  /** The account's default signature, or undefined when it has none. */
  getDefault(accountId: number): Signature | undefined
  /** Make one signature the account's default, clearing the previous one. */
  setDefault(id: number): boolean
}

/**
 * The integration catalog (#44). Not a `Repo`: its key is the caller-chosen TEXT `id` (which names
 * a session partition), so the generic id-based create/get/update don't apply.
 */
export interface IntegrationRepo {
  list(): IntegrationRow[]
  get(id: string): IntegrationRow | undefined
  /** Insert, or update an existing id in place — used both for seeding and for user edits. */
  upsert(data: NewIntegrationRow): void
  /** Patch some columns of an existing row; returns true if it matched. */
  update(id: string, patch: Partial<IntegrationRow>): boolean
  remove(id: string): boolean
  /** The next free position — appends a new integration to the end of the sidebar order. */
  nextPosition(): number
}

export interface RuleRepo extends Repo<Rule, NewRule> {
  /** Every rule, in evaluation order (the builder lists these; the engine filters to enabled). */
  list(): Rule[]
  /** The next free position — appends a new rule to the end of the order. */
  nextPosition(): number
}

/**
 * Gmail label catalog (#35). Not a full `Repo`: labels are only ever inserted by name
 * during sync (never patched by id) and read per account for the sidebar/picker.
 */
export interface LabelRepo {
  /** Insert, or return the existing (account, name) label — the sync catalog upsert. */
  upsert(accountId: number, name: string): number
  listByAccount(accountId: number): Label[]
}

/**
 * The message↔label join (#35). No `id` of its own — a (message_id, label_id) pair — so it
 * exposes only the set-replace the sync writes and the batched read the DTO fold consumes.
 */
export interface MessageLabelRepo {
  /** Set a message's label membership to exactly `labelIds` (delete-then-insert). */
  replaceForMessage(messageId: number, labelIds: number[]): void
  /** Add one label membership (optimistic user action, #35); idempotent when already present. */
  add(messageId: number, labelId: number): void
  /** Remove one label membership (optimistic user action, #35). */
  remove(messageId: number, labelId: number): void
  /** Label names per message id, for folding into the inbox/thread DTOs. Empty ids → empty map. */
  listForMessages(messageIds: number[]): Map<number, string[]>
}

/**
 * Per-account encrypted secret store (#24). Not a `Repo` — the row has no `id`
 * PK (keyed 1:1 by `account_id`) and carries opaque ciphertext, not a typed
 * entity, so it exposes only upsert/read/delete of raw BLOBs.
 */
export interface SecretsRepo {
  put(accountId: number, ciphertext: Uint8Array): void
  get(accountId: number): Uint8Array | undefined
  remove(accountId: number): boolean
}

/**
 * The local calendar (#50). The upsert-by-uid path is the invite import: an
 * organizer's updated invite (same account + iCal UID) rewrites the event but
 * must not touch what the user already decided or scheduled (my_rsvp, remind_at,
 * reminded), so it goes through `upsertInvite` rather than the generic upsert.
 */
export interface CalendarEventRepo extends Repo<CalendarEvent, NewCalendarEvent> {
  /** Events overlapping the [from, to) window, soonest first; `accountId` narrows to one account. */
  listRange(from: number, to: number, accountId?: number): CalendarEvent[]
  /** The account's event with this iCal UID, or undefined (#50). */
  findByUid(accountId: number, uid: string): CalendarEvent | undefined
  /**
   * Insert an imported invite, or rewrite the existing (account_id, uid) row in
   * place — the update path leaves `my_rsvp` / `remind_at` / `reminded` alone.
   */
  upsertInvite(data: NewCalendarEvent): { id: number; created: boolean }
  /** Reminders that have come due and not fired yet — the sweep's input (#50). */
  dueReminders(now: number): CalendarEvent[]
  /** Mark one event's reminder as fired; returns true if a row matched. */
  markReminded(id: number): boolean
}

export interface Dao {
  /** Run a set of writes atomically (rolls back on throw). */
  transaction<T>(fn: () => T): T
  accounts: AccountRepo
  folders: FolderRepo
  threads: ThreadRepo
  messages: MessageRepo
  contacts: ContactRepo
  contactGroups: ContactGroupRepo
  attachments: AttachmentRepo
  labels: LabelRepo
  messageLabels: MessageLabelRepo
  outbox: OutboxRepo
  integrations: IntegrationRepo
  rules: RuleRepo
  signatures: SignatureRepo
  secrets: SecretsRepo
  calendar: CalendarEventRepo
}

export function createDao(db: Database): Dao {
  const all = <T>(sql: string, ...params: unknown[]): T[] => db.prepare(sql).all(...params) as T[]
  const one = <T>(sql: string, ...params: unknown[]): T | undefined =>
    db.prepare(sql).get(...params) as T | undefined

  /**
   * The values a lane predicate needs but must not fetch itself: the day boundary derived from
   * the caller's `now`, and the addresses that count as "me" (the scoped account's, or every
   * account's for the unified feed).
   */
  const laneParams = (opts: LaneListOptions): LaneParams => ({
    todayStartMs: startOfLocalDay(opts.now ?? Date.now()),
    selfAddresses: (opts.accountId != null
      ? all<{ email: string }>('SELECT email FROM accounts WHERE id = ?', opts.accountId)
      : all<{ email: string }>('SELECT email FROM accounts')
    ).map((r) => r.email)
  })

  return {
    /** Run a set of writes atomically (rolls back on throw). */
    transaction: <T>(fn: () => T): T => withTransaction(db, fn),

    accounts: {
      create: (data: NewAccount): number => insert(db, 'accounts', data),
      get: (id: number): Account | undefined => getById<Account>(db, 'accounts', id),
      getByEmail: (email: string): Account | undefined =>
        one<Account>('SELECT * FROM accounts WHERE email = ?', email),
      list: (): Account[] => all<Account>('SELECT * FROM accounts ORDER BY id'),
      update: (id: number, patch: Patch<Account>): boolean =>
        updateById(db, 'accounts', id, patch, { touchUpdatedAt: true }),
      remove: (id: number): boolean => deleteById(db, 'accounts', id)
    },

    folders: {
      create: (data: NewFolder): number => insert(db, 'folders', data),
      get: (id: number): Folder | undefined => getById<Folder>(db, 'folders', id),
      listByAccount: (accountId: number): Folder[] =>
        all<Folder>('SELECT * FROM folders WHERE account_id = ? ORDER BY name', accountId),
      getByName: (accountId: number, name: string): Folder | undefined =>
        one<Folder>('SELECT * FROM folders WHERE account_id = ? AND name = ?', accountId, name),
      getByRole: (accountId: number, role: string): Folder | undefined =>
        one<Folder>(
          'SELECT * FROM folders WHERE account_id = ? AND role = ? ORDER BY id LIMIT 1',
          accountId,
          role
        ),
      update: (id: number, patch: Patch<Folder>): boolean => updateById(db, 'folders', id, patch),
      remove: (id: number): boolean => deleteById(db, 'folders', id)
    },

    threads: {
      create: (data: NewThread): number => insert(db, 'threads', data),
      get: (id: number): Thread | undefined => getById<Thread>(db, 'threads', id),
      listByAccount: (accountId: number): Thread[] =>
        all<Thread>(
          'SELECT * FROM threads WHERE account_id = ? ORDER BY last_message_at DESC',
          accountId
        ),
      update: (id: number, patch: Patch<Thread>): boolean => updateById(db, 'threads', id, patch),
      remove: (id: number): boolean => deleteById(db, 'threads', id)
    },

    messages: {
      create: (data: NewMessage): number => insert(db, 'messages', data),
      upsert: (data: NewMessage): number => upsert(db, 'messages', data, ['folder_id', 'uid']),
      setFlags: (folderId: number, uid: number, flags: MessageFlags): boolean =>
        db
          .prepare(
            `UPDATE messages SET seen = ?, flagged = ?, answered = ?, deleted = ?
             WHERE folder_id = ? AND uid = ?`
          )
          .run(flags.seen, flags.flagged, flags.answered, flags.deleted, folderId, uid).changes > 0,
      get: (id: number): Message | undefined => getById<Message>(db, 'messages', id),
      listByAccount: (accountId: number): Message[] =>
        all<Message>('SELECT * FROM messages WHERE account_id = ? ORDER BY date ASC', accountId),
      listByFolder: (folderId: number): Message[] =>
        all<Message>('SELECT * FROM messages WHERE folder_id = ? ORDER BY date DESC', folderId),
      listByThread: (threadId: number): Message[] =>
        all<Message>('SELECT * FROM messages WHERE thread_id = ? ORDER BY date ASC', threadId),
      listInbox: (opts: { accountId?: number } = {}): InboxListRow[] => {
        // ponytail: the inbox is scoped by folder NAME = 'INBOX' (RFC 3501's mandated,
        // canonical mailbox name that imapflow returns and the sync stores) — folders.role
        // isn't populated yet (#77 only records sync points). Switch to role='inbox' once set.
        const filter = opts.accountId != null ? ' AND m.account_id = ?' : ''
        const params = opts.accountId != null ? [opts.accountId] : []
        // NULL dates sort last under DESC (SQLite orders NULLs first in ASC); id breaks ties
        // so paging/rendering order is stable when two messages share a date.
        return all<InboxListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet
           FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE f.name = 'INBOX' AND m.deleted = 0 AND m.snooze_until IS NULL${filter}
           ORDER BY m.date DESC, m.id DESC`,
          ...params
        )
      },
      listDrafts: (): InboxListRow[] =>
        // Scoped by folders.role = 'drafts' (populated from the SPECIAL-USE \Drafts flag in
        // sync, #159) — cross-account, one global feed for the sidebar's "Drafts" entry.
        all<InboxListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet
           FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE f.role = 'drafts' AND m.deleted = 0
           ORDER BY m.date DESC, m.id DESC`
        ),
      listByLabel: (labelId: number): InboxListRow[] =>
        // #35: the label's messages across whatever folders it spans — JOIN the membership
        // table, not a folder filter. Same lean projection + newest-first ordering as listInbox.
        all<InboxListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet
           FROM messages m JOIN message_labels ml ON ml.message_id = m.id
           WHERE ml.label_id = ? AND m.deleted = 0
           ORDER BY m.date DESC, m.id DESC`,
          labelId
        ),
      listSnoozed: (): SnoozedListRow[] =>
        // #36: ordered by when they come back (soonest first), not by date — the view answers
        // "what's waiting for me and when". Not folder-scoped: snooze hides a row from the inbox
        // feed, but the row itself stays wherever it lives, so the view follows `snooze_until`.
        all<SnoozedListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet, m.snooze_until
           FROM messages m
           WHERE m.snooze_until IS NOT NULL AND m.deleted = 0
           ORDER BY m.snooze_until ASC, m.id ASC`
        ),
      listFolder: (folderId: number): InboxListRow[] =>
        // #217: the sidebar's per-folder feed. No INBOX/snooze filtering here — a folder shows
        // what lives in it (snooze hides from the inbox feed, not from the folder); deleted rows
        // are dropped. Same lean projection + ordering as the other feeds.
        all<InboxListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet
           FROM messages m
           WHERE m.folder_id = ? AND m.deleted = 0
           ORDER BY m.date DESC, m.id DESC`,
          folderId
        ),
      listLane: (lane: LaneId, opts: LaneListOptions = {}): InboxListRow[] => {
        // A lane is just another feed: same lean projection, same folder join, one extra
        // predicate that `src/main/mail/lanes.ts` owns. Everything is bound, never interpolated
        // — the fragment's own `?` values first, then the optional account narrowing.
        const { sql, params, orderBy } = LANE_PREDICATES[lane](laneParams(opts))
        const filter = opts.accountId != null ? ' AND m.account_id = ?' : ''
        const bound = opts.accountId != null ? [...params, opts.accountId] : [...params]
        return all<InboxListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet
           FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE m.deleted = 0 AND (${sql})${filter}
           ORDER BY ${orderBy ?? 'm.date DESC, m.id DESC'}`,
          ...bound
        )
      },
      laneCounts: (opts: LaneListOptions = {}): LaneCounts => {
        // ponytail: one COUNT per lane — eleven small filtered scans per sidebar refresh, on a
        // local mailbox, off the hot path. Fold them into a single pass of SUM(CASE WHEN … END)
        // if a profile ever shows the sidebar refresh costing anything.
        const shared = laneParams(opts)
        const filter = opts.accountId != null ? ' AND m.account_id = ?' : ''
        const counts = {} as LaneCounts
        for (const lane of LANE_IDS) {
          const { sql, params } = LANE_PREDICATES[lane](shared)
          const bound = opts.accountId != null ? [...params, opts.accountId] : [...params]
          // Sent-side lanes count what is in them; inbound lanes count what is unread.
          const unreadOnly = TOTAL_COUNT_LANES.has(lane) ? '' : ' AND m.seen = 0'
          counts[lane] =
            one<{ n: number }>(
              `SELECT COUNT(*) AS n
               FROM messages m JOIN folders f ON f.id = m.folder_id
               WHERE m.deleted = 0${unreadOnly} AND (${sql})${filter}`,
              ...bound
            )?.n ?? 0
        }
        return counts
      },
      setSnooze: (messageId: number, until: number | null): boolean =>
        db.prepare('UPDATE messages SET snooze_until = ? WHERE id = ?').run(until, messageId)
          .changes > 0,
      dueSnoozed: (now: number): SnoozedListRow[] =>
        // The sweep's input (#36). Deleted rows are excluded — a message the user trashed while
        // it was snoozed must not pop back with a notification.
        all<SnoozedListRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet, m.snooze_until
           FROM messages m
           WHERE m.snooze_until IS NOT NULL AND m.snooze_until <= ? AND m.deleted = 0
           ORDER BY m.snooze_until ASC, m.id ASC`,
          now
        ),
      inboxUnreadByAccount: (): UnreadTally[] =>
        all<UnreadTally>(
          // #36: a snoozed message is out of sight, so it must be out of the badge too — else the
          // sidebar keeps advertising unread mail the feed refuses to show.
          `SELECT m.account_id AS id, COUNT(*) AS unread
           FROM messages m JOIN folders f ON f.id = m.folder_id
           WHERE f.name = 'INBOX' AND m.seen = 0 AND m.deleted = 0 AND m.snooze_until IS NULL
           GROUP BY m.account_id`
        ),
      unreadByFolder: (): UnreadTally[] =>
        all<UnreadTally>(
          `SELECT folder_id AS id, COUNT(*) AS unread
           FROM messages WHERE seen = 0 AND deleted = 0 AND snooze_until IS NULL
           GROUP BY folder_id`
        ),
      uidsByFolder: (folderId: number): number[] =>
        all<{ uid: number }>(
          'SELECT uid FROM messages WHERE folder_id = ? AND uid IS NOT NULL',
          folderId
        ).map((r) => r.uid),
      removeByUids: (folderId: number, uids: number[]): number => {
        // Chunk to stay under SQLite's bound-variable limit on a large VANISHED / scan diff;
        // attachments cascade with each row (FK ON DELETE CASCADE, PRAGMA foreign_keys=ON).
        let removed = 0
        for (let i = 0; i < uids.length; i += 500) {
          const chunk = uids.slice(i, i + 500)
          const placeholders = chunk.map(() => '?').join(', ')
          removed += Number(
            db
              .prepare(`DELETE FROM messages WHERE folder_id = ? AND uid IN (${placeholders})`)
              .run(folderId, ...chunk).changes
          )
        }
        return removed
      },
      search: (match: string, filters: SearchFilters = {}, limit = 200): SearchResultRow[] => {
        // Filters are bound params (never interpolated); the MATCH string is built by
        // buildMatchQuery so user text can't inject FTS5 syntax. bm25() ranks best-first
        // (more relevant = more negative); m.date DESC breaks ties for a stable order.
        const clauses = ['messages_fts MATCH ?', 'm.deleted = 0']
        const params: (string | number)[] = [match]
        if (filters.accountId != null) {
          clauses.push('m.account_id = ?')
          params.push(filters.accountId)
        }
        if (filters.folderId != null) {
          clauses.push('m.folder_id = ?')
          params.push(filters.folderId)
        }
        if (filters.dateFrom != null) {
          clauses.push('m.date >= ?')
          params.push(filters.dateFrom)
        }
        if (filters.dateTo != null) {
          clauses.push('m.date <= ?')
          params.push(filters.dateTo)
        }
        if (filters.hasAttachments) clauses.push('m.has_attachments = 1')
        params.push(limit)
        return all<SearchResultRow>(
          `SELECT m.id, m.account_id, m.thread_id, m.subject, m.from_name, m.from_address,
                  m.date, m.seen, m.flagged, m.has_attachments, m.snippet,
                  snippet(messages_fts, -1, '<mark>', '</mark>', '…', 12) AS highlight
           FROM messages_fts
           JOIN messages m ON m.id = messages_fts.rowid
           WHERE ${clauses.join(' AND ')}
           ORDER BY bm25(messages_fts), m.date DESC
           LIMIT ?`,
          ...params
        )
      },
      update: (id: number, patch: Patch<Message>): boolean => updateById(db, 'messages', id, patch),
      remove: (id: number): boolean => deleteById(db, 'messages', id)
    },

    contacts: {
      create: (data: NewContact): number => insert(db, 'contacts', data),
      get: (id: number): Contact | undefined => getById<Contact>(db, 'contacts', id),
      listByAccount: (accountId: number): Contact[] =>
        all<Contact>('SELECT * FROM contacts WHERE account_id = ? ORDER BY email', accountId),
      update: (id: number, patch: Patch<Contact>): boolean => updateById(db, 'contacts', id, patch),
      remove: (id: number): boolean => deleteById(db, 'contacts', id),
      upsert: (accountId: number, email: string, name: string | null): number =>
        // Auto-collection (#40) runs on every stored envelope, so this must be idempotent. A later
        // sighting fills in a name we didn't have, but never blanks one we did — a `From:` with no
        // display name shouldn't erase what an earlier message told us.
        upsert(db, 'contacts', { account_id: accountId, email, ...(name ? { name } : {}) }, [
          'account_id',
          'email'
        ]),
      listWithStats: (): ContactWithStats[] =>
        withGroupIds(all<ContactStatsRow>(CONTACT_STATS_SQL)),
      complete: (query: string, limit = 10): ContactWithStats[] => {
        const like = `%${query.trim().toLowerCase()}%`
        return withGroupIds(
          all<ContactStatsRow>(
            `${CONTACT_STATS_SQL_BASE}
             WHERE lower(c.email) LIKE ? OR lower(COALESCE(c.name, '')) LIKE ?
             GROUP BY c.id
             -- Most-written-to first: whoever you correspond with is who you mean to type.
             ORDER BY message_count DESC, last_seen DESC, c.email
             LIMIT ?`,
            like,
            like,
            limit
          )
        )
      }
    },

    contactGroups: {
      create: (data: NewContactGroup): number => insert(db, 'contact_groups', data),
      get: (id: number): ContactGroup | undefined =>
        getById<ContactGroup>(db, 'contact_groups', id),
      listByAccount: (accountId: number): ContactGroup[] =>
        all<ContactGroup>(
          'SELECT * FROM contact_groups WHERE account_id = ? ORDER BY name',
          accountId
        ),
      update: (id: number, patch: Patch<ContactGroup>): boolean =>
        updateById(db, 'contact_groups', id, patch),
      remove: (id: number): boolean => deleteById(db, 'contact_groups', id),
      addMember: (groupId: number, contactId: number): void => {
        db.prepare(
          `INSERT INTO contact_group_members (group_id, contact_id) VALUES (?, ?)
           ON CONFLICT(group_id, contact_id) DO NOTHING`
        ).run(groupId, contactId)
      },
      removeMember: (groupId: number, contactId: number): boolean =>
        db
          .prepare('DELETE FROM contact_group_members WHERE group_id = ? AND contact_id = ?')
          .run(groupId, contactId).changes > 0
    },

    attachments: {
      create: (data: NewAttachment): number => insert(db, 'attachments', data),
      get: (id: number): Attachment | undefined => getById<Attachment>(db, 'attachments', id),
      listByMessage: (messageId: number): Attachment[] =>
        all<Attachment>('SELECT * FROM attachments WHERE message_id = ? ORDER BY id', messageId),
      update: (id: number, patch: Patch<Attachment>): boolean =>
        updateById(db, 'attachments', id, patch),
      remove: (id: number): boolean => deleteById(db, 'attachments', id),
      removeByMessage: (messageId: number): number =>
        Number(db.prepare('DELETE FROM attachments WHERE message_id = ?').run(messageId).changes),
      search: (
        match: string,
        filters: AttachmentSearchFilters = {},
        limit = 200
      ): AttachmentSearchRow[] => {
        // MATCH is built by buildMatchQuery (injection-safe); filters are bound params. Only named
        // parts are searchable "attachments": an unnamed inline cid image (a signature logo) is
        // stored for the body renderer but excluded here. Skips attachments of deleted messages.
        const clauses = ['attachments_fts MATCH ?', 'a.filename IS NOT NULL', 'm.deleted = 0']
        const params: (string | number)[] = [match]
        if (filters.accountId != null) {
          clauses.push('m.account_id = ?')
          params.push(filters.accountId)
        }
        if (filters.folderId != null) {
          clauses.push('m.folder_id = ?')
          params.push(filters.folderId)
        }
        if (filters.dateFrom != null) {
          clauses.push('m.date >= ?')
          params.push(filters.dateFrom)
        }
        if (filters.dateTo != null) {
          clauses.push('m.date <= ?')
          params.push(filters.dateTo)
        }
        params.push(limit)
        return all<AttachmentSearchRow>(
          `SELECT a.id, a.message_id, a.filename, a.mime_type, a.size,
                  (a.storage_path IS NOT NULL) AS has_file,
                  m.account_id, m.subject, m.from_name, m.from_address, m.date
           FROM attachments_fts
           JOIN attachments a ON a.id = attachments_fts.rowid
           JOIN messages m ON m.id = a.message_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY bm25(attachments_fts), m.date DESC
           LIMIT ?`,
          ...params
        )
      }
    },

    labels: {
      // crud.upsert returns the conflicting row's id on the (account_id, name) collision, so a
      // label seen on many messages resolves to one catalog row. No updatable column — the
      // helper falls back to `name = excluded.name` (a no-op) just to trigger RETURNING id.
      upsert: (accountId: number, name: string): number =>
        upsert(db, 'labels', { account_id: accountId, name } satisfies NewLabel, [
          'account_id',
          'name'
        ]),
      listByAccount: (accountId: number): Label[] =>
        all<Label>('SELECT * FROM labels WHERE account_id = ? ORDER BY name', accountId)
    },

    messageLabels: {
      replaceForMessage: (messageId: number, labelIds: number[]): void => {
        // Replace-set: drop the row's memberships, re-insert the current set. A label removed
        // in Gmail simply isn't in `labelIds` next sync, so it disappears locally too.
        db.prepare('DELETE FROM message_labels WHERE message_id = ?').run(messageId)
        const ins = db.prepare('INSERT INTO message_labels (message_id, label_id) VALUES (?, ?)')
        for (const labelId of labelIds) ins.run(messageId, labelId)
      },
      add: (messageId: number, labelId: number): void => {
        // Single-membership add for an optimistic user action (#35). INSERT OR IGNORE so re-adding an
        // already-present label is a no-op — the PK (message_id, label_id) makes it idempotent.
        db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?, ?)').run(
          messageId,
          labelId
        )
      },
      remove: (messageId: number, labelId: number): void => {
        db.prepare('DELETE FROM message_labels WHERE message_id = ? AND label_id = ?').run(
          messageId,
          labelId
        )
      },
      listForMessages: (messageIds: number[]): Map<number, string[]> => {
        const out = new Map<number, string[]>()
        // Chunk to stay under SQLite's bound-variable limit: the inbox feed (listInbox) has no
        // LIMIT, so a large single-account inbox could exceed it in one IN (). Same 500 batch as
        // removeByUids. Empty ids → the loop never runs → an empty map. A message id lands in one
        // chunk (ids are unique per feed), so its labels stay contiguous and name-ordered.
        for (let i = 0; i < messageIds.length; i += 500) {
          const chunk = messageIds.slice(i, i + 500)
          const placeholders = chunk.map(() => '?').join(', ')
          const rows = all<{ message_id: number; name: string }>(
            `SELECT ml.message_id, l.name
             FROM message_labels ml JOIN labels l ON l.id = ml.label_id
             WHERE ml.message_id IN (${placeholders})
             ORDER BY l.name`,
            ...chunk
          )
          for (const r of rows) {
            const list = out.get(r.message_id)
            if (list) list.push(r.name)
            else out.set(r.message_id, [r.name])
          }
        }
        return out
      }
    },

    outbox: {
      create: (data: NewOutboxItem): number => insert(db, 'outbox_queue', data),
      get: (id: number): OutboxItem | undefined => getById<OutboxItem>(db, 'outbox_queue', id),
      listByStatus: (status: string): OutboxItem[] =>
        all<OutboxItem>('SELECT * FROM outbox_queue WHERE status = ? ORDER BY id', status),
      update: (id: number, patch: Patch<OutboxItem>): boolean =>
        updateById(db, 'outbox_queue', id, patch, { touchUpdatedAt: true }),
      remove: (id: number): boolean => deleteById(db, 'outbox_queue', id)
    },

    integrations: {
      list: (): IntegrationRow[] =>
        all<IntegrationRow>('SELECT * FROM integrations ORDER BY position, id'),
      get: (id: string): IntegrationRow | undefined =>
        one<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', id),
      upsert: (data: NewIntegrationRow): void => {
        // Seeding runs on every launch, so this must be idempotent — and must NOT clobber the
        // user's own state: `enabled` and `position` are left alone on an existing row.
        db.prepare(
          `INSERT INTO integrations (id, name, url, icon, permissions, enabled, built_in, position)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             url = excluded.url,
             icon = excluded.icon,
             permissions = excluded.permissions,
             built_in = excluded.built_in,
             updated_at = CURRENT_TIMESTAMP`
        ).run(
          data.id,
          data.name,
          data.url,
          data.icon ?? '🌐',
          data.permissions ?? '[]',
          data.enabled ?? 1,
          data.built_in ?? 0,
          data.position ?? 0
        )
      },
      // Reuses the shared primitive rather than hand-rolling the UPDATE: that's where `id` and
      // `created_at` are guarded out of a patch — and here `id` names a session partition, so
      // letting one through would hand an app someone else's cookies.
      update: (id: string, patch: Partial<IntegrationRow>): boolean =>
        updateById(db, 'integrations', id, patch, { touchUpdatedAt: true }),
      remove: (id: string): boolean =>
        db.prepare('DELETE FROM integrations WHERE id = ?').run(id).changes > 0,
      nextPosition: (): number =>
        one<{ next: number }>('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM integrations')
          ?.next ?? 0
    },

    rules: {
      create: (data: NewRule): number => insert(db, 'rules', data),
      get: (id: number): Rule | undefined => getById<Rule>(db, 'rules', id),
      // Always position-ordered: evaluation order IS the semantics, and `id` breaks ties so two
      // rules sharing a position still evaluate deterministically.
      list: (): Rule[] => all<Rule>('SELECT * FROM rules ORDER BY position, id'),
      nextPosition: (): number =>
        one<{ next: number }>('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM rules')?.next ??
        0,
      update: (id: number, patch: Patch<Rule>): boolean =>
        updateById(db, 'rules', id, patch, { touchUpdatedAt: true }),
      remove: (id: number): boolean => deleteById(db, 'rules', id)
    },

    signatures: {
      create: (data: NewSignature): number => insert(db, 'signatures', data),
      get: (id: number): Signature | undefined => getById<Signature>(db, 'signatures', id),
      listByAccount: (accountId: number): Signature[] =>
        all<Signature>(
          'SELECT * FROM signatures WHERE account_id = ? ORDER BY is_default DESC, name, id',
          accountId
        ),
      getDefault: (accountId: number): Signature | undefined =>
        one<Signature>(
          'SELECT * FROM signatures WHERE account_id = ? AND is_default = 1 LIMIT 1',
          accountId
        ),
      setDefault: (id: number): boolean =>
        // One transaction: clearing the old default and setting the new one must not leave the
        // account with two defaults (or none) if anything fails between the two writes.
        withTransaction(db, () => {
          const row = getById<Signature>(db, 'signatures', id)
          if (!row) return false
          db.prepare('UPDATE signatures SET is_default = 0 WHERE account_id = ?').run(
            row.account_id
          )
          return db.prepare('UPDATE signatures SET is_default = 1 WHERE id = ?').run(id).changes > 0
        }),
      update: (id: number, patch: Patch<Signature>): boolean =>
        updateById(db, 'signatures', id, patch, { touchUpdatedAt: true }),
      remove: (id: number): boolean => deleteById(db, 'signatures', id)
    },

    secrets: {
      put: (accountId: number, ciphertext: Uint8Array): void => {
        db.prepare(
          `INSERT INTO account_secrets (account_id, ciphertext) VALUES (?, ?)
           ON CONFLICT(account_id) DO UPDATE SET
             ciphertext = excluded.ciphertext,
             updated_at = CURRENT_TIMESTAMP`
        ).run(accountId, ciphertext)
      },
      get: (accountId: number): Uint8Array | undefined =>
        one<Pick<AccountSecret, 'ciphertext'>>(
          'SELECT ciphertext FROM account_secrets WHERE account_id = ?',
          accountId
        )?.ciphertext,
      remove: (accountId: number): boolean =>
        db.prepare('DELETE FROM account_secrets WHERE account_id = ?').run(accountId).changes > 0
    },

    calendar: {
      create: (data: NewCalendarEvent): number => insert(db, 'calendar_events', data),
      get: (id: number): CalendarEvent | undefined =>
        getById<CalendarEvent>(db, 'calendar_events', id),
      listRange: (from: number, to: number, accountId?: number): CalendarEvent[] => {
        // Overlap, not containment: an event is on screen when any part of it
        // falls inside the window. Half-open [start, end) on both sides means an
        // event ending exactly at `from` (midnight boundaries) is the next day's
        // business, not this window's. The range index (start_ms, end_ms) serves it.
        const filter = accountId != null ? ' AND account_id = ?' : ''
        const params = accountId != null ? [to, from, accountId] : [to, from]
        return all<CalendarEvent>(
          `SELECT * FROM calendar_events
           WHERE start_ms < ? AND end_ms > ?${filter}
           ORDER BY start_ms, id`,
          ...params
        )
      },
      findByUid: (accountId: number, uid: string): CalendarEvent | undefined =>
        one<CalendarEvent>(
          'SELECT * FROM calendar_events WHERE account_id = ? AND uid = ?',
          accountId,
          uid
        ),
      update: (id: number, patch: Patch<CalendarEvent>): boolean =>
        updateById(db, 'calendar_events', id, patch, { touchUpdatedAt: true }),
      remove: (id: number): boolean => deleteById(db, 'calendar_events', id),
      upsertInvite: (data: NewCalendarEvent): { id: number; created: boolean } =>
        withTransaction(db, () => {
          if (data.uid == null) return { id: insert(db, 'calendar_events', data), created: true }
          const existing = one<CalendarEvent>(
            'SELECT id FROM calendar_events WHERE account_id = ? AND uid = ?',
            data.account_id,
            data.uid
          )
          if (!existing) return { id: insert(db, 'calendar_events', data), created: true }
          // An organizer update rewrites the event's facts, never the user's own
          // state: my_rsvp, remind_at and reminded are simply not in the patch.
          updateById(
            db,
            'calendar_events',
            existing.id,
            {
              sequence: data.sequence,
              title: data.title,
              description: data.description,
              location: data.location,
              start_ms: data.start_ms,
              end_ms: data.end_ms,
              all_day: data.all_day,
              status: data.status,
              organizer_email: data.organizer_email,
              organizer_name: data.organizer_name,
              attendees: data.attendees,
              message_id: data.message_id
            },
            { touchUpdatedAt: true }
          )
          return { id: existing.id, created: false }
        }),
      dueReminders: (now: number): CalendarEvent[] =>
        all<CalendarEvent>(
          `SELECT * FROM calendar_events
           WHERE remind_at IS NOT NULL AND remind_at <= ? AND reminded = 0
           ORDER BY remind_at, id`,
          now
        ),
      markReminded: (id: number): boolean =>
        db.prepare('UPDATE calendar_events SET reminded = 1 WHERE id = ?').run(id).changes > 0
    }
  }
}
