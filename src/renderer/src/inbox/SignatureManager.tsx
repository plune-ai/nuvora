import { useCallback, useEffect, useState } from 'react'
import type { AccountSummary, MailSignature, MailSignatureInput } from '@shared/ipc'
import { accountLabel, errorText } from './util'
import { escapeHtml } from './compose'

/**
 * The signature manager (#39): a modal listing each account's signatures, with an editor for one
 * at a time. Same shape as the rule builder — a modal, because signatures are configuration rather
 * than a mail feed.
 *
 * This slice edits signatures as **plain text** and derives the HTML form from it (escaped, with
 * line breaks). The stored pair is what makes a sent message multipart; a real HTML editor
 * (formatting, images) replaces the text field in the next slice without touching anything else,
 * because the storage already carries both forms.
 */

/** The HTML form of a plain-text signature: escaped, with line breaks preserved. */
function htmlFromText(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>')
}

export interface SignatureManagerProps {
  accounts: AccountSummary[]
  onClose: () => void
}

function SignatureManager({ accounts, onClose }: SignatureManagerProps): React.JSX.Element {
  const [signatures, setSignatures] = useState<MailSignature[]>([])
  const [draft, setDraft] = useState<MailSignatureInput | null>(null)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback((): void => {
    window.mailAPI
      .listSignatures()
      .then(setSignatures)
      .catch((e) => setError(errorText(e)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const run = useCallback(
    (op: Promise<unknown>): void => {
      setError(null)
      op.then(() => load()).catch((e) => setError(errorText(e)))
    },
    [load]
  )

  const save = useCallback((): void => {
    if (!draft) return
    if (draft.bodyText.trim() === '') {
      setError('A signature needs some content')
      return
    }
    // The HTML form is derived here, at save, so the stored pair is always consistent — nothing
    // downstream has to wonder whether one of them is stale.
    const signature = { ...draft, bodyHtml: htmlFromText(draft.bodyText) }
    const op =
      editingId == null
        ? window.mailAPI.createSignature(signature)
        : window.mailAPI.updateSignature(editingId, signature)
    setDraft(null)
    setEditingId(null)
    run(op)
  }, [draft, editingId, run])

  const startNew = useCallback((): void => {
    const accountId = accounts[0]?.id
    if (accountId == null) {
      setError('Add an account first')
      return
    }
    setEditingId(null)
    setError(null)
    setDraft({ accountId, name: '', bodyHtml: '', bodyText: '', isDefault: false })
  }, [accounts])

  const patch = useCallback((over: Partial<MailSignatureInput>): void => {
    setDraft((d) => (d ? { ...d, ...over } : d))
  }, [])

  return (
    <div className="compose-overlay" role="presentation">
      <section
        className="compose rules"
        role="dialog"
        aria-modal="true"
        aria-label="Mail signatures"
      >
        <header className="compose__header">
          <span className="compose__title">Signatures</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            ✕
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
                placeholder="Untitled signature"
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>

            <label className="compose__field">
              <span className="compose__label">Account</span>
              <select
                className="compose__input"
                value={draft.accountId}
                onChange={(e) => patch({ accountId: Number(e.target.value) })}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            </label>

            <textarea
              className="compose__body"
              value={draft.bodyText}
              placeholder="Your signature…"
              onChange={(e) => patch({ bodyText: e.target.value })}
            />

            <label className="rules__toggle">
              <input
                type="checkbox"
                checked={draft.isDefault}
                onChange={(e) => patch({ isDefault: e.target.checked })}
              />
              <span>Use by default for this account</span>
            </label>

            <footer className="compose__footer">
              <span className="compose__spacer" />
              <button
                type="button"
                className="compose__cancel"
                onClick={() => {
                  setDraft(null)
                  setEditingId(null)
                  setError(null)
                }}
              >
                Cancel
              </button>
              <button type="button" className="compose__send" onClick={save}>
                Save signature
              </button>
            </footer>
          </div>
        ) : (
          <div className="rules__list-wrap">
            <ul className="rules__list">
              {signatures.map((s) => (
                <li key={s.id} className="rules__item">
                  <span className="rules__item-body">
                    <span className="rules__item-name">
                      {s.name}
                      {s.isDefault ? ' · default' : ''}
                    </span>
                    <span className="rules__item-summary">
                      {accounts.find((a) => a.id === s.accountId)?.email ?? 'unknown account'} —{' '}
                      {s.bodyText.split('\n')[0]}
                    </span>
                  </span>
                  <span className="rules__item-actions">
                    {!s.isDefault ? (
                      <button
                        type="button"
                        onClick={() =>
                          run(window.mailAPI.updateSignature(s.id, { isDefault: true }))
                        }
                      >
                        Make default
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(s.id)
                        setDraft({
                          accountId: s.accountId,
                          name: s.name,
                          bodyHtml: s.bodyHtml,
                          bodyText: s.bodyText,
                          isDefault: s.isDefault
                        })
                      }}
                    >
                      Edit
                    </button>
                    <button type="button" onClick={() => run(window.mailAPI.deleteSignature(s.id))}>
                      Delete
                    </button>
                  </span>
                </li>
              ))}
              {signatures.length === 0 ? (
                <li className="msg-list__empty">No signatures yet.</li>
              ) : null}
            </ul>

            <footer className="compose__footer">
              <button type="button" className="compose__attach" onClick={startNew}>
                + New signature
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

export default SignatureManager
