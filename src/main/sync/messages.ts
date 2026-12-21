/**
 * Envelope parsing + persistence for initial sync (#79).
 *
 * `storeEnvelopes` maps each ImapFlow `FetchMessageObject` from #78's paginated FETCH
 * (an already-parsed ENVELOPE, FLAGS and BODYSTRUCTURE — no raw RFC parsing needed) into
 * a `messages` row and upserts it by (folder_id, uid), so a re-fetched page updates in
 * place instead of duplicating. BODYSTRUCTURE leaves that are attachments or inline (cid)
 * parts become `attachments` rows carrying only metadata — bodies are lazy-loaded in #80.
 *
 * Scope is the envelope alone: thread grouping (thread_id) is #81, and snippet/body_text
 * are #80, so those columns are left at their defaults here. The work is pure DB (no live
 * IMAP), hence synchronous and unit-tested against node:sqlite with a fake `Dao`.
 */
import type { FetchMessageObject, MessageStructureObject } from 'imapflow'

import type { Dao } from '@main/db/dao'
import type { MessageFlags, NewAttachment, NewMessage } from '@main/db/models'

export interface StoreResult {
  /** Messages inserted or updated in place. */
  upserted: number
  /** Attachment rows linked across all stored messages. */
  attachments: number
  /** The stored rows' ids, in fetch order — what inbox rules (#38) are applied to. */
  ids: number[]
}

/** Attachment fields derivable from BODYSTRUCTURE alone — `message_id` is added at insert. */
type ParsedAttachment = Omit<NewAttachment, 'message_id'>

export interface ParsedAttachments {
  /** Rows to persist: real attachments plus inline (cid) parts the renderer resolves. */
  rows: ParsedAttachment[]
  /** True when a part is a real attachment (drives the paperclip), not an inline-only cid image. */
  hasRealAttachment: boolean
}

