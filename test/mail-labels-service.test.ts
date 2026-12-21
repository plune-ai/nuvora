import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema008 from '../src/main/db/migrations/008_gmail_labels.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createMailLabels, type MailLabels } from '../src/main/mail/labels'
import type { LabelChange } from '../src/main/mail/outbox'
import type { MailLabelsEvent } from '../src/shared/ipc'

// The Gmail label apply/remove service (#35) over a real node:sqlite DAO, with the outbox enqueue
// and the `mail:labels` push both faked — so the three moves (optimistic message_labels write →
// push of the whole new set → queued X-GM-LABELS STORE) are asserted directly. The STORE itself
// lives on the sync manager (sync-manager.test.ts).

let raw: DatabaseSync
let dao: Dao
let accountId: number
let folderId: number
let enqueued: Array<{ accountId: number; change: LabelChange }>
let events: MailLabelsEvent[]
let labels: MailLabels

function makeMessage(uid: number | null = 7): number {
  return dao.messages.create({ account_id: accountId, folder_id: folderId, uid })
}
const labelsOf = (id: number): string[] => dao.messageLabels.listForMessages([id]).get(id) ?? []

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  raw.exec(schema008) // labels / message_labels
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@gmail.com', provider: 'gmail', auth_type: 'oauth2' })
  folderId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  enqueued = []
  events = []
  labels = createMailLabels({
    dao,
    outbox: { enqueueLabel: (accountId, change) => enqueued.push({ accountId, change }) },
    emit: (event) => events.push(event)
  })
})

describe('createMailLabels.setLabel', () => {
  it('adds a label: local write + push of the whole set + an add STORE', () => {
    const id = makeMessage()
    labels.setLabel(id, 'Work', 'add')

    expect(labelsOf(id)).toEqual(['Work']) // optimistic local write
    expect(events).toEqual([{ messageId: id, labels: ['Work'] }])
    expect(enqueued).toEqual([
      { accountId, change: { folder: 'INBOX', uid: 7, add: ['Work'], remove: [] } }
    ])
  })

  it('pushes the full name-ordered set when a second label is added', () => {
    const id = makeMessage()
    labels.setLabel(id, 'Work', 'add')
    labels.setLabel(id, 'Receipts', 'add')

    expect(labelsOf(id)).toEqual(['Receipts', 'Work']) // dao lists name-ordered
    expect(events[1]).toEqual({ messageId: id, labels: ['Receipts', 'Work'] })
    expect(enqueued[1].change).toEqual({ folder: 'INBOX', uid: 7, add: ['Receipts'], remove: [] })
  })

  it('removes a label: drops the membership + a remove STORE', () => {
    const id = makeMessage()
    dao.messageLabels.replaceForMessage(id, [dao.labels.upsert(accountId, 'Work')])
    labels.setLabel(id, 'Work', 'remove')

    expect(labelsOf(id)).toEqual([])
    expect(events).toEqual([{ messageId: id, labels: [] }])
    expect(enqueued[0].change).toEqual({ folder: 'INBOX', uid: 7, add: [], remove: ['Work'] })
  })

  it('trims the name before matching / storing', () => {
    const id = makeMessage()
    labels.setLabel(id, '  Work  ', 'add')
    expect(labelsOf(id)).toEqual(['Work'])
    expect(enqueued[0].change.add).toEqual(['Work'])
  })

  it('is a no-op when adding a label the message already carries (idempotent)', () => {
    const id = makeMessage()
    dao.messageLabels.replaceForMessage(id, [dao.labels.upsert(accountId, 'Work')])
    labels.setLabel(id, 'Work', 'add')

    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('is a no-op when removing a label the message does not carry', () => {
    const id = makeMessage()
    labels.setLabel(id, 'Work', 'remove')

    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('skips a UID-less message — a draft has no server message to label', () => {
    const id = makeMessage(null)
    labels.setLabel(id, 'Work', 'add')

    expect(labelsOf(id)).toEqual([])
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('skips an empty / whitespace-only label name', () => {
    const id = makeMessage()
    labels.setLabel(id, '   ', 'add')

    expect(labelsOf(id)).toEqual([])
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })

  it('is a no-op for an unknown message', () => {
    labels.setLabel(999, 'Work', 'add')
    expect(events).toEqual([])
    expect(enqueued).toEqual([])
  })
})
