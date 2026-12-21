import { useEffect, useRef } from 'react'
import type { IntegrationSummary } from '@shared/ipc'
import Icon from './icons'
import { isIconName } from './icon-shapes'

/**
 * The integration panel (#43): a placeholder box that reserves space for an embedded view.
 *
 * The view itself is a `WebContentsView` living in the **main** process — it is not part of the
 * React tree and can't be, since the whole point is that the embedded page runs outside the app's
 * renderer. So this component's job is to measure where the panel is and tell main, then get out of
 * the way. Nothing renders inside the box; the native view is layered over it.
 *
 * Bounds are re-sent whenever the box moves or resizes (`ResizeObserver`, plus window resize),
 * because the native view has no relationship to CSS layout and would otherwise stay where it was.
 */

export interface IntegrationPanelProps {
  integration: IntegrationSummary
  onClose: () => void
}

function IntegrationPanel({ integration, onClose }: IntegrationPanelProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    const report = (first: boolean): void => {
      const box = el.getBoundingClientRect()
      const bounds = { x: box.x, y: box.y, width: box.width, height: box.height }
      const call = first
        ? window.mailAPI.showIntegration(integration.id, bounds)
        : window.mailAPI.setIntegrationBounds(bounds)
      call.catch((e) => console.error('[integrations] bounds update failed:', e))
    }

    report(true)
    // The native view doesn't follow CSS layout, so every geometry change has to be pushed.
    const onGeometryChange = (): void => report(false)
    const observer = new ResizeObserver(onGeometryChange)
    observer.observe(el)
    // A window resize can move the panel without changing its size (the sidebar is fixed-width),
    // which ResizeObserver alone wouldn't see.
    window.addEventListener('resize', onGeometryChange)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onGeometryChange)
      // Hide, don't unload: switching away from an integration shouldn't reload a chat app. The
      // host evicts the least recently used one once too many are loaded.
      window.mailAPI.hideIntegration().catch((e) => console.error('[integrations] hide failed:', e))
    }
  }, [integration.id])

  return (
    <section className="integration" aria-label={integration.name}>
      <header className="integration__header">
        <span className="integration__icon" aria-hidden="true">
          {isIconName(integration.icon) ? (
            <Icon name={integration.icon} className="integration__icon-svg" />
          ) : (
            integration.icon
          )}
        </span>
        <span className="integration__name">{integration.name}</span>
        {integration.permissions.length > 0 ? (
          <span className="integration__permissions">
            can use: {integration.permissions.join(', ')}
          </span>
        ) : null}
        <button
          type="button"
          className="integration__unload"
          // Unload frees the embedded process; the panel stays open and reloads on next show.
          onClick={() =>
            window.mailAPI
              .unloadIntegration(integration.id)
              .catch((e) => console.error('[integrations] unload failed:', e))
          }
        >
          Unload
        </button>
        <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </header>
      {/* The embedded view is layered over this box by the main process; it stays empty. */}
      <div className="integration__surface" ref={ref} />
    </section>
  )
}

export default IntegrationPanel
