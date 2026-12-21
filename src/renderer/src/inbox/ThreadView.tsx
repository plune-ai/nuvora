import { useEffect, useState } from 'react'
import {
  IpcChannel,
  type AccountSummary,
  type MessageBody,
  type ThreadView as ThreadData
} from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import { errorText, formatMessageTime, labelColour, senderLabel } from './util'
import { addableLabels, applyLabelsEvent } from './labels'
import { formatBytes } from './reading'
import type { ReplyMode } from './reply'
import BodyFrame from './BodyFrame'
import InlineReply from './InlineReply'
import InviteCard from './InviteCard'
import Icon from './icons'
import { isCalendarInvite } from './attachments'
import SpeedReader from './SpeedReader'
import { AiBlock, AiChip } from './ai-chip'
import { runAi, useAiAvailable, type AiChipState } from './ai-hooks'

type BodyState =
  | { status: 'loading' }
  | { status: 'ready'; body: MessageBody }
  | { status: 'error'; message: string }

export interface ThreadViewProps {
  /** The message whose inbox row was clicked; the whole thread opens around it. */
  messageId: number
  /** Render clock for header timestamps (kept out of render, like MessageList). */
  now: number
  /**
   * Open the composer prefilled to reply to / forward the given message (#158). `text` carries
   * whatever was typed in the inline box when the user chose to expand it (#41).
   */
  onReply: (messageId: number, mode: ReplyMode, text?: string) => void
  /** Open with the inline reply box already up — quick reply from the feed (#41). */
  replyOnOpen?: boolean
  onClose: () => void
  /** Accounts — the source of each message's Gmail label catalog for the add-picker (#35). */
  accounts: AccountSummary[]
  /** Add/remove a Gmail label on a message (#35); optimistic via `mail:setLabel`. */
  onSetLabel: (messageId: number, name: string, op: 'add' | 'remove') => void
}

/**
 * The reading pane (#29): a thread as a newest-first accordion. One message is expanded at a time
 * (the newest by default); expanding one lazily loads its body via `mail:messageBody`, which
 * live-fetches the source on first open (#80 trigger). Bodies render in a sandboxed {@link BodyFrame}.
 */
