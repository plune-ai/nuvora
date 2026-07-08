import { useEffect, useState } from 'react'
import type { MessageBody, ThreadView as ThreadData } from '@shared/ipc'
import { errorText, formatMessageTime, labelColour, senderLabel } from './util'
import { formatBytes } from './reading'
import type { ReplyMode } from './reply'
import BodyFrame from './BodyFrame'

type BodyState =
  | { status: 'loading' }
  | { status: 'ready'; body: MessageBody }
  | { status: 'error'; message: string }

export interface ThreadViewProps {
  /** The message whose inbox row was clicked; the whole thread opens around it. */
  messageId: number
  /** Render clock for header timestamps (kept out of render, like MessageList). */
  now: number
  /** Open the composer prefilled to reply to / forward the given message (#158). */
  onReply: (messageId: number, mode: ReplyMode) => void
  onClose: () => void
}

/**
 * The reading pane (#29): a thread as a newest-first accordion. One message is expanded at a time
 * (the newest by default); expanding one lazily loads its body via `mail:messageBody`, which
 * live-fetches the source on first open (#80 trigger). Bodies render in a sandboxed {@link BodyFrame}.
 */
function ThreadView({ messageId, now, onReply, onClose }: ThreadViewProps): React.JSX.Element {
  const [thread, setThread] = useState<ThreadData | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [bodies, setBodies] = useState<Record<number, BodyState>>({})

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
          ✕
        </button>
        <h2 className="thread-view__subject">{thread.subject?.trim() || '(no subject)'}</h2>
        {thread.messages.length > 1 ? (
          <span className="thread-view__count">{thread.messages.length}</span>
        ) : null}
      </header>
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
                <MessageContent state={bodies[m.id]} messageId={m.id} onReply={onReply} />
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
  onReply
}: {
  state: BodyState | undefined
  messageId: number
  onReply: (messageId: number, mode: ReplyMode) => void
}): React.JSX.Element {
  const [busy, setBusy] = useState<number | null>(null)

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
  const download = (id: number): void => {
    setBusy(id)
    window.mailAPI
      .downloadAttachment(id)
      .catch((e) => console.error('[inbox] attachment download failed:', e))
      .finally(() => setBusy((cur) => (cur === id ? null : cur)))
  }

  return (
    <div className="thread-msg__content">
      <div className="thread-msg__actions">
        <button
          type="button"
          className="thread-msg__action"
          onClick={() => onReply(messageId, 'reply')}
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
          onClick={() => onReply(messageId, 'forward')}
        >
          Forward
        </button>
      </div>
      <BodyFrame html={body.bodyHtml} text={body.bodyText} />
      {body.attachments.length > 0 ? (
        <ul className="attach-list">
          {body.attachments.map((a) => (
            <li key={a.id} className="attach-list__item">
              <span className="attach-list__icon" aria-hidden="true">
                📎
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
      {!body.fetched ? (
        <p className="thread-msg__notice">
          This message hasn’t been downloaded yet — reconnect to load it.
        </p>
      ) : null}
    </div>
  )
}

export default ThreadView
