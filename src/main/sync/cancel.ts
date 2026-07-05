/**
 * Shared cancellation primitive for the sync passes (#82/#83).
 *
 * Both the initial-sync orchestrator (`engine.ts`) and the incremental catch-up
 * (`incremental.ts`) abort at fetch/folder boundaries; keeping the error + guard here
 * lets them share it without an engine↔incremental import cycle. `engine` re-exports
 * `SyncCancelledError`, so existing callers keep importing it from there.
 */

/** Thrown by a sync pass when its AbortSignal fires — a clean stop, not a failure. */
export class SyncCancelledError extends Error {
  constructor() {
    super('sync cancelled')
    this.name = 'SyncCancelledError'
  }
}

/** Throw {@link SyncCancelledError} when `signal` is already aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SyncCancelledError()
}
