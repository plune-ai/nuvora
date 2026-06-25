import { ElectronAPI } from '@electron-toolkit/preload'

/** Public bridge exposed on `window.api` by the preload process. */
export interface MailbirdApi {
  /** Fire-and-forget liveness ping to the main process. */
  ping: () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: MailbirdApi
  }
}
