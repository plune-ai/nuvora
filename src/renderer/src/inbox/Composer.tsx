import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AccountSummary, MailSignature, SendErrorKind } from '@shared/ipc'
import { emptyDraft, toComposedMessage, validateDraft, type ComposeDraft } from './compose'
import { undoDeadline } from './undo-send'
import {
  accountLabel,
  errorText,
  formatFutureTime,
  parseFutureLocalTime,
  toDateTimeLocal
} from './util'
import { formatBytes } from './reading'
import RecipientField from './RecipientField'
import DrivePicker from './DrivePicker'
import Icon from './icons'
import { canReconnect, expiredSentence, isAuthFailureKind, isAuthFailureMessage } from './reconnect'
import './reconnect.css'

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
  /**
   * Undo send (#225): when provided, Send parks the message in the outbox for the grace
   * window instead of sending at once, and calls this with the snackbar deadline. The parent
   * closes the composer and shows the countdown; its Undo cancels and reopens prefilled.
   * A scheduling failure degrades to the ordinary immediate send.
   */
  onUndoScheduled?: (scheduledId: number, deadline: number) => void
  /**
   * #214: a send or save failed because the account's stored sign-in is dead. The parent flags
   * that account so the accounts panel tells the same story the error line does.
   */
  onAuthFailure?: (accountId: number) => void
  /**
   * #214: open the provider sign-in flow for this account. The composer stays open behind it —
   * the draft is the thing being rescued, so it must survive the round-trip.
   */
  onReconnect?: (accountId: number) => void
}

