import { logger } from '@main/logger'
import { simpleParser, type ParsedMail } from 'mailparser'

import type { Dao } from '@main/db/dao'
import type { AttachmentStore } from '@main/sync/bodies'
import { storeBody } from '@main/sync/bodies'
import { rebuildThreads } from '@main/sync/threading'

/**
 * Import .eml files into an account (#95 slice, #234).
 *
 * Every client exports .eml, so this is the migration door: pick files, and each
 * becomes a real stored message — envelope, body, snippet, attachments — inside a
 * per-account **Imported** folder, with threading rebuilt so reply chains land
 * together. Nothing talks to a server: imported mail is local until the next
 * incremental sync reconciles flags, and the messages are ordinary rows every
 * other feature already understands.
 *
 * Malformed files are **skipped and counted**, never fatal — one broken export
 * must not lose the twenty good ones behind it.
 */

/**
 * The `To:` snapshot for an imported message.
 *
 * mailparser returns an `AddressObject` (or an array of them for a grouped header) whose
 * `text` is the rendered address list. `String(...)` on it yields "[object Object]", which is
 * what this used to store — and what the Mentions lane, the rules engine's `to` condition
 * (src/main/mail/rules.ts) and the FTS recipients index then all failed to match.
 */
function addressText(to: ParsedMail['to']): string | null {
  if (!to) return null
  const text = (Array.isArray(to) ? to : [to])
    .map((a) => a.text)
    .filter(Boolean)
    .join(', ')
  return text || null
}

/** The local folder imported mail lands in, per account. */
export const IMPORT_FOLDER_NAME = 'Imported'

export interface ImportedFile {
  name: string
  bytes: Buffer
}

export interface ImportResult {
  ok: true
  imported: number
  skipped: number
  folderId: number
}

export interface ImportDeps {
  dao: Dao
  attachmentStore: AttachmentStore
  /** Parser injected for tests; defaults to mailparser's simpleParser. */
  parse?: typeof simpleParser
}

/**
 * Split an mbox file into individual messages (#95).
 *
 * A message begins at a `From <sender> <date>` line that starts the file or follows a blank
 * line — the classic mbox rule, which is why delivery escapes body lines as `>From `. Unescape
 * those on the way out. Non-message junk before the first separator is dropped; a trailing
 * message without a following separator is kept.
 */
export function splitMbox(bytes: Buffer): ImportedFile[] {
  const lines = bytes.toString('utf8').split(/\r?\n/)
  const out: ImportedFile[] = []
  let current: string[] | null = null
  let previousBlank = true
  for (const line of lines) {
    if (previousBlank && /^From \S+/.test(line)) {
      if (current) {
        out.push({ name: `mbox-${out.length + 1}.eml`, bytes: Buffer.from(current.join('\r\n')) })
      }
      current = []
    } else if (current) {
      current.push(line.replace(/^>(>*From )/, '$1'))
    }
    previousBlank = line.trim() === ''
  }
  if (current) {
    out.push({ name: `mbox-${out.length + 1}.eml`, bytes: Buffer.from(current.join('\r\n')) })
  }
  return out
}

export interface VcfImportResult {
  imported: number
  skipped: number
}

/**
 * Import vCard (.vcf) contacts (#95): FN/N names plus the first EMAIL per card,
 * upserted through the contacts DAO — idempotent by (account, email), so a
 * re-import or a contact already auto-collected from mail just refreshes the
 * name. Cards without an email are skipped; they cannot be a contact.
 */
