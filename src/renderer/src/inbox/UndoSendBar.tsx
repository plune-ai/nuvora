import { useEffect, useState } from 'react'
import { formatUndoCountdown } from './undo-send'

/**
 * The undo-send snackbar (#225): counts down the grace window and offers Undo.
 * Rendered by the inbox while a scheduled undo-send exists; the deadline was
 * captured in the event that scheduled the send (never in render). Expiry is the
 * parent's business — when the clock runs past the deadline this simply renders
 * nothing, and the ordinary outbox indicator takes over from there.
 */
function UndoSendBar({
  deadline,
  onUndo
}: {
  deadline: number
  onUndo: () => void
}): React.JSX.Element | null {
  // The remaining time ticks on a short interval; a tick past the deadline unmounts
  // the bar by rendering null. The interval — not a per-second aligned timer — is
  // deliberate: the label is derived from the deadline, so drift doesn't matter.
  const [left, setLeft] = useState(() => deadline - Date.now())

  useEffect(() => {
    const timer = setInterval(() => setLeft(deadline - Date.now()), 250)
    return () => clearInterval(timer)
  }, [deadline])

  if (left <= 0) return null

  return (
    <div className="undo-bar" role="status" aria-live="polite">
      <span className="undo-bar__label">{formatUndoCountdown(left)}</span>
      <button type="button" className="undo-bar__btn" onClick={onUndo}>
        Undo
      </button>
    </div>
  )
}

export default UndoSendBar