/** Epoch ms from an envelope Date / internalDate (`Date | string`), or null when absent/invalid. */
function toEpochMs(value: Date | string | undefined): number | null {
  if (value == null) return null
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

/**
 * Extract one header's raw value from the block imapflow returns for
 * `BODY[HEADER.FIELDS (…)]` (#143). Matches the field line plus any RFC 5322 continuation
 * lines (a long value wraps across lines, each continuation indented by whitespace) and
 * collapses the folds to single spaces; null when the header is absent or empty.
 * Case-insensitive, because servers are. `name` is always one of this module's own literals,
 * never caller text, so it needs no regex escaping.
 */
export function parseHeaderValue(headers: Buffer | undefined, name: string): string | null {
  if (!headers?.length) return null
  const match = new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t]+.*)*)`, 'im').exec(
    headers.toString('utf8')
  )
  if (!match) return null
  const value = match[1]
    .replace(/\r?\n[ \t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return value.length ? value : null
}

/**
 * The `References` value as the single space-separated string `reference_ids` stores. The
 * `<>`-stripping and splitting into individual IDs is threading's `parseReferences`.
 */
export function parseReferencesHeader(headers: Buffer | undefined): string | null {
  return parseHeaderValue(headers, 'references')
}

/**
 * The mailing-list marker that makes a message a newsletter (migration 017): its `List-Id`,
 * or its `List-Unsubscribe` when the sender sends only that one. Stored raw — the lane just
 * tests for presence, and a later unsubscribe action needs the original value.
 */
export function parseListId(headers: Buffer | undefined): string | null {
  return parseHeaderValue(headers, 'list-id') ?? parseHeaderValue(headers, 'list-unsubscribe')
}

/**
 * Map an IMAP flag set to the four mirrored 0|1 flag columns. The single source of truth
 * for flag→column mapping, shared by the initial envelope store (below) and the #83
 * incremental flag sweep (`incremental.ts`), so the two can never diverge.
 */
export function toFlags(flags: Set<string> | undefined): MessageFlags {
  return {
    seen: flags?.has('\\Seen') ? 1 : 0,
    flagged: flags?.has('\\Flagged') ? 1 : 0,
    answered: flags?.has('\\Answered') ? 1 : 0,
    deleted: flags?.has('\\Deleted') ? 1 : 0
  }
}

/**
 * Map an ImapFlow envelope + flags to a `messages` row. Prefers the header Date; falls
 * back to the server's INTERNALDATE when a message carries no Date header.
 */
export function envelopeToMessage(
  accountId: number,
  folderId: number,
  msg: FetchMessageObject,
  hasAttachments: boolean
): NewMessage {
  const env = msg.envelope ?? {}
  const from = env.from?.[0]
  const listId = parseListId(msg.headers)
  return {
    account_id: accountId,
    folder_id: folderId,
    uid: msg.uid,
    message_id: env.messageId ?? null,
    in_reply_to: env.inReplyTo ?? null,
    reference_ids: parseReferencesHeader(msg.headers),
    subject: env.subject ?? null,
    from_name: from?.name ?? null,
    from_address: from?.address ?? null,
    // Snapshot of To: recipients ({name,address}[]) for list display; NULL when none.
    to_addresses: env.to?.length ? JSON.stringify(env.to) : null,
    date: toEpochMs(env.date) ?? toEpochMs(msg.internalDate),
    ...toFlags(msg.flags),
    has_attachments: hasAttachments ? 1 : 0,
    size: msg.size ?? null,
    // Written only when the headers actually carried one: `upsert` skips undefined columns, so
    // a re-sync that fetched no list header can never blank a value another pass captured.
    ...(listId != null ? { list_id: listId } : {})
  }
}

/**
 * Walk a BODYSTRUCTURE tree and collect the leaf parts worth an `attachments` row:
 * anything with `Content-Disposition: attachment`, anything carrying a filename, and
 * inline parts with a Content-ID (cid: images the renderer needs). Multipart containers
 * and the plain text/html body parts are skipped.
 *
 * `hasRealAttachment` is reported separately from the stored rows: an inline-only cid
 * image (a signature logo, a newsletter banner) is persisted so the body renderer can
 * resolve it, but must NOT light up the message's attachment indicator.
 */
export function collectAttachments(node: MessageStructureObject | undefined): ParsedAttachments {
  const rows: ParsedAttachment[] = []
  let hasRealAttachment = false
  const walk = (n: MessageStructureObject): void => {
    if (n.childNodes?.length) {
      for (const child of n.childNodes) walk(child)
      return
    }
    const disposition = n.disposition?.toLowerCase()
    const filename = n.dispositionParameters?.filename ?? n.parameters?.name
    const isInline = disposition === 'inline'
    // Real (paperclip) attachment: explicitly attached, or a named part that isn't inline.
    const isRealAttachment = disposition === 'attachment' || (!isInline && !!filename)
    // Also persist inline parts with a Content-ID so the renderer can resolve cid: refs.
    const isStorable = isRealAttachment || !!filename || (isInline && !!n.id)
    if (!isStorable) return
    if (isRealAttachment) hasRealAttachment = true
    rows.push({
      filename: filename ?? null,
      mime_type: n.type ?? null,
      size: n.size ?? null,
      content_id: n.id ?? null,
      part_id: n.part ?? null, // BODY[part] address for the lazy download in #80
      storage_path: null
    })
  }
  if (node) walk(node)
  return { rows, hasRealAttachment }
}

/**
 * Auto-collect the addresses a message mentions (#40) — the sender and its `To:` recipients.
 *
 * Runs inside the page transaction, on the envelope that's already parsed, so it costs an
 * idempotent upsert per address and no extra pass over the mail. Nothing is counted here:
 * correspondence frequency and last-seen are derived from `messages` at read time, precisely
 * because this path re-runs on every re-sync of the same message.
 */
function collectContacts(dao: Dao, accountId: number, msg: FetchMessageObject): void {
  const env = msg.envelope
  if (!env) return
  for (const address of [...(env.from ?? []), ...(env.to ?? [])]) {
    // A group syntax entry (`undisclosed-recipients:;`) has no address — nothing to collect.
    if (!address.address) continue
    dao.contacts.upsert(accountId, address.address.toLowerCase(), address.name?.trim() || null)
  }
}

/**
 * Upsert a page of fetched envelopes and their attachment metadata. The whole page runs
 * in one transaction — atomic, and far cheaper than a commit per row.
 */
export function storeEnvelopes(
  dao: Dao,
  accountId: number,
  folderId: number,
  messages: FetchMessageObject[]
): StoreResult {
  return dao.transaction(() => {
    let attachments = 0
    const ids: number[] = []
    for (const msg of messages) {
      const { rows, hasRealAttachment } = collectAttachments(msg.bodyStructure)
      const messageId = dao.messages.upsert(
        envelopeToMessage(accountId, folderId, msg, hasRealAttachment)
      )
      ids.push(messageId)
      collectContacts(dao, accountId, msg)
      // #35: mirror the message's Gmail labels — user labels only (drop \-prefixed system labels
      // like \Inbox/\Starred: those are folders or the flagged bit). X-GM-LABELS is message-global,
      // so this row's set is the whole message's set. Gate on *presence* of `msg.labels` (the Set
      // exists iff the server sent X-GM-LABELS, i.e. Gmail): off Gmail it's undefined and we don't
      // touch message_labels at all — so non-Gmail sync paths never depend on the labels tables. An
      // empty Set (a Gmail message stripped of user labels) still runs, clearing stale memberships.
      if (msg.labels) {
        const labelIds = [...msg.labels]
          .filter((name) => !name.startsWith('\\'))
          .map((name) => dao.labels.upsert(accountId, name))
        dao.messageLabels.replaceForMessage(messageId, labelIds)
      }
      // Re-parse is idempotent: drop prior attachment rows and re-insert from BODYSTRUCTURE,
      // but carry any downloaded storage_path (#80) forward by part_id so a re-synced envelope
      // never orphans a saved file. ponytail: full replace + carry-forward beats a
      // UNIQUE(message_id, part_id) migration; add the constraint only if this path turns hot.
      const savedPaths = new Map<string, string>()
      for (const prior of dao.attachments.listByMessage(messageId)) {
        if (prior.part_id != null && prior.storage_path != null) {
          savedPaths.set(prior.part_id, prior.storage_path)
        }
      }
      dao.attachments.removeByMessage(messageId)
      for (const att of rows) {
        const storage_path = att.part_id != null ? (savedPaths.get(att.part_id) ?? null) : null
        dao.attachments.create({ message_id: messageId, ...att, storage_path })
        attachments += 1
      }
    }
    return { upserted: messages.length, attachments, ids }
  })
}
