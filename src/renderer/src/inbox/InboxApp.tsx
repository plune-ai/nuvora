import { useCallback, useEffect, useState } from 'react'
import { IpcChannel, type AccountSummary, type InboxMessage } from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import Sidebar, { type InboxSelection } from './Sidebar'
import MessageList from './MessageList'
import ThreadView from './ThreadView'
import Composer from './Composer'
import type { ComposeDraft } from './compose'
import { buildReplyDraft, draftFromContext, replyTitle, type ReplyMode } from './reply'
import { applyFlagsEvent } from './flags'
import { accountLabel, errorText, totalUnread } from './util'
import type { MailMoveTarget, MessageFlagChanges } from '@shared/ipc'
import './inbox.css'

/**
 * The composer is either a blank new message, a reply/forward prefilled from a message (#158),
 * or a resumed draft (#159; `originDraftId` is deleted when the resumed draft is sent or re-saved).
 */
type ComposeState =
  | { kind: 'new' }
  | { kind: 'reply'; draft: ComposeDraft; title: string }
  | { kind: 'draft'; draft: ComposeDraft; originDraftId: number }

/**
 * The unified inbox screen (#28): a two-pane shell (accounts sidebar + virtualized message
 * feed) over the read-only IPC surface. Selecting "All accounts" shows every account's INBOX
 * merged newest-first; selecting one account scopes the feed to it.
 *
 * Extensible for the later reading pane / right panel (MVP2) — those slot in as extra panes
 * beside `.inbox-main` without reshaping this component.
 */
