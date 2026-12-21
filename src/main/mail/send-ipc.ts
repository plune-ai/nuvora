import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type ComposedMessage,
  type PickedAttachment,
  type SaveDraftResult,
  type ScheduledMessage,
  type ScheduleSendResult,
  type SendMessageResult
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'

/**
 * Compose/send write handlers (#157, Compose/send #30): the outbound counterpart to the read
 * handlers in `ipc.ts` / `message.ts`.
 *
 * `mail:send` hands the message to the offline outbox (#31), which persists it, resolves the sender
 * account server-side (so `from` is the account's own identity, never the payload's) and attempts
 * delivery — returning a typed *data* result (delivered / queued / hard failure), never a thrown
 * IPC error, so the compose UI can steer the user off it. `mail:pickAttachments` opens a native
 * file picker. Both IO seams are injected, so the handler logic unit-tests with fakes — no SMTP
 * socket, no Electron dialog.
 */

/** Persist + attempt a composed send (the outbox's `enqueueAndSend`). Injected so the handler tests without SMTP. */
export type SendFn = (accountId: number, message: ComposedMessage) => Promise<SendMessageResult>

export interface SendHandlerDeps {
  /** Persist the message to the outbox and attempt delivery (#31). */
  send: SendFn
  /** Open a native file picker and return the chosen attachments (dialog + stat, injected). */
  pickAttachments: () => Promise<PickedAttachment[]>
  /** Save a composed message as an IMAP draft (#159); the sync manager's `saveDraft`. */
  saveDraft: (accountId: number, message: ComposedMessage) => Promise<SaveDraftResult>
  /** Delete a stored draft (#159); the sync manager's `deleteDraft`. */
  deleteDraft: (messageId: number) => Promise<void>
  /** Queue a message for delivery at a chosen time (#37); the outbox's `scheduleSend`. */
  scheduleSend: (accountId: number, message: ComposedMessage, sendAt: number) => number | null
  /** Messages waiting to go out, soonest first (#37); the outbox's `listScheduled`. */
  listScheduled: () => ScheduledMessage[]
  /** Cancel a scheduled message, returning its content for editing (#37); the outbox's `cancelScheduled`. */
  cancelScheduled: (id: number) => ScheduledMessage | null
}

export function registerSendHandlers(ipcMain: IpcMain, deps: SendHandlerDeps): void {
  const { send, pickAttachments, saveDraft, deleteDraft } = deps
  const { scheduleSend, listScheduled, cancelScheduled } = deps

  // #31: enqueue to the outbox and attempt delivery. Account resolution, transport and error
  // classification all live in the outbox; the handler is a thin pass-through of its typed result.
  handleIpc(ipcMain, IpcChannel.MailSend, (req): Promise<SendMessageResult> =>
    send(req.accountId, req.message)
  )

  handleIpc(ipcMain, IpcChannel.MailPickAttachments, () => pickAttachments())

  // #159: save the composed message as a draft (IMAP APPEND). Resolves the sender account server-side
  // just like mail:send (no from-spoofing); a failure is typed data, not a thrown IPC error.
  handleIpc(ipcMain, IpcChannel.MailSaveDraft, (req): Promise<SaveDraftResult> =>
    saveDraft(req.accountId, req.message)
  )

  // #159: delete a stored draft (server expunge + local remove). Fire-and-forget from the composer
  // after a send or a re-save — best-effort, so it resolves void even on a server failure.
  handleIpc(ipcMain, IpcChannel.MailDeleteDraft, (req): Promise<void> => deleteDraft(req.messageId))

  // #37: queue for later instead of sending now. The row lands in the outbox as `scheduled` — the
  // same persistence a queued offline send gets, so it survives a restart — and the scheduler
  // releases it at its time. A rejected request (unknown account, past time) is typed data.
  handleIpc(ipcMain, IpcChannel.MailScheduleSend, (req): ScheduleSendResult => {
    const id = scheduleSend(req.accountId, req.message, req.sendAt)
    return id == null
      ? { ok: false, message: 'Could not schedule: the send time must be in the future.' }
      : { ok: true, id }
  })

  handleIpc(ipcMain, IpcChannel.MailListScheduled, (): ScheduledMessage[] => listScheduled())

  // #37: cancel a scheduled message and hand its content back — editing one is cancel + reopen in
  // the composer. Returns null once the message has been released for delivery (too late to cancel).
  handleIpc(ipcMain, IpcChannel.MailCancelScheduled, (req): ScheduledMessage | null =>
    cancelScheduled(req.id)
  )
}
