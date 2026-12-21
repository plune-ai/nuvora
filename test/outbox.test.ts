import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema010 from '../src/main/db/migrations/010_outbox_schedule.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createOutbox, type Outbox } from '../src/main/mail/outbox'
import { SendError } from '../src/main/mail/send'
import type { SecretStore } from '../src/main/accounts/secrets'
import type { ComposedMessage, OutboxCounts } from '../src/shared/ipc'

// The offline outbox (#31) over a real node:sqlite DAO, with the SMTP transport, the counts push
// and the retry clock all injected — so the persist → deliver → replay engine and its backoff are
// exercised deterministically with no real socket or timer. The transport itself (auth, envelope,
// error classification) is covered by mail-send.test.ts.

const store: SecretStore = { get: () => 'secret', set: () => {}, remove: () => {} }
const message: ComposedMessage = { to: ['to@x.com'], subject: 'hi', text: 'body' }
const sent = { messageId: '<id@x>', accepted: ['to@x.com'], rejected: [] }

let raw: DatabaseSync
let dao: Dao
let accountId: number
let sendMessage: ReturnType<typeof vi.fn>
let applyFlags: ReturnType<typeof vi.fn>
let applyLabels: ReturnType<typeof vi.fn>
let applyMove: ReturnType<typeof vi.fn>
let emit: ReturnType<typeof vi.fn>
let counts: OutboxCounts[]
let timers: Array<{ fn: () => unknown; ms: number }>
let outbox: Outbox
let clock: number

/** Frozen "now" for the scheduled-send tests (#37); `clock` is advanced per test. */
const NOW = 1_700_000_000_000
const HOUR = 3_600_000

function makeOutbox(): Outbox {
  return createOutbox({
    dao,
    store,
    sendMessage: sendMessage as never,
    applyFlags: applyFlags as never,
    applyLabels: applyLabels as never,
    applyMove: applyMove as never,
    emit: emit as never,
    schedule: (fn, ms) => {
      timers.push({ fn, ms })
    },
    now: () => clock
  })
}

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema010) // outbox_queue.send_at — scheduled sends (#37)
  dao = createDao(raw as unknown as Database)
  accountId = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
  clock = NOW
  counts = []
  emit = vi.fn((c: OutboxCounts) => counts.push(c))
  timers = []
  sendMessage = vi.fn(async () => sent)
  applyFlags = vi.fn(async () => {})
  applyLabels = vi.fn(async () => {})
  applyMove = vi.fn(async () => {})
  outbox = makeOutbox()
})

const pending = (): number => dao.outbox.listByStatus('pending').length
const failed = (): number => dao.outbox.listByStatus('failed').length
const sending = (): number => dao.outbox.listByStatus('sending').length
const last = (): OutboxCounts => counts[counts.length - 1]

describe('enqueueAndSend — immediate delivery', () => {
  it('sends now and removes the row, returning the recipients', async () => {
    const result = await outbox.enqueueAndSend(accountId, message)

    expect(result).toEqual({ ok: true, messageId: '<id@x>', accepted: ['to@x.com'], rejected: [] })
    // `from` is the account's own identity: the outbox hands sendMessage the loaded account row.
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: accountId, email: 'me@x.com' }),
      store,
      message
    )
    expect(pending() + sending() + failed()).toBe(0) // nothing left queued
    expect(last()).toEqual({ queued: 0, sending: 0, failed: 0 })
    expect(timers).toHaveLength(0) // a clean send arms no retry
  })
})

describe('enqueueAndSend — offline / transient', () => {
  it('keeps the message queued, arms a base-interval retry, and reports "queued"', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('transient', 'offline'))
    const result = await outbox.enqueueAndSend(accountId, message)

    expect(result).toEqual({ ok: true, queued: true })
    expect(pending()).toBe(1)
    const row = dao.outbox.listByStatus('pending')[0]
    expect(row.attempts).toBe(1)
    expect(row.last_error).toBe('offline')
    expect(timers).toHaveLength(1)
    expect(timers[0].ms).toBe(5_000) // base backoff
    expect(last()).toEqual({ queued: 1, sending: 0, failed: 0 })
  })
})

