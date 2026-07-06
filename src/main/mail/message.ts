import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type AttachmentMeta,
  type DownloadResult,
  type MailMoveTarget,
  type MessageBody,
  type MessageFlagChanges,
  type ReplyContext
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Dao } from '@main/db/dao'
import type { Attachment } from '@main/db/models'

/**
 * Reading-pane message handlers (#29): the one part of the mail read surface that touches the
 * network / filesystem, kept apart from the pure-DAO reads in `registerMailHandlers`.
 *
 * `mail:messageBody` fetches a message's body on demand (the deferred #80 open trigger) and
 * returns body + attachments; `mail:downloadAttachment` writes a stored attachment to a path the
 * user picks. Both IO seams are injected — `fetchBody` (the sync manager's on-open fetch) and
 * `saveAttachment` (the save dialog + copy) — so the handler logic unit-tests against a real
 * node:sqlite DAO with fakes, no IMAP socket or Electron dialog.
 */

/** Persist one attachment to a user-chosen path. Injected so the handler tests without a dialog/fs. */
export type SaveAttachment = (defaultName: string, sourcePath: string) => Promise<DownloadResult>

export interface MessageHandlerDeps {
  dao: Dao
  /** Fetch + cache a message's body/attachments on demand (sync manager's `fetchBody`, #29). */
  fetchBody: (messageId: number) => Promise<void>
  /** Resolve a message's reply/forward addressing context (sync manager's `fetchReplyContext`, #158). */
  fetchReplyContext: (messageId: number) => Promise<ReplyContext | null>
  /** Apply a read/star flag change — optimistic local write + queued IMAP STORE (`createMailFlags`, #32). */
  setFlags: (messageId: number, changes: MessageFlagChanges) => void
  /** Delete (→ Trash) or archive a message — optimistic local drop + queued IMAP MOVE (`createMailMoves`, #32). */
  move: (messageId: number, target: MailMoveTarget) => void
  /** Move a message to any folder (same account or cross-account) — optimistic drop + queued move (#32). */
  moveToFolder: (messageId: number, folderId: number) => void
  saveAttachment: SaveAttachment
}

function toAttachmentMeta(a: Attachment): AttachmentMeta {
  return { id: a.id, filename: a.filename, mimeType: a.mime_type, size: a.size }
}

export function registerMessageHandlers(ipcMain: IpcMain, deps: MessageHandlerDeps): void {
  const { dao, fetchBody, fetchReplyContext, setFlags, move, moveToFolder, saveAttachment } = deps

  // #158: addressing + threading + quoted body for a Reply / Reply All / Forward. The manager
  // dofetches the original's cc/reply-to (absent from the row) and degrades to the stored row when
  // offline — so this only ever returns null when the message itself is gone. The renderer turns
  // the context into a prefilled draft (`inbox/reply.ts`); recipient math never happens in main.
  handleIpc(ipcMain, IpcChannel.MailReplyContext, (req): Promise<ReplyContext | null> => {
    return fetchReplyContext(req.messageId)
  })

  handleIpc(ipcMain, IpcChannel.MailMessageBody, async (req): Promise<MessageBody> => {
    // Best-effort live fetch (no-op if already cached / no UID). A failure — offline, auth — is
    // logged, not thrown: the pane still renders whatever body/attachments are on hand.
    try {
      await fetchBody(req.messageId)
    } catch (error) {
      console.error(`[mail] body fetch failed for message ${req.messageId}:`, error)
    }
    const msg = dao.messages.get(req.messageId)
    if (!msg) {
      return { id: req.messageId, bodyHtml: null, bodyText: null, fetched: false, attachments: [] }
    }
    // Mark-read-on-open (#32): opening a message to read it is the explicit read action the #29
    // body fetch deliberately doesn't do (it opens read-only so BODY[] never implicitly sets \Seen).
    // `setFlags` no-ops for an already-read message or a UID-less draft, so this is safe to fire.
    if (msg.seen !== 1) setFlags(msg.id, { seen: true })
    return {
      id: msg.id,
      bodyHtml: msg.body_html,
      bodyText: msg.body_text,
      fetched: msg.body_fetched === 1,
      attachments: dao.attachments.listByMessage(msg.id).map(toAttachmentMeta)
    }
  })

  // #32: set a message's read/star flags. Optimistic + fire-and-forget — the service applies the
  // local write, pushes `mail:flags`, and queues the IMAP STORE; there's nothing to await back.
  handleIpc(ipcMain, IpcChannel.MailSetFlags, (req): void => {
    setFlags(req.messageId, req.changes)
  })

  // #32: delete (→ Trash) or archive a message. Optimistic + fire-and-forget, like setFlags — the
  // service drops the local row, pushes `mail:removed`, and queues the IMAP MOVE; nothing to await.
  handleIpc(ipcMain, IpcChannel.MailMove, (req): void => {
    move(req.messageId, req.target)
  })

  // #32.3: move a message to any folder by id — same account (IMAP MOVE) or another (copy-then-delete).
  // Same optimistic + fire-and-forget contract; the service + outbox pick the path by the folder's account.
  handleIpc(ipcMain, IpcChannel.MailMoveToFolder, (req): void => {
    moveToFolder(req.messageId, req.folderId)
  })

  handleIpc(ipcMain, IpcChannel.MailDownloadAttachment, async (req): Promise<DownloadResult> => {
    let att = dao.attachments.get(req.attachmentId)
    if (!att) return { saved: false }
    // Bytes land on disk only when the message body is fetched (#80) — materialize it first if the
    // attachment was never downloaded (its storage_path is still NULL).
    if (!att.storage_path) {
      try {
        await fetchBody(att.message_id)
      } catch (error) {
        console.error(`[mail] body fetch for attachment ${req.attachmentId} failed:`, error)
      }
      att = dao.attachments.get(req.attachmentId)
    }
    if (!att?.storage_path) return { saved: false }
    return saveAttachment(att.filename ?? 'attachment', att.storage_path)
  })
}
