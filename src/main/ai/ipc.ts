import type { IpcMain } from 'electron'
import { handleIpc } from '@main/ipc'
import { IpcChannel, type AiTextResult } from '@shared/ipc'
import type { AiService } from './service'

/**
 * AI handlers (#51/#52): thin wires over the service. Every failure — an absent
 * configuration, a refused key, a rate limit — is data, never a thrown IPC error.
 */
export function registerAiHandlers(ipcMain: IpcMain, service: AiService): void {
  handleIpc(ipcMain, IpcChannel.AiAvailable, () => ({
    available: service.available(),
    reason: service.unavailableReason()
  }))
  handleIpc(ipcMain, IpcChannel.AiSummarize, (req): Promise<AiTextResult> =>
    service.summarize(req.messageId)
  )
  handleIpc(ipcMain, IpcChannel.AiDraftReply, (req): Promise<AiTextResult> =>
    service.draftReply(req.messageId, { tone: req.tone, continueFrom: req.continueFrom })
  )
}
