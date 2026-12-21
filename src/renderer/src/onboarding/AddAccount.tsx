import { useState } from 'react'
import type { OAuthAccountResult } from '@shared/ipc'
import Icon from '../inbox/icons'
import {
  nextPreference,
  saveThemePreference,
  themeIcon,
  themeLabel,
  type ThemePreference
} from '../inbox/theme'
import ProviderPicker from './ProviderPicker'
import AddAccountForm from './AddAccountForm'
import { actionFor, type ProviderId } from './provider-actions'
import './onboarding.css'

type View = 'picker' | 'manual'

/**
 * Onboarding shell (#136): a provider-first wizard. The picker routes Google/Microsoft
 * to the existing OAuth flows and "Other mailbox" to the manual IMAP/SMTP form. The
 * OAuth handler and the success screen live here so both entry paths share them.
 *
 * The same wizard is the app's first screen (App.tsx, before any account exists) and
 * the inbox's "Add account…" modal, which is also the reconnect path for an account
 * whose OAuth grant expired — re-running the flow for a known email refreshes its
 * tokens in place (accounts/ipc.ts). So every screen has to read correctly outside
 * first run, and none of them counts steps or claims this is your first account.
 */
function AddAccount({
  themePreference,
  onThemePreference,
  reconnectEmail,
  onClose
}: {
  themePreference?: ThemePreference
  onThemePreference?: (preference: ThemePreference) => void
  /** Opened to fix an expired sign-in: labels the wizard and its confirmation. */
  reconnectEmail?: string
  /**
   * Dismiss the wizard. Only a host that owns a window around it can: the "Add account…"
   * / reconnect modal in InboxApp has that path. On first run App.tsx owns the whole
   * screen and swaps it for the inbox itself once the first sync connects, so there is
   * nothing to close and the confirmation draws no leading action.
   */
  onClose?: () => void
}): React.JSX.Element {
  const offline = window.mailAPI.offlineAccountRehearsal === true
  const [view, setView] = useState<View>(offline ? 'manual' : 'picker')
  const [addedEmail, setAddedEmail] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  async function handleOAuth(start: () => Promise<OAuthAccountResult>): Promise<void> {
    setAddError(null)
    setSaving(true)
    try {
      const result = await start()
      if (result.ok) setAddedEmail(result.email)
      else if (result.code !== 'CANCELLED') setAddError(result.message)
    } finally {
      setSaving(false)
    }
  }

  function onSelect(id: ProviderId): void {
    const action = actionFor(id)
    if (action.kind === 'manual') setView('manual')
    else if (action.kind === 'oauth')
      void handleOAuth(
        action.start === 'google'
          ? window.mailAPI.startGoogleOAuth
          : window.mailAPI.startMicrosoftOAuth
      )
    // 'disabled' → the row is not a button; nothing to do.
  }

  const themeToggle =
    themePreference && onThemePreference ? (
      <button
        type="button"
        className="onboarding__theme"
        onClick={() => {
          const next = nextPreference(themePreference)
          saveThemePreference(window.localStorage, next)
          onThemePreference(next)
        }}
      >
        <Icon name={themeIcon(themePreference)} size={14} />
        {themeLabel(themePreference)}
      </button>
    ) : null

  if (addedEmail) {
    // The same confirmation, two labels: a fresh account, or a sign-in put back.
    const reconnected =
      reconnectEmail !== undefined &&
      addedEmail.trim().toLowerCase() === reconnectEmail.trim().toLowerCase()
    return (
      <div className="onboarding">
        {themeToggle}
        <section className="onb-card onb-done">
          <span className="onb-done__seal" aria-hidden="true">
            <Icon name="check" size={22} />
          </span>
          <div className="onb-head">
            <h1 className="onb-head__title">
              {offline ? 'Added offline test account' : reconnected ? 'Reconnected' : 'Added'}{' '}
              {addedEmail}.
            </h1>
            <p className="onb-head__sub">
              {offline
                ? 'No connection was attempted. This empty mailbox is stored only in the Rust preview.'
                : reconnected
                  ? 'Sign-in is valid again and syncing resumes on its own. Nothing was re-entered and nothing was lost — mail, folders and drafts are as you left them.'
                  : 'Nuvora starts syncing this account now. Mail arrives as it downloads — you do not have to wait here.'}
            </p>
          </div>
          {offline || reconnected ? null : (
            <ul className="onb-next">
              <li>
                <span className="onb-next__glyph onb-next__glyph--done" aria-hidden="true">
                  <Icon name="check" size={14} />
                </span>
                Mail and folders start downloading now.
              </li>
              <li>
                <span className="onb-next__glyph" aria-hidden="true">
                  <Icon name="clock" size={14} />
                </span>
                The first sync runs in the background — you can keep working.
              </li>
            </ul>
          )}
          {/* Two actions per variant, as the canvas draws them: the leading one leaves the
              wizard — "Continue" after a first account, "Back to inbox" after a sign-in put
              back — and the quiet one starts another account. Someone who came to fix a
              sign-in is done; inviting them to add a different mailbox is not the next step. */}
          <div className="onb-actions">
            {onClose ? (
              <button type="button" className="onb-btn onb-btn--primary" onClick={onClose}>
                {reconnected ? 'Back to inbox' : 'Continue'}
              </button>
            ) : null}
            <button
              type="button"
              className="onb-btn onb-btn--quiet"
              onClick={() => {
                setAddedEmail(null)
                setView(offline ? 'manual' : 'picker')
              }}
            >
              <Icon name="plus" size={14} />
              Add another account
            </button>
          </div>
          {/* No onClose to hand a reconnect its exit: point at the one the window already has,
              so the only thing on screen is not an invitation to add a different account. */}
          {reconnected && !onClose ? (
            <p className="onb-done__exit">Close this window to go back to your inbox.</p>
          ) : null}
        </section>
      </div>
    )
  }

  return (
    <div className="onboarding">
      {/* #56: the theme toggle lives here too — onboarding is where a dark-mode user first
          meets the app, possibly mid-dark-OS, before any account exists. */}
      {themeToggle}
      {view === 'picker' ? (
        <>
          <div className="onb-head">
            <h1 className="onb-head__title">
              {reconnectEmail ? 'Reconnect your account' : 'Add an account'}
            </h1>
            <p className="onb-head__sub">
              {reconnectEmail
                ? 'Sign in again with the same provider. Your mail, folders and drafts stay where they are.'
                : 'Sign in with a provider, or set the servers yourself. You can add more accounts later.'}
            </p>
          </div>

          {/* The sentence the accounts panel uses for the same account, word for word. */}
          {reconnectEmail ? (
            <p className="onb-notice onb-notice--attention">
              <span className="onb-notice__glyph" aria-hidden="true">
                <Icon name="alert" size={15} />
              </span>
              <span>
                Google sign-in expired — reconnect to keep this account syncing.
                <span className="onb-notice__meta">{reconnectEmail}</span>
              </span>
            </p>
          ) : null}

          <ProviderPicker onSelect={onSelect} busy={saving} />

          {saving ? (
            <p className="onb-notice">
              <span className="onb-notice__glyph" aria-hidden="true">
                <Icon name="refresh" size={15} />
              </span>
              <span>Signing in… finish in the browser window that just opened.</span>
            </p>
          ) : null}
          {addError ? (
            <p className="onb-notice onb-notice--error" role="alert">
              <span className="onb-notice__glyph" aria-hidden="true">
                <Icon name="alert" size={15} />
              </span>
              <span>{addError}</span>
            </p>
          ) : null}

          {/* The one privacy callout in the flow: it sits where a password or an OAuth
              grant is about to be handed over, which is where it is worth reading. */}
          <aside className="onb-callout">
            <span className="onb-callout__glyph" aria-hidden="true">
              <Icon name="lock" size={18} />
            </span>
            <div>
              <p className="onb-callout__title">Your data stays on your device.</p>
              <p className="onb-callout__body">
                Mail is stored locally and synced only with the accounts you connect. Nuvora has no
                server of its own, no ads, no tracking.
              </p>
            </div>
          </aside>
        </>
      ) : (
        <>
          {!offline ? (
            <button type="button" className="onb-back" onClick={() => setView('picker')}>
              <Icon name="chevronLeft" size={14} />
              Back
            </button>
          ) : null}
          <div className="onb-head">
            <h1 className="onb-head__title">
              {offline ? 'Add an offline test account' : 'Set up your mailbox'}
            </h1>
            <p className="onb-head__sub">
              {offline
                ? 'Use a fake .test address and 127.0.0.1 for both servers. No password or network connection is used.'
                : 'Nuvora fills in the servers it knows for your domain. Change anything that does not match.'}
            </p>
          </div>
          <AddAccountForm onAdded={setAddedEmail} />
        </>
      )}
    </div>
  )
}

export default AddAccount
