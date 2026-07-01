import { app } from 'electron'
import type { BrowserWindow, IpcMain } from 'electron'
import { IpcChannel, type AppInfo, type IpcEventMap } from '@shared/ipc'

/**
 * Register every request/response IPC handler on the given `ipcMain`.
 *
 * Each channel goes through `ipcMain.handle` (request/response), so the renderer
 * uses `invoke` and gets a typed promise back. Push-only channels are not
 * registered here — those flow the other way via {@link emitToWindow}.
 *
 * `ipcMain` is passed in (rather than importing the singleton) so the wiring can
 * be unit-tested with a fake, matching the `src/main/security` helpers' style.
 */
export function registerIpcHandlers(ipcMain: IpcMain): void {
  ipcMain.handle(IpcChannel.GetInfo, (): AppInfo => ({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    platform: process.platform
  }))
}

/**
 * Push a typed event to a renderer via `webContents.send`.
 *
 * Bound to the shared {@link IpcEventMap}, so callers can only emit a known
 * channel with its matching payload. Sync code (#85 IMAP IDLE) will call this
 * when new mail lands; today it is exercised by the framework test.
 */
export function emitToWindow<C extends keyof IpcEventMap>(
  window: BrowserWindow,
  channel: C,
  payload: IpcEventMap[C]
): void {
  window.webContents.send(channel, payload)
}
