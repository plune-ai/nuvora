import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema008 from '../src/main/db/migrations/008_gmail_labels.sql?raw'
import schema009 from '../src/main/db/migrations/009_message_snooze.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { registerMailHandlers } from '../src/main/mail/ipc'
import {
  IpcChannel,
  type AccountSummary,
  type InboxMessage,
  type SnoozedMessage,
  type ThreadView
} from '../src/shared/ipc'

// Mirrors dao.test.ts: the mail read handlers are pure DAO shaping, so exercise them
// against the real node:sqlite engine (better-sqlite3 can't load under Vitest) with a
// fake ipcMain — this covers the SQL, the snake_case→camelCase / 0|1→boolean mapping,
// and the sidebar tree assembly end to end.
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

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005) // messages.deleted — the inbox feed filters on it
  raw.exec(schema008) // labels / message_labels — every DTO now folds in its Gmail labels (#35)
  raw.exec(schema009) // messages.snooze_until — the inbox feed hides snoozed rows (#36)
  dao = createDao(raw as unknown as Database)
  ipcMain = createFakeIpcMain()
  registerMailHandlers(ipcMain as never, { dao })
})

const makeAccount = (email: string, display_name: string | null = null): number =>
  dao.accounts.create({ email, provider: 'imap', auth_type: 'password', display_name })

const listInbox = (req: { accountId?: number } = {}): InboxMessage[] =>
  ipcMain.handlers[IpcChannel.MailListInbox]({}, req) as InboxMessage[]
const listAccounts = (): AccountSummary[] =>
  ipcMain.handlers[IpcChannel.MailAccounts]({}, undefined) as AccountSummary[]
const getThread = (messageId: number): ThreadView =>
  ipcMain.handlers[IpcChannel.MailThread]({}, { messageId }) as ThreadView
const listByLabel = (labelId: number): InboxMessage[] =>
  ipcMain.handlers[IpcChannel.MailListByLabel]({}, { labelId }) as InboxMessage[]
const listFolder = (folderId: number): InboxMessage[] =>
  ipcMain.handlers[IpcChannel.MailListFolder]({}, { folderId }) as InboxMessage[]
const listSnoozed = (): SnoozedMessage[] =>
  ipcMain.handlers[IpcChannel.MailListSnoozed]({}, undefined) as SnoozedMessage[]

describe('registerMailHandlers — mail:listInbox', () => {
  it('maps INBOX rows to the wire shape (camelCase, boolean flags), newest-first', () => {
    const acc = makeAccount('a@x.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 1000,
      subject: 'old',
      from_name: 'A',
      from_address: 'a@x.com',
      seen: 1,
      has_attachments: 1,
      snippet: 'hi'
    })
    dao.messages.create({ account_id: acc, folder_id: inbox, date: 2000, subject: 'new' })

    const feed = listInbox()
    expect(feed.map((m) => m.subject)).toEqual(['new', 'old']) // date DESC

    const old = feed[1]
    expect(old).toMatchObject({
      accountId: acc,
      subject: 'old',
      fromName: 'A',
      fromAddress: 'a@x.com',
      date: 1000,
      seen: true,
      hasAttachments: true,
      flagged: false,
      snippet: 'hi'
    })
    expect(old).not.toHaveProperty('body_text') // lean wire shape — no body leaks
    expect(old).not.toHaveProperty('account_id') // snake_case row keys don't cross the boundary
  })

  it('scopes the feed to one account when accountId is given', () => {
    const a = makeAccount('a@x.com')
    const b = makeAccount('b@x.com')
    const ai = dao.folders.create({ account_id: a, name: 'INBOX' })
    const bi = dao.folders.create({ account_id: b, name: 'INBOX' })
    dao.messages.create({ account_id: a, folder_id: ai, date: 1, subject: 'a' })
    dao.messages.create({ account_id: b, folder_id: bi, date: 2, subject: 'b' })

    expect(listInbox({ accountId: a }).map((m) => m.subject)).toEqual(['a'])
    expect(listInbox().map((m) => m.subject)).toEqual(['b', 'a'])
  })

  it("folds each message's Gmail labels into the DTO, name-ordered (#35)", () => {
    const acc = makeAccount('a@gmail.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const labelled = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 2,
      subject: 'labelled'
    })
    dao.messages.create({ account_id: acc, folder_id: inbox, date: 1, subject: 'plain' })
    dao.messageLabels.replaceForMessage(labelled, [
      dao.labels.upsert(acc, 'Work'),
      dao.labels.upsert(acc, 'Receipts')
    ])

    const feed = listInbox()
    expect(feed.find((m) => m.subject === 'labelled')?.labels).toEqual(['Receipts', 'Work'])
    expect(feed.find((m) => m.subject === 'plain')?.labels).toEqual([]) // no labels → empty array
  })
})

describe('registerMailHandlers — mail:listByLabel', () => {
  it('returns only the labelled messages, newest-first, with labels folded (#35)', () => {
    const acc = makeAccount('a@gmail.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const work = dao.labels.upsert(acc, 'Work')
    const older = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 1,
      subject: 'older'
    })
    const newer = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 2,
      subject: 'newer'
    })
    dao.messages.create({ account_id: acc, folder_id: inbox, date: 3, subject: 'unlabelled' })
    dao.messageLabels.replaceForMessage(older, [work])
    dao.messageLabels.replaceForMessage(newer, [work])

    const feed = listByLabel(work)
    expect(feed.map((m) => m.subject)).toEqual(['newer', 'older']) // date DESC, unlabelled excluded
    expect(feed[0].labels).toEqual(['Work']) // the DTO carries its own chips
  })
})

