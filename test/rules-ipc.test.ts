import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema011 from '../src/main/db/migrations/011_rules.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { registerRuleHandlers } from '../src/main/mail/rules-ipc'
import { IpcChannel, type MailRule, type MailRuleInput } from '../src/shared/ipc'

// Rule CRUD (#38) over a real node:sqlite DAO with a fake ipcMain — this covers the JSON⇄object
// boundary (the one place structured rules become text columns and back) end to end.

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
let runOverInbox: ReturnType<typeof vi.fn>

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema011)
  dao = createDao(raw as unknown as Database)
  ipcMain = createFakeIpcMain()
  runOverInbox = vi.fn(() => ({ matched: 0, applied: 0 }))
  // The runner itself is covered by rules-runner.test.ts; here it's a seam, so `rules:run` is
  // asserted as pass-through — the handler must not grow its own idea of what a run means.
  registerRuleHandlers(ipcMain as never, { dao, runOverInbox: runOverInbox as never })
})

const input = (over: Partial<MailRuleInput> = {}): MailRuleInput => ({
  name: 'Invoices',
  accountId: null,
  enabled: true,
  conditions: [{ field: 'subject', op: 'contains', value: 'invoice' }],
  actions: [{ type: 'markRead' }],
  ...over
})

const list = (): MailRule[] => ipcMain.handlers[IpcChannel.RulesList]({}, undefined) as MailRule[]
const create = (rule: MailRuleInput): MailRule =>
  ipcMain.handlers[IpcChannel.RulesCreate]({}, { rule }) as MailRule
const update = (id: number, patch: Partial<MailRuleInput>): MailRule | null =>
  ipcMain.handlers[IpcChannel.RulesUpdate]({}, { id, patch }) as MailRule | null
const remove = (id: number): void => {
  ipcMain.handlers[IpcChannel.RulesDelete]({}, { id })
}

describe('rules:create', () => {
  it('round-trips conditions and actions through storage', () => {
    const created = create(
      input({
        conditions: [
          { field: 'from', op: 'contains', value: 'ada@example.com' },
          { field: 'hasAttachment', op: 'is', value: true }
        ],
        actions: [
          { type: 'move', folderId: 3 },
          { type: 'label', name: 'Work' }
        ]
      })
    )

    expect(created.id).toBeGreaterThan(0)
    // Read back from the row, not echoed from the input — the stored JSON is the truth.
    expect(list()[0]).toEqual(created)
    expect(created.conditions).toEqual([
      { field: 'from', op: 'contains', value: 'ada@example.com' },
      { field: 'hasAttachment', op: 'is', value: true }
    ])
    expect(created.actions).toEqual([
      { type: 'move', folderId: 3 },
      { type: 'label', name: 'Work' }
    ])
  })

  it('appends each new rule to the end of the evaluation order', () => {
    const first = create(input({ name: 'first' }))
    const second = create(input({ name: 'second' }))
    const third = create(input({ name: 'third' }))

    expect([first.position, second.position, third.position]).toEqual([0, 1, 2])
    expect(list().map((r) => r.name)).toEqual(['first', 'second', 'third'])
  })

  it('falls back to a placeholder name rather than storing a blank one', () => {
    expect(create(input({ name: '   ' })).name).toBe('Untitled rule')
  })

  it('honours an explicit position when the caller places the rule', () => {
    create(input({ name: 'a' }))
    const placed = create(input({ name: 'b', position: -1 }))

    expect(placed.position).toBe(-1)
    expect(list().map((r) => r.name)).toEqual(['b', 'a']) // sorted by position
  })
})

describe('rules:update', () => {
  it('patches only the fields present, leaving conditions untouched', () => {
    const created = create(input())
    const patched = update(created.id, { enabled: false })

    expect(patched?.enabled).toBe(false)
    expect(patched?.conditions).toEqual(created.conditions) // not resent, not lost
    expect(patched?.name).toBe('Invoices')
  })

  it('replaces conditions and actions wholesale when they are sent', () => {
    const created = create(input())
    const patched = update(created.id, {
      conditions: [{ field: 'to', op: 'equals', value: 'me@x.com' }],
      actions: [{ type: 'delete' }]
    })

    expect(patched?.conditions).toEqual([{ field: 'to', op: 'equals', value: 'me@x.com' }])
    expect(patched?.actions).toEqual([{ type: 'delete' }])
  })

  it('reorders by position', () => {
    const a = create(input({ name: 'a' }))
    const b = create(input({ name: 'b' }))
    update(b.id, { position: -1 })

    expect(list().map((r) => r.name)).toEqual(['b', 'a'])
    expect(a.position).toBe(0)
  })

  it('returns null for an unknown id', () => {
    expect(update(9999, { enabled: false })).toBeNull()
  })
})

describe('rules:list', () => {
  it('skips a row whose stored JSON is unusable rather than failing the whole list', () => {
    const good = create(input({ name: 'good' }))
    // Corrupt one row behind the DAO's back — a hand-edited database or an older shipped shape.
    dao.rules.create({ name: 'broken', conditions: 'not json', actions: 'not json' })

    expect(list().map((r) => r.id)).toEqual([good.id])
  })

  it('is empty on a fresh database', () => {
    expect(list()).toEqual([])
  })
})

describe('rules:delete', () => {
  it('removes the rule', () => {
    const created = create(input())
    remove(created.id)
    expect(list()).toEqual([])
  })

  it('is a no-op for an unknown id', () => {
    create(input())
    remove(9999)
    expect(list()).toHaveLength(1)
  })
})

describe('rules storage', () => {
  it('cascades away with its account', () => {
    const accountId = dao.accounts.create({
      email: 'a@x.com',
      provider: 'imap',
      auth_type: 'password'
    })
    create(input({ accountId }))
    expect(list()).toHaveLength(1)

    dao.accounts.remove(accountId)
    expect(list()).toEqual([]) // FK ON DELETE CASCADE — no orphaned rules for a gone account
  })
})

describe('rules:run', () => {
  it('passes the account scope straight through and returns the run counts', () => {
    runOverInbox.mockReturnValueOnce({ matched: 3, applied: 5 })

    const result = ipcMain.handlers[IpcChannel.RulesRun]({}, { accountId: 7 })

    expect(runOverInbox).toHaveBeenCalledWith(7)
    expect(result).toEqual({ matched: 3, applied: 5 })
  })

  it('runs across every account when no scope is given', () => {
    ipcMain.handlers[IpcChannel.RulesRun]({}, {})
    expect(runOverInbox).toHaveBeenCalledWith(undefined)
  })
})
