import { logger } from '@main/logger'
import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type GoogleAccessResult,
  type GoogleAttachResult,
  type GoogleCalendarResult,
  type GoogleDriveResult
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import { fetchEvents } from './calendar'
import { downloadFile, isAttachable, listFiles } from './drive'
import { GOOGLE_GRANT_SCOPES, type GoogleGrantKind } from './grants'
import type { AccessResult, GoogleService } from './service'

/**
 * Google service handlers (#45).
 *
 * Access outcomes cross the boundary as **data**, not exceptions: `consent-required` is the
 * ordinary first-use state, not a failure, and the UI answers it with a "connect" button. Making
 * it a thrown IPC error would force the renderer to parse a message to tell "you haven't approved
 * this yet" from "the network is down".
 */

/** Narrow an arbitrary string from the renderer to a known service, or null. */
function toKind(service: string): GoogleGrantKind | null {
  return service in GOOGLE_GRANT_SCOPES ? (service as GoogleGrantKind) : null
}

/** Drop the token before an access result crosses to the renderer — it has no use for it. */
function toAccessResult(result: AccessResult): GoogleAccessResult {
  return result.ok ? { ok: true } : result
}

export interface GoogleHandlerDeps {
  google: GoogleService
  /**
   * Write a downloaded Drive file somewhere the composer can attach it from, returning the path.
   * Injected so the handlers stay filesystem-free and testable.
   */
  saveTemp: (filename: string, bytes: Uint8Array) => Promise<string>
}

export function registerGoogleHandlers(ipcMain: IpcMain, deps: GoogleHandlerDeps): void {
  const { google, saveTemp } = deps

  handleIpc(ipcMain, IpcChannel.GoogleGrants, (req): string[] => google.granted(req.accountId))

  handleIpc(ipcMain, IpcChannel.GoogleConnect, async (req): Promise<GoogleAccessResult> => {
    const kind = toKind(req.service)
    if (!kind) return { ok: false, reason: 'error', message: `Unknown service: ${req.service}` }
    return toAccessResult(await google.connect(req.accountId, kind))
  })

  handleIpc(ipcMain, IpcChannel.GoogleDisconnect, (req): void => {
    const kind = toKind(req.service)
    if (kind) google.disconnect(req.accountId, kind)
  })

  handleIpc(
    ipcMain,
    IpcChannel.GoogleCalendarEvents,
    async (req): Promise<GoogleCalendarResult> => {
      const access = await google.accessToken(req.accountId, 'calendar')
      if (!access.ok) return access

      try {
        const events = await fetchEvents({
          accessToken: access.accessToken,
          timeMin: req.timeMin,
          timeMax: req.timeMax
        })
        return { ok: true, events }
      } catch (e) {
        // A network or API failure is an error the panel can retry — distinct from the
        // consent-required state above, which needs a different button. Log the reason: the
        // message crosses to the panel, but it's also the one trace a dev session has (#210).
        const message = e instanceof Error ? e.message : String(e)
        logger.error('[google] calendar fetch failed:', message)
        return { ok: false, reason: 'error', message }
      }
    }
  )

  handleIpc(ipcMain, IpcChannel.GoogleDriveFiles, async (req): Promise<GoogleDriveResult> => {
    const access = await google.accessToken(req.accountId, 'drive')
    if (!access.ok) return access
    try {
      const files = await listFiles({ accessToken: access.accessToken, query: req.query })
      return {
        ok: true,
        // `attachable` is decided here rather than in the renderer: whether a native doc can be
        // exported is a Drive fact, not a display one.
        files: files.map((file) => ({ ...file, attachable: isAttachable(file) }))
      }
    } catch (e) {
      return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
    }
  })

  // Downloading and attaching are one step: the composer takes a file on disk (#157), so a Drive
  // file becomes an ordinary attachment the moment it lands in a temp directory. Nothing in the
  // send path needed to change for this.
  handleIpc(ipcMain, IpcChannel.GoogleDriveAttach, async (req): Promise<GoogleAttachResult> => {
    const access = await google.accessToken(req.accountId, 'drive')
    if (!access.ok) return access
    try {
      const [file] = await listFiles({ accessToken: access.accessToken, maxResults: 1000 }).then(
        (files) => files.filter((f) => f.id === req.fileId)
      )
      if (!file) return { ok: false, reason: 'error', message: 'That file is no longer available.' }
      if (!isAttachable(file)) {
        return { ok: false, reason: 'error', message: 'That kind of file can’t be attached.' }
      }

      const { filename, bytes } = await downloadFile({ accessToken: access.accessToken, file })
      const path = await saveTemp(filename, bytes)
      return { ok: true, attachment: { path, filename, size: bytes.byteLength } }
    } catch (e) {
      return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
    }
  })
}
