import type { AccountSummary, ScheduledMessage } from '@shared/ipc'
import { accountColor, accountLabel, formatFutureTime } from './util'
import Icon from './icons'

export interface ScheduledListProps {
  messages: ScheduledMessage[]
  /** One clock per render so every row phrases its send time consistently. */
  now: number
  accounts: AccountSummary[]
  /** Drop a scheduled message without reopening it. */
  onCancel: (id: number) => void
  /** Cancel it and reopen the content in the composer — editing is cancel + reopen (#37). */
  onEdit: (message: ScheduledMessage) => void
  state: 'loading' | 'ready' | 'error'
  error: string | null
  onRetry: () => void
}

/**
 * The "Scheduled" feed (#37): messages waiting to be sent, soonest first.
 *
 * A plain list, not the virtualized {@link MessageList}: a scheduled message is a queued *draft*,
 * not a stored one — it has no message id, sender, flags or labels, so it doesn't fit `InboxMessage`
 * without lying about it. And there are a handful of these, never thousands, so windowing would be
 * scaffolding for a scale that can't happen.
 */
function ScheduledList({
  messages,
  now,
  accounts,
  onCancel,
  onEdit,
  state,
  error,
  onRetry
}: ScheduledListProps): React.JSX.Element {
  if (state === 'loading' && messages.length === 0) {
    return <p className="msg-list__empty">Loading…</p>
  }
  if (state === 'error') {
    return (
      <p className="msg-list__empty" role="alert">
        {error ?? 'Could not load scheduled mail.'}{' '}
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      </p>
    )
  }
  if (messages.length === 0) {
    return <p className="msg-list__empty">Nothing scheduled.</p>
  }

  return (
    <ul className="scheduled-list">
      {messages.map((s) => {
        const account = accounts.find((a) => a.id === s.accountId)
        return (
          <li key={s.id} className="scheduled-row">
            <span
              className="msg-row__stripe"
              style={{ background: accountColor(s.accountId) }}
              aria-hidden="true"
            />
            <span className="scheduled-row__body">
              <span className="scheduled-row__top">
                <span className="scheduled-row__to">
                  To: {s.message.to.join(', ') || '(nobody)'}
                </span>
                <span className="scheduled-row__when">
                  <Icon name="calendar" size={12} />
                  {formatFutureTime(s.sendAt, now)}
                </span>
              </span>
              <span className="scheduled-row__subject">
                {s.message.subject.trim() || '(no subject)'}
              </span>
              {account ? (
                <span className="scheduled-row__from">from {accountLabel(account)}</span>
              ) : null}
            </span>
            <span className="scheduled-row__actions">
              <button type="button" className="inbox-bulkbar__btn" onClick={() => onEdit(s)}>
                Edit
              </button>
              <button type="button" className="inbox-bulkbar__btn" onClick={() => onCancel(s.id)}>
                Cancel
              </button>
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export default ScheduledList
