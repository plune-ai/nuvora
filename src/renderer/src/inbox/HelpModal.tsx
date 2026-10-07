import { useEffect } from 'react'

/**
 * The in-app Help modal (#64): the user guide's quick-answers, rendered as calm
 * sections. The full document lives at `docs/user-guide.md`; this surface covers
 * what a user needs without leaving the app.
 */

const SECTIONS: { title: string; items: string[] }[] = [
  {
    title: 'Accounts',
    items: [
      'Add account… connects another mailbox — Google, Microsoft, or any IMAP/POP3 server.',
      'A Google sign-in that expired is fixed by signing in again via Add account… — your mail is not affected.',
      'Backup… copies your mail database and attachments to a folder you choose. Restore… puts a chosen backup back — Nuvora closes, applies it on the next launch, and keeps the replaced store in a safety folder.'
    ]
  },
  {
    title: 'Mail',
    items: [
      'Snooze hides a message until a time you pick; it returns to the inbox then.',
      'Import mail… brings messages (.eml, .mbox) and contacts (.vcf) from another client.',
      'Mail queued while offline waits in the outbox and goes out on reconnect.',
      'Open in window, Print and Export sit in the reading pane above every message.'
    ]
  },
  {
    title: 'Calendar',
    items: [
      'New event creates your own events; the week and month views show them.',
      'Invitations (.ics) arriving in the mail open as a card — Accept, Maybe or Decline sends your reply to the organizer.',
      "A Google calendar needs its API enabled on the account's project — the panel links the exact page when it isn't."
    ]
  },
  {
    title: 'Privacy',
    items: [
      'Remote images in mail are blocked until you load them; tracking pixels are named when blocked.',
      'Your mail lives on this machine. Backup… is how you protect it.'
    ]
  }
]

function HelpModal({ onClose }: { onClose: () => void }): React.JSX.Element {
  // Escape closes, like every other overlay (#96).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="compose-overlay" role="dialog" aria-modal="true" aria-label="Help">
      <div className="compose help-modal">
        <header className="compose__header">
          <span className="compose__title">Help</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="compose__form help-modal__body">
          {SECTIONS.map((section) => (
            <section key={section.title} className="help-modal__section">
              <h3 className="help-modal__title">{section.title}</h3>
              <ul className="help-modal__list">
                {section.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ))}
          <p className="help-modal__footnote">
            The full guide lives in the repository at docs/user-guide.md. Logs for a bug report: the
            logs folder inside your user-data directory.
          </p>
        </div>
      </div>
    </div>
  )
}

export default HelpModal
