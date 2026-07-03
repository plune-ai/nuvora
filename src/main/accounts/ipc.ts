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
import { storeSecret } from './secrets'
import { runGoogleOAuth, OAuthError, type GoogleOAuthOutcome } from './oauth'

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

/** Map the wire input to a DB row. Secrets are handled separately (safeStorage). */
function toNewAccount(input: ManualAccountInput): NewAccount {
  return {
    email: input.email.trim().toLowerCase(),
    provider: 'imap',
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
  const keepSecret = deps.storeSecret ?? storeSecret
  const startOAuth = deps.runGoogleOAuth ?? runGoogleOAuth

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
    return { ok: true, accountId }
  })

  handleIpc(ipcMain, IpcChannel.AccountStartOauth, async (): Promise<OAuthAccountResult> => {
    // The whole browser round-trip runs in main; the renderer just awaits it. A
    // config/consent/cancel failure comes back as a coded OAuthError → data result
    // (like account:add's DUPLICATE), not a thrown IPC error.
    try {
      const { email, tokens } = await startOAuth()
      const normalized = email.trim().toLowerCase()
      // Re-running the flow for a known account refreshes its tokens, not an error.
      const existing = dao.accounts.getByEmail(normalized)
      const accountId = existing?.id ?? dao.accounts.create(toGoogleAccount(normalized))
      // Store the whole token bundle through the same safeStorage stub the password
      // path uses (durable, keyed SecretStore is #24/#72).
      keepSecret(accountId, JSON.stringify(tokens))
      return { ok: true, accountId, email: normalized }
    } catch (error) {
      if (error instanceof OAuthError)
        return { ok: false, code: error.code, message: error.message }
      throw error
    }
  })
}