function ThreadView({
  messageId,
  now,
  onReply,
  replyOnOpen,
  onClose,
  accounts,
  onSetLabel
}: ThreadViewProps): React.JSX.Element {
  const [thread, setThread] = useState<ThreadData | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bodies, setBodies] = useState<Record<number, BodyState>>({})
  // #41: which message has its inline reply box open, or null. One at a time — two open boxes
  // would be two half-written replies to the same thread.
  const [replyingTo, setReplyingTo] = useState<number | null>(replyOnOpen ? messageId : null)

  // Load the thread on mount. `messageId` is stable per instance — InboxApp keys ThreadView by
  // it, so switching messages remounts with fresh state (no synchronous reset needed here, which
  // also keeps setState out of the effect body). `active` guards a late response after unmount.
  useEffect(() => {
    let active = true
    window.mailAPI
      .getThread(messageId)
      .then((t) => {
        if (!active) return
        setThread(t)
        setOpenId(t.messages[0]?.id ?? null) // newest-first → first is the one to expand
      })
      .catch((e) => {
        if (active) setError(errorText(e))
      })
    return () => {
      active = false
    }
  }, [messageId])

  /**
   * Refetch the thread after an inline reply lands (#41) — the sent message belongs in it. It
   * arrives via the Sent folder's next sync, so this may show it a moment later; the refetch is
   * what makes it appear at all without closing and reopening the pane.
   */
  const reloadThread = (): void => {
    window.mailAPI
      .getThread(messageId)
      .then(setThread)
      .catch((e) => console.error('[thread] reload after reply failed:', e))
  }

  // Load the expanded message's body on demand. A not-yet-loaded id is simply absent from
  // `bodies` and renders as loading, so no synchronous placeholder is set here; re-opening a
  // cached body shows it at once (getMessageBody re-reads cheaply and refreshes it in place).
  useEffect(() => {
    if (openId == null) return
    const id = openId
    let active = true
    window.mailAPI
      .getMessageBody(id)
      .then((body) => {
        if (active) setBodies((b) => ({ ...b, [id]: { status: 'ready', body } }))
      })
      .catch((e) => {
        if (active)
          setBodies((b) =>
            // Don't let a background-refetch error clobber a body we already have.
            b[id]?.status === 'ready'
              ? b
              : { ...b, [id]: { status: 'error', message: errorText(e) } }
          )
      })
    return () => {
      active = false
    }
  }, [openId])

  // #35: keep this pane's own thread copy in step with a label add/remove. The same `mail:labels`
  // push that patches the inbox feed patches the open thread's chips here — no refetch, single source.
  useIpcEvent(IpcChannel.MailLabels, (evt) =>
    setThread((t) => (t ? { ...t, messages: applyLabelsEvent(t.messages, evt) } : t))
  )

  // #52: the thread's AI summary. Availability is asked once per pane mount; without a
  // config the chip doesn't render at all. Hooks stay above the early returns below.
  const aiAvailable = useAiAvailable()
  const [ai, setAi] = useState<AiChipState>({ running: false, text: null, error: null })
  const summarize = (): void => void runAi(setAi, () => window.mailAPI.aiSummarize(messageId))

  if (error) {
    return (
      <section className="thread-view thread-view--state" role="alert">
        <span>Couldn’t open this conversation.</span>
        <span className="inbox-state__detail">{error}</span>
        <button type="button" className="inbox-state__retry" onClick={onClose}>
          Close
        </button>
      </section>
    )
  }
  if (!thread) {
    return (
      <section className="thread-view thread-view--state" role="status" aria-live="polite">
        <span className="inbox-state__spinner" aria-hidden="true" />
        <span>Loading conversation…</span>
      </section>
    )
  }

  return (
    <section className="thread-view" aria-label="Conversation">
      <header className="thread-view__header">
        <button
          type="button"
          className="thread-view__back"
          onClick={onClose}
          aria-label="Close conversation"
        >
          <Icon name="close" size={15} />
        </button>
        <h2 className="thread-view__subject">{thread.subject?.trim() || '(no subject)'}</h2>
        {thread.messages.length > 1 ? (
          <span className="thread-view__count">{thread.messages.length}</span>
        ) : null}
        <AiChip
          available={aiAvailable}
          running={ai.running}
          label="Summarize"
          onClick={summarize}
        />
      </header>
      <AiBlock state={ai} />
      <div className="thread-view__messages">
        {thread.messages.map((m) => {
          const open = m.id === openId
          return (
            <article key={m.id} className={`thread-msg${open ? ' thread-msg--open' : ''}`}>
              <button
                type="button"
                className="thread-msg__header"
                onClick={() => setOpenId(open ? null : m.id)}
                aria-expanded={open}
              >
                <span className="thread-msg__sender">{senderLabel(m)}</span>
                <span className="thread-msg__time">{formatMessageTime(m.date, now)}</span>
                {!open && m.snippet ? (
                  <span className="thread-msg__snippet">{m.snippet}</span>
                ) : null}
                {/* Gmail label chips (#35) — shown collapsed and expanded, same hue as the list row. */}
                {m.labels.length > 0 ? (
                  <span className="thread-msg__labels">
                    {m.labels.map((name) => (
                      <span
                        key={name}
                        className="label-chip"
                        style={{ background: labelColour(name) }}
                      >
                        {name}
                      </span>
                    ))}
                  </span>
                ) : null}
              </button>
              {open ? (
                <>
                  {/* #35: manage this message's Gmail labels — removable chips + a catalog picker. */}
                  <LabelEditor
                    messageId={m.id}
                    labels={m.labels}
                    catalog={
                      accounts.find((a) => a.id === m.accountId)?.labels.map((l) => l.name) ?? []
                    }
                    onSetLabel={onSetLabel}
                  />
                  <MessageContent
                    state={bodies[m.id]}
                    messageId={m.id}
                    fromAddress={m.fromAddress}
                    onReply={onReply}
                    onQuickReply={setReplyingTo}
                    replying={replyingTo === m.id}
                    onCloseReply={() => setReplyingTo(null)}
                    onSent={reloadThread}
                  />
                </>
              ) : null}
            </article>
          )
        })}
      </div>
    </section>
  )
}

