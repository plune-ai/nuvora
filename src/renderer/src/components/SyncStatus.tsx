import { useState } from 'react'
import { IpcChannel, type ConnectionStateEvent } from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import './sync-status.css'

/**
 * Global sync-state indicator (#86) — the sole consumer of the `sync:connection` push.
 *
 * The sync manager rolls every account's sweep + push-connection health into one tri-state;
 * this shows it as a small always-present pill: `idle` (at rest), `syncing` (a sweep is in
 * flight), or `error` (the last sweep or connection failed and hasn't recovered). It sits apart
 * from the per-account {@link SyncProgress} banner, which carries the folder-by-folder detail.
 */
const LABELS: Record<ConnectionStateEvent['state'], string> = {
  idle: 'Idle',
  syncing: 'Syncing…',
  error: 'Sync error'
}

function SyncStatus(): React.JSX.Element {
  // Defaults to idle; the manager pushes a fresh state on the first sweep / connection change.
  const [conn, setConn] = useState<ConnectionStateEvent>({ state: 'idle' })
  useIpcEvent(IpcChannel.SyncConnection, setConn)

  return (
    <div
      className={`sync-status sync-status--${conn.state}`}
      role="status"
      aria-live="polite"
      title={conn.detail ?? LABELS[conn.state]}
    >
      <span className="sync-status__dot" aria-hidden="true" />
      <span className="sync-status__label">{LABELS[conn.state]}</span>
    </div>
  )
}

export default SyncStatus
