import { simpleParser } from 'mailparser'

import type { Dao } from '@main/db/dao'
import type { AttachmentStore } from '@main/sync/bodies'
import { storeBody } from '@main/sync/bodies'
import type { Account } from '@main/db/models'
import type { Pop3Client } from './client'

/**
 * POP3 mail sync (#91).
 *
 * POP3 is a *store*, not a mailbox: one folder, no server-side flags, no CONDSTORE, no
 * IDLE — and DELE destroys mail with no Trash. So the sync is a UIDL-driven download:
 * list the server's unique-ids, RETR what isn't stored yet, parse, and write ordinary
 * message rows into the account's synthetic INBOX. Bodies flow through the #80 store
 * path (attachments on disk, snippet, FTS indexing rides the existing triggers). The
 * server copy is never touched — no DELE — because "leave mail on server" is the only
 * safe default for a protocol without undelete.
 *
 * Dedupe: `messages.uid` is an integer column and POP3's UIDL is a string, so the UIDL
 * token is hashed (FNV-1a, unsigned 32-bit) into `uid`. A hash collision between two
 * UIDLs of one account would overwrite a row — 2^32 space against a mailbox of thousands
 * is negligible, and the (folder, uid) upsert makes the failure mode "one mail lost",
 * never "corrupt state".
 *
 * `connect` is injected: the caller resolves credentials (password or the XOAUTH2 blob
 * from the auth provider) and owns the client lifecycle.
 */

export interface Pop3SyncDeps {
  dao: Dao
  attachmentStore: AttachmentStore
  connect: (account: Account) => Promise<Pop3Client>
  parse?: typeof simpleParser
}

/** FNV-1a, unsigned 32-bit — a stable numeric stand-in for the UIDL token. */
export function uidlHash(uidl: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < uidl.length; i++) {
    hash ^= uidl.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * One POP3 sync pass: download new mail into the account's INBOX. Returns how many
 * messages were stored. Idempotent — a second pass finds the same UIDLs already stored
 * and fetches nothing.
 */
export async function pop3SyncAccount(deps: Pop3SyncDeps, account: Account): Promise<number> {
  const { dao, attachmentStore } = deps
  const parse = deps.parse ?? simpleParser

  const client = await deps.connect(account)
  try {
    let folder = dao.folders.getByName(account.id, 'INBOX')
    if (!folder) {
      folder = dao.folders.get(
        dao.folders.create({ account_id: account.id, name: 'INBOX', role: 'inbox' })
      )!
    }

    const listing = await client.uidl()
    const stored = new Set(dao.messages.listByFolder(folder.id).map((m) => m.uid))
    let storedCount = 0

    for (const { n, id } of listing) {
      const uid = uidlHash(id)
      if (stored.has(uid)) continue

      const data = await client.retr(n)
      const parsed = await parse(Buffer.from(data.lines.join('\r\n'), 'utf8'))

      const rowId = dao.messages.upsert({
        account_id: account.id,
        folder_id: folder.id,
        uid,
        message_id: parsed.messageId ?? null,
        in_reply_to: parsed.inReplyTo ?? null,
        subject: parsed.subject ?? null,
        from_name: parsed.from?.value[0]?.name ?? null,
        from_address: parsed.from?.value[0]?.address ?? null,
        to_addresses: parsed.to ? String(parsed.to) : null,
        date: parsed.date ? parsed.date.getTime() : null,
        seen: 0
      })

      // Attachment metadata rows first (the #79 shape), then the #80 body path writes
      // the bytes and links them — same convention as the IMAP sync.
      if (dao.attachments.listByMessage(rowId).length === 0) {
        for (const att of parsed.attachments ?? []) {
          if (att.related) continue // inline cid part — rides the HTML as a data: URI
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
        { id: rowId, account_id: account.id, uid, body_fetched: 0 },
        parsed
      )
      storedCount += 1
    }
    return storedCount
  } finally {
    // Leave mail on the server: QUIT without DELE.
    await client.quit().catch(() => client.close())
  }
}