export function importVcfContacts(dao: Dao, accountId: number, bytes: Buffer): VcfImportResult {
  const text = bytes.toString('utf8')
  const cards = text.split(/BEGIN:VCARD/i).slice(1)

  let imported = 0
  let skipped = 0
  for (const card of cards) {
    const body = card.split(/END:VCARD/i)[0]
    const lines = body.split(/\r?\n/).filter((l) => l.includes(':'))
    const fn = lines.find((l) => /^\s*FN:/i.test(l))
    const n = lines.find((l) => /^\s*N:/i.test(l))
    const email = lines.find((l) => /^\s*EMAIL/i.test(l))

    const emailValue = email?.split(':').slice(1).join(':').trim()
    if (!emailValue) {
      skipped += 1
      continue
    }

    let name: string | null = fn?.split(':').slice(1).join(':').trim() || null
    if (!name && n) {
      // N is Family;Given;Additional;Prefix;Suffix — render Given Family.
      const parts = n
        .split(':')
        .slice(1)
        .join(':')
        .split(';')
        .map((p) => p.trim())
      name = [parts[1], parts[0]].filter(Boolean).join(' ') || null
    }
    const known = dao.contacts
      .listByAccount(accountId)
      .find((c) => c.email.toLowerCase() === emailValue.toLowerCase())
    if (known) {
      if (name && known.name !== name) dao.contacts.update(known.id, { name })
      skipped += 1 // already present — a refresh, not a new contact
      continue
    }
    dao.contacts.create({ account_id: accountId, email: emailValue, name })
    imported += 1
  }
  return { imported, skipped }
}

/**
 * Import the given .eml files into `accountId`. The Imported folder is created on
 * first use. Dedupe is by RFC 822 Message-ID within the folder where one is present
 * (an empty Message-ID imports every time); threading is rebuilt once at the end.
 */
export async function importEmlFiles(
  deps: ImportDeps,
  accountId: number,
  files: ImportedFile[]
): Promise<ImportResult> {
  const { dao, attachmentStore } = deps
  const parse = deps.parse ?? simpleParser

  let folder = dao.folders.getByName(accountId, IMPORT_FOLDER_NAME)
  if (!folder) {
    folder = dao.folders.get(
      dao.folders.create({ account_id: accountId, name: IMPORT_FOLDER_NAME })
    )!
  }

  let imported = 0
  let skipped = 0
  for (const file of files) {
    try {
      const parsed = await parse(file.bytes)
      if (!parsed.subject && !parsed.from && !parsed.date) {
        skipped += 1 // nothing recognizable — not a message at all
        continue
      }
      const messageId = parsed.messageId ?? null
      if (
        messageId &&
        dao.messages.listByFolder(folder.id).some((m) => m.message_id === messageId)
      ) {
        skipped += 1 // already imported — an .eml set often overlaps between exports
        continue
      }

      const rowId = dao.messages.create({
        account_id: accountId,
        folder_id: folder.id,
        message_id: messageId,
        in_reply_to: parsed.inReplyTo ?? null,
        subject: parsed.subject ?? null,
        from_name: parsed.from?.value[0]?.name ?? null,
        from_address: parsed.from?.value[0]?.address ?? null,
        to_addresses: addressText(parsed.to),
        date: parsed.date ? parsed.date.getTime() : null,
        seen: 1, // imported mail is read mail — it came from an archive the user already handled
        body_fetched: 0
      })

      // Body + attachments via the #80 store path: it writes real attachments' bytes
      // and links them to `attachments` rows — so create the metadata rows first,
      // mirroring what the sync sweep's BODYSTRUCTURE walk produces.
      const existing = dao.attachments.listByMessage(rowId)
      if (existing.length === 0) {
        for (const att of parsed.attachments ?? []) {
          if (att.related) continue // inline cid part — already inlined into the HTML
          dao.attachments.create({
            message_id: rowId,
            filename: att.filename ?? null,
            mime_type: att.contentType ?? null,
            size: att.size ?? null
          })
        }
      }
      storeBody(
        dao,
        attachmentStore,
        { id: rowId, account_id: accountId, uid: null, body_fetched: 0 },
        parsed
      )
      imported += 1
    } catch (e) {
      logger.error(`[import] failed to import ${file.name}:`, e)
      skipped += 1
    }
  }

  // One rebuild at the end: reply chains inside the import land in one thread.
  if (imported > 0) rebuildThreads(dao, accountId)

  return { ok: true, imported, skipped, folderId: folder.id }
}
