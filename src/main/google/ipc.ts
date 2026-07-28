import type { IpcMain } from 'electron'
import { IpcChannel, type GoogleAccessResult, type GoogleCalendarResult } from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import { fetchEvents } from './calendar'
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

export function registerGoogleHandlers(ipcMain: IpcMain, deps: { google: GoogleService }): void {
  const { google } = deps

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
        // consent-required state above, which needs a different button.
        return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
      }
    }
  )
}
