/**
 * Leading + trailing throttle for high-frequency push events (sync progress, bulk
 * flag changes) so a burst can't overwhelm React re-renders.
 *
 * The first call fires immediately (leading edge); further calls within `ms` are
 * coalesced and, when the window closes, the **most recent** args fire once (trailing
 * edge, latest wins). `cancel()` drops any pending trailing call — call it on unmount.
 *
 * ponytail: latest-wins is right for progress/state (you only care about the newest
 * value). A lossless "collect every event into a batch array" variant is a follow-up
 * if a channel ever needs every intermediate event delivered.
 */
export interface Throttled<A extends unknown[]> {
  (...args: A): void
  /** Drop any pending trailing invocation and reset the window. */
  cancel(): void
}

export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number): Throttled<A> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending: A | null = null

  const throttled = (...args: A): void => {
    if (timer) {
      // Inside the window — remember only the latest args for the trailing call.
      pending = args
      return
    }
    // Leading edge: fire now, then block for `ms`.
    fn(...args)
    timer = setTimeout(() => {
      timer = null
      if (pending) {
        const trailing = pending
        pending = null
        fn(...trailing)
      }
    }, ms)
  }

  const cancel = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    pending = null
  }

  return Object.assign(throttled, { cancel })
}
