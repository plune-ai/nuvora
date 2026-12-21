import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema005 from '../src/main/db/migrations/005_message_flags.sql?raw'
import schema009 from '../src/main/db/migrations/009_message_snooze.sql?raw'
import schema011 from '../src/main/db/migrations/011_rules.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createRuleRunner, type RuleRunner } from '../src/main/mail/rules-runner'
import type { RuleAction, RuleCondition } from '../src/main/mail/rules'

// Applying rules (#38) over a real node:sqlite DAO with every action service faked. The point of
// the design is that this layer only *chooses* which existing service to call — so the assertions
// are about which fake was called with what, not about IMAP or the outbox.

let raw: DatabaseSync
let dao: Dao
let accountId: number
let inboxId: number
let setFlags: ReturnType<typeof vi.fn>
let moveToFolder: ReturnType<typeof vi.fn>
let moveToRole: ReturnType<typeof vi.fn>
let setLabel: ReturnType<typeof vi.fn>
let runner: RuleRunner
let nextUid = 1

const CONTAINS_INVOICE: RuleCondition[] = [{ field: 'subject', op: 'contains', value: 'invoice' }]

function addRule(
  over: {
    conditions?: RuleCondition[]
    actions?: RuleAction[]
    enabled?: number
    position?: number
    account_id?: number | null
  } = {}
): number {
  return dao.rules.create({
    name: 'r',
    account_id: over.account_id ?? null,
    enabled: over.enabled ?? 1,
    position: over.position ?? dao.rules.nextPosition(),
    conditions: JSON.stringify(over.conditions ?? CONTAINS_INVOICE),
    actions: JSON.stringify(over.actions ?? [{ type: 'markRead' }])
  })
}

function addMessage(subject = 'Invoice for April', folderId = inboxId): number {
  return dao.messages.create({
    account_id: accountId,
    folder_id: folderId,
    uid: nextUid++,
    subject,
    from_address: 'ada@example.com',
    date: 1000
  })
}

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema005)
  raw.exec(schema009) // messages.snooze_until — listInbox filters on it (#36)
  raw.exec(schema011)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  inboxId = dao.folders.create({ account_id: accountId, name: 'INBOX' })
  nextUid = 1
  setFlags = vi.fn()
  moveToFolder = vi.fn()
  moveToRole = vi.fn()
  setLabel = vi.fn()
  runner = createRuleRunner({
    dao,
    setFlags: setFlags as never,
    moveToFolder: moveToFolder as never,
    moveToRole: moveToRole as never,
    setLabel: setLabel as never
  })
})

describe('applyToMessages', () => {
  it('routes each action type to the service that already implements it', () => {
    addRule({
      actions: [
        { type: 'markRead' },
        { type: 'label', name: 'Work' },
        { type: 'move', folderId: 42 }
      ]
    })
    const id = addMessage()

    expect(runner.applyToMessages([id])).toEqual({ matched: 1, applied: 3 })
    expect(setFlags).toHaveBeenCalledWith(id, { seen: true })
    expect(setLabel).toHaveBeenCalledWith(id, 'Work', 'add')
    expect(moveToFolder).toHaveBeenCalledWith(id, 42)
  })

  it('sends a `delete` action to Trash rather than expunging', () => {
    addRule({ actions: [{ type: 'delete' }] })
    const id = addMessage()

    runner.applyToMessages([id])

    // A misfiring rule must be recoverable — same path the user's own Delete takes (#32.2).
    expect(moveToRole).toHaveBeenCalledWith(id, 'trash')
  })

  it('leaves a non-matching message alone', () => {
    addRule()
    const id = addMessage('Weekly digest')

    expect(runner.applyToMessages([id])).toEqual({ matched: 0, applied: 0 })
    expect(setFlags).not.toHaveBeenCalled()
  })

  it('skips disabled rules', () => {
    addRule({ enabled: 0 })
    const id = addMessage()

    expect(runner.applyToMessages([id])).toEqual({ matched: 0, applied: 0 })
  })

  it('applies every matching rule, in position order — not just the first', () => {
    addRule({ position: 0, actions: [{ type: 'label', name: 'First' }] })
    addRule({ position: 1, actions: [{ type: 'label', name: 'Second' }] })
    const id = addMessage()

    expect(runner.applyToMessages([id])).toEqual({ matched: 1, applied: 2 })
    expect(setLabel.mock.calls.map((c) => c[1])).toEqual(['First', 'Second'])
  })

  it('honours a rule scoped to another account', () => {
    const other = dao.accounts.create({
      email: 'other@x.com',
      provider: 'imap',
      auth_type: 'password'
    })
    addRule({ account_id: other })
    const id = addMessage()

    expect(runner.applyToMessages([id])).toEqual({ matched: 0, applied: 0 })
  })

  it('does nothing when there are no rules at all', () => {
    const id = addMessage()
    expect(runner.applyToMessages([id])).toEqual({ matched: 0, applied: 0 })
    expect(setFlags).not.toHaveBeenCalled()
  })

  it('skips an id whose message is already gone', () => {
    addRule()
    expect(runner.applyToMessages([9999])).toEqual({ matched: 0, applied: 0 })
  })

  it('ignores a rule whose stored JSON is corrupt', () => {
    dao.rules.create({ name: 'broken', conditions: 'not json', actions: 'not json' })
    const id = addMessage()

    expect(runner.applyToMessages([id])).toEqual({ matched: 0, applied: 0 })
  })

  it('counts each acted-on message once, however many rules hit it', () => {
    addRule({ position: 0 })
    addRule({ position: 1, actions: [{ type: 'label', name: 'X' }] })
    const first = addMessage()
    const second = addMessage()

    expect(runner.applyToMessages([first, second])).toEqual({ matched: 2, applied: 4 })
  })
})

describe('runOverInbox', () => {
  it('runs across the stored inbox, skipping mail outside it', () => {
    const archive = dao.folders.create({ account_id: accountId, name: 'Archive' })
    addRule()
    const inInbox = addMessage()
    addMessage('Invoice archived', archive) // matches the rule, but isn't in the inbox

    expect(runner.runOverInbox()).toEqual({ matched: 1, applied: 1 })
    expect(setFlags).toHaveBeenCalledTimes(1)
    expect(setFlags).toHaveBeenCalledWith(inInbox, { seen: true })
  })

  it('scopes to one account when asked', () => {
    const other = dao.accounts.create({
      email: 'other@x.com',
      provider: 'imap',
      auth_type: 'password'
    })
    const otherInbox = dao.folders.create({ account_id: other, name: 'INBOX' })
    addRule()
    addMessage()
    dao.messages.create({
      account_id: other,
      folder_id: otherInbox,
      uid: 1,
      subject: 'Invoice too'
    })

    expect(runner.runOverInbox(other)).toEqual({ matched: 1, applied: 1 })
  })

  it('is a no-op on an empty inbox', () => {
    addRule()
    expect(runner.runOverInbox()).toEqual({ matched: 0, applied: 0 })
  })
})
