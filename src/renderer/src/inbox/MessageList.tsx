import { List, type RowComponentProps } from 'react-window'
import type { AccountSummary, InboxMessage, MailMoveTarget, MessageFlagChanges } from '@shared/ipc'
import { accountColor, formatMessageTime, initial, labelColour, senderLabel } from './util'
import { splitHighlight } from './search'
import { formatSnoozeReturn } from './snooze'
import { setMessageDrag } from './dnd'

/** Fixed row height — the mockup rows are uniform, so a fixed size keeps the list cheapest. */
const ROW_HEIGHT = 72

/**
 * A feed row: a plain inbox message, a search hit (#33) that also carries a `highlight` — the
 * FTS5 `snippet()` excerpt with `<mark>…</mark>` around the matched terms, shown in place of the
 * stored snippet — or a snoozed message (#36) carrying its return time. Both extras are optional
 * so the one list renders the inbox, search, drafts, label and snoozed feeds alike.
 */
export type ListMessage = InboxMessage & { highlight?: string; snoozeUntil?: number }

/**
 * Render a search-hit excerpt: the matched runs in <mark>, everything else as plain text. The
 * excerpt is NOT HTML-escaped by FTS5, so we split it (see splitHighlight) and emit React text
 * nodes — React escapes them — instead of `dangerouslySetInnerHTML`, which would run injected HTML.
 */
function Highlight({ value }: { value: string }): React.JSX.Element {
  return (
    <>
      {splitHighlight(value).map((seg, i) =>
        seg.hit ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>
      )}
    </>
  )
}

