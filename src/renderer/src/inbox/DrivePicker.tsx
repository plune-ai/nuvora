import { useCallback, useEffect, useState } from 'react'
import type { GoogleDriveFile, PickedAttachment } from '@shared/ipc'
import { errorText } from './util'
import { formatBytes } from './reading'
import Icon from './icons'

/**
 * The Drive file picker (#45): choose a file from Google Drive to attach.
 *
 * It resolves to a plain {@link PickedAttachment} — a name, a size and a path on disk — which is
 * exactly what the native file picker already produces, so the composer attaches a Drive file
 * through the same path as a local one and nothing in sending had to change.
 */

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; files: GoogleDriveFile[] }
  | { kind: 'consent' }
  | { kind: 'error'; message: string }

export interface DrivePickerProps {
  accountId: number
  onPicked: (attachment: PickedAttachment) => void
  onClose: () => void
}

function DrivePicker({ accountId, onPicked, onClose }: DrivePickerProps): React.JSX.Element {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)

  // Debounced search, like mail search (#33): a fast typist shouldn't fire a Drive query per
  // keystroke. Every setState sits in a promise callback, never synchronous in the effect body.
  useEffect(() => {
    let active = true
    const timer = setTimeout(() => {
      window.mailAPI
        .googleDriveFiles(accountId, query.trim() || undefined)
        .then((result) => {
          if (!active) return
          if (result.ok) setState({ kind: 'ready', files: result.files })
          else if (result.reason === 'consent-required') setState({ kind: 'consent' })
          else setState({ kind: 'error', message: result.message })
        })
        .catch((e) => {
          if (active) setState({ kind: 'error', message: errorText(e) })
        })
    }, 200)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [accountId, query])

  const connect = useCallback((): void => {
    setConnecting(true)
    window.mailAPI
      .connectGoogle(accountId, 'drive')
      .then((result) => {
        setConnecting(false)
        // Re-running the search is what reloads the list; a cancelled consent leaves it as it was.
        if (result.ok) setQuery((q) => q)
        else if (result.reason === 'error') setState({ kind: 'error', message: result.message })
      })
      .catch((e) => {
        setConnecting(false)
        setState({ kind: 'error', message: errorText(e) })
      })
  }, [accountId])

  const attach = useCallback(
    (file: GoogleDriveFile): void => {
      setBusy(file.id)
      window.mailAPI
        .googleDriveAttach(accountId, file.id)
        .then((result) => {
          setBusy(null)
          if (result.ok) {
            onPicked(result.attachment)
            onClose()
          } else if (result.reason === 'error') {
            setState({ kind: 'error', message: result.message })
          }
        })
        .catch((e) => {
          setBusy(null)
          setState({ kind: 'error', message: errorText(e) })
        })
    },
    [accountId, onPicked, onClose]
  )

  return (
    <div className="compose-overlay" role="presentation">
      <section
        className="compose rules"
        role="dialog"
        aria-modal="true"
        aria-label="Attach from Drive"
      >
        <header className="compose__header">
          <span className="compose__title">Attach from Drive</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>

        {state.kind === 'consent' ? (
          <div className="calendar__consent">
            <p>
              Nuvora needs your permission to read this account’s Drive. Signing in for mail didn’t
              ask for it, so nothing is shared until you approve.
            </p>
            <button type="button" className="compose__send" disabled={connecting} onClick={connect}>
              {connecting ? 'Waiting for Google…' : 'Connect Drive'}
            </button>
          </div>
        ) : (
          <div className="rules__list-wrap">
            <div className="contacts__filter">
              <input
                className="compose__input"
                placeholder="Search Drive…"
                aria-label="Search Drive"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            {state.kind === 'error' ? (
              <p className="compose__error" role="alert">
                {state.message}
              </p>
            ) : null}

            <ul className="rules__list">
              {state.kind === 'loading' ? <li className="msg-list__empty">Loading…</li> : null}
              {state.kind === 'ready' && state.files.length === 0 ? (
                <li className="msg-list__empty">Nothing found.</li>
              ) : null}
              {state.kind === 'ready'
                ? state.files.map((file) => (
                    <li key={file.id} className="rules__item">
                      <span className="rules__item-body">
                        <span className="rules__item-name">{file.name}</span>
                        <span className="rules__item-summary">
                          {file.size != null ? formatBytes(file.size) : file.mimeType}
                          {/* Say so up front: a Doc arrives as a PDF, which is a surprise if the
                              picker stayed silent about it. */}
                          {file.isGoogleDoc && file.attachable ? ' · attaches as a document' : ''}
                          {!file.attachable ? ' · can’t be attached' : ''}
                        </span>
                      </span>
                      <span className="rules__item-actions">
                        <button
                          type="button"
                          disabled={!file.attachable || busy !== null}
                          onClick={() => attach(file)}
                        >
                          {busy === file.id ? 'Attaching…' : 'Attach'}
                        </button>
                      </span>
                    </li>
                  ))
                : null}
            </ul>
          </div>
        )}
      </section>
    </div>
  )
}

export default DrivePicker
