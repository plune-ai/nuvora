/**
 * Typed row models for the local mail store (#18), mirroring the columns in
 * `migrations/001_init.sql`. Integer boolean flags (0 | 1) are typed as `number`
 * to stay honest to storage — no conversion layer sits between rows and callers.
 *
 * `New*` types are the shape accepted by `dao.<entity>.create()`: required
 * columns are mandatory, DB-defaulted / nullable ones optional. `id`, `created_at`
 * and `updated_at` are owned by the database and never supplied on insert.
 */

export interface Account {
  id: number
  email: string
  display_name: string | null
  provider: string // 'imap' | 'gmail' | 'outlook' | 'yahoo'
  auth_type: string // 'password' | 'oauth2'
  imap_host: string | null
  imap_port: number | null
  imap_secure: number
  smtp_host: string | null
  smtp_port: number | null
  smtp_secure: number
  created_at: string
  updated_at: string
}

export type NewAccount = {
  email: string
  provider: string
  auth_type: string
  display_name?: string | null
  imap_host?: string | null
  imap_port?: number | null
  imap_secure?: number
  smtp_host?: string | null
  smtp_port?: number | null
  smtp_secure?: number
}

export interface Folder {
  id: number
  account_id: number
  name: string
  role: string | null
  uid_validity: number | null
  uid_next: number | null
  /** IMAP HIGHESTMODSEQ (CONDSTORE); 64-bit, stored as TEXT. NULL without CONDSTORE. */
  highest_modseq: string | null
  /** 1 when a UIDVALIDITY change invalidated cached UIDs → folder needs a full resync. */
  needs_resync: number
  /** Initial-sync resume floor: the lowest UID fetched so far (#82); NULL when not mid-sweep. */
  sync_cursor: number | null
  /** 1 once the folder's initial envelope sweep completed (#82). */
  initial_synced: number
  unread_count: number
  total_count: number
  created_at: string
}

export type NewFolder = {
  account_id: number
  name: string
  role?: string | null
  uid_validity?: number | null
  uid_next?: number | null
  highest_modseq?: string | null
  unread_count?: number
  total_count?: number
}

export interface Thread {
  id: number
  account_id: number
  subject: string | null
  last_message_at: number | null
  message_count: number
  unread_count: number
  created_at: string
}

export type NewThread = {
  account_id: number
  subject?: string | null
  last_message_at?: number | null
  message_count?: number
  unread_count?: number
}

export interface Message {
  id: number
  account_id: number
  folder_id: number
  thread_id: number | null
  uid: number | null
  message_id: string | null
  in_reply_to: string | null
  reference_ids: string | null
  subject: string | null
  from_name: string | null
  from_address: string | null
  to_addresses: string | null
  date: number | null
  seen: number
  flagged: number
  answered: number
  deleted: number
  has_attachments: number
  snippet: string | null
  body_text: string | null
  body_html: string | null
  body_fetched: number
  size: number | null
  /** Epoch ms this message returns to the inbox (#36); NULL = not snoozed. Local-only, never IMAP. */
  snooze_until: number | null
  /** Raw List-Id (else List-Unsubscribe) header; NULL = not from a mailing list. Keys the Newsletters lane. */
  list_id: string | null
  created_at: string
}

export type NewMessage = {
  account_id: number
  folder_id: number
  thread_id?: number | null
  uid?: number | null
  message_id?: string | null
  in_reply_to?: string | null
  reference_ids?: string | null
  subject?: string | null
  from_name?: string | null
  from_address?: string | null
  to_addresses?: string | null
  date?: number | null
  seen?: number
  flagged?: number
  answered?: number
  deleted?: number
  has_attachments?: number
  snippet?: string | null
  body_text?: string | null
  body_html?: string | null
  body_fetched?: number
  size?: number | null
  list_id?: string | null
}

/**
 * The four IMAP system flags mirrored as 0|1 columns — the unit an incremental flag
 * sweep (#83) writes back when a CONDSTORE FETCH reports changed flags for a known UID.
 */
export interface MessageFlags {
  seen: number
  flagged: number
  answered: number
  deleted: number
}

/**
 * A Gmail user label (#35), scoped to one account. The catalog is populated from the
 * `X-GM-LABELS` sets seen during sync; system `\`-prefixed labels are filtered out before
 * they reach here. `message_labels` is the many-to-many join to {@link Message}.
 */
export interface Label {
  id: number
  account_id: number
  name: string
  created_at: string
}

export type NewLabel = {
  account_id: number
  name: string
}

export interface Contact {
  id: number
  account_id: number
  email: string
  name: string | null
  created_at: string
}

export type NewContact = {
  account_id: number
  email: string
  name?: string | null
}

