import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type ComposedMessage,
  type PickedAttachment,
  type SaveDraftResult,
  type SendMessageResult
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Dao } from '@main/db/dao'
import type { SecretStore } from '@main/accounts/secrets'
import { SendError, type SendResult } from './send'

/**
 * Compose/send write handlers (#157, Compose/send #30): the outbound counterpart to the read
 * handlers in `ipc.ts` / `message.ts`.
 *
 * `mail:send` resolves the sender account (so `from` is the account's own identity, never the
 * payload's) and delegates to the SMTP transport (#156); a send failure comes back as a typed
 * *data* result (`{ ok:false, kind }`), not a thrown IPC error, so the compose UI can steer the
 * user (re-auth vs retry) off `kind`. `mail:pickAttachments` opens a native file picker. Both IO
 * seams — the transport and the picker — are injected, so the handler logic unit-tests against a
 * real node:sqlite DAO with fakes, no SMTP socket or Electron dialog.
 */

/** Send one composed message for an account. Injected so the handler tests without a real SMTP socket. */
export type SendFn = (
  account: NonNullable<ReturnType<Dao['accounts']['get']>>,
  store: SecretStore,
  message: ComposedMessage
) => Promise<SendResult>

export interface SendHandlerDeps {
  dao: Dao
  store: SecretStore
  sendMessage: SendFn
  /** Open a native file picker and return the chosen attachments (dialog + stat, injected). */
  pickAttachments: () => Promise<PickedAttachment[]>
  /** Save a composed message as an IMAP draft (#159); the sync manager's `saveDraft`. */
  saveDraft: (accountId: number, message: ComposedMessage) => Promise<SaveDraftResult>
  /** Delete a stored draft (#159); the sync manager's `deleteDraft`. */
  deleteDraft: (messageId: number) => Promise<void>
}

export function registerSendHandlers(ipcMain: IpcMain, deps: SendHandlerDeps): void {
  const { dao, store, sendMessage, pickAttachments, saveDraft, deleteDraft } = deps

  handleIpc(ipcMain, IpcChannel.MailSend, async (req): Promise<SendMessageResult> => {
    const account = dao.accounts.get(req.accountId)
    if (!account) {
      return { ok: false, kind: 'permanent', message: `Unknown account ${req.accountId}` }
    }
    try {
      const result = await sendMessage(account, store, req.message)
      return {
        ok: true,
        messageId: result.messageId,
        accepted: result.accepted,
        rejected: result.rejected
      }
    } catch (error) {
      if (error instanceof SendError) return { ok: false, kind: error.kind, message: error.message }
      // An unexpected (non-transport) failure — surface it, don't retry blindly.
      return { ok: false, kind: 'permanent', message: (error as Error)?.message ?? String(error) }
    }
  })

  handleIpc(ipcMain, IpcChannel.MailPickAttachments, () => pickAttachments())

  // #159: save the composed message as a draft (IMAP APPEND). Resolves the sender account server-side
  // just like mail:send (no from-spoofing); a failure is typed data, not a thrown IPC error.
  handleIpc(ipcMain, IpcChannel.MailSaveDraft, (req): Promise<SaveDraftResult> =>
    saveDraft(req.accountId, req.message)
  )

  // #159: delete a stored draft (server expunge + local remove). Fire-and-forget from the composer
  // after a send or a re-save — best-effort, so it resolves void even on a server failure.
  handleIpc(ipcMain, IpcChannel.MailDeleteDraft, (req): Promise<void> => deleteDraft(req.messageId))
}
