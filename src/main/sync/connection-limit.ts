/**
 * Per-account IMAP connection limiter (#86).
 *
 * Caps how many connections one account may hold open at once, so overlapping sweep /
 * IDLE-watch / reconnect never trips the provider's per-account connection cap (Gmail
 * allows ~15, iCloud and others fewer). A held permit maps to one live connection:
 * acquire before opening, release on logout. It **waits** at the cap rather than
 * rejecting — a sweep must never fail merely because the watch is holding a slot — and a
 * caller that aborts while queued gets `null` back and simply skips opening.
 *
 * ponytail: one conservative global cap, not a per-provider table — we open at most a
 * handful of connections per account and every provider allows more. Add a per-provider
 * map only if we ever hold many connections per account (e.g. per-folder IDLE).
 */
export interface ConnectionLimiter {
  /**
   * Acquire a connection permit for an account. Resolves with a `release` fn once a slot is
   * free (immediately if under the cap), or with `null` if `signal` aborts while queued.
   * `release` is idempotent; call it once the connection is logged out.
   */
  acquire(accountId: number, signal: AbortSignal): Promise<(() => void) | null>
}

export function createConnectionLimiter(maxPerAccount: number): ConnectionLimiter {
  // Live permits per account, and the FIFO queue of callers waiting for one.
  const active = new Map<number, number>()
  const waiters = new Map<number, Array<() => void>>()

  const acquire = (accountId: number, signal: AbortSignal): Promise<(() => void) | null> => {
    if (signal.aborted) return Promise.resolve(null)

    let released = false
    const release = (): void => {
      if (released) return // idempotent: a double logout/close path must not free two slots
      released = true
      active.set(accountId, (active.get(accountId) ?? 1) - 1)
      // Hand the freed slot straight to the next waiter (it re-increments `active`).
      const next = waiters.get(accountId)?.shift()
      if (next) next()
    }

    const current = active.get(accountId) ?? 0
    if (current < maxPerAccount) {
      active.set(accountId, current + 1)
      return Promise.resolve(release)
    }

    // At the cap — queue until a peer releases, or bail if this caller aborts first.
    return new Promise((resolve) => {
      const grant = (): void => {
        signal.removeEventListener('abort', onAbort)
        active.set(accountId, (active.get(accountId) ?? 0) + 1)
        resolve(release)
      }
      const onAbort = (): void => {
        const queue = waiters.get(accountId)
        const i = queue ? queue.indexOf(grant) : -1
        if (i !== -1) queue!.splice(i, 1) // drop from the queue so it holds no slot
        resolve(null)
      }
      const queue = waiters.get(accountId) ?? []
      queue.push(grant)
      waiters.set(accountId, queue)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  return { acquire }
}
