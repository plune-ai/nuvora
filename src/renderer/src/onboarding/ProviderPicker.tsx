import Icon from '../inbox/icons'
import { PROVIDERS, type ProviderId, type ProviderMark } from './provider-actions'

function Mark({ mark }: { mark: ProviderMark }): React.JSX.Element {
  return (
    <span className="provider-row__mark" aria-hidden="true">
      {'icon' in mark ? <Icon name={mark.icon} size={18} /> : mark.letter}
    </span>
  )
}

/**
 * The list of provider rows. The whole row is the button — one target, one label —
 * and the screen's heading, privacy callout and status lines belong to the shell
 * above it, which is also what the "Add account…" reuse renders.
 */
function ProviderPicker({
  onSelect,
  busy = false
}: {
  onSelect: (id: ProviderId) => void
  /** A sign-in is already running; keep a second click from opening a second window. */
  busy?: boolean
}): React.JSX.Element {
  return (
    <ul className="provider-list">
      {PROVIDERS.map((p) => (
        <li key={p.id}>
          {p.enabled ? (
            <button
              type="button"
              className="provider-row"
              disabled={busy}
              onClick={() => onSelect(p.id)}
            >
              <Mark mark={p.mark} />
              <span className="provider-row__text">
                <span className="provider-row__label">{p.label}</span>
                <span className="provider-row__hint">{p.hint}</span>
              </span>
              <span className="provider-row__chevron" aria-hidden="true">
                <Icon name="chevronRight" size={16} />
              </span>
            </button>
          ) : (
            // Not a disabled button: there is nothing to press yet, and a dashed row
            // that says "not yet" reads as a plan rather than as something broken.
            <div className="provider-row provider-row--later">
              <Mark mark={p.mark} />
              <span className="provider-row__text">
                <span className="provider-row__label">{p.label}</span>
                <span className="provider-row__hint">{p.hint}</span>
              </span>
              <span className="provider-row__later">Not yet</span>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

export default ProviderPicker
