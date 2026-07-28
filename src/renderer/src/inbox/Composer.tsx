import { useCallback, useState } from 'react'
import type { AccountSummary, SendErrorKind } from '@shared/ipc'
import { emptyDraft, toComposedMessage, validateDraft, type ComposeDraft } from './compose'
import {
  accountLabel,
  errorText,
  formatFutureTime,
  parseFutureLocalTime,
  toDateTimeLocal
} from './util'
import { formatBytes } from './reading'

export interface ComposerProps {
  /** Accounts available as the sender ("From"); reused from InboxApp so there's no second fetch. */
  accounts: AccountSummary[]
  /** Pre-selected sender — the inbox's current account scope, or the first account for "all". */
  defaultAccountId: number | null
  /** A prefilled draft for a Reply / Reply All / Forward (#158) or a resumed draft (#159); omit for a blank compose. */
  initialDraft?: ComposeDraft
  /** Dialog title / aria-label; defaults to "New message". Reply/forward/draft pass their own. */
  title?: string
  /**
   * When resuming a stored draft (#159), its message id. A successful Send or Save then deletes it
   * (server expunge + local remove), so editing a draft replaces it instead of leaving a duplicate.
   */
  originDraftId?: number
  onClose: () => void
}

type SendStatus =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'saving' }
  | { kind: 'error'; message: string }
  | { kind: 'sent'; rejected: string[] }
  // Persisted to the offline outbox (#31) — will deliver when connectivity returns.
  | { kind: 'queued' }
  // Parked in the outbox for a chosen moment (#37).
  | { kind: 'scheduled'; at: number }

/** A recovery hint keyed off the transport's failure {@link SendErrorKind} — re-auth vs retry vs give up. */
function sendErrorHint(kind: SendErrorKind): string {
  switch (kind) {
    case 'auth':
      return 'Check the account’s sign-in and try again.'
    case 'transient':
      return 'Temporary network or server problem — try again in a moment.'
    case 'permanent':
      return 'The server rejected this message.'
  }
}

/**
 * The plain-text composer (#157): pick a sender, address the message, write a plain-text body,
 * attach files and send via `mail:send` (SMTP, #156). A modal over the inbox. This is thin glue —
 * recipient parsing, validation and the draft→wire mapping live in `compose.ts` where they're
 * unit-tested. Rich-text body + inline images are a follow-up; this slice sends `text` only.
 */
