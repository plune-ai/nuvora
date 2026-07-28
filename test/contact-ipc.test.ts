import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema013 from '../src/main/db/migrations/013_contact_groups.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { registerContactHandlers } from '../src/main/mail/contact-ipc'
import {
  IpcChannel,
  type MailContact,
  type MailContactGroup,
  type MailContactInput
} from '../src/shared/ipc'

// Contacts + groups (#40) over a real node:sqlite DAO with a fake ipcMain. The interesting part is
// that correspondence stats are DERIVED from `messages` — so these tests write mail, not counters.

function createFakeIpcMain(): {
  handlers: Record<string, (...args: unknown[]) => unknown>
  handle(channel: string, cb: (...args: unknown[]) => unknown): void
} {
  const handlers: Record<string, (...args: unknown[]) => unknown> = {}
  return {
    handlers,
    handle(channel, cb) {
      handlers[channel] = cb
    }
  }
}

let raw: DatabaseSync
let dao: Dao
let ipcMain: ReturnType<typeof createFakeIpcMain>
let accountId: number
let folderId: number
let nextUid = 1

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // messages.deleted — the stats join skips deleted mail
  raw.exec(schema013)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  nextUid = 1
  ipcMain = createFakeIpcMain()
  registerContactHandlers(ipcMain as never, { dao })
})

/** Store a message from an address — the raw material the stats are derived from. */
function mailFrom(address: string, date: number, over: { deleted?: number } = {}): void {
  dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid: nextUid++,
    from_address: address,
    date,
    ...over
  })
}

const list = (): MailContact[] =>
  ipcMain.handlers[IpcChannel.ContactsList]({}, undefined) as MailContact[]
const save = (contact: MailContactInput): MailContact | null =>
  ipcMain.handlers[IpcChannel.ContactsSave]({}, { contact }) as MailContact | null
const complete = (query: string, limit?: number): MailContact[] =>
  ipcMain.handlers[IpcChannel.ContactsComplete]({}, { query, limit }) as MailContact[]
const listGroups = (): MailContactGroup[] =>
  ipcMain.handlers[IpcChannel.ContactGroupsList]({}, undefined) as MailContactGroup[]
const createGroup = (name: string): MailContactGroup | null =>
  ipcMain.handlers[IpcChannel.ContactGroupsCreate](
    {},
    { accountId, name }
  ) as MailContactGroup | null
const setMember = (groupId: number, contactId: number, member: boolean): void => {
  ipcMain.handlers[IpcChannel.ContactGroupsSetMember]({}, { groupId, contactId, member })
}

describe('derived correspondence stats', () => {
  it('counts stored mail from the address and reports the newest date', () => {
    dao.contacts.upsert(accountId, 'ada@example.com', 'Ada')
    mailFrom('ada@example.com', 1000)
    mailFrom('ada@example.com', 3000)
    mailFrom('ada@example.com', 2000)

    expect(list()[0]).toMatchObject({ email: 'ada@example.com', messageCount: 3, lastSeen: 3000 })
  })

  it('reports zero for a contact with no stored mail', () => {
    dao.contacts.upsert(accountId, 'nobody@example.com', null)
    expect(list()[0]).toMatchObject({ messageCount: 0, lastSeen: null })
  })

  it('cannot be inflated by re-syncing the same message', () => {
    dao.contacts.upsert(accountId, 'ada@example.com', 'Ada')
    mailFrom('ada@example.com', 1000)
    // Re-collect the contact the way a re-sync would; the count is derived, so it can't move.
    dao.contacts.upsert(accountId, 'ada@example.com', 'Ada')
    dao.contacts.upsert(accountId, 'ada@example.com', 'Ada')

    expect(list()[0].messageCount).toBe(1)
  })

  it('matches the address case-insensitively and skips deleted mail', () => {
    dao.contacts.upsert(accountId, 'ada@example.com', null)
    mailFrom('Ada@Example.com', 1000)
    mailFrom('ada@example.com', 2000, { deleted: 1 })

    expect(list()[0]).toMatchObject({ messageCount: 1, lastSeen: 1000 })
  })

  it('orders the list by who was heard from most recently', () => {
    dao.contacts.upsert(accountId, 'old@example.com', null)
    dao.contacts.upsert(accountId, 'recent@example.com', null)
    mailFrom('old@example.com', 1000)
    mailFrom('recent@example.com', 5000)

    expect(list().map((c) => c.email)).toEqual(['recent@example.com', 'old@example.com'])
  })
})

