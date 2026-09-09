/**
 * Lazy message-body loading for initial sync (#80).
 *
 * `ensureBody` fetches a message's full source on demand (`FETCH BODY[]`) when its
 * body isn't cached yet, parses the MIME with mailparser, and persists the plaintext
 * and HTML body plus a snippet onto the `messages` row, flipping `body_fetched`. Real
 * attachments' bytes are written to file storage and linked back onto the `attachments`
 * rows (#79 already created the metadata rows from BODYSTRUCTURE).
 *
 * Inline cid images are left alone: mailparser inlines them into the HTML as data: URIs,
 * so the renderer needs no separate file for them (they arrive as `related` attachments).
 *
 * Like #78/#79 this is a tested library module, not wired to a live trigger — the
 * "on message open" event and the background prefetch of the last N messages are the
 * sync loop's job (#82). The IMAP client is taken structurally (`BodyClient`, which
 * `ImapFlow` satisfies) so the logic unit-tests against a fake with no socket, and the
 * file store is injected (`AttachmentStore`) so the DB path tests with no fs or Electron.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { simpleParser, type Attachment, type ParsedMail } from 'mailparser'

import type { Dao } from '@main/db/dao'
import type { Attachment as AttachmentRow, Message } from '@main/db/models'

/** The subset of an IMAP client this module drives; `ImapFlow` satisfies it structurally. */
export interface BodyClient {
  fetchOne(
    seq: number,
    query: { source: true },
    options: { uid: true }
  ): Promise<{ source?: Buffer } | false>
}

/** Persists attachment bytes to disk; injected so the DB logic tests without fs/Electron. */
export interface AttachmentStore {
  /** Write `content` for one attachment row; returns the path to record in `storage_path`. */
  save(accountId: number, messageId: number, attachmentId: number, content: Buffer): string
}

/** Just the message fields the fetch needs — callers pass a full `Message` row. */
type BodyTarget = Pick<Message, 'id' | 'account_id' | 'uid' | 'body_fetched'>

/** Body columns derived from a parsed message — the patch applied to the `messages` row. */
export interface BodyPatch {
  body_text: string | null
  body_html: string | null
  snippet: string | null
  body_fetched: number
}

const SNIPPET_MAX = 200

/** Collapse whitespace and clip to a short preview; null when there is no text. */
export function makeSnippet(text: string | undefined): string | null {
  if (!text) return null
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat ? flat.slice(0, SNIPPET_MAX) : null
}

/**
 * Map a mailparser result to the `messages` body columns, marking `body_fetched`. The
 * snippet comes from the plaintext body — mailparser derives one from the HTML when a
 * message carries no text/plain part, so this is populated for HTML-only mail too.
 */
export function parsedToBodyPatch(parsed: ParsedMail): BodyPatch {
  return {
    body_text: parsed.text ?? null,
    body_html: parsed.html || null,
    snippet: makeSnippet(parsed.text),
    body_fetched: 1
  }
}

/** mailparser hands a header back as a string, an array or a `{ value }` object — flatten it. */
function headerText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) return headerText(value[0])
  if (value != null && typeof value === 'object' && 'value' in value) {
    return headerText((value as { value: unknown }).value)
  }
  return null
}

/**
 * The mailing-list marker in a parsed message: `List-Id`, else `List-Unsubscribe`
 * (migration 017). This is the *second* capture point for `list_id`: the envelope FETCH
 * (`src/main/sync/envelopes.ts`) covers newly synced mail, and this covers everything already
 * in the store — a message parsed here classifies itself the first time the user opens it, so
 * an existing mailbox heals as it is read instead of needing a re-sync pass.
 */
export function parsedListId(parsed: ParsedMail): string | null {
  return (
    headerText(parsed.headers.get('list-id')) ?? headerText(parsed.headers.get('list-unsubscribe'))
  )
}

/**
 * Find the `attachments` row a parsed attachment belongs to. mailparser exposes no IMAP
 * part id, so match on Content-ID first (reliable for inline/related parts), then on
 * filename. Size is deliberately not compared: BODYSTRUCTURE records the *encoded* octet
 * count (#79) while mailparser reports the *decoded* length, so they differ for base64
 * parts. Returns undefined when nothing lines up.
 */
export function matchAttachment(
  att: Pick<Attachment, 'contentId' | 'filename'>,
  rows: AttachmentRow[]
): AttachmentRow | undefined {
  if (att.contentId) {
    const byCid = rows.find((r) => r.content_id === att.contentId)
    if (byCid) return byCid
  }
  if (att.filename) return rows.find((r) => r.filename === att.filename)
  return undefined
}

/**
 * Persist a parsed body onto its message row and write out real attachments, in one
 * transaction so the body flag and attachment paths land together. Inline (`related`)
 * cid parts are skipped — they are already embedded in the HTML as data: URIs.
 */
export function storeBody(
  dao: Dao,
  store: AttachmentStore,
  target: BodyTarget,
  parsed: ParsedMail
): void {
  dao.transaction(() => {
    const listId = parsedListId(parsed)
    // Rides the body write rather than adding a second UPDATE, and is written only when the
    // header is actually there — so it can never blank a value the envelope sync captured.
    dao.messages.update(target.id, {
      ...parsedToBodyPatch(parsed),
      ...(listId != null ? { list_id: listId } : {})
    })

    const rows = dao.attachments.listByMessage(target.id)
    const used = new Set<number>()
    for (const att of parsed.attachments) {
      if (att.related) continue // inline cid part — already inlined into the HTML as a data: URI
      // Skip rows already claimed so two same-named attachments map to distinct rows, in order.
      const row = matchAttachment(
        att,
        rows.filter((r) => !used.has(r.id))
      )
      if (!row) continue // no BODYSTRUCTURE row from #79 to hang the path on
      used.add(row.id)
      const path = store.save(target.account_id, target.id, row.id, att.content)
      dao.attachments.update(row.id, { storage_path: path })
    }
  })
}

/**
 * Fetch and cache a message body if it isn't already stored. Returns true when a fetch
 * happened, false when the body was already present (or the message has no UID to fetch
 * by). The `body_fetched` guard is the whole "if body absent" mechanism; wiring it to the
 * message-open event and background prefetch is #82.
 */
export async function ensureBody(
  client: BodyClient,
  dao: Dao,
  store: AttachmentStore,
  target: BodyTarget
): Promise<boolean> {
  if (target.body_fetched) return false
  if (target.uid == null) return false
  const fetched = await client.fetchOne(target.uid, { source: true }, { uid: true })
  if (!fetched || !fetched.source) return false
  const parsed = await simpleParser(fetched.source)
  storeBody(dao, store, target, parsed)
  return true
}

/**
 * Real `AttachmentStore` backed by the filesystem. Bytes live under
 * `<baseDir>/attachments/<accountId>/<messageId>/<attachmentId>` — named by row id, so
 * no filename sanitisation or collision handling is needed (the display name stays in
 * the DB). The production `baseDir` is `app.getPath('userData')`; #82 wires it in.
 */
export function createFsAttachmentStore(baseDir: string): AttachmentStore {
  return {
    save: (accountId: number, messageId: number, attachmentId: number, content: Buffer): string => {
      const dir = join(baseDir, 'attachments', String(accountId), String(messageId))
      mkdirSync(dir, { recursive: true })
      const file = join(dir, String(attachmentId))
      writeFileSync(file, content)
      return file
    }
  }
}
