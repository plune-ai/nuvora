import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import {
  IpcChannel,
  type AddAccountResult,
  type AppInfo,
  type AutoconfigResult,
  type ConnectionTestResult,
  type MailNewEvent,
  type ManualAccountInput
} from '@shared/ipc'

// The only sanctioned surface the renderer may touch — a thin, typed bridge over
// the shared IPC contract. Request/response goes through `invoke`; push events are
// exposed as subscriptions that hand back an unsubscribe fn, so the renderer never
// leaks `ipcRenderer` listeners.
const mailAPI = {
  /** Request/response: fetch static app/runtime facts from main. */
  getInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IpcChannel.GetInfo),

  /** Guess IMAP/SMTP settings for an email domain (#90). */
  autoconfigAccount: (email: string): Promise<AutoconfigResult> =>
    ipcRenderer.invoke(IpcChannel.AccountAutoconfig, { email }),

  /** Probe IMAP + SMTP login with the entered credentials (#20). */
  testConnection: (input: ManualAccountInput): Promise<ConnectionTestResult> =>
    ipcRenderer.invoke(IpcChannel.AccountTestConnection, input),

  /** Persist a validated manual account (#20). */
  addAccount: (input: ManualAccountInput): Promise<AddAccountResult> =>
    ipcRenderer.invoke(IpcChannel.AccountAdd, input),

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
