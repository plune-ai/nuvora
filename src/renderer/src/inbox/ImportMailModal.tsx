import { useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import type { AccountSummary, ImportEmlResult } from '@shared/ipc'
import { accountLabel, errorText } from './util'
import Icon from './icons'

/**
 * The import modal (#95/#234): pick the account that receives the mail, choose
 * .eml files, and main does the rest — parsing, the Imported folder, threading.
 * The outcome is data: counts, or the reason a run failed.
 */
function ImportMailModal({
  accounts,
  onClose
}: {
  accounts: AccountSummary[]
  onClose: () => void
}): React.JSX.Element {
  useEscapeToClose(onClose)
  const [accountId, setAccountId] = useState<number>(accounts[0]?.id ?? 0)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ImportEmlResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = (): void => {
    setRunning(true)
    setError(null)
    window.mailAPI
      .importEml(accountId)
      .then((r) => {
        setRunning(false)
        setResult(r)
      })
      .catch((e) => {
        setRunning(false)
        setError(errorText(e))
      })
  }

  return (
    <div className="compose-overlay" role="dialog" aria-modal="true" aria-label="Import mail">
      <div className="compose backup-modal">
        <header className="compose__header">
          <span className="compose__title">Import mail</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>
        <div className="compose__form backup-modal__body">
          {result == null ? (
            <>
              <p className="backup-modal__text">
                Choose .eml files — the format every mail client exports. They are parsed and stored
                in an <strong>Imported</strong> folder under the account you pick, with attachments
                and threading intact. Already-imported messages are skipped.
              </p>
              <label className="compose__label">
                Account
                <select
                  className="calendar__account"
                  value={accountId}
                  onChange={(e) => setAccountId(Number(e.target.value))}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <p className="backup-modal__text" role="status">
              {result.imported > 0
                ? `Imported ${result.imported} message${result.imported === 1 ? '' : 's'} into the Imported folder${
                    result.skipped > 0
                      ? ` (${result.skipped} skipped — malformed or already imported).`
                      : '.'
                  }`
                : 'Nothing imported — the files were malformed or already imported.'}
            </p>
          )}
          {error ? (
            <p className="compose__error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="compose__footer cal-editor__footer">
          <button type="button" className="inbox-bulkbar__clear" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="compose__send"
            disabled={running || accounts.length === 0}
            onClick={run}
          >
            {running ? 'Importing…' : 'Choose files…'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export default ImportMailModal
