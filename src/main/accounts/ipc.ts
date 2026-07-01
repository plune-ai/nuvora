import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type AddAccountResult,
  type AutoconfigResult,
  type ConnectionTestResult,
  type ManualAccountInput
} from '@shared/ipc'
import { validateManualAccount } from '@shared/account-validation'
import type { Dao } from '@main/db/dao'
import type { NewAccount } from '@main/db/models'
import { resolveAutoconfig } from './autoconfig'
import { testConnection } from './probe'
import { storeSecret } from './secrets'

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

  ipcMain.handle(IpcChannel.AccountAutoconfig, (_e, req: { email: string }) => resolve(req.email))

  ipcMain.handle(IpcChannel.AccountTestConnection, (_e, input: ManualAccountInput) => probe(input))

  ipcMain.handle(IpcChannel.AccountAdd, (_e, input: ManualAccountInput): AddAccountResult => {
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
}