describe('contact:save', () => {
  it('creates a contact, lower-casing the address', () => {
    const saved = save({ accountId, email: '  Ada@Example.COM ', name: '  Ada  ' })

    expect(saved).toMatchObject({ email: 'ada@example.com', name: 'Ada' })
    expect(list()).toHaveLength(1)
  })

  it('lands a manual entry on the row auto-collection already made', () => {
    // The point of lower-casing: no near-duplicate that differs only by case.
    const collected = dao.contacts.upsert(accountId, 'ada@example.com', null)
    const saved = save({ accountId, email: 'ADA@example.com', name: 'Ada' })

    expect(saved?.id).toBe(collected)
    expect(list()).toHaveLength(1)
    expect(list()[0].name).toBe('Ada')
  })

  it('updates an existing contact by id', () => {
    const created = save({ accountId, email: 'a@x.com', name: null })!
    const updated = save({ id: created.id, accountId, email: 'a@x.com', name: 'Renamed' })

    expect(updated?.name).toBe('Renamed')
    expect(list()).toHaveLength(1)
  })

  it('refuses a blank address and an unknown id', () => {
    expect(save({ accountId, email: '   ', name: 'x' })).toBeNull()
    expect(save({ id: 9999, accountId, email: 'a@x.com', name: 'x' })).toBeNull()
  })
})

describe('auto-collection upsert', () => {
  it('fills in a name later, but never blanks one already known', () => {
    const id = dao.contacts.upsert(accountId, 'ada@example.com', null)
    dao.contacts.upsert(accountId, 'ada@example.com', 'Ada')
    expect(dao.contacts.get(id)?.name).toBe('Ada')

    // A later `From:` with no display name must not erase what an earlier message told us.
    dao.contacts.upsert(accountId, 'ada@example.com', null)
    expect(dao.contacts.get(id)?.name).toBe('Ada')
  })
})

describe('contact:complete', () => {
  beforeEach(() => {
    dao.contacts.upsert(accountId, 'ada@example.com', 'Ada Lovelace')
    dao.contacts.upsert(accountId, 'bob@example.com', 'Bob')
    dao.contacts.upsert(accountId, 'carol@other.com', 'Carol')
    mailFrom('bob@example.com', 1000)
    mailFrom('bob@example.com', 2000)
    mailFrom('ada@example.com', 3000)
  })

  it('matches on address or name, case-insensitively', () => {
    expect(complete('lovelace').map((c) => c.email)).toEqual(['ada@example.com'])
    expect(complete('EXAMPLE.COM').map((c) => c.email)).toEqual([
      'bob@example.com', // two messages — ranked above Ada's one
      'ada@example.com'
    ])
  })

  it('ranks by how often they have written', () => {
    expect(
      complete('')
        .slice(0, 2)
        .map((c) => c.email)
    ).toEqual(['bob@example.com', 'ada@example.com'])
  })

  it('returns the best-known contacts for a blank query rather than nothing', () => {
    expect(complete('')).toHaveLength(3)
  })

  it('honours the limit', () => {
    expect(complete('', 1)).toHaveLength(1)
  })
})

describe('contact groups', () => {
  it('creates a group and reports membership on the contact', () => {
    const contactId = dao.contacts.upsert(accountId, 'ada@example.com', 'Ada')
    const group = createGroup('Work')!

    setMember(group.id, contactId, true)
    expect(list()[0].groupIds).toEqual([group.id])

    setMember(group.id, contactId, false)
    expect(list()[0].groupIds).toEqual([])
  })

  it('is idempotent on both create and add', () => {
    const contactId = dao.contacts.upsert(accountId, 'ada@example.com', null)
    const first = createGroup('Work')!
    const again = createGroup('Work')!
    expect(again.id).toBe(first.id) // UNIQUE(account_id, name) → the existing group, not a throw

    setMember(first.id, contactId, true)
    setMember(first.id, contactId, true)
    expect(list()[0].groupIds).toEqual([first.id])
  })

  it('refuses a blank name', () => {
    expect(createGroup('   ')).toBeNull()
    expect(listGroups()).toEqual([])
  })

  it('cascades memberships away when the group is deleted', () => {
    const contactId = dao.contacts.upsert(accountId, 'ada@example.com', null)
    const group = createGroup('Work')!
    setMember(group.id, contactId, true)

    ipcMain.handlers[IpcChannel.ContactGroupsDelete]({}, { id: group.id })

    expect(listGroups()).toEqual([])
    expect(list()[0].groupIds).toEqual([])
  })

  it('cascades everything away with the account', () => {
    dao.contacts.upsert(accountId, 'ada@example.com', null)
    createGroup('Work')

    dao.accounts.remove(accountId)

    expect(list()).toEqual([])
    expect(listGroups()).toEqual([])
  })
})