type SendStatus =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'saving' }
  /** `reconnect` names the account whose expired sign-in caused this, when one did (#214). */
  | { kind: 'error'; message: string; reconnect?: number }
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
  onClose,
  onUndoScheduled,
  onAuthFailure,
  onReconnect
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
  // Signatures across every account (#39); the picker filters to the chosen sender's.
  const [signatures, setSignatures] = useState<MailSignature[]>([])
  // #45: the Drive picker, open while true. It resolves to the same PickedAttachment the native
  // file dialog produces, so attaching from Drive reuses the whole existing path.
  const [pickingDrive, setPickingDrive] = useState(false)
  const saveLocalDraft = window.mailAPI.saveLocalDraft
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

  // Load the signatures once (#39). The picker needs them all, since changing the sender changes
  // which are on offer.
  useEffect(() => {
    let active = true
    window.mailAPI
      .listSignatures()
      .then((list) => {
        if (active) setSignatures(list)
      })
      .catch((e) => console.error('[compose] signatures failed to load:', e))
    return () => {
      active = false
    }
  }, [])

  const forSender = signatures.filter((s) => s.accountId === draft.accountId)
  /**
   * Auto-insert (#39): `draft.signature` is `undefined` until the user picks one, and that gap is
   * what the account's default fills. Derived rather than written by an effect — an effect would be
   * a second source of truth for the same value, and setting state from one is exactly the
   * cascading-render pattern the repo avoids. Choosing "No signature" stores `null`, which is a
   * decision and so is honoured. Memoized so the send/save/schedule callbacks stay stable.
   */
  const activeSignature = useMemo(() => {
    const picked = draft.signature
    // A pick belonging to another account is stale (the sender changed under it), so it falls back
    // to the new sender's default rather than signing this message as the wrong identity.
    if (picked === undefined || (picked !== null && picked.accountId !== draft.accountId)) {
      return signatures.find((s) => s.accountId === draft.accountId && s.isDefault) ?? null
    }
    return picked
  }, [draft.signature, draft.accountId, signatures])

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

  /**
   * #214: an expired sign-in is the one failure with a one-press fix, so it gets its own line
   * instead of a raw transport message. Reports the account upward (the accounts panel shows the
   * same state) and returns it for the error status, or undefined when a reconnect wouldn't help
   * — a wrong IMAP password is not an OAuth problem, and network trouble is neither.
   */
  const flagAuthFailure = useCallback(
    (accountId: number | null, isAuth: boolean): number | undefined => {
      if (!isAuth || accountId == null) return undefined
      const provider = accounts.find((a) => a.id === accountId)?.provider
      if (provider == null || !canReconnect(provider)) return undefined
      onAuthFailure?.(accountId)
      return accountId
    },
    [accounts, onAuthFailure]
  )

  const submit = useCallback(
    async (e: React.FormEvent): Promise<void> => {
      e.preventDefault()
      if (busy || saveLocalDraft) return // local preview has no send path
      const problem = validateDraft(draft)
      if (problem) {
        setStatus({ kind: 'error', message: problem })
        return
      }
      const accountId = draft.accountId
      if (accountId == null) return // unreachable — validateDraft guarantees it; narrows the type
      // #225: with undo-send wired, "Send" schedules the message for the grace window instead
      // of sending at once; the snackbar's Undo cancels and reopens it prefilled. The origin
      // draft stays as the safety net until delivery, exactly like a queued send (#31).
      if (onUndoScheduled) {
        setStatus({ kind: 'sending' })
        try {
          const message = toComposedMessage({ ...draft, signature: activeSignature })
          const scheduled = await window.mailAPI.scheduleSend(
            accountId,
            message,
            undoDeadline(Date.now())
          )
          if (scheduled.ok) {
            onUndoScheduled(scheduled.id, undoDeadline(Date.now()))
            return
          }
          // Scheduling refused (unknown account, past time) — fall through and send now rather
          // than losing the send to a snackbar that can never appear.
        } catch (err) {
          console.error('[compose] undo-send scheduling failed; sending immediately:', err)
        }
      }
      setStatus({ kind: 'sending' })
      try {
        const result = await window.mailAPI.sendMessage(
          accountId,
          toComposedMessage({ ...draft, signature: activeSignature })
        )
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
          setStatus({
            kind: 'error',
            message: `${sendErrorHint(result.kind)} (${result.message})`,
            reconnect: flagAuthFailure(accountId, isAuthFailureKind(result.kind))
          })
        }
      } catch (err) {
        // The handler returns failures as data; a throw here is an unexpected IPC-layer fault.
        const message = errorText(err)
        setStatus({
          kind: 'error',
          message,
          reconnect: flagAuthFailure(accountId, isAuthFailureMessage(message))
        })
      }
    },
    [draft, busy, originDraftId, activeSignature, onUndoScheduled, flagAuthFailure, saveLocalDraft]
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
        const result = await window.mailAPI.scheduleSend(
          accountId,
          toComposedMessage({ ...draft, signature: activeSignature }),
          at
        )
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
    [draft, busy, originDraftId, activeSignature]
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
      const message = toComposedMessage({ ...draft, signature: activeSignature })
      const result = saveLocalDraft
        ? await saveLocalDraft(accountId, message, originDraftId)
        : await window.mailAPI.saveDraft(accountId, message)
      if (!result.ok) {
        setStatus({
          kind: 'error',
          message: result.message,
          reconnect: flagAuthFailure(accountId, isAuthFailureMessage(result.message))
        })
        return
      }
      if (!saveLocalDraft && originDraftId != null) {
        window.mailAPI.deleteDraft(originDraftId).catch(() => {})
      }
      onClose()
    } catch (err) {
      const message = errorText(err)
      setStatus({
        kind: 'error',
        message,
        reconnect: flagAuthFailure(accountId, isAuthFailureMessage(message))
      })
    }
  }, [draft, busy, originDraftId, onClose, activeSignature, flagAuthFailure, saveLocalDraft])

  // #214: the account behind an expired-sign-in failure, hoisted so the notice below reads it
  // without re-narrowing `status` inside a callback.
  const reconnectId = status.kind === 'error' ? status.reconnect : undefined

  return (
    <div className="compose-overlay" role="presentation">
      {pickingDrive && draft.accountId != null ? (
        <DrivePicker
          accountId={draft.accountId}
          onPicked={(attachment) =>
            setDraft((d) =>
              d.attachments.some((a) => a.path === attachment.path)
                ? d
                : { ...d, attachments: [...d.attachments, attachment] }
            )
          }
          onClose={() => setPickingDrive(false)}
        />
      ) : null}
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
            <Icon name="close" size={15} />
          </button>
        </header>

        {status.kind === 'sent' ? (
          <div className="compose__sent" role="status" aria-live="polite">
            <span className="compose__sent-icon" aria-hidden="true">
              <Icon name="check" size={22} />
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
              <Icon name="clock" size={22} />
            </span>
            <span>Message queued — it’ll send when you’re back online.</span>
            <button type="button" className="compose__send" onClick={onClose}>
              Close
            </button>
          </div>
        ) : status.kind === 'scheduled' ? (
          <div className="compose__sent" role="status" aria-live="polite">
            <span className="compose__sent-icon" aria-hidden="true">
              <Icon name="calendar" size={22} />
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
                disabled={busy || (saveLocalDraft !== undefined && originDraftId !== undefined)}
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

            {/* #40: each recipient field completes from the contact store. A `label` wrapping the
                field would steal clicks meant for the suggestion list, so these use `htmlFor`. */}
            <div className="compose__field">
              <label className="compose__label" htmlFor="compose-to">
                To
              </label>
              <RecipientField
                id="compose-to"
                className="compose__input"
                value={draft.to}
                disabled={busy}
                onChange={(v) => update('to', v)}
              />
            </div>

            <div className="compose__field">
              <label className="compose__label" htmlFor="compose-cc">
                Cc
              </label>
              <RecipientField
                id="compose-cc"
                className="compose__input"
                value={draft.cc}
                disabled={busy}
                onChange={(v) => update('cc', v)}
              />
            </div>

            <div className="compose__field">
              <label className="compose__label" htmlFor="compose-bcc">
                Bcc
              </label>
              <RecipientField
                id="compose-bcc"
                className="compose__input"
                value={draft.bcc}
                disabled={busy}
                onChange={(v) => update('bcc', v)}
              />
            </div>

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

            {/* #39: the signature sits below the body, read-only. Keeping it out of the textarea is
                the point — switching signatures can't disturb what was typed, and the HTML form
                survives to make the sent message multipart. */}
            {forSender.length > 0 ? (
              <div className="compose__signature">
                <select
                  className="compose__signature-pick"
                  aria-label="Signature"
                  value={activeSignature?.id ?? ''}
                  disabled={busy}
                  onChange={(e) =>
                    update(
                      'signature',
                      forSender.find((s) => String(s.id) === e.target.value) ?? null
                    )
                  }
                >
                  <option value="">No signature</option>
                  {forSender.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {draft.signature ? (
                  <pre className="compose__signature-preview">{draft.signature.bodyText}</pre>
                ) : null}
              </div>
            ) : null}

            {draft.attachments.length > 0 ? (
              <ul className="attach-list compose__attachments">
                {draft.attachments.map((a) => (
                  <li key={a.path} className="attach-list__item">
                    <span className="attach-list__icon" aria-hidden="true">
                      <Icon name="paperclip" size={14} />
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

            {/* #214: an expired sign-in reads as the same calm sentence the accounts panel uses,
                with the fix one press away. Every other failure keeps the plain error line. */}
            {reconnectId != null ? (
              <div className="acct-notice" role="alert">
                <span className="acct-notice__mark" aria-hidden="true">
                  <Icon name="alert" size={16} />
                </span>
                <span className="acct-notice__body">
                  <span className="acct-notice__text">
                    {expiredSentence(
                      accounts.find((a) => a.id === reconnectId)?.provider ?? 'gmail'
                    )}{' '}
                    Your message stays in this window.
                  </span>
                  {onReconnect ? (
                    <button
                      type="button"
                      className="acct-notice__action"
                      onClick={() => onReconnect(reconnectId)}
                    >
                      <Icon name="refresh" size={13} />
                      Reconnect…
                    </button>
                  ) : null}
                </span>
              </div>
            ) : status.kind === 'error' ? (
              <p className="compose__error" role="alert">
                {status.message}
              </p>
            ) : null}

            <footer className="compose__footer">
              <button type="button" className="compose__attach" onClick={attach} disabled={busy}>
                Attach…
              </button>
              {/* #45: only a Google account can have a Drive grant, so the button only appears for
                  one — offering it elsewhere would lead to a consent prompt that can't succeed. */}
              {accounts.find((a) => a.id === draft.accountId)?.provider === 'gmail' ? (
                <button
                  type="button"
                  className="compose__attach"
                  onClick={() => setPickingDrive(true)}
                  disabled={busy}
                >
                  Drive…
                </button>
              ) : null}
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
                  disabled={busy || saveLocalDraft !== undefined}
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
              <button
                type="submit"
                className="compose__send"
                disabled={busy || saveLocalDraft !== undefined}
              >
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
