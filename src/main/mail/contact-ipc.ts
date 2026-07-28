import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type MailContact,
  type MailContactGroup,
  type MailContactInput
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { ContactWithStats, Dao } from '@main/db/dao'
import type { ContactGroup } from '@main/db/models'

/**
 * Contact + group handlers (#40): the contact manager's surface, and the composer's address
 * completion.
 *
 * Pure DAO shaping. The stats a contact carries (`messageCount`, `lastSeen`) are computed by the
 * DAO from `messages` — nothing here counts anything, which is what keeps them honest across
 * re-syncs.
 */
function toMailContact(row: ContactWithStats): MailContact {
  return {
    id: row.id,
    accountId: row.account_id,
    email: row.email,
    name: row.name,
    messageCount: row.message_count,
    lastSeen: row.last_seen,
    groupIds: row.group_ids
  }
}

function toMailGroup(row: ContactGroup): MailContactGroup {
  return { id: row.id, accountId: row.account_id, name: row.name }
}

export function registerContactHandlers(ipcMain: IpcMain, deps: { dao: Dao }): void {
  const { dao } = deps

  const findContact = (id: number): MailContact | null =>
    dao.contacts
      .listWithStats()
      .map(toMailContact)
      .find((c) => c.id === id) ?? null

  handleIpc(ipcMain, IpcChannel.ContactsList, (): MailContact[] =>
    dao.contacts.listWithStats().map(toMailContact)
  )

  // Create or update by hand. Addresses are lower-cased so a manual entry lands on the same row
  // auto-collection would have made, rather than creating a near-duplicate that differs by case.
  handleIpc(ipcMain, IpcChannel.ContactsSave, (req): MailContact | null => {
    const { contact }: { contact: MailContactInput } = req
    const email = contact.email.trim().toLowerCase()
    if (email === '') return null
    const name = contact.name?.trim() || null
    if (contact.id != null) {
      if (!dao.contacts.get(contact.id)) return null
      dao.contacts.update(contact.id, { email, name })
      return findContact(contact.id)
    }
    return findContact(dao.contacts.upsert(contact.accountId, email, name))
  })

  handleIpc(ipcMain, IpcChannel.ContactsDelete, (req): void => {
    dao.contacts.remove(req.id)
  })

  // Address completion for the composer. A blank query returns the best-known contacts rather than
  // nothing — that's the useful behaviour when a recipient field is first focused.
  handleIpc(ipcMain, IpcChannel.ContactsComplete, (req): MailContact[] =>
    dao.contacts.complete(req.query, req.limit).map(toMailContact)
  )

  handleIpc(ipcMain, IpcChannel.ContactGroupsList, (): MailContactGroup[] =>
    dao.accounts.list().flatMap((a) => dao.contactGroups.listByAccount(a.id).map(toMailGroup))
  )

  handleIpc(ipcMain, IpcChannel.ContactGroupsCreate, (req): MailContactGroup | null => {
    const name = req.name.trim()
    if (name === '') return null
    // A duplicate name hits the UNIQUE(account_id, name) constraint; return the existing group
    // instead of throwing, so "create" is idempotent from the UI's point of view.
    const existing = dao.contactGroups.listByAccount(req.accountId).find((g) => g.name === name)
    if (existing) return toMailGroup(existing)
    const id = dao.contactGroups.create({ account_id: req.accountId, name })
    const row = dao.contactGroups.get(id)
    return row ? toMailGroup(row) : null
  })

  handleIpc(ipcMain, IpcChannel.ContactGroupsDelete, (req): void => {
    dao.contactGroups.remove(req.id)
  })

  handleIpc(ipcMain, IpcChannel.ContactGroupsSetMember, (req): void => {
    const { groupId, contactId, member } = req
    if (member) dao.contactGroups.addMember(groupId, contactId)
    else dao.contactGroups.removeMember(groupId, contactId)
  })
}
