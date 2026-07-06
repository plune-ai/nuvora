import type { OutboxCounts } from '@shared/ipc'

/**
 * Pure roll-up of the outbox counts (#31) into the single indicator the `OutboxStatus` pill shows.
 * The component is untested glue (Vitest has no DOM here), so the state/label choice lives here.
 *
 * Priority is by urgency — a hard `error` outranks an in-flight `sending`, which outranks a waiting
 * `queued`. An empty, healthy queue returns `null` so the pill hides entirely (no "0 queued" noise).
 */
export interface OutboxStatus {
  state: 'sending' | 'queued' | 'error'
  label: string
}

export function outboxStatus(counts: OutboxCounts): OutboxStatus | null {
  if (counts.failed > 0) {
    return { state: 'error', label: plural(counts.failed, 'failed to send') }
  }
  if (counts.sending > 0) return { state: 'sending', label: 'Sending…' }
  if (counts.queued > 0) return { state: 'queued', label: plural(counts.queued, 'queued') }
  return null
}

/** `1 queued` / `3 queued` — the count with its (already suffix-shaped) noun phrase. */
function plural(n: number, suffix: string): string {
  return `${n} ${suffix}`
}
