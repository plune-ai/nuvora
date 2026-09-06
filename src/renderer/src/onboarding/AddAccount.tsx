import { useState } from 'react'
import type { OAuthAccountResult } from '@shared/ipc'
import {
  nextPreference,
  saveThemePreference,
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
 * to the existing OAuth flows and "Other / Import" to the manual IMAP/SMTP form. The
 * OAuth handler and the success screen live here so both entry paths share them.
 */
function AddAccount({
  themePreference,
  onThemePreference
}: {
  themePreference?: ThemePreference
  onThemePreference?: (preference: ThemePreference) => void
}): React.JSX.Element {
  const [view, setView] = useState<View>('picker')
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
    // 'disabled' → the row is already disabled; nothing to do.
  }

  if (addedEmail) {
    return (
      <div className="onboarding-done">
        <p>
          ✓ Added <strong>{addedEmail}</strong>.
        </p>
        <button
          type="button"
          onClick={() => {
            setAddedEmail(null)
            setView('picker')
          }}
        >
          Add another account
        </button>
      </div>
    )
  }

  return (
    <div className="onboarding">
      {/* #56: the theme toggle lives here too — onboarding is where a dark-mode user first
          meets the app, possibly mid-dark-OS, before any account exists. */}
      {themePreference && onThemePreference ? (
        <button
          type="button"
          className="onboarding-theme-toggle"
          onClick={() => {
            const next = nextPreference(themePreference)
            saveThemePreference(window.localStorage, next)
            onThemePreference(next)
          }}
        >
          {themeLabel(themePreference)}
        </button>
      ) : null}
      {view === 'picker' ? (
        <>
          <ProviderPicker onSelect={onSelect} />
          {saving && <p className="note">Signing in…</p>}
          {addError && <p className="warn">{addError}</p>}
        </>
      ) : (
        <>
          <button type="button" className="back-link" onClick={() => setView('picker')}>
            ← Back
          </button>
          <h1>Add account</h1>
          <p className="subtitle">Enter your email — we&apos;ll try to find the settings.</p>
          <AddAccountForm onAdded={setAddedEmail} />
        </>
      )}
    </div>
  )
}

export default AddAccount
