import { useState } from 'react'
import {
  ACTION_LABELS,
  bindKey,
  conflictFor,
  keyLabel,
  PRESETS,
  SHORTCUT_ACTIONS,
  type KeyMap,
  type ShortcutAction
} from './shortcuts'
import Icon from './icons'

/**
 * The keyboard cheat-sheet and scheme editor (#42), opened with `?`.
 *
 * One surface for both: the list of what every key does *is* the list of what to rebind, so
 * splitting them would mean maintaining the same table twice. Clicking a row's key arms capture —
 * the next keystroke becomes the binding — which is the only honest way to ask for a key, since a
 * text field would have the user type the *name* of a key rather than press it.
 */

export interface ShortcutHelpProps {
  keymap: KeyMap
  onChange: (keymap: KeyMap) => void
  onClose: () => void
}

function ShortcutHelp({ keymap, onChange, onClose }: ShortcutHelpProps): React.JSX.Element {
  /** The action whose next keystroke is being captured, or null. */
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const capture = (action: ShortcutAction, e: React.KeyboardEvent): void => {
    // Escape cancels; Tab must stay navigable, or capture would trap focus in the dialog.
    if (e.key === 'Escape' || e.key === 'Tab') {
      setCapturing(null)
      return
    }
    e.preventDefault()
    e.stopPropagation()
    const clash = conflictFor(keymap, e.key, action)
    onChange(bindKey(keymap, action, e.key))
    setCapturing(null)
    setNote(
      clash ? `${keyLabel(e.key)} was ${ACTION_LABELS[clash]} — that action is now unbound.` : null
    )
  }

  return (
    <div className="compose-overlay" role="presentation">
      <section
        className="compose rules"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
      >
        <header className="compose__header">
          <span className="compose__title">Keyboard shortcuts</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>

        <div className="rules__list-wrap">
          <div className="shortcuts__presets">
            <span className="rules__item-summary">Preset:</span>
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="inline-reply__template"
                onClick={() => {
                  onChange(preset.keymap)
                  setNote(`Switched to the ${preset.name} scheme.`)
                }}
              >
                {preset.name}
              </button>
            ))}
          </div>

          {note ? (
            <p className="rules__item-summary shortcuts__note" role="status">
              {note}
            </p>
          ) : null}

          <ul className="rules__list shortcuts__list">
            {SHORTCUT_ACTIONS.map((action) => (
              <li key={action} className="rules__item shortcuts__row">
                <span className="rules__item-body">
                  <span className="rules__item-name">{ACTION_LABELS[action]}</span>
                </span>
                <button
                  type="button"
                  className={`shortcuts__key${capturing === action ? ' shortcuts__key--capturing' : ''}`}
                  aria-label={`Change the key for ${ACTION_LABELS[action]}`}
                  onClick={() => {
                    setNote(null)
                    setCapturing(action)
                  }}
                  onKeyDown={(e) => {
                    if (capturing === action) capture(action, e)
                  }}
                >
                  {capturing === action ? 'Press a key…' : keyLabel(keymap[action])}
                </button>
              </li>
            ))}
          </ul>

          <footer className="compose__footer">
            <span className="rules__item-summary">
              Shortcuts are off while typing in a field or a dialog.
            </span>
            <span className="compose__spacer" />
            <button type="button" className="compose__cancel" onClick={onClose}>
              Close
            </button>
          </footer>
        </div>
      </section>
    </div>
  )
}

export default ShortcutHelp