describe('enqueueAndSend — hard failure (drops the row, no retry)', () => {
  it('surfaces an auth failure and leaves nothing queued (the composer keeps the draft)', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('auth', 'bad credentials'))
    const result = await outbox.enqueueAndSend(accountId, message)

    expect(result).toEqual({ ok: false, kind: 'auth', message: 'bad credentials' })
    expect(pending() + sending() + failed()).toBe(0)
    expect(timers).toHaveLength(0)
  })

  it('surfaces a permanent rejection and leaves nothing queued', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('permanent', 'no such user'))
    expect(await outbox.enqueueAndSend(accountId, message)).toEqual({
      ok: false,
      kind: 'permanent',
      message: 'no such user'
    })
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('classifies an unexpected (non-transport) throw as permanent', async () => {
    sendMessage.mockRejectedValueOnce(new Error('kaboom'))
    expect(await outbox.enqueueAndSend(accountId, message)).toEqual({
      ok: false,
      kind: 'permanent',
      message: 'kaboom'
    })
  })
})

describe('enqueueAndSend — unknown account', () => {
  it('fails without persisting or sending', async () => {
    const result = await outbox.enqueueAndSend(999, message)
    expect(result).toEqual({ ok: false, kind: 'permanent', message: 'Unknown account 999' })
    expect(sendMessage).not.toHaveBeenCalled()
    expect(pending() + sending() + failed()).toBe(0)
  })
})

describe('drain — replay of queued mail', () => {
  it('delivers a queued row on a later drain, round-tripping the stored payload', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('transient', 'offline'))
    await outbox.enqueueAndSend(accountId, message) // → queued
    expect(pending()).toBe(1)

    sendMessage.mockResolvedValue(sent) // connectivity back
    await outbox.drain()

    expect(pending()).toBe(0) // delivered and removed
    // The retried send used the message rebuilt from the JSON payload — same content as composed.
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: accountId }),
      store,
      message
    )
  })

  it('is a no-op on an empty queue', async () => {
    await outbox.drain()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(timers).toHaveLength(0)
  })
})

describe('drain — retry backoff and give-up', () => {
  it('doubles the backoff each retry, then fails the message at the attempt cap', async () => {
    sendMessage.mockRejectedValue(new SendError('transient', 'still offline'))
    await outbox.enqueueAndSend(accountId, message) // attempt 1 → queued, timer @5s

    // Fire each armed retry in turn; every attempt fails, so the wait doubles until the cap.
    await timers[0].fn() // attempt 2 → timer @10s
    await timers[1].fn() // attempt 3 → timer @20s
    await timers[2].fn() // attempt 4 → timer @40s
    await timers[3].fn() // attempt 5 → hits MAX_SEND_ATTEMPTS → failed (no further timer)

    expect(timers.map((t) => t.ms)).toEqual([5_000, 10_000, 20_000, 40_000])
    expect(pending()).toBe(0)
    expect(failed()).toBe(1)
    expect(dao.outbox.listByStatus('failed')[0].attempts).toBe(5)
    expect(last()).toEqual({ queued: 0, sending: 0, failed: 1 })
  })
})

describe('drain — resetBackoff on reconnect', () => {
  it('restarts the exponential wait from the base interval', async () => {
    sendMessage.mockRejectedValue(new SendError('transient', 'offline'))
    await outbox.enqueueAndSend(accountId, message) // timer[0] @5s, backoff now escalated

    // A reconnect drain resets the backoff; the pending timer is still armed so it doesn't re-arm.
    await outbox.drain({ resetBackoff: true })

    await timers[0].fn() // the next arm should use the reset base, not the escalated value
    expect(timers[1].ms).toBe(5_000)
  })
})

