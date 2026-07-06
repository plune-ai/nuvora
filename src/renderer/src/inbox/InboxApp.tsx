import { useCallback, useEffect, useState } from 'react'
import { IpcChannel, type AccountSummary, type InboxMessage } from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import Sidebar, { type InboxSelection } from './Sidebar'
import MessageList from './MessageList'
import ThreadView from './ThreadView'
import Composer from './Composer'
import { accountLabel, errorText, totalUnread } from './util'
import './inbox.css'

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
  // Whether the compose modal (#157) is open.
  const [composing, setComposing] = useState(false)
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
    const accountId = selected === 'all' ? undefined : selected
    const [accountList, messageList] = await Promise.all([
      window.mailAPI.listAccounts(),
      window.mailAPI.listInbox(accountId)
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

  // Live refresh: each committed sweep page emits sync:progress — reload so new mail and
  // unread counts surface without a manual refresh. Throttled (high-frequency channel).
  // ponytail: full reload per tick (ceiling); swap for an incremental append if a large
  // live sweep ever churns the feed.
  useIpcEvent(IpcChannel.SyncProgress, reload, { throttleMs: 500 })

  const selectedAccount = selected === 'all' ? null : accounts.find((a) => a.id === selected)
  const scopeLabel =
    selected === 'all' ? 'All accounts' : selectedAccount ? accountLabel(selectedAccount) : ''
  const unread = selectedAccount ? selectedAccount.unread : totalUnread(accounts)
  // Sender pre-selected for a new message: the scoped account, else the first (for "all").
  const composeDefault = selected === 'all' ? (accounts[0]?.id ?? null) : selected

  return (
    <div className="inbox-app">
      <Sidebar accounts={accounts} selected={selected} onSelect={selectScope} />
      <main className={`inbox-main${openMessageId != null ? ' inbox-main--split' : ''}`}>
        <header className="inbox-header">
          <span className="inbox-header__title">Inbox</span>
          {unread > 0 ? <span className="inbox-header__count">{unread}</span> : null}
          <span className="inbox-header__scope">{scopeLabel}</span>
          <button
            type="button"
            className="inbox-header__compose"
            onClick={() => setComposing(true)}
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
            onOpen={setOpenMessageId}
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
            onClose={() => setOpenMessageId(null)}
          />
        </aside>
      ) : null}
      {composing ? (
        <Composer
          accounts={accounts}
          defaultAccountId={composeDefault}
          onClose={() => setComposing(false)}
        />
      ) : null}
    </div>
  )
}

export default InboxApp
