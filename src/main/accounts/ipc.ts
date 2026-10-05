import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type AddAccountResult,
  type AutoconfigResult,
  type ConnectionTestResult,
  type ManualAccountInput,
  type OAuthAccountResult
} from '@shared/ipc'
import { validateManualAccount } from '@shared/account-validation'
import { handleIpc } from '@main/ipc'
import type { Dao } from '@main/db/dao'
import type { NewAccount } from '@main/db/models'
import { resolveAutoconfig } from './autoconfig'
import { testConnection } from './probe'
import { createSecretStore } from './secrets'
import { runGoogleOAuth, OAuthError, type GoogleOAuthOutcome, type OAuthTokens } from './oauth'
import {
  runMicrosoftOAuth,
  type MicrosoftOAuthOutcome,
  type MicrosoftTokens
} from './oauth-microsoft'
import { credentialFromGoogle, credentialFromMicrosoft } from './auth-provider'

/**
 * Register the onboarding IPC handlers (#20/#90) on `ipcMain`.
 *
 * The collaborators are injected (defaulting to the real implementations) so the
 * wiring can be unit-tested with fakes and no Electron/network/DB — matching the
 * `src/main/ipc.ts` and `src/main/security` style.
 */
export interface AccountHandlerDeps {
  dao: Dao
  resolveAutoconfig: (email: string) => Promise<AutoconfigResult>
  testConnection: (input: ManualAccountInput) => Promise<ConnectionTestResult>
  storeSecret: (accountId: number, plaintext: string) => void
  runGoogleOAuth: () => Promise<GoogleOAuthOutcome>
  runMicrosoftOAuth: () => Promise<MicrosoftOAuthOutcome>
  /** Kick off the initial sync for a freshly added (or re-authenticated) account (#82). */
  startSync: (accountId: number) => void
}

/** Google accounts (consumer and Workspace) all reach IMAP/SMTP through Gmail's hosts. */
function toGoogleAccount(email: string): NewAccount {
  return {
    email,
    provider: 'gmail',
    auth_type: 'oauth2',
    display_name: null,
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    imap_secure: 1,
    smtp_host: 'smtp.gmail.com',
    smtp_port: 465,
    smtp_secure: 1
  }
}

/**
 * Outlook/Microsoft accounts (consumer and Microsoft 365) reach IMAP/SMTP through
 * Office 365's hosts — matching the autoconfig `outlook.com` entry. SMTP is 587 with
 * STARTTLS (secure=0), not implicit TLS, which is what Office 365 expects.
 */
function toOutlookAccount(email: string): NewAccount {
  return {
    email,
    provider: 'outlook',
    auth_type: 'oauth2',
    display_name: null,
    imap_host: 'outlook.office365.com',
    imap_port: 993,
    imap_secure: 1,
    smtp_host: 'smtp.office365.com',
    smtp_port: 587,
    smtp_secure: 0
  }
}

/** Map the wire input to a DB row. Secrets are handled separately (safeStorage). */
function toNewAccount(input: ManualAccountInput): NewAccount {
  return {
    email: input.email.trim().toLowerCase(),
    // #91: a POP3 account's receive server rides the imap_* columns ("receive server"),
    // while smtp_* stays the send path — POP3 is receive-only.
    provider: input.protocol === 'pop3' ? 'pop3' : 'imap',
    auth_type: 'password',
    display_name: input.displayName?.trim() || null,
    imap_host: input.imap.host.trim(),
    imap_port: input.imap.port,
    imap_secure: input.imap.secure ? 1 : 0,
    smtp_host: input.smtp.host.trim(),
    smtp_port: input.smtp.port,
    smtp_secure: input.smtp.secure ? 1 : 0
  }
}

export function registerAccountHandlers(
  ipcMain: IpcMain,
  deps: Pick<AccountHandlerDeps, 'dao'> & Partial<AccountHandlerDeps>
): void {
  const { dao } = deps
  const resolve = deps.resolveAutoconfig ?? resolveAutoconfig
  const probe = deps.testConnection ?? testConnection
  const keepSecret = deps.storeSecret ?? createSecretStore(dao.secrets).set
  const startGoogle = deps.runGoogleOAuth ?? runGoogleOAuth
  const startMicrosoft = deps.runMicrosoftOAuth ?? runMicrosoftOAuth
  // Optional: absent in unit tests (no sync engine wired); a no-op keeps handlers pure there.
  const startSync = deps.startSync ?? ((): void => {})

  handleIpc(ipcMain, IpcChannel.AccountAutoconfig, (req) => resolve(req.email))

  handleIpc(ipcMain, IpcChannel.AccountTestConnection, (input) => probe(input))

  handleIpc(ipcMain, IpcChannel.AccountAdd, (input): AddAccountResult => {
    // Re-validate on the trusted side — never take the renderer's word for it.
    const errors = validateManualAccount(input)
    if (errors.length > 0) return { ok: false, code: 'INVALID', message: errors[0] }

    const email = input.email.trim().toLowerCase()
    if (dao.accounts.getByEmail(email)) {
      return { ok: false, code: 'DUPLICATE', message: `Account ${email} already exists` }
    }

    const accountId = dao.accounts.create(toNewAccount(input))
    keepSecret(accountId, input.password)
    startSync(accountId)
    return { ok: true, accountId }
  })

  handleIpc(ipcMain, IpcChannel.AccountStartOauth, async (req): Promise<OAuthAccountResult> => {
    // The whole browser round-trip runs in main; the renderer just awaits it. A
    // config/consent/cancel failure comes back as a coded OAuthError → data result
    // (like account:add's DUPLICATE), not a thrown IPC error.
    const isMicrosoft = req.provider === 'microsoft'
    try {
      const { email, tokens } = isMicrosoft ? await startMicrosoft() : await startGoogle()
      const normalized = email.trim().toLowerCase()
      // Re-running the flow for a known account refreshes its tokens, not an error.
      const existing = dao.accounts.getByEmail(normalized)
      const toAccount = isMicrosoft ? toOutlookAccount : toGoogleAccount
      const accountId = existing?.id ?? dao.accounts.create(toAccount(normalized))
      // Normalize the provider bundle to a StoredCredential (absolute expiry) before
      // persisting, so the refresh path (#25) reads one consistent shape. Microsoft's
      // normalized credential keeps msal's serialized cache; Google keeps its refresh token.
      const now = Date.now()
      const credential = isMicrosoft
        ? credentialFromMicrosoft(tokens as MicrosoftTokens)
        : credentialFromGoogle(tokens as OAuthTokens, now)
      keepSecret(accountId, JSON.stringify(credential))
      startSync(accountId)
      return { ok: true, accountId, email: normalized }
    } catch (error) {
      if (error instanceof OAuthError)
        return { ok: false, code: error.code, message: error.message }
      throw error
    }
  })
}
