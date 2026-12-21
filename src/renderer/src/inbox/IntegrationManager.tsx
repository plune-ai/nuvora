import { useCallback, useEffect, useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import type { CatalogIntegration } from '@shared/ipc'
import { errorText } from './util'
import Icon from './icons'
import { isIconName } from './icon-shapes'

/**
 * The integration catalog manager (#44): every app the sidebar could show, enabled or not, plus a
 * form for adding one of your own.
 *
 * A modal, like the rule and signature managers — this is configuration, not a mail feed. The list
 * filters locally: it's already loaded, and a round trip per keystroke would be slower than
 * scanning an array of a few dozen entries.
 */

interface Draft {
  id?: string
  name: string
  url: string
  icon: string
  notifications: boolean
}

const emptyDraft = (): Draft => ({ name: '', url: 'https://', icon: '', notifications: true })

export interface IntegrationManagerProps {
  /** Refetch the sidebar's list — enabling or removing an app changes what it shows. */
  onChanged: () => void
  onClose: () => void
}

function IntegrationManager({ onChanged, onClose }: IntegrationManagerProps): React.JSX.Element {
  useEscapeToClose(onClose)
  const [entries, setEntries] = useState<CatalogIntegration[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback((): void => {
    window.mailAPI
      .listIntegrationCatalog()
      .then(setEntries)
      .catch((e) => setError(errorText(e)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  /** Run a catalog write, refresh both this list and the sidebar's, and surface a refusal. */
  const run = useCallback(
    (op: Promise<{ ok: boolean; message?: string } | void>): void => {
      setError(null)
      op.then((result) => {
        if (result && !result.ok && result.message) setError(result.message)
        load()
        onChanged()
      }).catch((e) => setError(errorText(e)))
    },
    [load, onChanged]
  )

  const save = useCallback((): void => {
    if (!draft) return
    const op = window.mailAPI.saveIntegration({
      id: draft.id,
      name: draft.name,
      url: draft.url,
      icon: draft.icon,
      permissions: draft.notifications ? ['notifications'] : []
    })
    // Keep the form open until the save resolves: a refusal (a non-https URL, say) has to land
    // somewhere the user can still fix it.
    op.then((result) => {
      if (result.ok) setDraft(null)
      else setError(result.message)
      load()
      onChanged()
    }).catch((e) => setError(errorText(e)))
  }, [draft, load, onChanged])

  const needle = query.trim().toLowerCase()
  const shown = needle
    ? entries.filter(
        (e) => e.name.toLowerCase().includes(needle) || e.url.toLowerCase().includes(needle)
      )
    : entries

  return (
    <div className="compose-overlay" role="presentation">
      <section className="compose rules" role="dialog" aria-modal="true" aria-label="Apps">
        <header className="compose__header">
          <span className="compose__title">Apps</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>

        {error ? (
          <p className="compose__error" role="alert">
            {error}
          </p>
        ) : null}

        {draft ? (
          <div className="rules__editor">
            <label className="compose__field">
              <span className="compose__label">Name</span>
              <input
                className="compose__input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="compose__field">
              <span className="compose__label">Address</span>
              <input
                className="compose__input"
                value={draft.url}
                placeholder="https://app.example.com"
                onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              />
            </label>
            <label className="compose__field">
              <span className="compose__label">Icon</span>
              <input
                className="compose__input"
                value={draft.icon}
                placeholder="A letter or emoji"
                onChange={(e) => setDraft({ ...draft, icon: e.target.value })}
              />
            </label>
            <label className="rules__toggle">
              <input
                type="checkbox"
                checked={draft.notifications}
                onChange={(e) => setDraft({ ...draft, notifications: e.target.checked })}
              />
              <span>Allow notifications</span>
            </label>
            <footer className="compose__footer">
              <span className="compose__spacer" />
              <button
                type="button"
                className="compose__cancel"
                onClick={() => {
                  setDraft(null)
                  setError(null)
                }}
              >
                Cancel
              </button>
              <button type="button" className="compose__send" onClick={save}>
                Save app
              </button>
            </footer>
          </div>
        ) : (
          <div className="rules__list-wrap">
            <div className="contacts__filter">
              <input
                className="compose__input"
                placeholder="Search apps…"
                aria-label="Search apps"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <ul className="rules__list">
              {shown.map((entry) => (
                <li key={entry.id} className="rules__item">
                  <label className="rules__toggle">
                    <input
                      type="checkbox"
                      checked={entry.enabled}
                      aria-label={entry.enabled ? `Disable ${entry.name}` : `Enable ${entry.name}`}
                      onChange={() =>
                        run(window.mailAPI.setIntegrationEnabled(entry.id, !entry.enabled))
                      }
                    />
                  </label>
                  <span className="sidebar__square sidebar__square--app" aria-hidden="true">
                    {isIconName(entry.icon) ? (
                      <Icon name={entry.icon} className="integration__icon-svg" />
                    ) : (
                      entry.icon
                    )}
                  </span>
                  <span className="rules__item-body">
                    <span className="rules__item-name">{entry.name}</span>
                    <span className="rules__item-summary">
                      {entry.url}
                      {entry.permissions.length > 0 ? ` · ${entry.permissions.join(', ')}` : ''}
                      {entry.builtIn ? ' · built in' : ''}
                    </span>
                  </span>
                  <span className="rules__item-actions">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          id: entry.id,
                          name: entry.name,
                          url: entry.url,
                          icon: entry.icon,
                          notifications: entry.permissions.includes('notifications')
                        })
                      }
                    >
                      Edit
                    </button>
                    {/* A built-in can be disabled but not removed — the seed would restore it. */}
                    {!entry.builtIn ? (
                      <button
                        type="button"
                        onClick={() => run(window.mailAPI.removeIntegration(entry.id))}
                      >
                        Remove
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
              {shown.length === 0 ? <li className="msg-list__empty">Nothing matches.</li> : null}
            </ul>

            <footer className="compose__footer">
              <button
                type="button"
                className="compose__attach"
                onClick={() => {
                  setError(null)
                  setDraft(emptyDraft())
                }}
              >
                + Add app
              </button>
              <span className="compose__spacer" />
              <button type="button" className="compose__cancel" onClick={onClose}>
                Close
              </button>
            </footer>
          </div>
        )}
      </section>
    </div>
  )
}

export default IntegrationManager
