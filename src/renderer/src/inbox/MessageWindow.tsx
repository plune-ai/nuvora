import { useEffect, useState } from 'react'
import type { MessageBody, ThreadView as ThreadData } from '@shared/ipc'
import { formatMessageTime, senderLabel } from './util'
import { formatBytes } from './reading'
import { isCalendarInvite } from './attachments'
import BodyFrame from './BodyFrame'
import InviteCard from './InviteCard'
import { errorText } from './util'

/**
 * A standalone message window (#97, last slice of the issue): what "Open in window"
 * opens — the thread's content, rendered like the reading pane, in a window of its own.
 *
 * Deliberately **read-focused**: bodies, attachments, invite cards and the Print/Export
 * actions all work; replying stays in the main window's composer, which owns drafts,
 * signatures and the outbox surface — duplicating that wiring here would split the
 * compose UX in two for no triage gain. The window is disposable: closing it loses
 * nothing, the mail lives in the store.
 */

type State =
  { kind: 'loading' } | { kind: 'ready'; thread: ThreadData } | { kind: 'error'; message: string }

interface BodyState {
  status: 'loading' | 'ready' | 'error'
  body?: MessageBody
  message?: string
}

function MessageWindow({ messageId }: { messageId: number }): React.JSX.Element {
  const [now] = useState(() => Date.now())
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [bodies, setBodies] = useState<Record<number, BodyState>>({})
  const [openId, setOpenId] = useState<number | null>(null)

  useEffect(() => {
    window.mailAPI
      .getThread(messageId)
      .then((thread) => {
        setState({ kind: 'ready', thread })
        // Newest-first like the reading pane; open the message the window was opened for.
        const open = thread.messages.find((m) => m.id === messageId) ?? thread.messages[0]
        if (open) {
          setOpenId(open.id)
          setBodies((b) => ({ ...b, [open.id]: { status: 'loading' } }))
          window.mailAPI
            .getMessageBody(open.id)
            .then((body) => setBodies((b) => ({ ...b, [open.id]: { status: 'ready', body } })))
            .catch((e) =>
              setBodies((b) => ({ ...b, [open.id]: { status: 'error', message: errorText(e) } }))
            )
        }
      })
      .catch((e) => setState({ kind: 'error', message: errorText(e) }))
  }, [messageId])

  const expand = (id: number): void => {
    setOpenId(id)
    if (bodies[id]) return
    setBodies((b) => ({ ...b, [id]: { status: 'loading' } }))
    window.mailAPI
      .getMessageBody(id)
      .then((body) => setBodies((b) => ({ ...b, [id]: { status: 'ready', body } })))
      .catch((e) => setBodies((b) => ({ ...b, [id]: { status: 'error', message: errorText(e) } })))
  }

  const print = (id: number): void => {
    void window.mailAPI.printMessage(id).catch((e) => console.error('[window] print failed:', e))
  }
  const exportEml = (id: number): void => {
    void window.mailAPI.exportMessage(id).catch((e) => console.error('[window] export failed:', e))
  }
  const download = (id: number): void => {
    void window.mailAPI
      .downloadAttachment(id)
      .catch((e) => console.error('[window] download failed:', e))
  }

  if (state.kind === 'loading') {
    return (
      <div className="msg-window" role="status" aria-live="polite">
        <span className="inbox-state__spinner" aria-hidden="true" />
        <span>Loading message…</span>
      </div>
    )
  }
  if (state.kind === 'error') {
    return (
      <div className="msg-window" role="alert">
        <span>Couldn’t load this message.</span>
        <span className="inbox-state__detail">{state.message}</span>
      </div>
    )
  }

  const { thread } = state

  return (
    <div className="msg-window">
      <header className="msg-window__head">
        <span className="msg-window__subject">{thread.subject ?? '(no subject)'}</span>
        <button
          type="button"
          className="thread-msg__action"
          onClick={() => {
            void window.close()
          }}
        >
          Close
        </button>
      </header>
      <div className="msg-window__body">
        {thread.messages.map((m) => {
          const b = bodies[m.id]
          const invites =
            b?.status === 'ready'
              ? b.body!.attachments.filter((a) => isCalendarInvite(a.mimeType, a.filename))
              : []
          return (
            <article key={m.id} className="thread-msg">
              <button
                type="button"
                className="msg-window__row"
                onClick={() => expand(m.id)}
                aria-expanded={openId === m.id}
              >
                <span className="msg-window__sender">{senderLabel(m)}</span>
                <span className="msg-window__date">{formatMessageTime(m.date, now)}</span>
              </button>
              {openId === m.id && b ? (
                <div className="thread-msg__content">
                  <div className="thread-msg__actions">
                    <button
                      type="button"
                      className="thread-msg__action"
                      onClick={() => print(m.id)}
                    >
                      Print
                    </button>
                    <button
                      type="button"
                      className="thread-msg__action"
                      onClick={() => exportEml(m.id)}
                    >
                      Export
                    </button>
                  </div>
                  {b.status === 'loading' ? <p className="msg-list__empty">Loading…</p> : null}
                  {b.status === 'error' ? (
                    <p className="compose__error" role="alert">
                      {b.message}
                    </p>
                  ) : null}
                  {b.status === 'ready' && b.body ? (
                    <>
                      <BodyFrame
                        html={b.body.bodyHtml}
                        text={b.body.bodyText}
                        messageId={m.id}
                        fromAddress={m.fromAddress}
                      />
                      {invites.length > 0 ? (
                        <div className="invite-cards">
                          {invites.map((a) => (
                            <InviteCard key={a.id} attachmentId={a.id} />
                          ))}
                        </div>
                      ) : null}
                      {b.body.attachments.length > 0 ? (
                        <ul className="attach-list">
                          {b.body.attachments.map((a) => (
                            <li key={a.id} className="attach-list__item">
                              <span className="attach-list__name">
                                {a.filename || 'attachment'}
                              </span>
                              {a.size != null ? (
                                <span className="attach-list__size">{formatBytes(a.size)}</span>
                              ) : null}
                              <button
                                type="button"
                                className="attach-list__save"
                                onClick={() => download(a.id)}
                              >
                                Download
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </article>
          )
        })}
      </div>
    </div>
  )
}

export default MessageWindow
