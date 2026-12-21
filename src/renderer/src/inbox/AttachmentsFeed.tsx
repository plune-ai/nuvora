import { useEffect, useState } from 'react'
import type { AccountSummary, AttachmentSearchResult } from '@shared/ipc'
import AttachmentList from './AttachmentList'
import { accountLabel, errorText } from './util'
import {
  buildAttachmentFilters,
  emptyAttachmentSearchForm,
  type AttachmentSearchForm
} from './attachments'

export interface AttachmentsFeedProps {
  accounts: AccountSummary[]
  /** Render clock from the parent load — passed through so message times format deterministically. */
  now: number
  /** Jump to a hit's message (opens the shared reading pane in the parent). */
  onOpen: (messageId: number) => void
  /** Preview a hit inline (opens the shared preview pane in the parent, #34). */
  onPreview: (attachment: AttachmentSearchResult) => void
  /** The message open in the reading pane — its attachment rows are highlighted. */
  openMessageId: number | null
  /** The attachment previewing in the side pane — its row is highlighted (#34). */
  previewingId: number | null
}

/**
 * The attachments search mode (#34.2, slice a): a self-contained feed behind the sidebar's
 * "Attachments" entry. It owns its query + filter form and the `mail:searchAttachments` call;
 * a hit renders as a filename/type/size row with its message context, and opening one jumps to
 * that message via the parent's reading pane. The pure bits (MIME bucketing, size, form → filters)
 * live in `./attachments`; this component is thin glue.
 *
 * ponytail: no "New message" button here (it's a focused search view; compose lives on the mailbox
 * scopes). Inline preview of a hit is slice 34.2c/d — this slice is the mode + jump-to-message.
 */
function AttachmentsFeed({
  accounts,
  now,
  onOpen,
  onPreview,
  openMessageId,
  previewingId
}: AttachmentsFeedProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [form, setForm] = useState<AttachmentSearchForm>(emptyAttachmentSearchForm)
  const [results, setResults] = useState<AttachmentSearchResult[]>([])
  // Seeded 'loading' so the first keystroke shows a spinner, not a premature "No attachments found."
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  // Bumped by "Try again" to re-run the current query after a failed search.
  const [nonce, setNonce] = useState(0)

  // Debounced search: a non-blank query (with the current filters) runs 180ms after the last change.
  // A blank query just returns — nothing to show, and the empty-state prompt covers it (this also
  // keeps every setState inside the async callback, never synchronous in the effect body, per the
  // repo's react-hooks/set-state-in-effect rule). `active` guards a slow response from a stale query.
  useEffect(() => {
    const q = query.trim()
    if (q === '') return
    let active = true
    const filters = buildAttachmentFilters(form)
    const timer = setTimeout(() => {
      setState('loading')
      window.mailAPI
        .searchAttachments(q, filters)
        .then((hits) => {
          if (!active) return
          setResults(hits)
          setState('ready')
        })
        .catch((e) => {
          if (!active) return
          setError(errorText(e))
          setState('error')
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, form, nonce])

  const download = (attachmentId: number): void => {
    window.mailAPI
      .downloadAttachment(attachmentId)
      .catch((e) => console.error('[inbox] attachment download failed:', e))
  }

  const hasQuery = query.trim() !== ''
  // Folder options narrow to the chosen account (an all-accounts folder id would AND to nothing).
  const filterAccounts = accounts.filter(
    (a) => form.accountId === '' || String(a.id) === form.accountId
  )

  return (
    <>
      <header className="inbox-header">
        <span className="inbox-header__title">Attachments</span>
        {hasQuery && state === 'ready' ? (
          <span className="inbox-header__count">{results.length}</span>
        ) : null}
        <input
          type="search"
          className="inbox-search"
          placeholder="Search attachments…"
          aria-label="Search attachments"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </header>
      <div className="inbox-filters" role="group" aria-label="Attachment filters">
        <select
          className="inbox-filters__select"
          aria-label="Account"
          value={form.accountId}
          onChange={(e) => setForm((s) => ({ ...s, accountId: e.target.value, folderId: '' }))}
        >
          <option value="">All accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {accountLabel(a)}
            </option>
          ))}
        </select>
        <select
          className="inbox-filters__select"
          aria-label="Folder"
          value={form.folderId}
          onChange={(e) => setForm((s) => ({ ...s, folderId: e.target.value }))}
        >
          <option value="">All folders</option>
          {filterAccounts.map((a) => (
            <optgroup key={a.id} label={a.email}>
              {a.folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <label className="inbox-filters__date">
          From
          <input
            type="date"
            value={form.from}
            onChange={(e) => setForm((s) => ({ ...s, from: e.target.value }))}
          />
        </label>
        <label className="inbox-filters__date">
          To
          <input
            type="date"
            value={form.to}
            onChange={(e) => setForm((s) => ({ ...s, to: e.target.value }))}
          />
        </label>
      </div>
      <div className="msg-list-wrap">
        <AttachmentList
          results={results}
          now={now}
          state={state}
          error={error}
          onRetry={() => setNonce((n) => n + 1)}
          emptyLabel={hasQuery ? 'No attachments found.' : 'Search attachments by name or type.'}
          onOpen={onOpen}
          onPreview={onPreview}
          onDownload={download}
          selectedId={openMessageId}
          previewingId={previewingId}
        />
      </div>
    </>
  )
}

export default AttachmentsFeed