describe('registerMailHandlers — mail:listSnoozed', () => {
  it('returns snoozed messages soonest-return-first, carrying the return time and labels (#36)', () => {
    const acc = makeAccount('a@gmail.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const work = dao.labels.upsert(acc, 'Work')
    const later = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 9,
      subject: 'later'
    })
    const sooner = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 1,
      subject: 'sooner'
    })
    dao.messages.create({ account_id: acc, folder_id: inbox, date: 5, subject: 'awake' })
    dao.messages.setSnooze(later, 8000)
    dao.messages.setSnooze(sooner, 3000)
    dao.messageLabels.replaceForMessage(sooner, [work])

    const feed = listSnoozed()
    expect(feed.map((m) => m.subject)).toEqual(['sooner', 'later']) // by return time, not date
    expect(feed[0].snoozeUntil).toBe(3000) // camelCase at the wire boundary
    expect(feed[0].labels).toEqual(['Work'])
  })
})

describe('registerMailHandlers — mail:thread', () => {
  it('returns the thread newest-first, subject from the latest message', () => {
    const acc = makeAccount('a@x.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const thread = dao.threads.create({ account_id: acc, subject: 'hi' })
    const oldest = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      thread_id: thread,
      date: 1000,
      subject: 'hi'
    })
    dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      thread_id: thread,
      date: 2000,
      subject: 'Re: hi'
    })

    // Open from the OLDER message — the whole thread still collapses newest-first.
    const view = getThread(oldest)
    expect(view.subject).toBe('Re: hi') // latest message's subject
    expect(view.messages.map((m) => m.subject)).toEqual(['Re: hi', 'hi']) // date DESC
    expect(view.messages[0]).toMatchObject({ threadId: thread, seen: false }) // wire shape
  })

  it('opens an unthreaded message (thread_id NULL) as a one-message thread', () => {
    const acc = makeAccount('a@x.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const id = dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 1,
      subject: 'lonely'
    })

    const view = getThread(id)
    expect(view.subject).toBe('lonely')
    expect(view.messages).toHaveLength(1)
    expect(view.messages[0].id).toBe(id)
  })

  it('returns an empty thread for an unknown message', () => {
    expect(getThread(999)).toEqual({ subject: null, messages: [] })
  })
})

describe('registerMailHandlers — mail:accounts', () => {
  it('returns accounts with folders and unread counts for the sidebar', () => {
    const a = makeAccount('a@x.com', 'Ann')
    const b = makeAccount('b@x.com')
    const ai = dao.folders.create({ account_id: a, name: 'INBOX' })
    const asent = dao.folders.create({ account_id: a, name: 'Sent' })
    dao.folders.create({ account_id: b, name: 'INBOX' })

    dao.messages.create({ account_id: a, folder_id: ai }) // unread (INBOX)
    dao.messages.create({ account_id: a, folder_id: ai, seen: 1 }) // read
    dao.messages.create({ account_id: a, folder_id: asent }) // unread but Sent → out of account badge

    const accounts = listAccounts()
    expect(accounts.map((x) => x.email)).toEqual(['a@x.com', 'b@x.com']) // accounts ORDER BY id

    const ann = accounts[0]
    expect(ann).toMatchObject({ email: 'a@x.com', displayName: 'Ann', unread: 1 })
    expect(ann.folders.map((f) => f.name)).toEqual(['INBOX', 'Sent']) // folders ORDER BY name
    expect(ann.folders.find((f) => f.name === 'INBOX')?.unread).toBe(1)
    expect(ann.folders.find((f) => f.name === 'Sent')?.unread).toBe(1)

    expect(accounts[1]).toMatchObject({ email: 'b@x.com', displayName: null, unread: 0 })
  })

  it('folds each account’s Gmail label catalog for the sidebar, name-ordered (#35)', () => {
    const a = makeAccount('a@gmail.com')
    makeAccount('b@x.com') // a second account with no labels — its catalog must come back empty
    dao.labels.upsert(a, 'Work')
    dao.labels.upsert(a, 'Alpha')

    const accounts = listAccounts()
    expect(accounts.find((x) => x.email === 'a@gmail.com')?.labels.map((l) => l.name)).toEqual([
      'Alpha',
      'Work' // dao.labels.listByAccount is name-ordered
    ])
    expect(accounts.find((x) => x.email === 'b@x.com')?.labels).toEqual([]) // none captured → empty
  })
})

describe('registerMailHandlers — mail:listFolder (#217)', () => {
  it('returns one folder contents, newest-first, in the wire shape', () => {
    const acc = makeAccount('f@x.com')
    const inbox = dao.folders.create({ account_id: acc, name: 'INBOX' })
    const archive = dao.folders.create({ account_id: acc, name: 'Archive' })
    dao.messages.create({ account_id: acc, folder_id: inbox, date: 1000, subject: 'old' })
    dao.messages.create({ account_id: acc, folder_id: inbox, date: 2000, subject: 'new' })
    dao.messages.create({ account_id: acc, folder_id: archive, date: 3000, subject: 'elsewhere' })
    dao.messages.create({
      account_id: acc,
      folder_id: inbox,
      date: 4000,
      subject: 'deleted',
      deleted: 1
    })

    expect(listFolder(inbox).map((m) => m.subject)).toEqual(['new', 'old'])
  })
})
