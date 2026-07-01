import { ElectronAPI } from '@electron-toolkit/preload'
import type { AppInfo, MailNewEvent } from '@shared/ipc'

/** Public bridge exposed on `window.mailAPI` by the preload process. */
export interface MailbirdApi {
  /** Request/response: fetch static app/runtime facts from main. */
  getInfo: () => Promise<AppInfo>
  /** Subscribe to new-mail push events; returns an unsubscribe function. */
  onMailNew: (listener: (event: MailNewEvent) => void) => () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    mailAPI: MailbirdApi
  }
}
