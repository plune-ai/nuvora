import { app } from 'electron'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  IpcChannel,
  serializeIpcError,
  toIpcError,
  type AppInfo,
  type IpcEventMap,
  type IpcRequestMap
} from '@shared/ipc'

/** True for a native Promise or any thenable a handler might return. */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value != null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as PromiseLike<unknown>).then === 'function'
  )
}

/**
 * Register a typed request/response handler on `ipcMain`.
 *
 * `channel` is constrained to a request/response channel and `handler` is typed to
 * that channel's request → response from {@link IpcRequestMap}, so a mismatch is a
 * compile error rather than a runtime surprise. Any error the handler throws (or a
 * returned promise rejects with) is normalized to a serialized {@link IpcError}
 * envelope, so the renderer's `invoke` always rejects with the same structured shape
 * (decoded by the preload bridge's `invokeIpc`).
 *
 * Synchronous handlers stay synchronous — the wrapper only attaches a `.catch` when
 * the handler actually returns a promise, so sync results (and their unit tests)
 * observe the plain value, not a promise.
 */
export function handleIpc<C extends keyof IpcRequestMap>(
  ipcMain: IpcMain,
  channel: C,
  handler: (
    request: IpcRequestMap[C]['request'],
    event: IpcMainInvokeEvent
  ) => IpcRequestMap[C]['response'] | Promise<IpcRequestMap[C]['response']>
): void {
  const normalize = (error: unknown): never => {
    throw serializeIpcError(toIpcError(error))
  }
  ipcMain.handle(channel, (event, request) => {
    try {
      const result = handler(request as IpcRequestMap[C]['request'], event)
      return isThenable(result) ? result.then(undefined, normalize) : result
    } catch (error) {
      return normalize(error)
    }
  })
}

/**
 * Register every request/response IPC handler on the given `ipcMain`.
 *
 * Each channel goes through {@link handleIpc} (request/response), so the renderer
 * uses `invoke` and gets a typed promise back. Push-only channels are not
 * registered here — those flow the other way via {@link emitToWindow}.
 *
 * `ipcMain` is passed in (rather than importing the singleton) so the wiring can
 * be unit-tested with a fake, matching the `src/main/security` helpers' style.
 */
export function registerIpcHandlers(ipcMain: IpcMain): void {
  handleIpc(ipcMain, IpcChannel.GetInfo, (): AppInfo => ({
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
