import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  AddAccountResult,
  AppInfo,
  AutoconfigResult,
  ConnectionTestResult,
  MailNewEvent,
  ManualAccountInput
} from '@shared/ipc'

/** Public bridge exposed on `window.mailAPI` by the preload process. */
export interface MailbirdApi {
  /** Request/response: fetch static app/runtime facts from main. */
  getInfo: () => Promise<AppInfo>
  /** Guess IMAP/SMTP settings for an email domain (#90). */
  autoconfigAccount: (email: string) => Promise<AutoconfigResult>
  /** Probe IMAP + SMTP login with the entered credentials (#20). */
  testConnection: (input: ManualAccountInput) => Promise<ConnectionTestResult>
  /** Persist a validated manual account (#20). */
  addAccount: (input: ManualAccountInput) => Promise<AddAccountResult>
  /** Subscribe to new-mail push events; returns an unsubscribe function. */
  onMailNew: (listener: (event: MailNewEvent) => void) => () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    mailAPI: MailbirdApi
  }
}
