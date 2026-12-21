import { List, type RowComponentProps } from 'react-window'
import type { AttachmentSearchResult } from '@shared/ipc'
import { accountColor, formatMessageTime, senderLabel } from './util'
import { attachmentIcon, attachmentName } from './attachments'
import { formatBytes } from './reading'
import Icon from './icons'

/** Fixed row height — attachment rows are uniform, so a fixed size keeps the virtual list cheapest. */
const ROW_HEIGHT = 72

interface RowData {
  results: AttachmentSearchResult[]
  /** One clock per render so every visible row formats its message time consistently. */
  now: number
  /** Jump to the attachment's message — opens its thread in the reading pane (#29). */
  onOpen: (messageId: number) => void
  /** Preview the attachment inline (#34) — opens the preview pane over the reading-pane slot. */
  onPreview: (attachment: AttachmentSearchResult) => void
  /** Save the attachment to disk (reuses the #29 download path). */
  onDownload: (attachmentId: number) => void
  /** The row currently shown in the side pane (open thread's message, or the previewing attachment). */
  selectedId: number | null
  /** The attachment being previewed, highlighted like the open message (#34). */
  previewingId: number | null
}

/**
 * One virtualized attachment-hit row. Like {@link ./MessageList} Row, react-window hands us
 * `style` (absolute position) and `ariaAttributes` — both MUST be spread or rows stack at 0,0.
 * Clicking (or Enter/Space) jumps to the containing message; the download button saves it.
 */
function Row({
  index,
  style,
  ariaAttributes,
  results,
  now,
  onOpen,
  onPreview,
  onDownload,
  selectedId,
  previewingId
}: RowComponentProps<RowData>): React.JSX.Element {
  const a = results[index]
  const color = accountColor(a.accountId)
  const selected = a.messageId === selectedId || a.id === previewingId
  const name = attachmentName(a.filename)
  const size = formatBytes(a.size)
  const subject = a.subject?.trim() || '(no subject)'
  return (
    <div
      className={`attach-row${selected ? ' attach-row--selected' : ''}`}
      style={style}
      {...ariaAttributes}
      tabIndex={0}
      aria-selected={selected}
      onClick={() => onOpen(a.messageId)}
      onKeyDown={(e) => {
        // Only the row itself jumps on Enter/Space — a keypress on the nested download button is its own.
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onOpen(a.messageId)
        }
      }}
    >
      <span className="attach-row__stripe" style={{ background: color }} aria-hidden="true" />
      <span className="attach-row__icon" aria-hidden="true">
        <Icon name={attachmentIcon(a.mimeType)} size={15} />
      </span>
      <span className="attach-row__body">
        <span className="attach-row__top">
          <span className="attach-row__name">{name}</span>
          {size ? <span className="attach-row__size">{size}</span> : null}
        </span>
        <span className="attach-row__context">
          <span className="attach-row__subject">{subject}</span>
          <span className="attach-row__meta">
            {senderLabel(a)} · {formatMessageTime(a.date, now)}
          </span>
        </span>
      </span>
      <button
        type="button"
        className="attach-row__action"
        aria-label={`Preview ${name}`}
        title="Preview"
        onClick={(e) => {
          e.stopPropagation() // preview stands alone — don't also jump to the message
          onPreview(a)
        }}
      >
        <Icon name="search" size={15} />
      </button>
      <button
        type="button"
        className="attach-row__action"
        aria-label={`Download ${name}`}
        title="Download"
        onClick={(e) => {
          e.stopPropagation() // download stands alone — don't also jump to the message
          onDownload(a.id)
        }}
      >
        <Icon name="chevronDown" size={15} />
      </button>
    </div>
  )
}

export interface AttachmentListProps {
  results: AttachmentSearchResult[]
  /** Render clock, captured at load time (kept out of render so message times stay pure). */
  now: number
  state: 'loading' | 'ready' | 'error'
  error: string | null
  onRetry: () => void
  /** Empty-state copy — a prompt before the first query, "No attachments found." after one. */
  emptyLabel: string
  /** Jump to an attachment's message (#29 reading pane). */
  onOpen: (messageId: number) => void
  /** Preview an attachment inline (#34). */
  onPreview: (attachment: AttachmentSearchResult) => void
  /** Save an attachment to disk (#29 download path). */
  onDownload: (attachmentId: number) => void
  /** The message open in the reading pane, highlighted here. */
  selectedId: number | null
  /** The attachment being previewed, highlighted here (#34). */
  previewingId: number | null
}

/**
 * The attachments-search feed (#34.2). Same shape as {@link ./MessageList}: loading / empty /
 * error states only take over when there's nothing to show, so a re-query keeps the current
 * rows visible instead of flashing a spinner over them.
 */
function AttachmentList({
  results,
  now,
  state,
  error,
  onRetry,
  emptyLabel,
  onOpen,
  onPreview,
  onDownload,
  selectedId,
  previewingId
}: AttachmentListProps): React.JSX.Element {
  if (results.length === 0) {
    if (state === 'loading') {
      return (
        <div className="inbox-state" role="status" aria-live="polite">
          <span className="inbox-state__spinner" aria-hidden="true" />
          <span>Searching attachments…</span>
        </div>
      )
    }
    if (state === 'error') {
      return (
        <div className="inbox-state" role="alert">
          <span>Couldn’t search attachments.</span>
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
      rowCount={results.length}
      rowHeight={ROW_HEIGHT}
      rowProps={{ results, now, onOpen, onPreview, onDownload, selectedId, previewingId }}
      style={{ height: '100%' }}
    />
  )
}

export default AttachmentList
