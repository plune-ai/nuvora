import { useCallback, useState } from 'react'
import { IpcChannel, type SyncProgressEvent } from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import './sync-progress.css'

/**
 * Global initial-sync indicator (#82) — the first consumer of the #89 push pipe.
 *
 * Subscribes to `sync:progress` and shows one compact banner row per actively-syncing
 * account: current folder, folder X of Y, messages stored so far, and a Cancel button
 * (fires `sync:cancel`). An account drops off on its terminal `done` event — whether it
 * finished, was cancelled, or failed — so a stuck row can't linger. Renders nothing when
 * no sync is in flight.
 */
function SyncProgress(): React.JSX.Element | null {
  const [byAccount, setByAccount] = useState<Record<number, SyncProgressEvent>>({})

  const onProgress = useCallback((p: SyncProgressEvent): void => {
    setByAccount((prev) => {
      const next = { ...prev }
      if (p.done) delete next[p.accountId]
      else next[p.accountId] = p
      return next
    })
  }, [])
  // High-frequency channel (one event per committed page) — coalesce to ~10/s; the
  // terminal `done` is the latest payload, so throttle's trailing edge still clears the row.
  useIpcEvent(IpcChannel.SyncProgress, onProgress, { throttleMs: 100 })

  const active = Object.values(byAccount)
  if (active.length === 0) return null

  return (
    <div className="sync-progress" role="status" aria-live="polite">
      {active.map((p) => (
        <div key={p.accountId} className="sync-progress__row">
          <span className="sync-progress__spinner" aria-hidden="true" />
          <span className="sync-progress__label">
            Syncing{p.folder ? ` ${p.folder}` : ''} · folder {p.folderIndex}/{p.folderCount} ·{' '}
            {p.stored} messages
          </span>
          <button
            type="button"
            className="sync-progress__cancel"
            onClick={() => void window.mailAPI.cancelSync(p.accountId)}
          >
            Cancel
          </button>
        </div>
      ))}
    </div>
  )
}

export default SyncProgress
