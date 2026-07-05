import { List, type RowComponentProps } from 'react-window'
import type { InboxMessage } from '@shared/ipc'
import { accountColor, formatMessageTime, initial, senderLabel } from './util'

/** Fixed row height — the mockup rows are uniform, so a fixed size keeps the list cheapest. */
const ROW_HEIGHT = 72

interface RowData {
  messages: InboxMessage[]
  /** One clock per render so every visible row formats its timestamp consistently. */
  now: number
  /** Open a message's thread in the reading pane (#29). */
  onOpen: (id: number) => void
  /** The message currently open in the reading pane, highlighted here. */
  selectedId: number | null
}

/**
 * One virtualized inbox row. react-window positions it absolutely and hands us `style`
 * (top/height/width) plus `ariaAttributes` — both MUST be applied, or rows stack at 0,0
 * and screen readers lose the list semantics. Clicking (or Enter/Space) opens the thread.
 */
function Row({
  index,
  style,
  ariaAttributes,
  messages,
  now,
  onOpen,
  selectedId
}: RowComponentProps<RowData>): React.JSX.Element {
  const m = messages[index]
  const sender = senderLabel(m)
  const color = accountColor(m.accountId)
  const selected = m.id === selectedId
  const classes =
    'msg-row' + (m.seen ? '' : ' msg-row--unread') + (selected ? ' msg-row--selected' : '')
  return (
    <div
      className={classes}
      style={style}
      {...ariaAttributes}
      tabIndex={0}
      aria-selected={selected}
      onClick={() => onOpen(m.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen(m.id)
        }
      }}
    >
      <span className="msg-row__stripe" style={{ background: color }} aria-hidden="true" />
      <span className="msg-row__avatar" style={{ background: color }} aria-hidden="true">
        {initial(sender)}
      </span>
      <span className="msg-row__body">
        <span className="msg-row__top">
          <span className="msg-row__sender">{sender}</span>
          <span className="msg-row__time">{formatMessageTime(m.date, now)}</span>
        </span>
        <span className="msg-row__subject">{m.subject?.trim() || '(no subject)'}</span>
        {m.snippet ? <span className="msg-row__snippet">{m.snippet}</span> : null}
      </span>
      {m.hasAttachments ? (
        <span className="msg-row__attach" title="Has attachments" aria-label="Has attachments">
          📎
        </span>
      ) : null}
      <span
        className={`msg-row__dot${m.seen ? ' msg-row__dot--placeholder' : ''}`}
        aria-hidden="true"
      />
    </div>
  )
}

export interface MessageListProps {
  messages: InboxMessage[]
  /** Render clock, captured at load time (kept out of render so timestamps stay pure). */
  now: number
  state: 'loading' | 'ready' | 'error'
  error: string | null
  onRetry: () => void
  /** Open a message's thread in the reading pane (#29). */
  onOpen: (id: number) => void
  /** The message currently open in the reading pane, highlighted in the list. */
  selectedId: number | null
}

/**
 * The unified message feed. Loading / empty / error states only take over when there is
 * nothing to show — a background refresh (or a failed one) keeps the current rows visible
 * instead of flashing a spinner over them.
 */
function MessageList({
  messages,
  now,
  state,
  error,
  onRetry,
  onOpen,
  selectedId
}: MessageListProps): React.JSX.Element {
  if (messages.length === 0) {
    if (state === 'loading') {
      return (
        <div className="inbox-state" role="status" aria-live="polite">
          <span className="inbox-state__spinner" aria-hidden="true" />
          <span>Loading messages…</span>
        </div>
      )
    }
    if (state === 'error') {
      return (
        <div className="inbox-state" role="alert">
          <span>Couldn’t load messages.</span>
          {error ? <span className="inbox-state__detail">{error}</span> : null}
          <button type="button" className="inbox-state__retry" onClick={onRetry}>
            Try again
          </button>
        </div>
      )
    }
    return (
      <div className="inbox-state">
        <span>No messages yet.</span>
      </div>
    )
  }

  return (
    <List
      className="msg-list"
      rowComponent={Row}
      rowCount={messages.length}
      rowHeight={ROW_HEIGHT}
      rowProps={{ messages, now, onOpen, selectedId }}
      style={{ height: '100%' }}
    />
  )
}

export default MessageList