function InboxApp(): React.JSX.Element {
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [messages, setMessages] = useState<InboxMessage[]>([])
  const [selected, setSelected] = useState<InboxSelection>('all')
  // The message whose thread is open in the reading pane (#29), or null when it's closed.
  const [openMessageId, setOpenMessageId] = useState<number | null>(null)
  // The compose modal: null when closed, else a blank new message (#157) or a reply/forward (#158).
  const [composing, setComposing] = useState<ComposeState | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  // Render clock captured at load time — passed to the rows so timestamp formatting stays a
  // pure function of props (never `Date.now()` in render). 0 is only the pre-first-load seed;
  // rows render only once `messages` is populated, which is the same batch that sets `now`.
  const [now, setNow] = useState(0)

  // Pure fetch (no state writes) so the mount/selection effect and the imperative refreshers
  // (push, retry) share one query — and the effect's setState stays in a promise callback,
  // never synchronous in the effect body.
  const fetchInbox = useCallback(async (): Promise<{
    accounts: AccountSummary[]
    messages: InboxMessage[]
  }> => {
    const [accountList, messageList] = await Promise.all([
      window.mailAPI.listAccounts(),
      // #159: the "Drafts" scope reads the drafts feed; INBOX scopes read the inbox (all / one account).
      selected === 'drafts'
        ? window.mailAPI.listDrafts()
        : window.mailAPI.listInbox(selected === 'all' ? undefined : selected)
    ])
    return { accounts: accountList, messages: messageList }
  }, [selected])

  const applyResult = useCallback(
    (result: { accounts: AccountSummary[]; messages: InboxMessage[] }): void => {
      setAccounts(result.accounts)
      setMessages(result.messages)
      setNow(Date.now())
      setState('ready')
    },
    []
  )

  const applyError = useCallback((e: unknown): void => {
    setError(errorText(e))
    setState('error')
  }, [])

  // Load on mount and whenever the selection changes; `active` guards a stale response from
  // clobbering a newer selection. A background refresh keeps the current rows (MessageList
  // only spins when empty), so there's no "set loading" flash here.
  useEffect(() => {
    let active = true
    fetchInbox()
      .then((result) => {
        if (active) applyResult(result)
      })
      .catch((e) => {
        if (active) applyError(e)
      })
    return () => {
      active = false
    }
  }, [fetchInbox, applyResult, applyError])

  // Imperative refreshers run outside any effect, so their setState is fine.
  const reload = useCallback((): void => {
    fetchInbox().then(applyResult).catch(applyError)
  }, [fetchInbox, applyResult, applyError])

  // Closing the composer refreshes the current feed (#159): a save-draft appends server-side (and
  // syncs in via sync:progress too), a delete-on-send removes the local row now — reloading here
  // reflects both in the Drafts list without waiting for the next push.
  const closeComposer = useCallback((): void => {
    setComposing(null)
    reload()
  }, [reload])

  // Explicit retry from the error state gets a spinner (setState in an event handler).
  const retry = useCallback((): void => {
    setState('loading')
    reload()
  }, [reload])

  // Switching account scope closes the reading pane — the open thread may not belong to it.
  const selectScope = useCallback((next: InboxSelection): void => {
    setSelected(next)
    setOpenMessageId(null)
  }, [])

  // Toggle read/star from a list row (#32). Fire-and-forget: main applies the change and pushes
  // `mail:flags`, which patches the row below — so there's no optimistic local write to reconcile.
  const toggleFlag = useCallback((id: number, changes: MessageFlagChanges): void => {
    window.mailAPI.setFlags(id, changes).catch((e) => console.error('[inbox] setFlags failed:', e))
  }, [])

  // Delete / archive from a list row (#32). Fire-and-forget: main drops the row and pushes
  // `mail:removed`, which prunes it below — so no optimistic local state to reconcile here.
  const moveMessage = useCallback((id: number, target: MailMoveTarget): void => {
    window.mailAPI.move(id, target).catch((e) => console.error('[inbox] move failed:', e))
  }, [])

  // Move to a chosen folder from a list row (#32.3) — same account or cross-account. Same
  // fire-and-forget path as delete/archive: main drops the row and pushes `mail:removed`.
  const moveToFolder = useCallback((id: number, folderId: number): void => {
    window.mailAPI
      .moveToFolder(id, folderId)
      .catch((e) => console.error('[inbox] moveToFolder failed:', e))
  }, [])

  // Reply / Reply All / Forward (#158): the main process resolves the original's addressing (it
  // dofetches the cc/reply-to the row doesn't store, degrading to the row when offline), then the
  // pure `buildReplyDraft` turns it into a prefilled draft the composer opens with. A null context
  // means the message is gone; a fetch fault is logged, not surfaced — the reply just doesn't open.
  const openReply = useCallback((messageId: number, mode: ReplyMode): void => {
    window.mailAPI
      .getReplyContext(messageId)
      .then((ctx) => {
        if (!ctx) return
        setComposing({ kind: 'reply', draft: buildReplyDraft(ctx, mode), title: replyTitle(mode) })
      })
      .catch((e) => console.error('[inbox] reply context fetch failed:', e))
  }, [])

  // Resume a stored draft (#159): clicking a row in the Drafts feed reopens the composer prefilled.
  // The body is fetched on demand (main's #29 on-open fetch) and the addressing (To/Cc/Bcc) from the
  // draft's ENVELOPE — both in parallel. `originDraftId` lets a later Send/Save replace the draft. A
  // null context means it's gone; a fault is logged, not surfaced (the composer just doesn't open).
  const openDraft = useCallback((messageId: number): void => {
    Promise.all([
      window.mailAPI.getMessageBody(messageId),
      window.mailAPI.getReplyContext(messageId)
    ])
      .then(([body, ctx]) => {
        if (!ctx) return
        setComposing({
          kind: 'draft',
          draft: draftFromContext(ctx, body.bodyText),
          originDraftId: messageId
        })
      })
      .catch((e) => console.error('[inbox] draft open failed:', e))
  }, [])

  // Live refresh: each committed sweep page emits sync:progress — reload so new mail and
  // unread counts surface without a manual refresh. Throttled (high-frequency channel).
  // ponytail: full reload per tick (ceiling); swap for an incremental append if a large
  // live sweep ever churns the feed.
  useIpcEvent(IpcChannel.SyncProgress, reload, { throttleMs: 500 })

  // Read/star changes (#32) patch just the affected row in place — instant, no refetch. Covers both
  // a user toggle here and mark-read-on-open from the reading pane (both route through `mail:flags`).
  useIpcEvent(IpcChannel.MailFlags, (evt) => setMessages((ms) => applyFlagsEvent(ms, evt)))

  // Delete / archive / move (#32) prunes the removed row here, and closes the reading pane if the
  // message that left was the open one. The destination folder's next sweep re-materializes it there.
  useIpcEvent(IpcChannel.MailRemoved, (evt) => {
    setMessages((ms) => ms.filter((m) => m.id !== evt.messageId))
    setOpenMessageId((open) => (open === evt.messageId ? null : open))
  })

  const inDrafts = selected === 'drafts'
  const selectedAccount =
    typeof selected === 'number' ? accounts.find((a) => a.id === selected) : null
  const scopeLabel = selectedAccount
    ? accountLabel(selectedAccount)
    : inDrafts
      ? ''
      : 'All accounts'
  const unread = selectedAccount ? selectedAccount.unread : totalUnread(accounts)
  // Sender pre-selected for a new message: the scoped account, else the first (for "all" / "drafts").
  const composeDefault = typeof selected === 'number' ? selected : (accounts[0]?.id ?? null)

  return (
    <div className="inbox-app">
      <Sidebar accounts={accounts} selected={selected} onSelect={selectScope} />
      <main className={`inbox-main${openMessageId != null ? ' inbox-main--split' : ''}`}>
        <header className="inbox-header">
          <span className="inbox-header__title">{inDrafts ? 'Drafts' : 'Inbox'}</span>
          {!inDrafts && unread > 0 ? <span className="inbox-header__count">{unread}</span> : null}
          <span className="inbox-header__scope">{scopeLabel}</span>
          <button
            type="button"
            className="inbox-header__compose"
            onClick={() => setComposing({ kind: 'new' })}
            disabled={accounts.length === 0}
          >
            New message
          </button>
        </header>
        <div className="msg-list-wrap">
          <MessageList
            messages={messages}
            now={now}
            state={state}
            error={error}
            onRetry={retry}
            // In the Drafts scope a click reopens the composer (#159); elsewhere it opens the
            // reading pane (#29). A draft has no thread to read — you edit it, not view it.
            onOpen={inDrafts ? openDraft : setOpenMessageId}
            // Drafts have no read/star or delete/archive affordance — you edit them, not triage them (#32).
            onToggleFlag={inDrafts ? undefined : toggleFlag}
            onMove={inDrafts ? undefined : moveMessage}
            // The move-to-folder picker needs the folder list; drafts get no move affordance (#32.3).
            onMoveToFolder={inDrafts ? undefined : moveToFolder}
            accounts={accounts}
            selectedId={openMessageId}
          />
        </div>
      </main>
      {openMessageId != null ? (
        <aside className="reading-pane">
          <ThreadView
            key={openMessageId}
            messageId={openMessageId}
            now={now}
            onReply={openReply}
            onClose={() => setOpenMessageId(null)}
          />
        </aside>
      ) : null}
      {composing ? (
        <Composer
          accounts={accounts}
          defaultAccountId={composeDefault}
          initialDraft={composing.kind === 'new' ? undefined : composing.draft}
          title={
            composing.kind === 'reply'
              ? composing.title
              : composing.kind === 'draft'
                ? 'Edit draft'
                : undefined
          }
          originDraftId={composing.kind === 'draft' ? composing.originDraftId : undefined}
          onClose={closeComposer}
        />
      ) : null}
    </div>
  )
}

export default InboxApp
