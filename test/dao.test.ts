import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema009 from '../src/main/db/migrations/009_message_snooze.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'

// The DAO targets better-sqlite3 (Electron-ABI native, can't load under Vitest),
// so we exercise it against the built-in node:sqlite engine — same SQL dialect,
// same prepare/get/all/run surface. The schema comes straight from the shipped
// migration SQL, so tests can't drift from production DDL.

let raw: DatabaseSync
let dao: Dao

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // adds messages.answered / messages.deleted (the inbox feed filters on deleted)
  raw.exec(schema009) // adds messages.snooze_until (the inbox feed hides snoozed rows, #36)
  dao = createDao(raw as unknown as Database)
})

function makeAccount(email = 'a@x.com'): number {
  return dao.accounts.create({ email, provider: 'imap', auth_type: 'password' })
}

describe('accounts DAO', () => {
  it('creates, reads, lists and finds by email', () => {
    const id = makeAccount('user@example.com')
    expect(id).toBeGreaterThan(0)

    const row = dao.accounts.get(id)
    expect(row?.email).toBe('user@example.com')
    expect(row?.imap_secure).toBe(1) // schema default applied
    expect(row?.display_name).toBeNull() // omitted optional -> NULL

    expect(dao.accounts.getByEmail('user@example.com')?.id).toBe(id)
    expect(dao.accounts.getByEmail('missing@example.com')).toBeUndefined()
    expect(dao.accounts.list()).toHaveLength(1)
  })

  it('updates a partial patch and touches updated_at', () => {
    const id = makeAccount()
    // pin updated_at to a known-old value, then confirm update() moves it
    raw.prepare("UPDATE accounts SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(id)

    expect(dao.accounts.update(id, { display_name: 'Alice' })).toBe(true)
    const row = dao.accounts.get(id)
    expect(row?.display_name).toBe('Alice')
    expect(row?.updated_at).not.toBe('2000-01-01 00:00:00')
  })

  it('deletes and reports whether a row was removed', () => {
    const id = makeAccount()
    expect(dao.accounts.remove(id)).toBe(true)
    expect(dao.accounts.get(id)).toBeUndefined()
    expect(dao.accounts.remove(id)).toBe(false) // already gone
  })
})

describe('folders / messages / threads finders', () => {
  it('lists folders by account', () => {
    const acc = makeAccount()
    dao.folders.create({ account_id: acc, name: 'INBOX', role: 'inbox' })
    dao.folders.create({ account_id: acc, name: 'Sent', role: 'sent' })
    const folders = dao.folders.listByAccount(acc)
    expect(folders.map((f) => f.name)).toEqual(['INBOX', 'Sent']) // ORDER BY name
  })

  it('finds a folder by role, scoped to the account, or undefined when none carries it (#159)', () => {
    const acc = makeAccount('a@x.com')
    const other = makeAccount('b@x.com')
    const drafts = dao.folders.create({ account_id: acc, name: '[Gmail]/Drafts', role: 'drafts' })
    dao.folders.create({ account_id: acc, name: 'INBOX', role: 'inbox' })
    dao.folders.create({ account_id: other, name: 'Drafts', role: 'drafts' }) // another account's

    expect(dao.folders.getByRole(acc, 'drafts')?.id).toBe(drafts) // this account's, not the other's
    expect(dao.folders.getByRole(acc, 'sent')).toBeUndefined() // no folder carries this role
  })

  it('lists messages by folder newest-first and by thread oldest-first', () => {
    const acc = makeAccount()
    const folder = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const thread = dao.threads.create({ account_id: acc, subject: 'Hi' })

    const older = dao.messages.create({
      account_id: acc,
      folder_id: folder,
      thread_id: thread,
      date: 1000,
      subject: 'older'
    })
    const newer = dao.messages.create({
      account_id: acc,
      folder_id: folder,
      thread_id: thread,
      date: 2000,
      subject: 'newer'
    })

    expect(dao.messages.listByFolder(folder).map((m) => m.id)).toEqual([newer, older])
    expect(dao.messages.listByThread(thread).map((m) => m.id)).toEqual([older, newer])
  })

  it('marks a message seen via update', () => {
    const acc = makeAccount()
    const folder = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const msg = dao.messages.create({ account_id: acc, folder_id: folder })
    expect(dao.messages.get(msg)?.seen).toBe(0)
    dao.messages.update(msg, { seen: 1 })
    expect(dao.messages.get(msg)?.seen).toBe(1)
  })

  it('lists folder UIDs and hard-deletes by UID, cascading attachments (#84)', () => {
    const acc = makeAccount()
    const folder = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const m1 = dao.messages.create({ account_id: acc, folder_id: folder, uid: 1 })
    dao.messages.create({ account_id: acc, folder_id: folder, uid: 2 })
    dao.messages.create({ account_id: acc, folder_id: folder }) // no UID → excluded from the scan
    dao.attachments.create({ message_id: m1, filename: 'a.pdf' })

    expect(dao.messages.uidsByFolder(folder).sort((a, b) => a - b)).toEqual([1, 2])

    const removed = dao.messages.removeByUids(folder, [1, 999]) // 999 absent → ignored
    expect(removed).toBe(1)
    expect(dao.messages.get(m1)).toBeUndefined()
    expect(dao.attachments.listByMessage(m1)).toHaveLength(0) // cascaded with the message
    expect(dao.messages.uidsByFolder(folder)).toEqual([2])
    expect(dao.messages.removeByUids(folder, [])).toBe(0) // empty set is a no-op
  })
})

describe('unified inbox reads (#28)', () => {
  it('lists INBOX messages across accounts newest-first, skipping other folders and deleted', () => {
    const a = makeAccount('a@x.com')
    const b = makeAccount('b@x.com')
    const aInbox = dao.folders.create({ account_id: a, name: 'INBOX' })
    const aSent = dao.folders.create({ account_id: a, name: 'Sent' })
    const bInbox = dao.folders.create({ account_id: b, name: 'INBOX' })

    const aOld = dao.messages.create({
      account_id: a,
      folder_id: aInbox,
      date: 1000,
      subject: 'a-old'
    })
    const bNew = dao.messages.create({
      account_id: b,
      folder_id: bInbox,
      date: 3000,
      subject: 'b-new'
    })
    const aMid = dao.messages.create({
      account_id: a,
      folder_id: aInbox,
      date: 2000,
      subject: 'a-mid'
    })
    dao.messages.create({ account_id: a, folder_id: aSent, date: 5000, subject: 'sent' }) // not INBOX
    dao.messages.create({ account_id: b, folder_id: bInbox, date: 9000, deleted: 1 }) // locally deleted

    const feed = dao.messages.listInbox()
    expect(feed.map((m) => m.id)).toEqual([bNew, aMid, aOld]) // date DESC, INBOX only, no deleted
    expect(feed[0]).not.toHaveProperty('body_text') // lean projection — body stays out
  })

  it('filters the feed to a single account', () => {
    const a = makeAccount('a@x.com')
    const b = makeAccount('b@x.com')
    const aInbox = dao.folders.create({ account_id: a, name: 'INBOX' })
    const bInbox = dao.folders.create({ account_id: b, name: 'INBOX' })
    dao.messages.create({ account_id: a, folder_id: aInbox, date: 1, subject: 'a1' })
    dao.messages.create({ account_id: b, folder_id: bInbox, date: 2, subject: 'b1' })

    expect(dao.messages.listInbox({ accountId: a }).map((m) => m.subject)).toEqual(['a1'])
  })

  it('tallies unread by account (INBOX only) and by folder', () => {
    const a = makeAccount('a@x.com')
    const aInbox = dao.folders.create({ account_id: a, name: 'INBOX' })
    const aSent = dao.folders.create({ account_id: a, name: 'Sent' })
    dao.messages.create({ account_id: a, folder_id: aInbox }) // unread (seen defaults to 0)
    dao.messages.create({ account_id: a, folder_id: aInbox, seen: 1 }) // read
    dao.messages.create({ account_id: a, folder_id: aInbox, deleted: 1 }) // unread but deleted → excluded
    dao.messages.create({ account_id: a, folder_id: aSent }) // unread but Sent → out of the account tally

    expect(dao.messages.inboxUnreadByAccount()).toEqual([{ id: a, unread: 1 }])

    const byFolder = dao.messages.unreadByFolder()
    expect(byFolder.find((t) => t.id === aInbox)?.unread).toBe(1)
    expect(byFolder.find((t) => t.id === aSent)?.unread).toBe(1) // folder tally isn't INBOX-scoped
  })
})

describe('snooze reads (#36)', () => {
  const setup = (): { account: number; inbox: number } => {
    const account = makeAccount('a@x.com')
    return { account, inbox: dao.folders.create({ account_id: account, name: 'INBOX' }) }
  }

  it('hides snoozed messages from the inbox feed and both unread tallies', () => {
    const { account, inbox } = setup()
    const awake = dao.messages.create({ account_id: account, folder_id: inbox, subject: 'awake' })
    const asleep = dao.messages.create({ account_id: account, folder_id: inbox, subject: 'asleep' })
    dao.messages.setSnooze(asleep, 5000)

    expect(dao.messages.listInbox().map((m) => m.id)).toEqual([awake])
    expect(dao.messages.inboxUnreadByAccount()).toEqual([{ id: account, unread: 1 }])
    expect(dao.messages.unreadByFolder().find((t) => t.id === inbox)?.unread).toBe(1)
  })

  it('lists snoozed messages soonest-return-first, across folders, skipping deleted', () => {
    const { account, inbox } = setup()
    const archive = dao.folders.create({ account_id: account, name: 'Archive' })
    const later = dao.messages.create({ account_id: account, folder_id: inbox, date: 9000 })
    const sooner = dao.messages.create({ account_id: account, folder_id: archive, date: 1000 })
    const gone = dao.messages.create({ account_id: account, folder_id: inbox, deleted: 1 })
    dao.messages.setSnooze(later, 8000)
    dao.messages.setSnooze(sooner, 3000) // newer return time wins over the newer date
    dao.messages.setSnooze(gone, 1000)

    const feed = dao.messages.listSnoozed()
    expect(feed.map((m) => m.id)).toEqual([sooner, later])
    expect(feed[0].snooze_until).toBe(3000)
  })

  it('reports only messages whose return time has passed, boundary included', () => {
    const { account, inbox } = setup()
    const due = dao.messages.create({ account_id: account, folder_id: inbox })
    const exactly = dao.messages.create({ account_id: account, folder_id: inbox })
    const pending = dao.messages.create({ account_id: account, folder_id: inbox })
    dao.messages.setSnooze(due, 1000)
    dao.messages.setSnooze(exactly, 2000)
    dao.messages.setSnooze(pending, 3000)

    expect(dao.messages.dueSnoozed(2000).map((m) => m.id)).toEqual([due, exactly])
  })

  it('clears the return time with null and reports a miss for an unknown id', () => {
    const { account, inbox } = setup()
    const id = dao.messages.create({ account_id: account, folder_id: inbox })
    dao.messages.setSnooze(id, 5000)

    expect(dao.messages.setSnooze(id, null)).toBe(true)
    expect(dao.messages.get(id)?.snooze_until).toBeNull()
    expect(dao.messages.listSnoozed()).toEqual([])
    expect(dao.messages.setSnooze(9999, 5000)).toBe(false)
  })
})

describe('drafts reads (#159)', () => {
  it('lists drafts across accounts newest-first, scoped by role and skipping deleted', () => {
    const a = makeAccount('a@x.com')
    const b = makeAccount('b@x.com')
    const aDrafts = dao.folders.create({ account_id: a, name: 'Drafts', role: 'drafts' })
    const aInbox = dao.folders.create({ account_id: a, name: 'INBOX', role: 'inbox' })
    const bDrafts = dao.folders.create({ account_id: b, name: '[Gmail]/Drafts', role: 'drafts' })

    const aDraft = dao.messages.create({
      account_id: a,
      folder_id: aDrafts,
      date: 1000,
      subject: 'a-draft'
    })
    const bDraft = dao.messages.create({
      account_id: b,
      folder_id: bDrafts,
      date: 3000,
      subject: 'b-draft'
    })
    dao.messages.create({ account_id: a, folder_id: aInbox, date: 9000, subject: 'inbox' }) // not a draft
    dao.messages.create({ account_id: a, folder_id: aDrafts, date: 8000, deleted: 1 }) // deleted draft

    const feed = dao.messages.listDrafts()
    expect(feed.map((m) => m.id)).toEqual([bDraft, aDraft]) // date DESC, role='drafts' only, no deleted
    expect(feed[0]).not.toHaveProperty('body_text') // lean projection — body stays out
  })
})

describe('contacts / attachments / outbox', () => {
  it('round-trips contacts and attachments and lists outbox by status', () => {
    const acc = makeAccount()
    dao.contacts.create({ account_id: acc, email: 'bob@x.com', name: 'Bob' })
    expect(dao.contacts.listByAccount(acc)[0].name).toBe('Bob')

    const folder = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const msg = dao.messages.create({ account_id: acc, folder_id: folder })
    dao.attachments.create({ message_id: msg, filename: 'a.pdf', mime_type: 'application/pdf' })
    expect(dao.attachments.listByMessage(msg)[0].filename).toBe('a.pdf')

    dao.outbox.create({ account_id: acc, type: 'send', payload: '{}' })
    dao.outbox.create({ account_id: acc, type: 'move', payload: '{}', status: 'failed' })
    expect(dao.outbox.listByStatus('pending')).toHaveLength(1)
    expect(dao.outbox.listByStatus('failed')).toHaveLength(1)
  })
})

describe('foreign key cascade', () => {
  it('removes an account and all of its dependent rows', () => {
    const acc = makeAccount()
    const folder = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const msg = dao.messages.create({ account_id: acc, folder_id: folder })
    dao.attachments.create({ message_id: msg, filename: 'a.pdf' })

    dao.accounts.remove(acc)

    expect(dao.folders.listByAccount(acc)).toHaveLength(0)
    expect(dao.messages.get(msg)).toBeUndefined()
    expect(dao.attachments.listByMessage(msg)).toHaveLength(0) // cascaded via message
  })
})

describe('transactions', () => {
  it('commits all writes on success', () => {
    const acc = makeAccount()
    dao.transaction(() => {
      dao.folders.create({ account_id: acc, name: 'A' })
      dao.folders.create({ account_id: acc, name: 'B' })
    })
    expect(dao.folders.listByAccount(acc)).toHaveLength(2)
  })

  it('rolls back every write when the body throws', () => {
    const acc = makeAccount()
    expect(() =>
      dao.transaction(() => {
        dao.folders.create({ account_id: acc, name: 'A' })
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(dao.folders.listByAccount(acc)).toHaveLength(0)
  })
})

describe('crud guards', () => {
  it('update with an empty patch is a no-op returning false', () => {
    const acc = makeAccount()
    const folder = dao.folders.create({ account_id: acc, name: 'INBOX' })
    expect(dao.folders.update(folder, {})).toBe(false)
  })
})

describe('folder feed (#217)', () => {
  it('lists one folder newest-first, excluding deleted rows, keeping snoozed ones', () => {
    const acc = makeAccount()
    const keep = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const other = dao.folders.create({ account_id: acc, name: 'Archive' })
    const older = dao.messages.create({
      account_id: acc,
      folder_id: keep,
      uid: 1,
      subject: 'older',
      date: 100
    })
    dao.messages.create({ account_id: acc, folder_id: keep, uid: 2, subject: 'newer', date: 200 })
    dao.messages.create({
      account_id: acc,
      folder_id: keep,
      uid: 3,
      subject: 'deleted',
      date: 300,
      deleted: 1
    })
    dao.messages.create({
      account_id: acc,
      folder_id: other,
      uid: 4,
      subject: 'elsewhere',
      date: 400
    })
    // Snooze hides from the inbox feed only — the folder still shows what lives in it.
    dao.messages.setSnooze(older, 999_999_999_999)

    const rows = dao.messages.listFolder(keep)
    expect(rows.map((r) => r.subject)).toEqual(['newer', 'older'])
  })
})