/** The expanded message: reply actions (#158), its sandboxed body, and a downloadable attachment list (#29). */
function MessageContent({
  state,
  messageId,
  fromAddress,
  onReply,
  onQuickReply,
  replying,
  onCloseReply,
  onSent
}: {
  state: BodyState | undefined
  messageId: number
  fromAddress: string | null
  onReply: (messageId: number, mode: ReplyMode, text?: string) => void
  /** Open the inline reply box under this message (#41). */
  onQuickReply: (messageId: number) => void
  /** True while this message's inline box is open. */
  replying: boolean
  onCloseReply: () => void
  onSent: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState<number | null>(null)
  // #55: the Speed Reader overlay over this message's fetched plaintext. Hooks stay
  // above the early returns below.
  const [speedReading, setSpeedReading] = useState(false)

  if (!state || state.status === 'loading') {
    return (
      <div
        className="thread-msg__content thread-msg__content--state"
        role="status"
        aria-live="polite"
      >
        <span className="inbox-state__spinner" aria-hidden="true" />
        <span>Loading message…</span>
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div className="thread-msg__content thread-msg__content--state" role="alert">
        <span>Couldn’t load this message.</span>
        <span className="inbox-state__detail">{state.message}</span>
      </div>
    )
  }

  const { body } = state
  const invites = body.attachments.filter((a) => isCalendarInvite(a.mimeType, a.filename))
  // #230: export the raw message as .eml. Fire-and-forget like download: main opens the save
  // dialog; a no-UID row (draft) or an offline fetch simply saves nothing.
  const exportEml = (id: number): void => {
    setBusy(id)
    window.mailAPI
      .exportMessage(id)
      .catch((e) => console.error('[inbox] message export failed:', e))
      .finally(() => setBusy((cur) => (cur === id ? null : cur)))
  }
  // #275: print via the system dialog — main renders the same document in a hidden window.
  // Fire-and-forget; a failed print simply leaves the reading pane as it was.
  const print = (id: number): void => {
    setBusy(id)
    window.mailAPI
      .printMessage(id)
      .catch((e) => console.error('[inbox] message print failed:', e))
      .finally(() => setBusy((cur) => (cur === id ? null : cur)))
  }
  // #97: pop this message out into its own window — keep it visible while scanning others.
  const openInWindow = (id: number): void => {
    void window.mailAPI
      .openMessageWindow(id)
      .catch((e) => console.error('[inbox] open window failed:', e))
  }
  const download = (id: number): void => {
    setBusy(id)
    window.mailAPI
      .downloadAttachment(id)
      .catch((e) => console.error('[inbox] attachment download failed:', e))
      .finally(() => setBusy((cur) => (cur === id ? null : cur)))
  }

  return (
    <div className="thread-msg__content">
      {speedReading ? (
        <SpeedReader text={body.bodyText ?? ''} onClose={() => setSpeedReading(false)} />
      ) : null}
      <div className="thread-msg__actions">
        {/* #41: Reply opens the inline box; the full composer is one click further in, from
            "Open composer" there. A short reply is the common case, so it gets the short path. */}
        <button
          type="button"
          className="thread-msg__action"
          onClick={() => onQuickReply(messageId)}
        >
          Reply
        </button>
        <button
          type="button"
          className="thread-msg__action"
          onClick={() => onReply(messageId, 'replyAll')}
        >
          Reply all
        </button>
        <button
          type="button"
          className="thread-msg__action"
          onClick={() => openInWindow(messageId)}
        >
          Open in window
        </button>
        <button type="button" className="thread-msg__action" onClick={() => setSpeedReading(true)}>
          Speed read
        </button>
        <button
          type="button"
          className="thread-msg__action"
          disabled={busy === messageId}
          onClick={() => print(messageId)}
        >
          {busy === messageId ? 'Printing…' : 'Print'}
        </button>
        <button
          type="button"
          className="thread-msg__action"
          disabled={busy === messageId}
          onClick={() => exportEml(messageId)}
        >
          {busy === messageId ? 'Exporting…' : 'Export'}
        </button>
        <button
          type="button"
          className="thread-msg__action"
          onClick={() => onReply(messageId, 'forward')}
        >
          Forward
        </button>
      </div>
      {replying ? (
        <InlineReply
          messageId={messageId}
          onExpand={(text) => {
            onCloseReply()
            // Hand what's typed to the full composer rather than dropping it: the user chose to
            // keep writing, not to start over.
            onReply(messageId, 'reply', text)
          }}
          onClose={onCloseReply}
          onSent={onSent}
        />
      ) : null}
      <BodyFrame
        html={body.bodyHtml}
        text={body.bodyText}
        messageId={messageId}
        fromAddress={fromAddress}
      />
      {/* #50: an .ics / text-calendar attachment is an invitation — parsed and offered
          as RSVP buttons (or a plain "Add to calendar") above the file list. The file
          itself stays downloadable below either way. */}
      {invites.length > 0 ? (
        <div className="invite-cards">
          {invites.map((a) => (
            <InviteCard key={a.id} attachmentId={a.id} />
          ))}
        </div>
      ) : null}
      {body.attachments.length > 0 ? (
        <ul className="attach-list">
          {body.attachments.map((a) => (
            <li key={a.id} className="attach-list__item">
              <span className="attach-list__icon" aria-hidden="true">
                <Icon name="paperclip" size={14} />
              </span>
              <span className="attach-list__name">{a.filename || 'attachment'}</span>
              {a.size != null ? (
                <span className="attach-list__size">{formatBytes(a.size)}</span>
              ) : null}
              <button
                type="button"
                className="attach-list__save"
                disabled={busy === a.id}
                onClick={() => download(a.id)}
              >
                {busy === a.id ? 'Saving…' : 'Download'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {body.bodyUnavailable ? (
        <p className="thread-msg__notice">Body unavailable. This view only displays plain text.</p>
      ) : !body.fetched ? (
        <p className="thread-msg__notice">
          This message hasn’t been downloaded yet — reconnect to load it.
        </p>
      ) : null}
    </div>
  )
}

/**
 * Gmail label editor for the expanded message (#35): the message's labels as removable chips plus a
 * native add-picker of the account's catalog labels it doesn't already carry. Renders nothing for a
 * non-Gmail account (no catalog, no labels) so the pane stays clean. Each action is optimistic — the
 * `mail:labels` push updates the chips here and in the feed; a native `<select>` keeps the picker
 * dependency-free (ponytail: swap for a searchable popover if a catalog ever grows large).
 */
function LabelEditor({
  messageId,
  labels,
  catalog,
  onSetLabel
}: {
  messageId: number
  labels: string[]
  catalog: string[]
  onSetLabel: (messageId: number, name: string, op: 'add' | 'remove') => void
}): React.JSX.Element | null {
  const addable = addableLabels(catalog, labels)
  if (labels.length === 0 && addable.length === 0) return null
  return (
    <div className="label-editor">
      {labels.map((name) => (
        <span
          key={name}
          className="label-chip label-chip--editable"
          style={{ background: labelColour(name) }}
        >
          {name}
          <button
            type="button"
            className="label-chip__x"
            aria-label={`Remove label ${name}`}
            onClick={() => onSetLabel(messageId, name, 'remove')}
          >
            <Icon name="close" size={11} />
          </button>
        </span>
      ))}
      {addable.length > 0 ? (
        <select
          className="label-editor__add"
          aria-label="Add label"
          value=""
          onChange={(e) => {
            if (e.target.value) onSetLabel(messageId, e.target.value, 'add')
          }}
        >
          <option value="">+ Label</option>
          {addable.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  )
}

export default ThreadView
