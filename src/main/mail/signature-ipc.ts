import type { IpcMain } from 'electron'
import { IpcChannel, type MailSignature } from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Dao } from '@main/db/dao'
import type { Signature } from '@main/db/models'

/**
 * Signature CRUD handlers (#39): the editor's read/write surface over the `signatures` table.
 *
 * Pure DAO shaping — the only judgement here is where the "at most one default per account"
 * invariant is applied: setting a default goes through `dao.signatures.setDefault`, which clears
 * the previous one in the same transaction, rather than the caller doing two updates and hoping.
 */
function toMailSignature(row: Signature): MailSignature {
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    bodyHtml: row.body_html,
    bodyText: row.body_text,
    isDefault: row.is_default === 1
  }
}

export function registerSignatureHandlers(ipcMain: IpcMain, deps: { dao: Dao }): void {
  const { dao } = deps

  const readSignature = (id: number): MailSignature | null => {
    const row = dao.signatures.get(id)
    return row ? toMailSignature(row) : null
  }

  // One flat list across accounts: the composer filters by sender, and the manager groups by
  // account — neither wants a round-trip per account.
  handleIpc(ipcMain, IpcChannel.SignaturesList, (): MailSignature[] =>
    dao.accounts.list().flatMap((a) => dao.signatures.listByAccount(a.id).map(toMailSignature))
  )

  handleIpc(ipcMain, IpcChannel.SignaturesCreate, (req): MailSignature => {
    const { signature } = req
    const id = dao.signatures.create({
      account_id: signature.accountId,
      name: signature.name.trim() || 'Untitled signature',
      body_html: signature.bodyHtml,
      body_text: signature.bodyText
    })
    // Applied after the insert so the invariant runs through the one place that owns it.
    if (signature.isDefault) dao.signatures.setDefault(id)
    return readSignature(id) ?? { ...signature, id }
  })

  handleIpc(ipcMain, IpcChannel.SignaturesUpdate, (req): MailSignature | null => {
    const { id, patch } = req
    if (!dao.signatures.get(id)) return null
    const columns: Partial<Signature> = {}
    if (patch.name !== undefined) columns.name = patch.name.trim() || 'Untitled signature'
    if (patch.bodyHtml !== undefined) columns.body_html = patch.bodyHtml
    if (patch.bodyText !== undefined) columns.body_text = patch.bodyText
    if (Object.keys(columns).length > 0) dao.signatures.update(id, columns)
    // `isDefault: true` promotes this one; `false` demotes it without promoting anything, which
    // leaves the account with no default — a deliberate state ("start messages blank").
    if (patch.isDefault === true) dao.signatures.setDefault(id)
    else if (patch.isDefault === false) dao.signatures.update(id, { is_default: 0 })
    return readSignature(id)
  })

  handleIpc(ipcMain, IpcChannel.SignaturesDelete, (req): void => {
    dao.signatures.remove(req.id)
  })
}
