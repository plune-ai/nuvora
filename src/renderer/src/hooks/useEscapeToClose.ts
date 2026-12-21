import { useEffect } from 'react'

/**
 * Close a modal on Escape (#96 a11y slice).
 *
 * Modals are the one interaction a keyboard user can't otherwise leave (the ✕ is
 * a pointer target), so every overlay takes this. `active` guards against closing
 * from a background state, and `enabled` lets a modal veto Escape while it holds
 * unsaved state behind an in-flight action (the composer passes `!busy`).
 */
export function useEscapeToClose(
  onClose: () => void,
  { active = true, enabled = true }: { active?: boolean; enabled?: boolean } = {}
): void {
  useEffect(() => {
    if (!active || !enabled) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, active, enabled])
}
