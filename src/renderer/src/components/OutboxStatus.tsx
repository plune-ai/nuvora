import { useState } from 'react'
import { IpcChannel, type OutboxCounts } from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import { outboxStatus } from '../inbox/outbox-status'
import './outbox-status.css'

/**
 * Outbox indicator (#31) — the sole consumer of the `outbox:changed` push.
 *
 * A small pill under the sync-state pill that surfaces unsent mail: `queued` while messages wait
 * for connectivity, `sending` while one is going out, `error` when a queued message gave up. It
 * hides entirely when the queue is empty and healthy, so a message queued offline leaves a visible
 * trace after the composer closes without adding chrome the rest of the time.
 */
function OutboxStatus(): React.JSX.Element | null {
  const [counts, setCounts] = useState<OutboxCounts>({ queued: 0, sending: 0, failed: 0 })
  useIpcEvent(IpcChannel.OutboxChanged, setCounts)

  const status = outboxStatus(counts)
  if (!status) return null // empty, healthy queue → no pill

  return (
    <div
      className={`outbox-status outbox-status--${status.state}`}
      role="status"
      aria-live="polite"
      title={status.label}
    >
      <span className="outbox-status__dot" aria-hidden="true" />
      <span className="outbox-status__label">{status.label}</span>
    </div>
  )
}

export default OutboxStatus
