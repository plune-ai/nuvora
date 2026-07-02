import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import {
  IpcChannel,
  parseIpcError,
  type AppInfo,
  type IpcRequestMap,
  type MailNewEvent
} from '@shared/ipc'

/**
 * Typed `invoke`: sends a request on `channel` and awaits its response, both typed
 * from {@link IpcRequestMap} (so a channel/payload mismatch is a compile error). A
 * rejected call — a handler that threw — is decoded back into the uniform
 * {@link IpcError} envelope and re-thrown, so callers always catch that one shape.
 */
async function invokeIpc<C extends keyof IpcRequestMap>(
  channel: C,
  request: IpcRequestMap[C]['request']
): Promise<IpcRequestMap[C]['response']> {
  try {
    return (await ipcRenderer.invoke(channel, request)) as IpcRequestMap[C]['response']
  } catch (reason) {
    throw parseIpcError(reason)
  }
}

// The only sanctioned surface the renderer may touch — a thin, typed bridge over
// the shared IPC contract. Request/response goes through `invokeIpc`; push events are
// exposed as subscriptions that hand back an unsubscribe fn, so the renderer never
// leaks `ipcRenderer` listeners.
const mailAPI = {
  /** Request/response: fetch static app/runtime facts from main. */
  getInfo: (): Promise<AppInfo> => invokeIpc(IpcChannel.GetInfo, undefined),

  /** Guess IMAP/SMTP settings for an email domain (#90). */
  autoconfigAccount: (email: string) => invokeIpc(IpcChannel.AccountAutoconfig, { email }),

  /** Probe IMAP + SMTP login with the entered credentials (#20). */
  testConnection: (input: IpcRequestMap['account:testConnection']['request']) =>
    invokeIpc(IpcChannel.AccountTestConnection, input),

  /** Persist a validated manual account (#20). */
  addAccount: (input: IpcRequestMap['account:add']['request']) =>
    invokeIpc(IpcChannel.AccountAdd, input),

  /** Subscribe to new-mail push events. Returns an unsubscribe function. */
  onMailNew: (listener: (event: MailNewEvent) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, payload: MailNewEvent): void => listener(payload)
    ipcRenderer.on(IpcChannel.MailNew, handler)
    return () => ipcRenderer.removeListener(IpcChannel.MailNew, handler)
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('mailAPI', mailAPI)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.mailAPI = mailAPI
}
