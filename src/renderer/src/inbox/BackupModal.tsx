import { useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { errorText } from './util'
import Icon from './icons'

/**
 * The backup modal (#94): explains what a backup includes and its two honest
 * caveats — safeStorage ciphertext is machine-bound, and restore is manual
 * (quit, replace the files) — then runs the copy into a user-chosen folder.
 * The outcome is data: success names the folder, failure shows the reason.
 */
function BackupModal({ onClose }: { onClose: () => void }): React.JSX.Element {
  useEscapeToClose(onClose)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<
    { ok: true; path: string } | { ok: false; message: string } | null
  >(null)
  // #94: the restore half — stage the chosen backup and quit; it applies on next launch.
  const [restoring, setRestoring] = useState(false)
  const [restoreNote, setRestoreNote] = useState<string | null>(null)

  const runRestore = (): void => {
    setRestoring(true)
    setRestoreNote(null)
    window.mailAPI
      .startRestore()
      .then((r) => {
        setRestoring(false)
        if (r.ok && r.staged) {
          setRestoreNote('Restore staged — Nuvora will close now. Reopen it to finish the restore.')
          // Give the note a beat to render, then quit via the staged path's own quit.
          setTimeout(() => window.close(), 1200)
        } else if (r.ok) {
          setRestoreNote('Restore cancelled.')
        } else {
          setRestoreNote(r.message)
        }
      })
      .catch((e) => {
        setRestoring(false)
        setRestoreNote(errorText(e))
      })
  }

  const run = (): void => {
    setRunning(true)
    window.mailAPI
      .runBackup()
      .then((r) => {
        setRunning(false)
        setResult(r)
      })
      .catch((e) => {
        setRunning(false)
        setResult({ ok: false, message: errorText(e) })
      })
  }

  return (
    <div className="compose-overlay" role="dialog" aria-modal="true" aria-label="Backup">
      <div className="compose backup-modal">
        <header className="compose__header">
          <span className="compose__title">Backup</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>
        <div className="compose__form backup-modal__body">
          {result == null ? (
            <>
              <p className="backup-modal__text">
                Copies your mail database and attachments to a folder you choose — everything Nuvora
                keeps on this machine.
              </p>
              <ul className="backup-modal__list">
                <li>
                  Account sign-ins are encrypted with this computer’s keychain, so a backup restores
                  on this machine. On a new one, sign in to your accounts again.
                </li>
                <li>
                  To restore: quit Nuvora and replace the database and attachments files in your
                  user-data folder with the ones from the backup.
                </li>
              </ul>
            </>
          ) : result.ok ? (
            <p className="backup-modal__text" role="status">
              Backed up to <strong>{result.path}</strong>
            </p>
          ) : (
            <p className="compose__error" role="alert">
              {result.message}
            </p>
          )}
        </div>
        <footer className="compose__footer cal-editor__footer">
          <button type="button" className="inbox-bulkbar__clear" onClick={onClose}>
            Close
          </button>
          <button type="button" className="compose__send" disabled={running} onClick={run}>
            {running ? 'Backing up…' : result?.ok ? 'Back up again' : 'Choose folder…'}
          </button>
        </footer>
        <footer className="compose__footer cal-editor__footer backup-modal__restore">
          <div className="backup-modal__restore-text">
            <strong>Restore from backup…</strong>
            <span>
              Replaces the current mail store with a backup on the next launch. The current store is
              kept in a safety folder. Nuvora closes to apply it.
            </span>
            {restoreNote ? (
              <span className="backup-modal__restore-note" role="status">
                {restoreNote}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="inbox-bulkbar__btn"
            disabled={restoring}
            onClick={runRestore}
          >
            {restoring ? 'Staging…' : 'Restore…'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export default BackupModal