/** A named group of contacts (#40), scoped to one account like the contacts themselves. */
export interface ContactGroup {
  id: number
  account_id: number
  name: string
  created_at: string
}

export type NewContactGroup = {
  account_id: number
  name: string
}

export interface Attachment {
  id: number
  message_id: number
  filename: string | null
  mime_type: string | null
  size: number | null
  content_id: string | null
  part_id: string | null
  storage_path: string | null
  created_at: string
}

export type NewAttachment = {
  message_id: number
  filename?: string | null
  mime_type?: string | null
  size?: number | null
  content_id?: string | null
  part_id?: string | null
  storage_path?: string | null
}

export interface OutboxItem {
  id: number
  account_id: number
  type: string // 'send' | 'move' | 'delete' | 'flag' | 'label'
  payload: string // JSON
  status: string // 'pending' | 'sending' | 'failed' | 'scheduled'
  attempts: number
  last_error: string | null
  /** Epoch ms a scheduled send goes out (#37); NULL = deliver now, which is every other row. */
  send_at: number | null
  created_at: string
  updated_at: string
}

export type NewOutboxItem = {
  account_id: number
  type: string
  payload: string
  status?: string
  attempts?: number
  last_error?: string | null
  send_at?: number | null
}

/**
 * An inbox rule (#38): conditions → actions, both stored as JSON (see `src/main/mail/rules.ts`
 * for the shapes and why they aren't normalized). `account_id` NULL = every account.
 */
export interface Rule {
  id: number
  account_id: number | null
  name: string
  enabled: number
  position: number
  /** JSON array of `RuleCondition`. */
  conditions: string
  /** JSON array of `RuleAction`. */
  actions: string
  created_at: string
  updated_at: string
}

export type NewRule = {
  name: string
  conditions: string
  actions: string
  account_id?: number | null
  enabled?: number
  position?: number
}

/**
 * A mail signature (#39). Both forms are stored rather than derived: a message goes out as
 * multipart, so a plain-text reader gets `body_text` instead of stripped markup.
 */
export interface Signature {
  id: number
  account_id: number
  name: string
  body_html: string
  body_text: string
  is_default: number
  created_at: string
  updated_at: string
}

export type NewSignature = {
  account_id: number
  name: string
  body_html?: string
  body_text?: string
  is_default?: number
}

/**
 * A catalog integration (#44). `id` is the primary key AND the session-partition name, so it is a
 * TEXT key rather than a rowid alias — it must survive restarts and reseeds intact.
 */
export interface IntegrationRow {
  id: string
  name: string
  url: string
  icon: string
  /** JSON array of permission names. */
  permissions: string
  enabled: number
  built_in: number
  position: number
  created_at: string
  updated_at: string
}

export type NewIntegrationRow = {
  id: string
  name: string
  url: string
  icon?: string
  permissions?: string
  enabled?: number
  built_in?: number
  position?: number
}

/**
 * A calendar event (#50): either created by hand in the calendar, or imported
 * from an iCal (.ics) attachment in the mail. `uid` is the iCal UID an updated
 * invite upserts itself by (see the v15 migration); `my_rsvp` is this account's
 * answer to an invitation and is never touched by an organizer's update.
 */
export interface CalendarEvent {
  id: number
  account_id: number
  uid: string | null
  sequence: number
  title: string
  description: string | null
  location: string | null
  /** Epoch ms. An all-day event starts at local midnight. */
  start_ms: number
  /** Epoch ms, exclusive (an all-day event ends at the next day's midnight). */
  end_ms: number
  all_day: number
  /** 'confirmed' | 'tentative' | 'cancelled' — the event's state as the organizer set it. */
  status: string
  organizer_email: string | null
  organizer_name: string | null
  /** JSON array of { email, name, partStat }. */
  attendees: string
  /** 'accepted' | 'tentative' | 'declined' — our answer to an invitation; NULL when not an invite. */
  my_rsvp: string | null
  /** Epoch ms the one reminder fires at; NULL = no reminder. */
  remind_at: number | null
  /** 1 once the reminder fired — the sweep must not repeat it. */
  reminded: number
  /** The message the invite came from; NULL for hand-created events (SET NULL on mail delete). */
  message_id: number | null
  created_at: string
  updated_at: string
}

export type NewCalendarEvent = {
  account_id: number
  title: string
  start_ms: number
  end_ms: number
  uid?: string | null
  sequence?: number
  description?: string | null
  location?: string | null
  all_day?: number
  status?: string
  organizer_email?: string | null
  organizer_name?: string | null
  attendees?: string
  my_rsvp?: string | null
  remind_at?: number | null
  message_id?: number | null
}

export interface AccountSecret {
  account_id: number
  ciphertext: Uint8Array
  updated_at: string
}