function Composer({
  accounts,
  defaultAccountId,
  initialDraft,
  title = 'New message',
  originDraftId,
  onClose
}: ComposerProps): React.JSX.Element {
  const [draft, setDraft] = useState<ComposeDraft>(
    () => initialDraft ?? emptyDraft(defaultAccountId)
  )
  const [status, setStatus] = useState<SendStatus>({ kind: 'idle' })
  // The clock read when the composer mounted (#37): the send-later picker's floor and default.
  // Reading it in a lazy initializer keeps render pure — the same rule the snooze bar follows.
  const [openedAt] = useState(() => Date.now())
  // Whether the send-later picker is revealed, and the value it holds (an hour out by default).
  const [scheduling, setScheduling] = useState(false)
  const [sendAt, setSendAt] = useState(() => toDateTimeLocal(openedAt + 3_600_000))
  const sending = status.kind === 'sending'
  const saving = status.kind === 'saving'
  // Any in-flight IPC (send or save-draft) freezes the form and its buttons.
  const busy = sending || saving

  const update = useCallback(
    <K extends keyof ComposeDraft>(key: K, value: ComposeDraft[K]): void => {
      setDraft((d) => ({ ...d, [key]: value }))
    },
    []
  )

  // Append picked files, skipping any already attached (dedupe by absolute path).
  const attach = useCallback((): void => {
    window.mailAPI
      .pickAttachments()
      .then((picked) => {
        if (picked.length === 0) return
        setDraft((d) => {
          const seen = new Set(d.attachments.map((a) => a.path))
          const added = picked.filter((p) => !seen.has(p.path))
          return added.length > 0 ? { ...d, attachments: [...d.attachments, ...added] } : d
        })
      })
      .catch((e) => console.error('[compose] attachment pick failed:', e))
  }, [])

  const removeAttachment = useCallback((path: string): void => {
    setDraft((d) => ({ ...d, attachments: d.attachments.filter((a) => a.path !== path) }))
  }, [])

  const submit = useCallback(
    async (e: React.FormEvent): Promise<void> => {
      e.preventDefault()
      if (busy) return // guard a stray Enter while a send/save is already in flight
      const problem = validateDraft(draft)
      if (problem) {
        setStatus({ kind: 'error', message: problem })
        return
      }
      const accountId = draft.accountId
      if (accountId == null) return // unreachable — validateDraft guarantees it; narrows the type
      setStatus({ kind: 'sending' })
      try {
        const result = await window.mailAPI.sendMessage(accountId, toComposedMessage(draft))
        if (result.ok && !result.queued) {
          // The message went out — drop the draft it came from (#159), best-effort. A stored draft
          // must not outlive a successful send; a delete fault self-heals on the next sync.
          if (originDraftId != null) window.mailAPI.deleteDraft(originDraftId).catch(() => {})
          setStatus({ kind: 'sent', rejected: result.rejected })
        } else if (result.ok) {
          // Queued to the offline outbox (#31): it'll deliver on reconnect. Keep the origin draft as
          // a safety net until delivery is confirmed — there's no outbox-recovery UI yet, so dropping
          // it now would risk the only copy if the queued send later hard-fails.
          setStatus({ kind: 'queued' })
        } else {
          setStatus({ kind: 'error', message: `${sendErrorHint(result.kind)} (${result.message})` })
        }
      } catch (err) {
        // The handler returns failures as data; a throw here is an unexpected IPC-layer fault.
        setStatus({ kind: 'error', message: errorText(err) })
      }
    },
    [draft, busy, originDraftId]
  )

  // Schedule the message for a chosen moment (#37) instead of sending now. It goes through the
  // SAME validation as Send — a message that would be rejected today would be rejected on Friday
  // too, and finding that out on Friday is worse. The outbox holds it; the composer then closes.
  const scheduleSend = useCallback(
    async (value: string): Promise<void> => {
      if (busy) return
      const problem = validateDraft(draft)
      if (problem) {
        setStatus({ kind: 'error', message: problem })
        return
      }
      const accountId = draft.accountId
      if (accountId == null) return // unreachable — validateDraft guarantees it; narrows the type
      const at = parseFutureLocalTime(value, Date.now())
      if (at == null) {
        setStatus({ kind: 'error', message: 'Pick a send time in the future.' })
        return
      }
      setStatus({ kind: 'sending' })
      try {
        const result = await window.mailAPI.scheduleSend(accountId, toComposedMessage(draft), at)
        if (!result.ok) {
          setStatus({ kind: 'error', message: result.message })
          return
        }
        // The queued copy replaces the stored draft it came from, exactly as a send would (#159).
        if (originDraftId != null) window.mailAPI.deleteDraft(originDraftId).catch(() => {})
        setStatus({ kind: 'scheduled', at })
      } catch (err) {
        setStatus({ kind: 'error', message: errorText(err) })
      }
    },
    [draft, busy, originDraftId]
  )

  // Save the current draft to the server's Drafts folder (#159). Unlike Send, a draft needn't be
  // complete — only a sending account is required (that's where the Drafts folder lives). On
  // success the composer closes; resuming an existing draft replaces it (delete the origin).
  const saveDraft = useCallback(async (): Promise<void> => {
    if (busy) return
    const accountId = draft.accountId
    if (accountId == null) {
      setStatus({ kind: 'error', message: 'Choose an account to save a draft' })
      return
    }
    setStatus({ kind: 'saving' })
    try {
      const result = await window.mailAPI.saveDraft(accountId, toComposedMessage(draft))
      if (!result.ok) {
        setStatus({ kind: 'error', message: result.message })
        return
      }
      if (originDraftId != null) window.mailAPI.deleteDraft(originDraftId).catch(() => {})
      onClose()
    } catch (err) {
      setStatus({ kind: 'error', message: errorText(err) })
    }
  }, [draft, busy, originDraftId, onClose])

  return (
    <div className="compose-overlay" role="presentation">
      <section
        className="compose"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) onClose()
        }}
      >
        <header className="compose__header">
          <span className="compose__title">{title}</span>
          <button
            type="button"
            className="compose__close"
            onClick={onClose}
            disabled={busy}
            aria-label="Close composer"
          >
            ✕
          </button>
        </header>

        {status.kind === 'sent' ? (
          <div className="compose__sent" role="status" aria-live="polite">
            <span className="compose__sent-icon" aria-hidden="true">
              ✓
            </span>
            <span>Message sent.</span>
            {status.rejected.length > 0 ? (
              <span className="compose__sent-warn">
                Not delivered to: {status.rejected.join(', ')}
              </span>
            ) : null}
            <button type="button" className="compose__send" onClick={onClose}>
              Close
            </button>
          </div>
        ) : status.kind === 'queued' ? (
          <div className="compose__sent" role="status" aria-live="polite">
            <span className="compose__sent-icon" aria-hidden="true">
              🕓
            </span>
            <span>Message queued — it’ll send when you’re back online.</span>
            <button type="button" className="compose__send" onClick={onClose}>
              Close
            </button>
          </div>
        ) : status.kind === 'scheduled' ? (
          <div className="compose__sent" role="status" aria-live="polite">
            <span className="compose__sent-icon" aria-hidden="true">
              📮
            </span>
            <span>
              Scheduled for {formatFutureTime(status.at, openedAt)}. Find it under “Scheduled”.
            </span>
            <button type="button" className="compose__send" onClick={onClose}>
              Close
            </button>
          </div>
        ) : (
          <form className="compose__form" onSubmit={submit}>
            <label className="compose__field">
              <span className="compose__label">From</span>
              <select
                className="compose__input"
                value={draft.accountId ?? ''}
                disabled={busy}
                onChange={(e) =>
                  update('accountId', e.target.value ? Number(e.target.value) : null)
                }
              >
                {accounts.length === 0 ? <option value="">No accounts</option> : null}
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            </label>

            <label className="compose__field">
              <span className="compose__label">To</span>
              {/* Autofocus seeds focus inside the modal, so Escape-to-close and Tab work at once. */}
              <input
                className="compose__input"
                type="text"
                value={draft.to}
                disabled={busy}
                autoFocus
                placeholder="name@example.com, another@example.com"
                onChange={(e) => update('to', e.target.value)}
              />
            </label>

            <label className="compose__field">
              <span className="compose__label">Cc</span>
              <input
                className="compose__input"
                type="text"
                value={draft.cc}
                disabled={busy}
                onChange={(e) => update('cc', e.target.value)}
              />
            </label>

            <label className="compose__field">
              <span className="compose__label">Bcc</span>
              <input
                className="compose__input"
                type="text"
                value={draft.bcc}
                disabled={busy}
                onChange={(e) => update('bcc', e.target.value)}
              />
            </label>

            <label className="compose__field">
              <span className="compose__label">Subject</span>
              <input
                className="compose__input"
                type="text"
                value={draft.subject}
                disabled={busy}
                onChange={(e) => update('subject', e.target.value)}
              />
            </label>

            <textarea
              className="compose__body"
              value={draft.body}
              disabled={busy}
              placeholder="Write your message…"
              onChange={(e) => update('body', e.target.value)}
            />

            {draft.attachments.length > 0 ? (
              <ul className="attach-list compose__attachments">
                {draft.attachments.map((a) => (
                  <li key={a.path} className="attach-list__item">
                    <span className="attach-list__icon" aria-hidden="true">
                      📎
                    </span>
                    <span className="attach-list__name">{a.filename}</span>
                    {a.size != null ? (
                      <span className="attach-list__size">{formatBytes(a.size)}</span>
                    ) : null}
                    <button
                      type="button"
                      className="attach-list__save"
                      disabled={busy}
                      onClick={() => removeAttachment(a.path)}
                      aria-label={`Remove ${a.filename}`}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            {status.kind === 'error' ? (
              <p className="compose__error" role="alert">
                {status.message}
              </p>
            ) : null}

            <footer className="compose__footer">
              <button type="button" className="compose__attach" onClick={attach} disabled={busy}>
                Attach…
              </button>
              {/* Send later (#37): the same native datetime picker the snooze bar uses, revealed
                  on demand so the common "send now" path keeps a two-button footer. */}
              {scheduling ? (
                <span className="compose__schedule">
                  <input
                    type="datetime-local"
                    aria-label="Send at"
                    autoFocus
                    value={sendAt}
                    min={toDateTimeLocal(openedAt)}
                    onChange={(e) => setSendAt(e.target.value)}
                  />
                  <button
                    type="button"
                    className="compose__schedule-confirm"
                    onClick={() => scheduleSend(sendAt)}
                    disabled={busy}
                  >
                    Schedule
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="compose__schedule-open"
                  onClick={() => setScheduling(true)}
                  disabled={busy}
                >
                  Send later…
                </button>
              )}
              <span className="compose__spacer" />
              <button type="button" className="compose__cancel" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              {/* Explicit manual save (#159) — no autosave yet (a follow-up); a draft needn't be
                  complete, so this bypasses the send validation and only needs a sending account. */}
              <button
                type="button"
                className="compose__save-draft"
                onClick={saveDraft}
                disabled={busy}
              >
                {saving ? 'Saving…' : 'Save draft'}
              </button>
              <button type="submit" className="compose__send" disabled={busy}>
                {sending ? 'Sending…' : 'Send'}
              </button>
            </footer>
          </form>
        )}
      </section>
    </div>
  )
}

export default Composer
