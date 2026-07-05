import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  AddAccountResult,
  AppInfo,
  AutoconfigResult,
  ConnectionTestResult,
  IpcEventMap,
  MailNewEvent,
  ManualAccountInput,
  NetworkChangedResult,
  OAuthAccountResult,
  SyncCancelResult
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
  /** Run the Google OAuth2 sign-in flow (system browser) and add the account (#21). */
  startGoogleOAuth: () => Promise<OAuthAccountResult>
  /** Run the Microsoft OAuth2 sign-in flow (system browser) and add the account (#22). */
  startMicrosoftOAuth: () => Promise<OAuthAccountResult>
  /** Cancel an account's in-flight initial sync (#82). */
  cancelSync: (accountId: number) => Promise<SyncCancelResult>
  /** Report a network online/offline transition so main can re-arm push on restore (#86). */
  notifyNetworkChanged: (online: boolean) => Promise<NetworkChangedResult>
  /** Subscribe to a typed push channel (#89); returns an unsubscribe function. */
  on: <C extends keyof IpcEventMap>(
    channel: C,
    listener: (payload: IpcEventMap[C]) => void
  ) => () => void
  /** Subscribe to new-mail push events; returns an unsubscribe function (alias of `on`). */
  onMailNew: (listener: (event: MailNewEvent) => void) => () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    mailAPI: MailbirdApi
  }
}
