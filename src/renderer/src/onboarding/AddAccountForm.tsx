import { useRef, useState } from 'react'
import type {
  ConnectionTestResult,
  ManualAccountInput,
  OAuthAccountResult,
  ServerProbe
} from '@shared/ipc'
import { validateManualAccount } from '@shared/account-validation'
import './onboarding.css'

interface FormState {
  email: string
  displayName: string
  username: string
  password: string
  imapHost: string
  imapPort: string
  imapSecure: boolean
  smtpHost: string
  smtpPort: string
  smtpSecure: boolean
}

const EMPTY: FormState = {
  email: '',
  displayName: '',
  username: '',
  password: '',
  imapHost: '',
  imapPort: '993',
  imapSecure: true,
  smtpHost: '',
  smtpPort: '465',
  smtpSecure: true
}

/** Collapse the flat form state into the wire shape the IPC contract expects. */
function toInput(f: FormState): ManualAccountInput {
  return {
    email: f.email.trim(),
    displayName: f.displayName.trim() || undefined,
    username: f.username.trim() || f.email.trim(),
    password: f.password,
    imap: { host: f.imapHost.trim(), port: Number(f.imapPort), secure: f.imapSecure },
    smtp: { host: f.smtpHost.trim(), port: Number(f.smtpPort), secure: f.smtpSecure }
  }
}

function ProbeBadge({ label, probe }: { label: string; probe: ServerProbe }): React.JSX.Element {
  return probe.ok ? (
    <span className="probe probe-ok">{label}: OK</span>
  ) : (
    <span className="probe probe-err">
      {label}: {probe.code} — {probe.message}
    </span>
  )
}

function ServerFields(props: {
  legend: string
  host: string
  port: string
  secure: boolean
  onHost: (v: string) => void
  onPort: (v: string) => void
  onSecure: (v: boolean) => void
}): React.JSX.Element {
  const id = props.legend.toLowerCase()
  return (
    <fieldset>
      <legend>{props.legend}</legend>
      <label htmlFor={`${id}-host`}>Host</label>
      <input
        id={`${id}-host`}
        type="text"
        value={props.host}
        onChange={(e) => props.onHost(e.target.value)}
        placeholder={`${id}.example.com`}
      />
      <label htmlFor={`${id}-port`}>Port</label>
      <input
        id={`${id}-port`}
        type="number"
        value={props.port}
        onChange={(e) => props.onPort(e.target.value)}
      />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={props.secure}
          onChange={(e) => props.onSecure(e.target.checked)}
        />
        Use TLS/SSL
      </label>
    </fieldset>
  )
}