describe('startup recovery', () => {
  it('resets rows stuck in "sending" (a crash mid-send) back to "pending" so they replay', () => {
    const id = dao.outbox.create({
      account_id: accountId,
      type: 'send',
      payload: JSON.stringify(message),
      status: 'sending'
    })
    makeOutbox() // construction runs the recovery sweep
    expect(dao.outbox.get(id)?.status).toBe('pending')
  })
})

describe('flag ops (#32) — a second queue type over the same engine', () => {
  const change = { folder: 'INBOX', uid: 7, add: ['\\Seen'], remove: [] }
  const seedFlag = (payload: unknown = change): number =>
    dao.outbox.create({
      account_id: accountId,
      type: 'flag',
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
      status: 'pending'
    })

  it('drains a queued flag row: runs the injected IMAP STORE and removes it', async () => {
    seedFlag()
    await outbox.drain()

    expect(applyFlags).toHaveBeenCalledWith(accountId, change)
    expect(sendMessage).not.toHaveBeenCalled() // a flag row never touches the SMTP path
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('retries a failing flag change with backoff, then DROPS it (never `failed`) at the cap', async () => {
    applyFlags.mockRejectedValue(new Error('offline'))
    seedFlag()

    await outbox.drain() // attempt 1 → pending, timer @5s
    await timers[0].fn() // 2 → @10s
    await timers[1].fn() // 3 → @20s
    await timers[2].fn() // 4 → @40s
    await timers[3].fn() // 5 → hits the cap → dropped (the #83 sweep reconciles)

    expect(timers.map((t) => t.ms)).toEqual([5_000, 10_000, 20_000, 40_000])
    // Best-effort: a given-up flag leaves NO row — it never inflates the `failed` (error) count.
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('drops (does not fail) a flag row with a corrupt payload', async () => {
    seedFlag('not json')
    await outbox.drain()

    expect(applyFlags).not.toHaveBeenCalled()
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('enqueueFlag persists the change and kicks an immediate delivery', async () => {
    outbox.enqueueFlag(accountId, change)
    // The kicked drain reaches applyFlags synchronously (its call precedes the first await).
    expect(applyFlags).toHaveBeenCalledWith(accountId, change)
    // Let the in-flight drain (from enqueueFlag's own kick) settle past its awaits, then it's gone.
    await new Promise((r) => setTimeout(r, 0))
    expect(pending() + sending() + failed()).toBe(0)
  })
})

describe('label ops (#35) — Gmail X-GM-LABELS over the same engine', () => {
  const change = { folder: 'INBOX', uid: 7, add: ['Work'], remove: [] }
  const seedLabel = (payload: unknown = change): number =>
    dao.outbox.create({
      account_id: accountId,
      type: 'label',
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
      status: 'pending'
    })

  it('drains a queued label row: runs the injected X-GM-LABELS STORE and removes it', async () => {
    seedLabel()
    await outbox.drain()

    expect(applyLabels).toHaveBeenCalledWith(accountId, change)
    expect(sendMessage).not.toHaveBeenCalled() // a label row never touches the SMTP path
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('retries a failing label change with backoff, then DROPS it (never `failed`) at the cap', async () => {
    applyLabels.mockRejectedValue(new Error('offline'))
    seedLabel()

    await outbox.drain() // attempt 1 → pending, timer @5s
    await timers[0].fn() // 2 → @10s
    await timers[1].fn() // 3 → @20s
    await timers[2].fn() // 4 → @40s
    await timers[3].fn() // 5 → hits the cap → dropped (the #83 sweep reconciles labels)

    expect(timers.map((t) => t.ms)).toEqual([5_000, 10_000, 20_000, 40_000])
    // Best-effort like a flag: a given-up label leaves NO row — it never inflates the `failed` count.
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('drops (does not fail) a label row with a corrupt payload', async () => {
    seedLabel('not json')
    await outbox.drain()

    expect(applyLabels).not.toHaveBeenCalled()
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('enqueueLabel persists the change and kicks an immediate delivery', async () => {
    outbox.enqueueLabel(accountId, change)
    expect(applyLabels).toHaveBeenCalledWith(accountId, change)
    await new Promise((r) => setTimeout(r, 0))
    expect(pending() + sending() + failed()).toBe(0)
  })
})

describe('move ops (#32) — delete/archive over the same engine', () => {
  const change = { sourceFolder: 'INBOX', uid: 7, targetFolder: '[Gmail]/Trash' }
  const seedMove = (payload: unknown = change): number =>
    dao.outbox.create({
      account_id: accountId,
      type: 'move',
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
      status: 'pending'
    })

  it('drains a queued move: runs the injected IMAP MOVE and removes it', async () => {
    seedMove()
    await outbox.drain()

    expect(applyMove).toHaveBeenCalledWith(accountId, change)
    expect(sendMessage).not.toHaveBeenCalled() // a move never touches the SMTP path
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('retries a failing move with backoff, then DROPS it (never `failed`) at the cap', async () => {
    applyMove.mockRejectedValue(new Error('offline'))
    seedMove()

    await outbox.drain() // attempt 1 → pending, timer @5s
    await timers[0].fn() // 2 → @10s
    await timers[1].fn() // 3 → @20s
    await timers[2].fn() // 4 → @40s
    await timers[3].fn() // 5 → hits the cap → dropped (the sweep reconciles source/destination)

    expect(timers.map((t) => t.ms)).toEqual([5_000, 10_000, 20_000, 40_000])
    // Best-effort like a flag: a given-up move leaves NO row — it never inflates the `failed` count.
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('drops (does not fail) a move row with a corrupt payload', async () => {
    seedMove('not json')
    await outbox.drain()

    expect(applyMove).not.toHaveBeenCalled()
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('enqueueMove persists the change and kicks an immediate delivery', async () => {
    outbox.enqueueMove(accountId, change)
    expect(applyMove).toHaveBeenCalledWith(accountId, change)
    await new Promise((r) => setTimeout(r, 0))
    expect(pending() + sending() + failed()).toBe(0)
  })

  it('round-trips a cross-account change (targetAccountId) verbatim to applyMove (#32.3)', async () => {
    // The engine is oblivious to same- vs cross-account — it JSON round-trips the change and hands
    // the whole thing to applyMove, which is where the copy-then-delete path is chosen.
    const crossChange = { sourceFolder: 'INBOX', uid: 9, targetFolder: 'INBOX', targetAccountId: 2 }
    seedMove(crossChange)
    await outbox.drain()

    expect(applyMove).toHaveBeenCalledWith(accountId, crossChange)
    expect(pending() + sending() + failed()).toBe(0)
  })
})

describe('scheduled send (#37)', () => {
  const scheduled = (): number => dao.outbox.listByStatus('scheduled').length

  it('queues for later without sending, and stays out of a drain', async () => {
    const id = outbox.scheduleSend(accountId, message, NOW + HOUR)

    expect(id).toBeGreaterThan(0)
    expect(scheduled()).toBe(1)
    expect(sendMessage).not.toHaveBeenCalled()

    await outbox.drain()
    // The whole point of the `scheduled` status: drain can't see it, so it neither sends it early
    // nor arms a backoff retry for a message that isn't due for an hour.
    expect(sendMessage).not.toHaveBeenCalled()
    expect(timers).toHaveLength(0)
    expect(scheduled()).toBe(1)
  })

  it('never counts toward the outbox indicator while it waits', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('transient', 'offline'))
    await outbox.enqueueAndSend(accountId, message) // one genuinely unsent message
    expect(last()).toEqual({ queued: 1, sending: 0, failed: 0 })

    const before = counts.length
    outbox.scheduleSend(accountId, message, NOW + HOUR)

    // Unchanged, and no push at all: a message deliberately parked for tomorrow is not "unsent
    // mail" needing attention, so the indicator has nothing to say about it.
    expect(counts).toHaveLength(before)
    expect(last()).toEqual({ queued: 1, sending: 0, failed: 0 })
  })

  it('refuses a past, present or non-finite time', () => {
    expect(outbox.scheduleSend(accountId, message, NOW - 1)).toBeNull()
    expect(outbox.scheduleSend(accountId, message, NOW)).toBeNull()
    expect(outbox.scheduleSend(accountId, message, Number.NaN)).toBeNull()
    expect(scheduled()).toBe(0)
  })

  it('refuses an unknown account', () => {
    expect(outbox.scheduleSend(9999, message, NOW + HOUR)).toBeNull()
    expect(scheduled()).toBe(0)
  })

  it('sends it once the time arrives, through the normal delivery path', async () => {
    outbox.scheduleSend(accountId, message, NOW + HOUR)

    clock = NOW + HOUR // exactly due — the boundary counts as due
    expect(await outbox.sweepScheduled()).toBe(1)

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: accountId }),
      store,
      message
    )
    expect(scheduled() + pending() + sending() + failed()).toBe(0) // delivered and gone
  })

  it('leaves a message that is not due yet alone', async () => {
    outbox.scheduleSend(accountId, message, NOW + 2 * HOUR)

    clock = NOW + HOUR
    expect(await outbox.sweepScheduled()).toBe(0)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(scheduled()).toBe(1)
  })

  it('catches up on a send that came due while the app was closed', async () => {
    outbox.scheduleSend(accountId, message, NOW + HOUR)

    // A fresh outbox over the same database — the restart case. The row is still `scheduled`
    // (the startup `sending` → `pending` recovery must not touch it), so the first sweep sends it.
    clock = NOW + 5 * HOUR
    const restarted = makeOutbox()
    expect(scheduled()).toBe(1)
    expect(await restarted.sweepScheduled()).toBe(1)
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('falls back to the retry queue when the due send fails transiently', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('transient', 'offline'))
    outbox.scheduleSend(accountId, message, NOW + HOUR)

    clock = NOW + HOUR
    await outbox.sweepScheduled()

    // Released into the normal path, so an offline moment is just a retry — not a lost send.
    expect(pending()).toBe(1)
    expect(timers).toHaveLength(1)
    expect(last()).toEqual({ queued: 1, sending: 0, failed: 0 })
  })

  it('lists what is waiting, soonest first, with the message intact', () => {
    const later = outbox.scheduleSend(accountId, { ...message, subject: 'later' }, NOW + 5 * HOUR)
    const sooner = outbox.scheduleSend(accountId, { ...message, subject: 'sooner' }, NOW + HOUR)

    const list = outbox.listScheduled()
    expect(list.map((s) => s.id)).toEqual([sooner, later])
    expect(list[0]).toMatchObject({ accountId, sendAt: NOW + HOUR })
    expect(list[0].message.subject).toBe('sooner')
  })

  it('cancels a scheduled message and hands its content back for editing', () => {
    const id = outbox.scheduleSend(accountId, message, NOW + HOUR)!

    const cancelled = outbox.cancelScheduled(id)
    expect(cancelled).toMatchObject({ id, accountId, sendAt: NOW + HOUR })
    expect(cancelled?.message).toEqual(message)
    expect(outbox.listScheduled()).toEqual([])
    expect(scheduled()).toBe(0)
  })

  it('refuses to cancel once the message has been released for delivery', async () => {
    sendMessage.mockRejectedValueOnce(new SendError('transient', 'offline'))
    const id = outbox.scheduleSend(accountId, message, NOW + HOUR)!
    clock = NOW + HOUR
    await outbox.sweepScheduled() // now `pending`, possibly in flight

    expect(outbox.cancelScheduled(id)).toBeNull() // too late — "cancelled" would be a lie
    expect(pending()).toBe(1)
  })

  it('returns null when cancelling an unknown id', () => {
    expect(outbox.cancelScheduled(9999)).toBeNull()
  })
})
