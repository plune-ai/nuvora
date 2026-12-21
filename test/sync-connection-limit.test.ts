import { describe, expect, it } from 'vitest'

import { createConnectionLimiter } from '../src/main/sync/connection-limit'

// A per-account connection semaphore: acquire returns a release fn (or null if the caller
// aborts while queued). These exercise the cap / wait / FIFO / abort / per-account edges with
// no IMAP — the manager wires it around every openImap so overlap can't trip a provider cap.

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('createConnectionLimiter', () => {
  it('grants permits immediately up to the per-account cap', async () => {
    const limiter = createConnectionLimiter(2)
    const { signal } = new AbortController()
    expect(await limiter.acquire(1, signal)).toBeTypeOf('function')
    expect(await limiter.acquire(1, signal)).toBeTypeOf('function')
  })

  it('makes the next acquire wait at the cap, then a release grants it', async () => {
    const limiter = createConnectionLimiter(1)
    const { signal } = new AbortController()
    const first = await limiter.acquire(1, signal)

    let second: (() => void) | null | undefined
    void limiter.acquire(1, signal).then((r) => (second = r))
    await tick()
    expect(second).toBeUndefined() // still queued — the one slot is taken

    first!() // release it
    await tick()
    expect(second).toBeTypeOf('function') // the waiter was granted the freed slot
  })

  it('grants queued waiters in FIFO order', async () => {
    const limiter = createConnectionLimiter(1)
    const { signal } = new AbortController()
    const held = await limiter.acquire(1, signal)

    const order: number[] = []
    void limiter.acquire(1, signal).then((r) => {
      order.push(1)
      r?.() // release to let the next waiter through
    })
    void limiter.acquire(1, signal).then((r) => {
      order.push(2)
      r?.()
    })
    await tick()
    expect(order).toEqual([]) // both queued behind the held permit

    held!()
    await tick()
    expect(order).toEqual([1, 2]) // granted in the order they queued
  })

  it('a caller that aborts while queued resolves null and holds no slot', async () => {
    const limiter = createConnectionLimiter(1)
    const holder = new AbortController()
    const first = await limiter.acquire(1, holder.signal)

    const waiter = new AbortController()
    let waiterResult: (() => void) | null | undefined
    void limiter.acquire(1, waiter.signal).then((r) => (waiterResult = r))
    await tick()
    expect(waiterResult).toBeUndefined() // queued

    waiter.abort() // give up before a slot frees
    await tick()
    expect(waiterResult).toBeNull() // got null, not a permit

    // the abandoned waiter left no ghost slot: a fresh acquire still waits for `first`,
    // and is granted cleanly once it releases
    let next: (() => void) | null | undefined
    void limiter.acquire(1, new AbortController().signal).then((r) => (next = r))
    await tick()
    expect(next).toBeUndefined()
    first!()
    await tick()
    expect(next).toBeTypeOf('function')
  })

  it('release is idempotent — a double release frees only one slot', async () => {
    const limiter = createConnectionLimiter(1)
    const { signal } = new AbortController()
    const first = await limiter.acquire(1, signal)
    first!()
    first!() // must be a no-op, not a second free slot

    expect(await limiter.acquire(1, signal)).toBeTypeOf('function') // the one real slot
    let extra: (() => void) | null | undefined
    void limiter.acquire(1, signal).then((r) => (extra = r))
    await tick()
    expect(extra).toBeUndefined() // still capped at 1 — the double release did not leak
  })

  it('caps each account independently', async () => {
    const limiter = createConnectionLimiter(1)
    const { signal } = new AbortController()
    expect(await limiter.acquire(1, signal)).toBeTypeOf('function')
    expect(await limiter.acquire(2, signal)).toBeTypeOf('function') // account 2 has its own slot

    let more1: (() => void) | null | undefined
    void limiter.acquire(1, signal).then((r) => (more1 = r))
    await tick()
    expect(more1).toBeUndefined() // account 1 is still at its own cap
  })

  it('returns null at once for an already-aborted signal', async () => {
    const limiter = createConnectionLimiter(2)
    const ac = new AbortController()
    ac.abort()
    expect(await limiter.acquire(1, ac.signal)).toBeNull()
  })
})