function AddAccountForm(): React.JSX.Element {
  const [form, setForm] = useState<FormState>(EMPTY)
  const [errors, setErrors] = useState<string[]>([])
  const [autoNote, setAutoNote] = useState<string | null>(null)
  // Provider display name when the domain needs OAuth (null otherwise) — drives the
  // "Continue with Google" button vs. the plain-password warning.
  const [oauthProvider, setOauthProvider] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [addedEmail, setAddedEmail] = useState<string | null>(null)
  // Last email we ran autoconfig for — so re-blurring the field (without changing
  // it) neither re-hits the network nor clobbers server tweaks the user has made.
  const lastAutoEmail = useRef('')

  function set<K extends keyof FormState>(key: K, value: FormState[K]): void {
    setForm((f) => ({ ...f, [key]: value }))
  }

  async function handleEmailBlur(): Promise<void> {
    const email = form.email.trim()
    if (!email || email === lastAutoEmail.current) return
    lastAutoEmail.current = email
    const result = await window.mailAPI.autoconfigAccount(email)
    setOauthProvider(result.oauthRequired ? (result.displayName ?? 'This provider') : null)
    if (!result.found) {
      setAutoNote('No known settings for this domain — enter them manually.')
      return
    }
    const from = result.source === 'builtin' ? 'built-in list' : 'Thunderbird ISPDB'
    setAutoNote(
      `Filled settings from ${from}${result.displayName ? ` (${result.displayName})` : ''}.`
    )
    // Fill the server fields from autoconfig; keep any display name / username the
    // user already typed.
    setForm((f) => ({
      ...f,
      displayName: f.displayName || result.displayName || '',
      username: f.username || email,
      imapHost: result.imap?.host ?? f.imapHost,
      imapPort: result.imap ? String(result.imap.port) : f.imapPort,
      imapSecure: result.imap?.secure ?? f.imapSecure,
      smtpHost: result.smtp?.host ?? f.smtpHost,
      smtpPort: result.smtp ? String(result.smtp.port) : f.smtpPort,
      smtpSecure: result.smtp?.secure ?? f.smtpSecure
    }))
  }

  async function handleTest(): Promise<void> {
    const input = toInput(form)
    const problems = validateManualAccount(input)
    setErrors(problems)
    if (problems.length > 0) return
    setTesting(true)
    setTestResult(null)
    try {
      setTestResult(await window.mailAPI.testConnection(input))
    } finally {
      setTesting(false)
    }
  }

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    setAddError(null)
    const input = toInput(form)
    const problems = validateManualAccount(input)
    setErrors(problems)
    if (problems.length > 0) return
    setSaving(true)
    try {
      const result = await window.mailAPI.addAccount(input)
      if (result.ok) {
        setAddedEmail(input.email)
        setForm(EMPTY)
        setTestResult(null)
        setAutoNote(null)
        setOauthProvider(null)
      } else {
        setAddError(result.message)
      }
    } finally {
      setSaving(false)
    }
  }

  // One handler for every provider — the post-processing is identical; only the
  // bridge call (startGoogleOAuth / startMicrosoftOAuth) differs, so it's passed in.
  async function handleOAuth(start: () => Promise<OAuthAccountResult>): Promise<void> {
    setAddError(null)
    setSaving(true)
    try {
      const result = await start()
      if (result.ok) {
        setAddedEmail(result.email)
        setForm(EMPTY)
        setTestResult(null)
        setAutoNote(null)
        setOauthProvider(null)
      } else if (result.code !== 'CANCELLED') {
        // A user who backs out of the browser consent isn't an error to shout about.
        setAddError(result.message)
      }
    } finally {
      setSaving(false)
    }
  }

  if (addedEmail) {
    return (
      <div className="onboarding-done">
        <p>
          ✓ Added <strong>{addedEmail}</strong>.
        </p>
        <button type="button" onClick={() => setAddedEmail(null)}>
          Add another account
        </button>
      </div>
    )
  }

  return (
    <form className="onboarding-form" onSubmit={(e) => void handleSubmit(e)}>
      <label htmlFor="email">Email</label>
      <input
        id="email"
        type="email"
        value={form.email}
        onChange={(e) => set('email', e.target.value)}
        onBlur={() => void handleEmailBlur()}
      />

      <label htmlFor="displayName">Display name (optional)</label>
      <input
        id="displayName"
        type="text"
        value={form.displayName}
        onChange={(e) => set('displayName', e.target.value)}
      />

      <label htmlFor="username">Username</label>
      <input
        id="username"
        type="text"
        value={form.username}
        onChange={(e) => set('username', e.target.value)}
        placeholder="usually your email"
      />

      <label htmlFor="password">Password</label>
      <input
        id="password"
        type="password"
        value={form.password}
        onChange={(e) => set('password', e.target.value)}
      />

      {autoNote && <p className="note">{autoNote}</p>}
      {oauthProvider === 'Gmail' ? (
        <div className="oauth">
          <p className="note">Gmail uses OAuth sign-in — no password needed.</p>
          <button
            type="button"
            className="oauth-google"
            onClick={() => void handleOAuth(window.mailAPI.startGoogleOAuth)}
            disabled={saving || testing}
          >
            {saving ? 'Signing in…' : 'Continue with Google'}
          </button>
        </div>
      ) : oauthProvider === 'Outlook' ? (
        <div className="oauth">
          <p className="note">Outlook uses OAuth sign-in — no password needed.</p>
          <button
            type="button"
            className="oauth-microsoft"
            onClick={() => void handleOAuth(window.mailAPI.startMicrosoftOAuth)}
            disabled={saving || testing}
          >
            {saving ? 'Signing in…' : 'Continue with Microsoft'}
          </button>
        </div>
      ) : (
        oauthProvider && (
          <p className="warn">
            {oauthProvider} uses OAuth sign-in — a plain password may be rejected. OAuth for this
            provider lands in a later sprint.
          </p>
        )
      )}

      <div className="servers">
        <ServerFields
          legend="IMAP"
          host={form.imapHost}
          port={form.imapPort}
          secure={form.imapSecure}
          onHost={(v) => set('imapHost', v)}
          onPort={(v) => set('imapPort', v)}
          onSecure={(v) => set('imapSecure', v)}
        />
        <ServerFields
          legend="SMTP"
          host={form.smtpHost}
          port={form.smtpPort}
          secure={form.smtpSecure}
          onHost={(v) => set('smtpHost', v)}
          onPort={(v) => set('smtpPort', v)}
          onSecure={(v) => set('smtpSecure', v)}
        />
      </div>

      {errors.length > 0 && (
        <ul className="errors">
          {errors.map((err) => (
            <li key={err}>{err}</li>
          ))}
        </ul>
      )}

      {testResult && (
        <div className="probes">
          <ProbeBadge label="IMAP" probe={testResult.imap} />
          <ProbeBadge label="SMTP" probe={testResult.smtp} />
        </div>
      )}

      {addError && <p className="warn">{addError}</p>}

      <div className="actions">
        <button type="button" onClick={() => void handleTest()} disabled={testing || saving}>
          {testing ? 'Testing…' : 'Test connection'}
        </button>
        <button type="submit" disabled={saving || testing}>
          {saving ? 'Adding…' : 'Add account'}
        </button>
      </div>
    </form>
  )
}

export default AddAccountForm