interface RowData {
  messages: ListMessage[]
  /** One clock per render so every visible row formats its timestamp consistently. */
  now: number
  /** Open a message's thread in the reading pane (#29). */
  onOpen: (id: number) => void
  /** Toggle a row's read/star flags (#32); omitted in the Drafts scope (no triage affordance there). */
  onToggleFlag?: (id: number, changes: MessageFlagChanges) => void
  /** Delete (→ Trash) or archive a row (#32); omitted in the Drafts scope. */
  onMove?: (id: number, target: MailMoveTarget) => void
  /** Move a row to a chosen folder (#32.3), same account or cross-account; omitted in the Drafts scope. */
  onMoveToFolder?: (id: number, folderId: number) => void
  /** Every account's folders — the move-to-folder picker's options, grouped by account. */
  accounts: AccountSummary[]
  /** Checkbox-selected row ids for bulk actions (#32.4); empty set when multi-select is off. */
  selectedIds: Set<number>
  /** Toggle a row's checkbox; a shift-click extends a range from the anchor (#32.4). Off in Drafts. */
  onToggleSelect?: (id: number, shiftKey: boolean) => void
  /** Right-click a row → open its context menu at the pointer (#32.4). Off in Drafts. */
  onContextMenu?: (id: number, x: number, y: number) => void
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
  onToggleFlag,
  onMove,
  onMoveToFolder,
  accounts,
  selectedIds,
  onToggleSelect,
  onContextMenu,
  selectedId
}: RowComponentProps<RowData>): React.JSX.Element {
  const m = messages[index]
  const sender = senderLabel(m)
  const color = accountColor(m.accountId)
  const selected = m.id === selectedId
  const checked = selectedIds.has(m.id)
  const classes =
    'msg-row' +
    (m.seen ? '' : ' msg-row--unread') +
    (selected ? ' msg-row--selected' : '') +
    (checked ? ' msg-row--checked' : '')
  return (
    <div
      className={classes}
      style={style}
      {...ariaAttributes}
      tabIndex={0}
      aria-selected={selected}
      // Drag a row onto a Sidebar folder to move it (#35.1). Gated on the same `onMoveToFolder` the
      // picker uses, so dragging is off in the search/drafts scopes where the move action is off too.
      draggable={!!onMoveToFolder}
      onDragStart={onMoveToFolder ? (e) => setMessageDrag(e.dataTransfer, m.id) : undefined}
      onClick={() => onOpen(m.id)}
      onContextMenu={
        onContextMenu
          ? (e) => {
              e.preventDefault()
              onContextMenu(m.id, e.clientX, e.clientY)
            }
          : undefined
      }
      onKeyDown={(e) => {
        // Only the row itself opens on Enter/Space — a keypress on a nested flag button is its own.
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onOpen(m.id)
        }
      }}
    >
      {onToggleSelect ? (
        <input
          type="checkbox"
          className="msg-row__select"
          checked={checked}
          aria-label={checked ? 'Deselect message' : 'Select message'}
          // Logic lives in onClick (it carries shiftKey for range-select); onChange is a no-op so the
          // controlled checkbox doesn't warn. stopPropagation keeps the click off the row's open handler.
          onClick={(e) => {
            e.stopPropagation()
            onToggleSelect(m.id, e.shiftKey)
          }}
          onChange={() => {}}
        />
      ) : null}
      <span className="msg-row__stripe" style={{ background: color }} aria-hidden="true" />
      <span className="msg-row__avatar" style={{ background: color }} aria-hidden="true">
        {initial(sender)}
      </span>
      <span className="msg-row__body">
        <span className="msg-row__top">
          <span className="msg-row__sender">{sender}</span>
          {/* #36: in the Snoozed feed the useful time is when it comes BACK, not when it arrived. */}
          <span className="msg-row__time">
            {m.snoozeUntil != null
              ? `💤 ${formatSnoozeReturn(m.snoozeUntil, now)}`
              : formatMessageTime(m.date, now)}
          </span>
        </span>
        <span className="msg-row__subjectline">
          <span className="msg-row__subject">{m.subject?.trim() || '(no subject)'}</span>
          {/* Gmail label chips (#35), deterministic hue per name. They share the subject line and
              flex-shrink the subject; a long label list clips (overflow) rather than growing the row. */}
          {m.labels.length > 0 ? (
            <span className="msg-row__labels">
              {m.labels.map((name) => (
                <span key={name} className="label-chip" style={{ background: labelColour(name) }}>
                  {name}
                </span>
              ))}
            </span>
          ) : null}
        </span>
        {m.highlight ? (
          <span className="msg-row__snippet">
            <Highlight value={m.highlight} />
          </span>
        ) : m.snippet ? (
          <span className="msg-row__snippet">{m.snippet}</span>
        ) : null}
      </span>
      {m.hasAttachments ? (
        <span className="msg-row__attach" title="Has attachments" aria-label="Has attachments">
          📎
        </span>
      ) : null}
      {onToggleFlag || onMove || onMoveToFolder ? (
        <span className="msg-row__actions">
          {onToggleFlag ? (
            <>
              <button
                type="button"
                className={`msg-row__flag${m.flagged ? ' msg-row__flag--on' : ''}`}
                aria-pressed={m.flagged}
                aria-label={m.flagged ? 'Remove star' : 'Star'}
                title={m.flagged ? 'Remove star' : 'Star'}
                onClick={(e) => {
                  e.stopPropagation() // don't open the thread — this row action stands alone
                  onToggleFlag(m.id, { flagged: !m.flagged })
                }}
              >
                {m.flagged ? '★' : '☆'}
              </button>
              <button
                type="button"
                className={`msg-row__read${m.seen ? '' : ' msg-row__read--unread'}`}
                aria-pressed={!m.seen}
                aria-label={m.seen ? 'Mark as unread' : 'Mark as read'}
                title={m.seen ? 'Mark as unread' : 'Mark as read'}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleFlag(m.id, { seen: !m.seen })
                }}
              />
            </>
          ) : null}
          {onMove ? (
            <>
              <button
                type="button"
                className="msg-row__move"
                aria-label="Archive"
                title="Archive"
                onClick={(e) => {
                  e.stopPropagation()
                  onMove(m.id, 'archive')
                }}
              >
                🗄
              </button>
              <button
                type="button"
                className="msg-row__move"
                aria-label="Delete"
                title="Delete"
                onClick={(e) => {
                  e.stopPropagation()
                  onMove(m.id, 'trash')
                }}
              >
                🗑
              </button>
            </>
          ) : null}
          {/* Move to any folder (#32.3): a native <select> so its list draws over the virtualized
              scroll container (a custom popover would be clipped) and is keyboard/AT-accessible for
              free. Options are grouped by account (optgroup label = email); picking a folder on
              another account is the cross-account move. Value stays "" — it's an action, not state. */}
          {onMoveToFolder ? (
            <select
              className="msg-row__moveto"
              aria-label="Move to folder"
              title="Move to folder"
              value=""
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onChange={(e) => {
                e.stopPropagation()
                const folderId = Number(e.target.value)
                if (folderId) onMoveToFolder(m.id, folderId)
              }}
            >
              <option value="" disabled>
                📁
              </option>
              {accounts.map((a) => (
                <optgroup key={a.id} label={a.email}>
                  {a.folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          ) : null}
        </span>
      ) : (
        <span
          className={`msg-row__dot${m.seen ? ' msg-row__dot--placeholder' : ''}`}
          aria-hidden="true"
        />
      )}
    </div>
  )
}

export interface MessageListProps {
  messages: ListMessage[]
  /** Render clock, captured at load time (kept out of render so timestamps stay pure). */
  now: number
  state: 'loading' | 'ready' | 'error'
  error: string | null
  onRetry: () => void
  /** Text for the empty state — e.g. "No results." on the search feed (#33). Defaults to the inbox copy. */
  emptyLabel?: string
  /** Open a message's thread in the reading pane (#29). */
  onOpen: (id: number) => void
  /** Toggle a row's read/star flags (#32); omitted in the Drafts scope. */
  onToggleFlag?: (id: number, changes: MessageFlagChanges) => void
  /** Delete (→ Trash) or archive a row (#32); omitted in the Drafts scope. */
  onMove?: (id: number, target: MailMoveTarget) => void
  /** Move a row to a chosen folder (#32.3), same account or cross-account; omitted in the Drafts scope. */
  onMoveToFolder?: (id: number, folderId: number) => void
  /** Every account's folders — the move-to-folder picker's options. */
  accounts: AccountSummary[]
  /** Checkbox-selected row ids for bulk actions (#32.4); empty set when multi-select is off. */
  selectedIds: Set<number>
  /** Toggle a row's checkbox; a shift-click extends a range from the anchor (#32.4). Off in Drafts. */
  onToggleSelect?: (id: number, shiftKey: boolean) => void
  /** Right-click a row → open its context menu at the pointer (#32.4). Off in Drafts. */
  onContextMenu?: (id: number, x: number, y: number) => void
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
  emptyLabel = 'No messages yet.',
  onOpen,
  onToggleFlag,
  onMove,
  onMoveToFolder,
  accounts,
  selectedIds,
  onToggleSelect,
  onContextMenu,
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
        <span>{emptyLabel}</span>
      </div>
    )
  }

  return (
    <List
      className="msg-list"
      rowComponent={Row}
      rowCount={messages.length}
      rowHeight={ROW_HEIGHT}
      rowProps={{
        messages,
        now,
        onOpen,
        onToggleFlag,
        onMove,
        onMoveToFolder,
        accounts,
        selectedIds,
        onToggleSelect,
        onContextMenu,
        selectedId
      }}
      style={{ height: '100%' }}
    />
  )
}

export default MessageList
