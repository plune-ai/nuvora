import { useEffect, useRef } from 'react'

export interface ContextMenuItem {
  label: string
  onClick: () => void
  /** Destructive actions (Delete) render in red. */
  danger?: boolean
}

interface ContextMenuProps {
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
}

/** Rough menu box used only to keep it on-screen near a viewport edge. */
const ITEM_HEIGHT = 32
const MENU_WIDTH = 200

/**
 * A right-click menu for the inbox rows (#32.4). Rendered `position: fixed` at the click point so it
 * draws over the virtualized feed's `overflow` container (a menu positioned inside it would clip) —
 * the same reason 32.3's move picker uses a native `<select>`. Dismisses on Escape or any click/
 * right-click outside it; each item closes the menu after acting. Clamped to the viewport so a click
 * near the bottom/right edge doesn't push it off-screen.
 */
function ContextMenu({ x, y, items, onClose }: ContextMenuProps): React.JSX.Element {
  const ref = useRef<HTMLUListElement>(null)

  useEffect(() => {
    const onPointerDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    // `mousedown` (not click) so the menu closes before a fresh right-click opens the next one, and
    // `contextmenu` so a right-click elsewhere dismisses rather than stacking menus.
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('contextmenu', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('contextmenu', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const left = Math.min(x, window.innerWidth - MENU_WIDTH)
  const top = Math.min(y, window.innerHeight - (items.length * ITEM_HEIGHT + 8))

  return (
    <ul
      ref={ref}
      className="inbox-ctxmenu"
      role="menu"
      style={{ left: Math.max(0, left), top: Math.max(0, top), width: MENU_WIDTH }}
    >
      {items.map((item) => (
        <li key={item.label} role="none">
          <button
            type="button"
            role="menuitem"
            className={`inbox-ctxmenu__item${item.danger ? ' inbox-ctxmenu__item--danger' : ''}`}
            onClick={() => {
              item.onClick()
              onClose()
            }}
          >
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  )
}

export default ContextMenu
