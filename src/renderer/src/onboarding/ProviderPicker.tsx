import { PROVIDERS, type ProviderId } from './provider-actions'

/** The "Choose account to add" screen — a list of provider rows. */
function ProviderPicker({ onSelect }: { onSelect: (id: ProviderId) => void }): React.JSX.Element {
  return (
    <div className="provider-picker">
      <h1>Choose account to add</h1>
      <ul className="provider-list">
        {PROVIDERS.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="provider-row"
              disabled={!p.enabled}
              onClick={() => onSelect(p.id)}
            >
              <span className="provider-label">{p.label}</span>
              {p.enabled ? (
                <span className="provider-chevron" aria-hidden="true">
                  ›
                </span>
              ) : (
                <span className="provider-soon">coming soon</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default ProviderPicker
