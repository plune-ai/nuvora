import { useRef, useState } from 'react'
import type {
  ConnectionTestResult,
  ManualAccountInput,
  OAuthAccountResult,
  ServerConfig,
  ServerProbe
} from '@shared/ipc'
import { validateManualAccount } from '@shared/account-validation'
import Icon from '../inbox/icons'
import {
  describeProbeFailure,
  problemField,
  serverOrigin,
  testSummary,
  type FormField,
  type ServerOrigin
} from './provider-actions'
import './onboarding.css'

interface FormState {
  protocol: 'imap' | 'pop3'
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
  protocol: 'imap',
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

/** What autoconfig filled in, kept so the form can say which values are still its own. */
type Detected = { imap?: ServerConfig; smtp?: ServerConfig }

/** Collapse the flat form state into the wire shape the IPC contract expects. */
function toInput(f: FormState): ManualAccountInput {
  return {
    email: f.email.trim(),
    displayName: f.displayName.trim() || undefined,
    username: f.username.trim() || f.email.trim(),
    password: f.password,
    protocol: f.protocol,
    imap: { host: f.imapHost.trim(), port: Number(f.imapPort), secure: f.imapSecure },
    smtp: { host: f.smtpHost.trim(), port: Number(f.smtpPort), secure: f.smtpSecure }
  }
}

function Field(props: {
  id: string
  label: string
  type?: string
  value: string
  onValue: (v: string) => void
  onBlur?: () => void
  placeholder?: string
  /** Autoconfig put this value here; show it as filled in, still editable. */
  filled?: boolean
  /** Why this field is marked. Always a sentence: a red border on its own says nothing. */
  problem?: string
  /** Draw a reveal control inside the field (the password one). */
  reveal?: boolean
  className?: string
}): React.JSX.Element {
  const [revealed, setRevealed] = useState(false)
  const invalid = props.problem !== undefined
  const input = (
    <input
      id={props.id}
      className={`onb-input${props.filled ? ' onb-input--filled' : ''}${
        invalid ? ' onb-input--invalid' : ''
      }`}
      type={props.reveal && revealed ? 'text' : (props.type ?? 'text')}
      value={props.value}
      placeholder={props.placeholder}
      aria-invalid={invalid || undefined}
      aria-describedby={invalid ? `${props.id}-problem` : undefined}
      onChange={(e) => props.onValue(e.target.value)}
      onBlur={props.onBlur}
    />
  )
  return (
    <p className={`onb-field ${props.className ?? ''}`}>
      <label className="onb-field__label" htmlFor={props.id}>
        {props.label}
      </label>
      {props.reveal ? (
        <span className="onb-reveal">
          {input}
          {/* The icon set has no eye; `search` is its closest glyph, and the label — not the
              glyph — is what a screen reader reads, so a swap later changes nothing. */}
          <button
            type="button"
            className="onb-reveal__btn"
            aria-label="Show password"
            aria-pressed={revealed}
            onClick={() => setRevealed((v) => !v)}
          >
            <Icon name="search" size={14} />
          </button>
        </span>
      ) : (
        input
      )}
      {invalid ? (
        <span className="onb-field__problem" id={`${props.id}-problem`}>
          <span className="onb-field__glyph" aria-hidden="true">
            <Icon name="alert" size={13} />
          </span>
          {props.problem}
        </span>
      ) : null}
    </p>
  )
}

const ORIGIN_CHIP: Record<ServerOrigin, { icon: 'check' | 'settings'; text: string } | null> = {
  manual: null,
  autoconfigured: { icon: 'check', text: 'Autoconfigured — editable' },
  edited: { icon: 'settings', text: 'Edited' }
}

/** Which input a probe failure marks, per server. */
const PROBE_FIELDS = {
  IMAP: { host: 'imapHost', port: 'imapPort', password: 'password' },
  SMTP: { host: 'smtpHost', port: 'smtpPort', password: 'password' }
} as const satisfies Record<'IMAP' | 'SMTP', Record<'host' | 'port' | 'password', FormField>>

/** One server's result, in its own block: separate verdicts for IMAP and SMTP. */
function ProbeResult(props: {
  server: 'IMAP' | 'SMTP'
  config: { host: string; port: number; secure: boolean }
  identity: string
  probe: ServerProbe | null
  testing: boolean
}): React.JSX.Element | null {
  if (props.testing) {
    return (
      <p className="onb-result onb-result--pending">
        <span className="onb-result__glyph" aria-hidden="true">
          <Icon name="refresh" size={15} />
        </span>
        <span>Testing {props.server}…</span>
      </p>
    )
  }
  if (!props.probe) return null
  if (props.probe.ok) {
    return (
      <p className="onb-result onb-result--ok">
        <span className="onb-result__glyph" aria-hidden="true">
          <Icon name="check" size={15} />
        </span>
        <span>
          {props.server} connected · signed in as {props.identity}
        </span>
      </p>
    )
  }
  const failure = describeProbeFailure(props.server, props.config, props.probe)
  return (
    <p className="onb-result onb-result--error" role="alert">
      <span className="onb-result__glyph" aria-hidden="true">
        <Icon name="alert" size={15} />
      </span>
      <span>
        {failure.reason}
        {failure.hint ? <span className="onb-result__hint">{failure.hint}</span> : null}
      </span>
    </p>
  )
}

function ServerFields(props: {
  server: 'IMAP' | 'SMTP'
  caption: string
  origin: ServerOrigin
  host: string
  port: string
  secure: boolean
  hostProblem?: string
  portProblem?: string
  onHost: (v: string) => void
  onPort: (v: string) => void
  onSecure: (v: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const id = props.server.toLowerCase()
  const chip = ORIGIN_CHIP[props.origin]
  const filled = props.origin === 'autoconfigured'
  return (
    <section className="onb-servers">
      <div className="onb-servers__head">
        <h2 className="onb-eyebrow">{props.caption}</h2>
        {chip ? (
          <span className="onb-chip">
            <Icon name={chip.icon} size={11} />
            {chip.text}
          </span>
        ) : null}
      </div>
      <div className="onb-servers__grid">
        <Field
          id={`${id}-host`}
          label="Host"
          value={props.host}
          onValue={props.onHost}
          placeholder={`${id}.example.com`}
          filled={filled}
          problem={props.hostProblem}
        />
        <Field
          id={`${id}-port`}
          label="Port"
          value={props.port}
          onValue={props.onPort}
          filled={filled}
          problem={props.portProblem}
        />
        <p className="onb-field">
          <label className="onb-field__label" htmlFor={`${id}-security`}>
            Security
          </label>
          <span className="onb-select">
            <select
              id={`${id}-security`}
              className={`onb-input${filled ? ' onb-input--filled' : ''}`}
              value={props.secure ? 'tls' : 'starttls'}
              onChange={(e) => props.onSecure(e.target.value === 'tls')}
            >
              <option value="tls">SSL/TLS</option>
              <option value="starttls">STARTTLS</option>
            </select>
            <span className="onb-select__glyph" aria-hidden="true">
              <Icon name="chevronDown" size={14} />
            </span>
          </span>
        </p>
      </div>
      {props.children}
    </section>
  )
}

function AddAccountForm({ onAdded }: { onAdded: (email: string) => void }): React.JSX.Element {
  const offline = window.mailAPI.offlineAccountRehearsal === true
  const [form, setForm] = useState<FormState>(EMPTY)
  const [problems, setProblems] = useState<string[]>([])
  const [detected, setDetected] = useState<Detected>({})
  const [autoNote, setAutoNote] = useState<string | null>(null)
  // Provider display name when the domain needs OAuth (null otherwise) — drives the
  // "Continue with Google" button vs. the plain-password warning.
  const [oauthProvider, setOauthProvider] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)
  const [testedAt, setTestedAt] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  // Last email we ran autoconfig for — so re-blurring the field (without changing
  // it) neither re-hits the network nor clobbers server tweaks the user has made.
  const lastAutoEmail = useRef('')

  function set<K extends keyof FormState>(key: K, value: FormState[K]): void {
    setForm((f) => ({ ...f, [key]: value }))
  }

  function reset(): void {
    setForm(EMPTY)
    setTestResult(null)
    setTestedAt(null)
    setAutoNote(null)
    setDetected({})
    setOauthProvider(null)
    setProblems([])
  }

  async function handleEmailBlur(): Promise<void> {
    if (offline) return
    const email = form.email.trim()
    if (!email || email === lastAutoEmail.current) return
    lastAutoEmail.current = email
    const result = await window.mailAPI.autoconfigAccount(email)
    setOauthProvider(result.oauthRequired ? (result.displayName ?? 'This provider') : null)
    if (!result.found) {
      setAutoNote('No known settings for this domain — enter the servers yourself.')
      setDetected({})
      return
    }
    const from = result.source === 'builtin' ? 'built-in list' : 'Thunderbird ISPDB'
    setAutoNote(
      `Filled settings from ${from}${result.displayName ? ` (${result.displayName})` : ''}.`
    )
    setDetected({ imap: result.imap, smtp: result.smtp })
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
    const found = validateManualAccount(input)
    setProblems(found)
    if (found.length > 0) return
    setTesting(true)
    setTestResult(null)
    try {
      setTestResult(await window.mailAPI.testConnection(input))
      setTestedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
    } finally {
      setTesting(false)
    }
  }

  async function handleSubmit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    setAddError(null)
    const input = toInput(form)
    const found = validateManualAccount(input).filter(
      (problem) => !offline || !['username', 'password'].includes(problemField(problem) ?? '')
    )
    setProblems(found)
    if (found.length > 0) return
    setSaving(true)
    try {
      const result = await window.mailAPI.addAccount(input)
      if (result.ok) {
        onAdded(input.email)
        reset()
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
        onAdded(result.email)
        reset()
      } else if (result.code !== 'CANCELLED') {
        // A user who backs out of the browser consent isn't an error to shout about.
        setAddError(result.message)
      }
    } finally {
      setSaving(false)
    }
  }

  // Validation problems, routed to the field they belong to; anything unrouted still
  // gets shown, above the buttons, rather than being swallowed.
  const byField = new Map<FormField, string>()
  const looseProblems: string[] = []
  for (const problem of problems) {
    const field = problemField(problem)
    if (field && !byField.has(field)) byField.set(field, problem)
    else if (!field) looseProblems.push(problem)
  }
  // A failed probe names a field too, so the reason and its cause sit together. It carries
  // its sentence with it: an AUTH failure reds the password input at the top of the card
  // while its explanation sits in the result strip further down, and colour alone at the
  // input is no marker at all. The strip keeps the full reason plus the hint.
  const input = toInput(form)
  for (const server of ['IMAP', 'SMTP'] as const) {
    const probe = server === 'IMAP' ? testResult?.imap : testResult?.smtp
    if (!probe || probe.ok) continue
    const config = server === 'IMAP' ? input.imap : input.smtp
    const { field, reason } = describeProbeFailure(server, config, probe)
    if (!field) continue
    const key = PROBE_FIELDS[server][field]
    if (!byField.has(key)) byField.set(key, reason)
  }

  const identity = form.username.trim() || form.email.trim()
  const oauth =
    oauthProvider === 'Gmail'
      ? { name: 'Google', start: window.mailAPI.startGoogleOAuth }
      : oauthProvider === 'Outlook'
        ? { name: 'Microsoft', start: window.mailAPI.startMicrosoftOAuth }
        : null

  return (
    <form className="onb-card onb-form" onSubmit={(e) => void handleSubmit(e)}>
      <div className="onb-grid">
        <Field
          id="email"
          label="Email address"
          type="email"
          value={form.email}
          onValue={(v) => set('email', v)}
          onBlur={() => void handleEmailBlur()}
          problem={byField.get('email')}
        />
        <Field
          id="displayName"
          label="Display name (optional)"
          value={form.displayName}
          onValue={(v) => set('displayName', v)}
        />
        {!offline ? (
          <>
            <Field
              id="username"
              label="Username"
              value={form.username}
              onValue={(v) => set('username', v)}
              placeholder="usually your email"
              problem={byField.get('username')}
            />
            <Field
              id="password"
              label="Password"
              type="password"
              value={form.password}
              onValue={(v) => set('password', v)}
              problem={byField.get('password')}
              reveal
            />
          </>
        ) : null}
      </div>

      {autoNote ? (
        <p className="onb-notice">
          <span className="onb-notice__glyph" aria-hidden="true">
            <Icon name={detected.imap || detected.smtp ? 'check' : 'info'} size={15} />
          </span>
          <span>{autoNote}</span>
        </p>
      ) : null}

      {oauth ? (
        <div className="onb-oauth">
          <p className="onb-oauth__text">
            {oauthProvider} signs in with OAuth — no password is stored on this device.
          </p>
          <button
            type="button"
            className="onb-btn onb-btn--primary"
            onClick={() => void handleOAuth(oauth.start)}
            disabled={saving || testing}
          >
            {saving ? 'Signing in…' : `Continue with ${oauth.name}`}
          </button>
        </div>
      ) : oauthProvider ? (
        <p className="onb-notice onb-notice--attention">
          <span className="onb-notice__glyph" aria-hidden="true">
            <Icon name="alert" size={15} />
          </span>
          <span>
            {oauthProvider} signs in with OAuth, so a plain password may be rejected. Sign-in for
            this provider lands in a later release.
          </span>
        </p>
      ) : null}

      {/* #91: receive protocol. POP3 is the honest label for "my provider only gives me
          POP3" — the incoming server fields are the same, the sync is a UIDL download. */}
      {!offline ? (
        <div className="onb-protocol" role="radiogroup" aria-label="Receive protocol">
          <button
            type="button"
            role="radio"
            aria-checked={form.protocol === 'imap'}
            className={`onb-protocol__opt${form.protocol === 'imap' ? ' onb-protocol__opt--active' : ''}`}
            onClick={() => set('protocol', 'imap')}
          >
            IMAP
            <span className="onb-protocol__hint">recommended — folders, flags, live push</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={form.protocol === 'pop3'}
            className={`onb-protocol__opt${form.protocol === 'pop3' ? ' onb-protocol__opt--active' : ''}`}
            onClick={() => set('protocol', 'pop3')}
          >
            POP3
            <span className="onb-protocol__hint">single inbox, polled every 5 minutes</span>
          </button>
        </div>
      ) : null}

      <ServerFields
        server="IMAP"
        caption={`Incoming · ${form.protocol === 'pop3' ? 'POP3' : 'IMAP'}`}
        origin={serverOrigin(detected.imap, {
          host: form.imapHost,
          port: form.imapPort,
          secure: form.imapSecure
        })}
        host={form.imapHost}
        port={form.imapPort}
        secure={form.imapSecure}
        hostProblem={byField.get('imapHost')}
        portProblem={byField.get('imapPort')}
        onHost={(v) => set('imapHost', v)}
        onPort={(v) => set('imapPort', v)}
        onSecure={(v) => set('imapSecure', v)}
      >
        <ProbeResult
          server="IMAP"
          config={input.imap}
          identity={identity}
          probe={testResult?.imap ?? null}
          testing={testing}
        />
      </ServerFields>

      <ServerFields
        server="SMTP"
        caption="Outgoing · SMTP"
        origin={serverOrigin(detected.smtp, {
          host: form.smtpHost,
          port: form.smtpPort,
          secure: form.smtpSecure
        })}
        host={form.smtpHost}
        port={form.smtpPort}
        secure={form.smtpSecure}
        hostProblem={byField.get('smtpHost')}
        portProblem={byField.get('smtpPort')}
        onHost={(v) => set('smtpHost', v)}
        onPort={(v) => set('smtpPort', v)}
        onSecure={(v) => set('smtpSecure', v)}
      >
        <ProbeResult
          server="SMTP"
          config={input.smtp}
          identity={identity}
          probe={testResult?.smtp ?? null}
          testing={testing}
        />
      </ServerFields>

      {looseProblems.map((problem) => (
        <p className="onb-notice onb-notice--error" role="alert" key={problem}>
          <span className="onb-notice__glyph" aria-hidden="true">
            <Icon name="alert" size={15} />
          </span>
          <span>{problem}</span>
        </p>
      ))}

      {addError ? (
        <p className="onb-notice onb-notice--error" role="alert">
          <span className="onb-notice__glyph" aria-hidden="true">
            <Icon name="alert" size={15} />
          </span>
          <span>{addError}</span>
        </p>
      ) : null}

      <div className="onb-form__footer">
        {!offline ? (
          <button
            type="button"
            className="onb-btn"
            onClick={() => void handleTest()}
            disabled={testing || saving}
          >
            {testing ? 'Testing…' : 'Test connection'}
          </button>
        ) : null}
        <span className="onb-form__verdict">
          {testResult && testedAt ? `Tested ${testedAt} · ${testSummary(testResult)}` : null}
        </span>
        <button type="submit" className="onb-btn onb-btn--primary" disabled={saving || testing}>
          {saving ? 'Adding…' : offline ? 'Add test account' : 'Add account'}
        </button>
      </div>
    </form>
  )
}

export default AddAccountForm
