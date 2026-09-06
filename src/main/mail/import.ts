import { simpleParser } from 'mailparser'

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
        to_addresses: parsed.to ? String(parsed.to) : null,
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
      console.error(`[import] failed to import ${file.name}:`, e)
      skipped += 1
    }
  }

  // One rebuild at the end: reply chains inside the import land in one thread.
  if (imported > 0) rebuildThreads(dao, accountId)

  return { ok: true, imported, skipped, folderId: folder.id }
}
