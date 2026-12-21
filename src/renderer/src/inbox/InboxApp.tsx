import { useCallback, useEffect, useState } from 'react'
import {
  IpcChannel,
  type AccountSummary,
  type AttachmentSearchResult,
  type IntegrationSummary,
  type LaneId,
  type ScheduledMessage,
  type SearchResultMessage
} from '@shared/ipc'
import { useIpcEvent } from '../hooks/useIpcEvent'
import Sidebar, { type InboxSelection } from './Sidebar'
import MessageList, { type ListMessage } from './MessageList'
import AttachmentsFeed from './AttachmentsFeed'
import ScheduledList from './ScheduledList'
import AttachmentPreview from './AttachmentPreview'
import ThreadView from './ThreadView'
import Composer from './Composer'
import RulesManager from './RulesManager'
import SignatureManager from './SignatureManager'
import ContactManager from './ContactManager'
import IntegrationPanel from './IntegrationPanel'
import IntegrationManager from './IntegrationManager'
import CalendarPanel from './CalendarPanel'
import ContextMenu, { type ContextMenuItem } from './ContextMenu'
import { draftFromComposed, type ComposeDraft } from './compose'
import { buildReplyDraft, draftFromContext, replyTitle, type ReplyMode } from './reply'
import { withReplyText } from './quick-reply'
import { isTypingTarget, moveFocus } from './keyboard'
import ShortcutHelp from './ShortcutHelp'
import AddAccount from '../onboarding/AddAccount'
import UndoSendBar from './UndoSendBar'
import BackupModal from './BackupModal'
import ImportMailModal from './ImportMailModal'
import HelpModal from './HelpModal'
import AccountsPanel from './AccountsPanel'
import Icon from './icons'
import { UNDO_SEND_SECONDS } from './undo-send'
import type { ThemePreference } from './theme'
import { loadCloseBehavior, type CloseBehavior } from './close-behavior'
import { loadKeyMap, resolveAction, saveKeyMap, type KeyMap } from './shortcuts'
import { applyFlagsEvent } from './flags'
import { applyLabelsEvent } from './labels'
import {
  emptySelection,
  laneActsLike,
  laneOf,
  prune,
  resolveTargets,
  selectRange,
  toggle
} from './selection'
// Lane labels + icons are the sidebar's, and live in one place: `LANES[lane].label` is the only
// thing this screen needs from them. The empty-state copy stays here (LANE_EMPTY) — it is feed
// copy, not sidebar metadata, and it is the feed that knows a lane came back with nothing.
import { LANES } from './lanes'
import { buildFilters, emptySearchForm, type SearchForm } from './search'
import { accountLabel, errorText, parseFutureLocalTime, toDateTimeLocal, totalUnread } from './util'
import { snoozePresets } from './snooze'
import type { MailMoveTarget, MessageFlagChanges } from '@shared/ipc'
import './inbox.css'

/** Stable empty id set for the search feed, where multi-select is off (avoids a new Set per render). */
const NO_IDS = new Set<number>()

/**
 * What an empty smart lane says. One generic "No messages yet." would leave the user guessing what
 * the lane was even looking for, so each says what it would have held — and where a lane has a known
 * limit that makes "empty" misleading, `detail` names it rather than letting it be discovered:
 *
 *  - Newsletters has NO BACKFILL. A mailbox synced before this shipped has no `list_id` on any
 *    stored row, so the lane starts empty for existing users and fills in as rows re-sync (or as
 *    they're opened and the body parse runs). A fresh install is right from the first sync.
 *  - Purchases and Travel match a fixed English keyword list over subject + sender — no classifier,
 *    nothing leaves the machine — so a Ukrainian receipt does not land here.
 */
const LANE_EMPTY: Record<LaneId, { line: string; detail?: string }> = {
  inbox: { line: 'The inbox is empty.' },
  today: { line: 'Nothing has arrived today.' },
  waiting: { line: 'Nothing is waiting on a reply.' },
  sent: { line: 'Nothing sent yet.' },
  drafts: { line: 'No drafts saved.' },
  snoozed: { line: 'Nothing is snoozed.' },
  mentions: { line: 'No mail addressed directly to you.' },
  attachments: { line: 'No mail with attachments.' },
  newsletters: {
    line: 'No newsletters yet.',
    detail: 'Mail synced before this update is labelled as it re-syncs, or when you open it.'
  },
  purchases: {
    line: 'No orders or receipts found.',
    detail: 'Matched by English keywords in the subject and sender, on this machine only.'
  },
  travel: {
    line: 'No trips or bookings found.',
    detail: 'Matched by English keywords in the subject and sender, on this machine only.'
  }
}

/** A triage action applied to one or many rows (#32.4) — a flag toggle, an archive/delete, or a move. */
type BulkAction =
  'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'delete' | { folderId: number }

/**
 * Fire one message's IPC for a bulk action. There's no bulk IPC — a mass action is just a loop of the
 * same single-row calls the row buttons make (#32.1/32.2/32.3), and main pushes `mail:flags` /
 * `mail:removed` per id, so the feed patches itself. ponytail: N round-trips per action; add a batched
 * IPC only if a selection ever grows into the thousands.
 */
function runBulkAction(action: BulkAction, id: number): Promise<unknown> {
  if (action === 'read') return window.mailAPI.setFlags(id, { seen: true })
  if (action === 'unread') return window.mailAPI.setFlags(id, { seen: false })
  if (action === 'star') return window.mailAPI.setFlags(id, { flagged: true })
  if (action === 'unstar') return window.mailAPI.setFlags(id, { flagged: false })
  if (action === 'archive') return window.mailAPI.move(id, 'archive')
  if (action === 'delete') return window.mailAPI.move(id, 'trash')
  return window.mailAPI.moveToFolder(id, action.folderId)
}

/**
 * The composer is either a blank new message, a prefilled draft with its own title — a reply /
 * forward (#158) or a cancelled scheduled send being edited (#37) — or a resumed stored draft
 * (#159; `originDraftId` is deleted when that draft is sent or re-saved).
 */
type ComposeState =
  | { kind: 'new' }
  | { kind: 'prefilled'; draft: ComposeDraft; title: string }
  | { kind: 'draft'; draft: ComposeDraft; originDraftId: number }

/**
 * The unified inbox screen (#28): a two-pane shell (accounts sidebar + virtualized message
 * feed) over the read-only IPC surface. Selecting "All accounts" shows every account's INBOX
 * merged newest-first; selecting one account scopes the feed to it.
 *
 * Extensible for the later reading pane / right panel (MVP2) — those slot in as extra panes
 * beside `.inbox-main` without reshaping this component.
 */
export interface InboxAppProps {
  /** Theme preference + setter (#56), owned by App; the sidebar hosts the toggle. */
  themePreference?: ThemePreference
  onThemePreference?: (preference: ThemePreference) => void
  /** Close behavior + setter (#280), owned here (localStorage); the sidebar hosts the toggle. */
  closeBehavior: CloseBehavior
  onCloseBehavior: (value: CloseBehavior) => void
}

function InboxApp({
  themePreference,
  onThemePreference,
  closeBehavior,
  onCloseBehavior
}: InboxAppProps): React.JSX.Element {
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [messages, setMessages] = useState<ListMessage[]>([])
  const [selected, setSelected] = useState<InboxSelection>('all')
  // The smart lane the sidebar has selected, or null for every other scope. Main owns what each
  // lane means (one SQL predicate per id); here it is just the feed's source and its header.
  const lane = laneOf(selected)
  // A lane borrows the rules of the closest existing scope: 'drafts' edits, 'snoozed' wakes, the
  // rest triage like the inbox. Nothing lane-specific is invented — see `laneActsLike`.
  const laneAs = lane ? laneActsLike(lane) : null
  // The message whose thread is open in the reading pane (#29), or null when it's closed.
  const [openMessageId, setOpenMessageId] = useState<number | null>(null)
  // The attachment previewing in the side pane (#34), or null. Mutually exclusive with the reading
  // pane — both use the one right-hand slot, so opening either closes the other.
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentSearchResult | null>(null)
  // The compose modal: null when closed, else a blank new message (#157) or a reply/forward (#158).
  const [composing, setComposing] = useState<ComposeState | null>(null)
  // The scheduled-send feed (#37). Its own state, not `messages`: a queued message has no stored
  // message row behind it (no id, sender, flags or labels), so it isn't an InboxMessage.
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>([])
  // The rule builder (#38) — a modal over the inbox, open while true.
  const [managingRules, setManagingRules] = useState(false)
  // The signature manager (#39) — a modal, like the rule builder.
  const [managingSignatures, setManagingSignatures] = useState(false)
  // The contact manager (#40) — likewise.
  const [managingContacts, setManagingContacts] = useState(false)
  // #214: the add-account wizard, reachable with accounts present — re-running the OAuth flow
  // for a known email refreshes that account's tokens in place, so this doubles as reconnect.
  const [addingAccount, setAddingAccount] = useState(false)
  // #214: the account the wizard was opened to reconnect (a row's button, or the composer's error
  // line), or null when it was opened to add a new one. It only changes what the modal calls
  // itself — the flow underneath is the same one.
  const [reconnecting, setReconnecting] = useState<number | null>(null)
  // #214: the accounts panel — connected accounts and their health.
  const [managingAccounts, setManagingAccounts] = useState(false)
  // #214: accounts seen failing to authenticate this session. The renderer has no per-account
  // credential-health channel (`mail:accounts` carries no such field and the preload exposes no
  // sync push), so an expired sign-in is learned the moment a send or draft save reports it.
  const [needsReconnect, setNeedsReconnect] = useState<number[]>([])
  // #225: a send in its undo window — the outbox row id + the moment the grace ends. Undo
  // cancels the row and reopens the composer prefilled (the #37 edit-scheduled path); expiry
  // clears the bar and the ordinary outbox indicator takes over.
  const [pendingUndo, setPendingUndo] = useState<{ id: number; deadline: number } | null>(null)
  // #94: the backup modal — explain, then copy the local store to a chosen folder.
  const [backingUp, setBackingUp] = useState(false)
  // #95: the .eml import modal — choose an account, pick files, main parses and stores.
  const [importingMail, setImportingMail] = useState(false)
  // #64: the in-app help modal.
  const [showingHelp, setShowingHelp] = useState(false)
  // #280: re-push the stored close behavior on boot — main can't read this storage and
  // holds the flag only in memory (per-session default stays 'quit').
  useEffect(() => {
    const stored = loadCloseBehavior(window.localStorage)
    onCloseBehavior(stored)
    window.mailAPI
      .setCloseBehavior(stored)
      .catch((e) => console.error('[inbox] boot setCloseBehavior failed:', e))
  }, [onCloseBehavior])
  // #41: the message whose thread should open with its inline reply box already up. Cleared once
  // the pane has consumed it, so re-opening the same thread later doesn't reopen the box.
  const [replyOnOpen, setReplyOnOpen] = useState<number | null>(null)
  // #42: the shortcut scheme, read once from localStorage (a renderer preference, not mail), and
  // whether the cheat-sheet is open.
  const [keymap, setKeymap] = useState<KeyMap>(() => loadKeyMap(window.localStorage))
  const [showShortcuts, setShowShortcuts] = useState(false)
  // #43: the integrations offered in the sidebar, and which one's panel is open. The panel
  // replaces the mail feed rather than sitting beside it — an embedded app wants the room.
  const [integrations, setIntegrations] = useState<IntegrationSummary[]>([])
  const [openIntegration, setOpenIntegration] = useState<string | null>(null)
  // #46: unread counts per integration id, pushed from main as the embedded pages' titles change.
  const [integrationBadges, setIntegrationBadges] = useState<Record<string, number | null>>({})
  // #44: the app catalog modal — enable/disable and add custom apps.
  const [managingIntegrations, setManagingIntegrations] = useState(false)
  // #45: the calendar panel. First-party, so it isn't an integration id — just open or not.
  const [calendarOpen, setCalendarOpen] = useState(false)
  // #219: a modal renders in the renderer, which sits *under* an attached integration view —
  // with an app open, "Manage apps…" (or any other dialog) would appear invisibly beneath it and
  // read as a frozen window. So a modal SUPPRESSES the panels: while it's up, the main pane shows
  // mail (the IntegrationPanel unmount takes the native view with it); closing the modal lets the
  // panel come back. Derived at render, not an effect — state stays untouched.
  const modalOpen =
    managingRules ||
    managingSignatures ||
    managingContacts ||
    managingIntegrations ||
    addingAccount ||
    showShortcuts ||
    composing != null

  // Checkbox multi-select (#32.4): the selected row ids + the shift-range anchor.
  const [selection, setSelection] = useState(emptySelection)
  // The right-clicked row's context menu (#32.4): its target id + viewport click point, or null.
  // `openedAt` is the clock read when the menu opened (#36): the snooze presets must be built from
  // a live time, and reading it in an event handler keeps the render itself pure.
  const [contextMenu, setContextMenu] = useState<{
    id: number
    x: number
    y: number
    openedAt: number
  } | null>(null)
  // The rows awaiting a custom snooze time (#36) — the "Pick a time…" bar is open while non-null.
  // `openedAt` seeds the picker's floor/default from when it opened, for the same reason.
  const [customSnooze, setCustomSnooze] = useState<{ ids: number[]; openedAt: number } | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  // Render clock captured at load time — passed to the rows so timestamp formatting stays a
  // pure function of props (never `Date.now()` in render). 0 is only the pre-first-load seed;
  // rows render only once `messages` is populated, which is the same batch that sets `now`.
  const [now, setNow] = useState(0)
  // Full-text search (#33): the query box + filter form, the hits, and the feed's own load state.
  // A non-blank query switches the feed to results; clearing it returns to the inbox/drafts feed.
  const [searchQuery, setSearchQuery] = useState('')
  const [searchForm, setSearchForm] = useState<SearchForm>(emptySearchForm)
  const [results, setResults] = useState<SearchResultMessage[]>([])
  // Seeded 'loading' so the moment a query appears (before the debounce fires) the feed shows a
  // spinner, not a premature "No results." It only ever moves to 'ready'/'error' when a search resolves.
  const [searchState, setSearchState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [searchError, setSearchError] = useState<string | null>(null)
  // Bumped by the results' "Try again" to re-run the current query after a failed search.
  const [searchNonce, setSearchNonce] = useState(0)

  // Pure fetch (no state writes) so the mount/selection effect and the imperative refreshers
  // (push, retry) share one query — and the effect's setState stays in a promise callback,
  // never synchronous in the effect body.
  const fetchInbox = useCallback(async (): Promise<{
    accounts: AccountSummary[]
    messages: ListMessage[]
    scheduled: ScheduledMessage[]
  }> => {
    const [accountList, messageList, scheduledList] = await Promise.all([
      window.mailAPI.listAccounts(),
      // #159: the "Drafts" scope reads the drafts feed; INBOX scopes read the inbox (all / one account).
      // #34.2: the "Attachments" scope has its own feed (AttachmentsFeed), so the inbox list stays empty
      // here — but we still fetch accounts (for its filters + the sidebar).
      // A smart lane reads the one lane channel — main resolves the id to its predicate, so all
      // eleven arrive here as an ordinary InboxMessage feed. No accountId: a lane spans every
      // account, which is what the sidebar's "Smart lanes" section offers.
      lane
        ? window.mailAPI.listLane(lane)
        : selected === 'drafts'
          ? window.mailAPI.listDrafts()
          : // #36: the "Snoozed" scope reads the waiting-to-return feed, each row with its own time.
            selected === 'snoozed'
            ? window.mailAPI.listSnoozed()
            : // #34.2 / #37: both scopes render their own feed, so the message list stays empty here.
              selected === 'attachments' || selected === 'scheduled'
              ? Promise.resolve<ListMessage[]>([])
              : // #35: a label selection ({ label }) reads that label's cross-folder feed; a folder
                // selection ({ folder }) reads that folder's contents (#217).
                typeof selected === 'object'
                ? 'label' in selected
                  ? window.mailAPI.listByLabel(selected.label)
                  : 'folder' in selected
                    ? window.mailAPI.listFolder(selected.folder)
                    : // A lane is the third object shape and took the branch above; this arm only
                      // closes the union, so no id is ever read off the wrong kind of selection.
                      Promise.resolve<ListMessage[]>([])
                : window.mailAPI.listInbox(selected === 'all' ? undefined : selected),
      // #37: only the Scheduled scope needs the queued sends; every other scope skips the query.
      selected === 'scheduled'
        ? window.mailAPI.listScheduled()
        : Promise.resolve<ScheduledMessage[]>([])
    ])
    return { accounts: accountList, messages: messageList, scheduled: scheduledList }
  }, [selected, lane])

  const applyResult = useCallback(
    (result: {
      accounts: AccountSummary[]
      messages: ListMessage[]
      scheduled: ScheduledMessage[]
    }): void => {
      setAccounts(result.accounts)
      setMessages(result.messages)
      setScheduled(result.scheduled)
      setNow(Date.now())
      setState('ready')
    },
    []
  )

  const applyError = useCallback((e: unknown): void => {
    setError(errorText(e))
    setState('error')
  }, [])

  // #43/#44: the sidebar shows the ENABLED integrations. Refetched imperatively after a catalog
  // edit rather than polling — the catalog only changes when the user changes it.
  const reloadIntegrations = useCallback((): void => {
    window.mailAPI
      .listIntegrations()
      .then(setIntegrations)
      .catch((e) => console.error('[inbox] integrations failed to load:', e))
  }, [])

  useEffect(() => {
    reloadIntegrations()
  }, [reloadIntegrations])

  // #212: a renderer reload (dev HMR, Ctrl+R) resets this component's state to "no integration
  // open" — but the main-process host keeps whatever view was showing, and the teardown that
  // would hide it (IntegrationPanel's unmount cleanup) never ran. Reconcile on mount: a freshly
  // booted renderer always starts with no integration open, so any lingering view must detach.
  useEffect(() => {
    window.mailAPI
      .hideIntegration()
      .catch((e) => console.error('[inbox] startup integration hide failed:', e))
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

  // Debounced full-text search (#33): a non-blank query (with the current filters) runs 180ms after
  // the last keystroke/filter change. A blank query just returns — `searching` is false, so the feed
  // reads the inbox again and the now-stale `results` are never shown (nothing to reset here, which
  // also keeps every setState in a callback, never synchronous in the effect body). `active` guards a
  // slow response from a superseded query; the timer cancels an in-flight debounce.
  useEffect(() => {
    const q = searchQuery.trim()
    if (q === '') return
    let active = true
    const filters = buildFilters(searchForm)
    const timer = setTimeout(() => {
      setSearchState('loading')
      window.mailAPI
        .search(q, filters)
        .then((hits) => {
          if (!active) return
          setResults(hits)
          setNow(Date.now())
          setSearchState('ready')
        })
        .catch((e) => {
          if (!active) return
          setSearchError(errorText(e))
          setSearchState('error')
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [searchQuery, searchForm, searchNonce])

  // Imperative refreshers run outside any effect, so their setState is fine.
  const reload = useCallback((): void => {
    fetchInbox().then(applyResult).catch(applyError)
  }, [fetchInbox, applyResult, applyError])

  const [offlineRefreshBusy, setOfflineRefreshBusy] = useState(false)
  const refreshOffline = async (): Promise<void> => {
    setOfflineRefreshBusy(true)
    try {
      await window.mailAPI.refreshOfflineFixture?.()
      applyResult(await fetchInbox())
    } catch (error) {
      applyError(error)
    } finally {
      setOfflineRefreshBusy(false)
    }
  }

  // Closing the composer refreshes the current feed (#159): a save-draft appends server-side (and
  // syncs in via sync:progress too), a delete-on-send removes the local row now — reloading here
  // reflects both in the Drafts list without waiting for the next push.
  const closeComposer = useCallback((): void => {
    setComposing(null)
    reload()
  }, [reload])

  /**
   * #214: open the provider sign-in flow — `accountId` for a reconnect, null to add a new account.
   * There is one flow either way: re-running OAuth for a known email replaces that credential in
   * place, with nothing to re-enter and no mail lost.
   *
   * Starting it also clears the account's flag. Whether the sign-in took is not knowable from
   * here (it runs in main, which reports no per-account credential health), and a reconnect that
   * did not take re-flags itself on the next failed send — which is how it was flagged to begin
   * with. ponytail: swap this for the real signal if main ever pushes account health.
   */
  const openSignIn = useCallback((accountId: number | null): void => {
    if (accountId != null) setNeedsReconnect((ids) => ids.filter((id) => id !== accountId))
    setReconnecting(accountId)
    setManagingAccounts(false) // one overlay at a time — the panel gave way to the wizard
    setAddingAccount(true)
  }, [])

  /** #214: a send or save reported this account's sign-in as dead; the panel says so too. */
  const flagAuthFailure = useCallback((accountId: number): void => {
    setNeedsReconnect((ids) => (ids.includes(accountId) ? ids : [...ids, accountId]))
  }, [])

  // Explicit retry from the error state gets a spinner (setState in an event handler).
  const retry = useCallback((): void => {
    setState('loading')
    reload()
  }, [reload])

  // Switching account scope closes the reading pane — the open thread may not belong to it — and
  // clears the selection/menu, whose ids belong to the feed we're leaving (#32.4). It also closes
  // the calendar/integration panels (#219): the main pane can show mail or an app, never both —
  // and the app's view would otherwise keep covering the mail the user just switched to.
  const selectScope = useCallback((next: InboxSelection): void => {
    setSelected(next)
    setOpenMessageId(null)
    setPreviewAttachment(null)
    setSelection(emptySelection)
    setContextMenu(null)
    setCustomSnooze(null) // its ids belong to the feed we're leaving (#36)
    setOpenIntegration(null)
    setCalendarOpen(false)
  }, [])

  // #41: open a message's thread with the inline reply box up (quick reply from the feed).
  const openThreadReplying = useCallback((messageId: number): void => {
    setPreviewAttachment(null)
    setOpenMessageId(messageId)
    setReplyOnOpen(messageId)
  }, [])

  // The right-hand pane holds either the reading pane or an attachment preview, never both — so
  // jumping to a message closes any open preview, and opening a preview closes the reading pane.
  const jumpToMessage = useCallback((messageId: number): void => {
    setPreviewAttachment(null)
    setOpenMessageId(messageId)
  }, [])
  const openPreview = useCallback((attachment: AttachmentSearchResult): void => {
    setOpenMessageId(null)
    setPreviewAttachment(attachment)
  }, [])
  // Preview's own download button — fire-and-forget like the row/thread download (#29).
  const downloadAttachment = useCallback((attachmentId: number): void => {
    window.mailAPI
      .downloadAttachment(attachmentId)
      .catch((e) => console.error('[inbox] attachment download failed:', e))
  }, [])

  // Checkbox toggle from a row (#32.4): a shift-click extends a range from the anchor over the feed's
  // current order; a plain click flips the one row. `messages` order is the range's coordinate space.
  const toggleSelect = useCallback(
    (id: number, shift: boolean): void => {
      setSelection((s) =>
        shift
          ? selectRange(
              s,
              id,
              messages.map((m) => m.id)
            )
          : toggle(s, id)
      )
    },
    [messages]
  )

  // Apply a triage action to a set of rows (#32.4) — fire-and-forget, one IPC per id (see
  // runBulkAction). Removed rows leave via `mail:removed`; read/star changes patch in via `mail:flags`.
  const applyBulk = useCallback((action: BulkAction, ids: number[]): void => {
    for (const id of ids) {
      runBulkAction(action, id).catch((e) => console.error('[inbox] bulk action failed:', e))
    }
  }, [])

  // Right-click a row → open its context menu at the pointer (#32.4).
  const openContextMenu = useCallback((id: number, x: number, y: number): void => {
    setContextMenu({ id, x, y, openedAt: Date.now() })
  }, [])

  // The bulk bar's "Move to folder" picker fires the same move for every selected row.
  const bulkMoveToFolder = useCallback(
    (folderId: number): void => {
      applyBulk({ folderId }, [...selection.ids])
    },
    [applyBulk, selection.ids]
  )

  // Toggle read/star from a list row (#32). Fire-and-forget: main applies the change and pushes
  // `mail:flags`, which patches the row below — so there's no optimistic local write to reconcile.
  const toggleFlag = useCallback((id: number, changes: MessageFlagChanges): void => {
    window.mailAPI.setFlags(id, changes).catch((e) => console.error('[inbox] setFlags failed:', e))
  }, [])

  // Snooze / un-snooze rows (#36). Fire-and-forget like the other triage actions: main writes the
  // return time and pushes — `mail:removed` on the way out, `mail:unsnoozed` on the way back — so
  // there's no optimistic local state here either. `at = null` un-snoozes.
  const applySnooze = useCallback((ids: number[], at: number | null): void => {
    for (const id of ids) {
      window.mailAPI.snooze(id, at).catch((e) => console.error('[inbox] snooze failed:', e))
    }
    setCustomSnooze(null)
  }, [])

  // Drop a scheduled message (#37). Refetches rather than pruning locally: the sweep may have
  // released it a moment ago, in which case main refuses the cancel and the row must stay.
  const cancelScheduled = useCallback(
    (id: number): void => {
      window.mailAPI
        .cancelScheduled(id)
        .then(() => reload())
        .catch((e) => console.error('[inbox] cancel scheduled failed:', e))
    },
    [reload]
  )

  // Edit a scheduled message: cancel it, then reopen its content in the composer (#37). If the
  // cancel is refused (already released for delivery) the composer stays shut — reopening it would
  // offer to edit a message that is on its way out.
  const editScheduled = useCallback(
    (message: ScheduledMessage): void => {
      window.mailAPI
        .cancelScheduled(message.id)
        .then((cancelled) => {
          if (cancelled) {
            setComposing({
              kind: 'prefilled',
              draft: draftFromComposed(cancelled.accountId, cancelled.message),
              title: 'Edit scheduled message'
            })
          }
          reload()
        })
        .catch((e) => console.error('[inbox] edit scheduled failed:', e))
    },
    [reload]
  )

  // Undo send (#225): cancel the parked row and reopen it in the composer — the same
  // cancel-then-reopen path as editing a scheduled send (#37). If the window already passed
  // and the sweep released the row, cancel is refused and the message is simply going out;
  // the bar is already gone, so there's nothing to show.
  const undoSend = useCallback((id: number): void => {
    setPendingUndo(null)
    window.mailAPI
      .cancelScheduled(id)
      .then((cancelled) => {
        if (cancelled) {
          setComposing({
            kind: 'prefilled',
            draft: draftFromComposed(cancelled.accountId, cancelled.message),
            title: 'Edit scheduled message'
          })
        }
      })
      .catch((e) => console.error('[inbox] undo send failed:', e))
  }, [])

  // Add/remove a Gmail label from the reading pane (#35). Fire-and-forget like toggleFlag: main
  // applies the optimistic write and pushes `mail:labels`, which patches the chips in feed + pane.
  const handleSetLabel = useCallback((id: number, name: string, op: 'add' | 'remove'): void => {
    window.mailAPI.setLabel(id, name, op).catch((e) => console.error('[inbox] setLabel failed:', e))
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

  // Drop a dragged row onto a Sidebar folder (#35.1): move the whole selection when the dragged row was
  // part of it, else just that row — the same resolveTargets rule as the context menu. Routes through
  // applyBulk (one moveToFolder IPC per id), so cross-account drops ride the existing #32.3 saga for free.
  const dropToFolder = useCallback(
    (messageId: number, folderId: number): void => {
      applyBulk({ folderId }, resolveTargets(selection.ids, messageId))
    },
    [applyBulk, selection.ids]
  )

  // Reply / Reply All / Forward (#158): the main process resolves the original's addressing (it
  // dofetches the cc/reply-to the row doesn't store, degrading to the row when offline), then the
  // pure `buildReplyDraft` turns it into a prefilled draft the composer opens with. A null context
  // means the message is gone; a fetch fault is logged, not surfaced — the reply just doesn't open.
  const openReply = useCallback((messageId: number, mode: ReplyMode, text?: string): void => {
    window.mailAPI
      .getReplyContext(messageId)
      .then((ctx) => {
        if (!ctx) return
        const draft = buildReplyDraft(ctx, mode)
        setComposing({
          kind: 'prefilled',
          // #41: text typed in the inline box carries into the composer rather than being lost —
          // the user chose to keep writing, not to start over.
          draft: text ? withReplyText(draft, text) : draft,
          title: replyTitle(mode)
        })
      })
      .catch((e) => console.error('[inbox] reply context fetch failed:', e))
  }, [])

  // Resume a stored draft (#159): clicking a row in the Drafts feed reopens the composer prefilled.
  // The body is fetched on demand (main's #29 on-open fetch) and the addressing (To/Cc/Bcc) from the
  // draft's ENVELOPE — both in parallel. `originDraftId` lets a later Send/Save replace the draft. A
  // null context means it's gone; a fault is logged, not surfaced (the composer just doesn't open).
  const openDraft = useCallback((messageId: number): void => {
    const getLocalDraft = window.mailAPI.getLocalDraft
    if (getLocalDraft) {
      getLocalDraft(messageId)
        .then((draft) => {
          if (!draft) return
          setComposing({
            kind: 'draft',
            originDraftId: messageId,
            draft: {
              accountId: draft.accountId,
              to: draft.to.join(', '),
              cc: draft.cc?.join(', ') ?? '',
              bcc: draft.bcc?.join(', ') ?? '',
              subject: draft.subject,
              body: draft.text ?? '',
              attachments: []
            }
          })
        })
        .catch((e) => console.error('[inbox] local draft open failed:', e))
      return
    }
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
  // #35: a label add/remove patches the acted-on row's chips in the feed, same as a flag change.
  useIpcEvent(IpcChannel.MailLabels, (evt) => setMessages((ms) => applyLabelsEvent(ms, evt)))

  // Delete / archive / move (#32) prunes the removed row here, closes the reading pane if the message
  // that left was the open one, and drops it from the selection (#32.4). The destination folder's next
  // sweep re-materializes it there.
  useIpcEvent(IpcChannel.MailRemoved, (evt) => {
    setMessages((ms) => ms.filter((m) => m.id !== evt.messageId))
    setOpenMessageId((open) => (open === evt.messageId ? null : open))
    setSelection((s) => prune(s, evt.messageId))
  })

  // #36: snoozed mail came back — its own return time, or an explicit un-snooze. A row can be
  // dropped from a feed in place but not inserted at the right sorted position, so this refetches
  // rather than patching: the message belongs back in the inbox feed, and out of the Snoozed one.
  useIpcEvent(IpcChannel.MailUnsnoozed, reload)

  // #37: the outbox changed — which, among other things, is what a released scheduled send looks
  // like. Only the Scheduled scope cares: everywhere else this fires for ordinary send traffic and
  // a refetch would be pure churn.
  useIpcEvent(IpcChannel.OutboxChanged, () => {
    if (selected === 'scheduled') reload()
  })

  // #46: an embedded app's unread count changed — patch that app's badge in place. A null count
  // (the view was unloaded) records as null, which the sidebar treats as "no badge".
  useIpcEvent(IpcChannel.IntegrationBadge, (evt) => {
    setIntegrationBadges((badges) => ({ ...badges, [evt.id]: evt.count }))
  })

  // #43: resolved rather than asserted — a stale id (an integration that went away) simply shows
  // no panel instead of throwing. #219: a modal suppresses both panels while it's up.
  const activeIntegration = modalOpen
    ? null
    : (integrations.find((i) => i.id === openIntegration) ?? null)
  const calendarShown = calendarOpen && !modalOpen
  // The Drafts / Snoozed lanes are the same feed under a new name, so they inherit those scopes'
  // rules wholesale: a draft opens in the composer and offers no triage (#159); a snoozed row offers
  // being woken rather than re-snoozed out of the very feed showing it (#36). The sidebar routes
  // those two lane rows to the old scopes directly (Sidebar's LANE_SCOPE), so `laneAs` normally
  // stays null here — it is what keeps a `{ lane: 'drafts' }` selection reaching this screen from
  // any other entry point behaving identically instead of losing the composer.
  // ponytail: a lane feed is plain InboxMessages, so the Snoozed lane's rows would show when the
  // mail arrived, not when it returns — which is the other reason the sidebar prefers the scope.
  const inDrafts = selected === 'drafts' || laneAs === 'drafts'
  const inSnoozed = selected === 'snoozed' || laneAs === 'snoozed'
  const inScheduled = selected === 'scheduled'
  const inAttachments = selected === 'attachments'
  const inLabel = typeof selected === 'object' && 'label' in selected
  // #217: a folder selection ({ folder }) — a real feed with full triage, like an account's.
  const inFolder = typeof selected === 'object' && 'folder' in selected
  const selectedAccount =
    typeof selected === 'number' ? accounts.find((a) => a.id === selected) : null
  // The active label's display name (#35), looked up across every account's catalog for the header.
  const labelName =
    typeof selected === 'object' && 'label' in selected
      ? (accounts.flatMap((a) => a.labels).find((l) => l.id === selected.label)?.name ?? 'Label')
      : ''
  // The active folder's display name (#217), looked up across every account's folder list.
  const folderName =
    typeof selected === 'object' && 'folder' in selected
      ? (accounts.flatMap((a) => a.folders).find((f) => f.id === selected.folder)?.name ?? 'Folder')
      : ''
  const scopeLabel = selectedAccount
    ? accountLabel(selectedAccount)
    : // A lane reaches across every account, and the title already names the lane — so the scope
      // line says the one thing the title doesn't, instead of repeating it.
      lane
      ? 'All accounts'
      : inLabel
        ? labelName
        : inFolder
          ? ''
          : inDrafts
            ? ''
            : inSnoozed
              ? 'Snoozed'
              : 'All accounts'
  const unread = selectedAccount ? selectedAccount.unread : totalUnread(accounts)
  // Sender pre-selected for a new message: the scoped account, else the first (for "all" / "drafts").
  const composeDefault = typeof selected === 'number' ? selected : (accounts[0]?.id ?? null)
  const selCount = selection.ids.size

  // Search mode (#33): a non-blank query swaps the feed to the (read-only) results. Opening a hit
  // still opens the reading pane, but per-row triage / multi-select are off here — a result list is
  // a point-in-time snapshot; re-running the query (edit the box or a filter) refreshes it.
  // Mail search is off in the Attachments scope — the header box there searches attachments, not mail.
  const searching = !inAttachments && searchQuery.trim() !== ''
  const feedMessages = searching ? results : messages
  const feedState = searching ? searchState : state
  const feedError = searching ? searchError : error

  // #41: feed keyboard navigation — arrows / j / k move, Enter opens, r replies. This is also the
  // arrow-key navigation #32.4 left as a follow-up. The listener sits on the document because the
  // feed is virtualized: rows come and go, so there is no stable element to hang it off. It's
  // declared here, after `feedMessages`, since search results are the feed while a query is live.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isTypingTarget(e.target)) return
      const action = resolveAction(e.key, keymap, e)
      if (!action) return

      // Actions that stand alone, whether or not a message is open.
      if (action === 'help') {
        e.preventDefault()
        setShowShortcuts(true)
        return
      }
      if (action === 'compose') {
        e.preventDefault()
        setComposing({ kind: 'new' })
        return
      }
      if (action === 'search') {
        e.preventDefault()
        document.querySelector<HTMLInputElement>('.inbox-search')?.focus()
        return
      }
      if (action === 'moveDown' || action === 'moveUp') {
        const next = moveFocus(
          feedMessages.map((m) => m.id),
          openMessageId,
          action === 'moveDown' ? 1 : -1
        )
        if (next == null) return
        e.preventDefault()
        setPreviewAttachment(null)
        setOpenMessageId(next)
        return
      }
      if (action === 'nextAccount' || action === 'prevAccount') {
        // Cycle the account scopes in sidebar order, wrapping through "All accounts" — unlike the
        // message feed, where clamping is what makes position legible, here the list is short and
        // cycling is how every tab-switcher behaves.
        e.preventDefault()
        const scopes: InboxSelection[] = ['all', ...accounts.map((a) => a.id)]
        const at = scopes.findIndex((s) => s === selected)
        const step = action === 'nextAccount' ? 1 : -1
        const nextScope = scopes[(at + step + scopes.length) % scopes.length]
        if (nextScope != null) selectScope(nextScope)
        return
      }

      // The rest act on the open message; with nothing open they mean nothing here.
      const target = openMessageId
      if (target == null) return
      const message = feedMessages.find((m) => m.id === target)
      e.preventDefault()
      if (action === 'reply') setReplyOnOpen(target)
      else if (action === 'replyAll') openReply(target, 'replyAll')
      else if (action === 'forward') openReply(target, 'forward')
      else if (action === 'archive') moveMessage(target, 'archive')
      else if (action === 'delete') moveMessage(target, 'trash')
      else if (action === 'markRead' && message) toggleFlag(target, { seen: !message.seen })
      else if (action === 'star' && message) toggleFlag(target, { flagged: !message.flagged })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    feedMessages,
    openMessageId,
    keymap,
    accounts,
    selected,
    selectScope,
    openReply,
    moveMessage,
    toggleFlag
  ])
  // Folders offered in the filter narrow to the chosen account (an all-accounts folder id would just
  // AND to nothing); with no account chosen, every account's folders show, grouped by email.
  const filterAccounts = accounts.filter(
    (a) => searchForm.accountId === '' || String(a.id) === searchForm.accountId
  )

  // The right-click menu's items reflect the target row's current flag state; a menu opened on a
  // selected row acts on the whole selection (labels carry the count), else on just that row (#32.4).
  let menu: React.JSX.Element | null = null
  if (contextMenu) {
    const targets = resolveTargets(selection.ids, contextMenu.id)
    const n = targets.length
    const withCount = (s: string): string => (n > 1 ? `${s} (${n})` : s)
    const msg = messages.find((m) => m.id === contextMenu.id)
    const items: ContextMenuItem[] = []
    if (msg) {
      items.push({
        label: withCount(msg.seen ? 'Mark as unread' : 'Mark as read'),
        onClick: () => applyBulk(msg.seen ? 'unread' : 'read', targets)
      })
      items.push({
        label: withCount(msg.flagged ? 'Remove star' : 'Star'),
        onClick: () => applyBulk(msg.flagged ? 'unstar' : 'star', targets)
      })
    }
    // #36: snooze presets plus a custom time — built off the clock read when the menu opened, not
    // the feed's `now` (which only moves on a reload, so a long-open window would offer a preset
    // that has already passed). In the Snoozed scope the row is already asleep, so the one action
    // offered is waking it: re-snoozing would push `mail:removed` and drop the row out of the very
    // feed showing it, and "unsnooze, then snooze again" covers rescheduling without that.
    if (inSnoozed) {
      items.push({ label: withCount('Unsnooze'), onClick: () => applySnooze(targets, null) })
    } else {
      for (const preset of snoozePresets(contextMenu.openedAt)) {
        items.push({
          label: withCount(`Snooze — ${preset.label}`),
          onClick: () => applySnooze(targets, preset.at)
        })
      }
      items.push({
        label: withCount('Snooze — pick a time…'),
        onClick: () => setCustomSnooze({ ids: targets, openedAt: contextMenu.openedAt })
      })
    }
    // #41: quick reply from the list — opens the thread with its inline box already up, so a short
    // reply is two clicks from the feed. Single-row only: a reply is to one message, not a batch.
    if (msg && !inDrafts) {
      items.push({ label: 'Reply', onClick: () => openThreadReplying(contextMenu.id) })
    }
    items.push({ label: withCount('Archive'), onClick: () => applyBulk('archive', targets) })
    items.push({
      label: withCount('Move to Trash'),
      danger: true,
      onClick: () => applyBulk('delete', targets)
    })
    menu = (
      <ContextMenu
        x={contextMenu.x}
        y={contextMenu.y}
        items={items}
        onClose={() => setContextMenu(null)}
      />
    )
  }

  return (
    <div className="inbox-app">
      <Sidebar
        accounts={accounts}
        selected={selected}
        onSelect={selectScope}
        onDropToFolder={dropToFolder}
        onFoldersChanged={reload}
        onManageRules={() => setManagingRules(true)}
        onManageSignatures={() => setManagingSignatures(true)}
        onManageContacts={() => setManagingContacts(true)}
        onAddAccount={() => openSignIn(null)}
        onManageAccounts={() => setManagingAccounts(true)}
        onBackup={() => setBackingUp(true)}
        onImportMail={() => setImportingMail(true)}
        onHelp={() => setShowingHelp(true)}
        themePreference={themePreference}
        onThemePreference={onThemePreference}
        closeBehavior={closeBehavior}
        onCloseBehavior={onCloseBehavior}
        integrations={integrations}
        openIntegration={activeIntegration ? activeIntegration.id : null}
        integrationBadges={integrationBadges}
        onOpenIntegration={(id) => {
          setOpenIntegration(id)
          setCalendarOpen(false)
        }}
        onManageIntegrations={() => setManagingIntegrations(true)}
        onOpenCalendar={() => {
          setCalendarOpen(true)
          setOpenIntegration(null) // one panel at a time — both want the main pane
        }}
        calendarOpen={calendarShown}
      />
      <main
        className={`inbox-main${
          openMessageId != null || previewAttachment != null ? ' inbox-main--split' : ''
        }`}
      >
        {calendarShown ? (
          <CalendarPanel accounts={accounts} onClose={() => setCalendarOpen(false)} />
        ) : activeIntegration ? (
          <IntegrationPanel
            key={activeIntegration.id}
            integration={activeIntegration}
            onClose={() => setOpenIntegration(null)}
          />
        ) : inAttachments ? (
          <AttachmentsFeed
            accounts={accounts}
            now={now}
            onOpen={jumpToMessage}
            onPreview={openPreview}
            openMessageId={openMessageId}
            previewingId={previewAttachment?.id ?? null}
          />
        ) : (
          <>
            <header className="inbox-header">
              <span className="inbox-header__title">
                {searching
                  ? 'Search'
                  : lane
                    ? LANES[lane].label
                    : inDrafts
                      ? 'Drafts'
                      : inSnoozed
                        ? 'Snoozed'
                        : inScheduled
                          ? 'Scheduled'
                          : inFolder
                            ? folderName
                            : inLabel
                              ? labelName
                              : 'Inbox'}
              </span>
              {/* No count in a lane: the sidebar already badges the lane the user just clicked, and
                  the only number to hand here is the all-accounts unread total, which a lane is not. */}
              {searching ? (
                searchState === 'ready' ? (
                  <span className="inbox-header__count">{results.length}</span>
                ) : null
              ) : !lane && !inDrafts && !inLabel && !inFolder && unread > 0 ? (
                <span className="inbox-header__count">{unread}</span>
              ) : null}
              <input
                type="search"
                className="inbox-search"
                placeholder="Search mail…"
                aria-label="Search mail"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {window.mailAPI.refreshOfflineFixture ? (
                <button
                  type="button"
                  className="inbox-header__compose"
                  aria-label="Refresh offline fixture"
                  disabled={offlineRefreshBusy}
                  onClick={() => void refreshOffline()}
                >
                  Refresh (offline)
                </button>
              ) : null}
              <span className="inbox-header__scope">{searching ? '' : scopeLabel}</span>
              <button
                type="button"
                className="inbox-header__compose"
                onClick={() => setComposing({ kind: 'new' })}
                disabled={accounts.length === 0}
              >
                New message
              </button>
            </header>
            {searching ? (
              <div className="inbox-filters" role="group" aria-label="Search filters">
                <select
                  className="inbox-filters__select"
                  aria-label="Account"
                  value={searchForm.accountId}
                  onChange={(e) =>
                    setSearchForm((s) => ({ ...s, accountId: e.target.value, folderId: '' }))
                  }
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
                  value={searchForm.folderId}
                  onChange={(e) => setSearchForm((s) => ({ ...s, folderId: e.target.value }))}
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
                    value={searchForm.from}
                    onChange={(e) => setSearchForm((s) => ({ ...s, from: e.target.value }))}
                  />
                </label>
                <label className="inbox-filters__date">
                  To
                  <input
                    type="date"
                    value={searchForm.to}
                    onChange={(e) => setSearchForm((s) => ({ ...s, to: e.target.value }))}
                  />
                </label>
                <label className="inbox-filters__attach">
                  <input
                    type="checkbox"
                    checked={searchForm.hasAttachments}
                    onChange={(e) =>
                      setSearchForm((s) => ({ ...s, hasAttachments: e.target.checked }))
                    }
                  />
                  Has attachments
                </label>
              </div>
            ) : null}
            {/* #36: custom snooze time. A native <input type="datetime-local"> — the platform
                already ships a validated, localized, keyboard-accessible date+time picker, and
                `min` stops a past time being offered at all (the service refuses it anyway). */}
            {customSnooze ? (
              <form
                className="inbox-snoozebar"
                onSubmit={(e) => {
                  e.preventDefault()
                  const value = new FormData(e.currentTarget).get('at')
                  // Validate against the clock NOW, not when the bar opened — the user may have
                  // sat here a while, and a moment that has since passed must not be accepted.
                  const at = parseFutureLocalTime(String(value ?? ''), Date.now())
                  if (at != null) applySnooze(customSnooze.ids, at)
                }}
              >
                <label className="inbox-snoozebar__label">
                  Snooze{' '}
                  {customSnooze.ids.length > 1 ? `${customSnooze.ids.length} messages` : 'until'}
                  <input
                    type="datetime-local"
                    name="at"
                    autoFocus
                    required
                    min={toDateTimeLocal(customSnooze.openedAt)}
                    defaultValue={toDateTimeLocal(customSnooze.openedAt + 3_600_000)}
                  />
                </label>
                <button type="submit" className="inbox-bulkbar__btn">
                  Snooze
                </button>
                <button
                  type="button"
                  className="inbox-bulkbar__clear"
                  onClick={() => setCustomSnooze(null)}
                >
                  Cancel
                </button>
              </form>
            ) : null}
            {!searching && !inDrafts && selCount > 0 ? (
              <div className="inbox-bulkbar" role="toolbar" aria-label="Bulk actions">
                <span className="inbox-bulkbar__count">{selCount} selected</span>
                <button
                  type="button"
                  className="inbox-bulkbar__btn"
                  onClick={() => applyBulk('read', [...selection.ids])}
                >
                  Mark read
                </button>
                <button
                  type="button"
                  className="inbox-bulkbar__btn"
                  onClick={() => applyBulk('unread', [...selection.ids])}
                >
                  Mark unread
                </button>
                <button
                  type="button"
                  className="inbox-bulkbar__btn"
                  onClick={() => applyBulk('archive', [...selection.ids])}
                >
                  Archive
                </button>
                <button
                  type="button"
                  className="inbox-bulkbar__btn inbox-bulkbar__btn--danger"
                  onClick={() => applyBulk('delete', [...selection.ids])}
                >
                  Delete
                </button>
                {/* Same native <select> as the row picker (#32.3) — its dropdown draws over the list. */}
                <select
                  className="inbox-bulkbar__move"
                  aria-label="Move selected to folder"
                  value=""
                  onChange={(e) => {
                    const folderId = Number(e.target.value)
                    if (folderId) bulkMoveToFolder(folderId)
                  }}
                >
                  <option value="" disabled>
                    Move to…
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
                <button
                  type="button"
                  className="inbox-bulkbar__clear"
                  onClick={() => setSelection(emptySelection)}
                >
                  Clear
                </button>
              </div>
            ) : null}
            <div className="msg-list-wrap">
              {/* #37: the Scheduled scope has its own list — a queued send isn't a stored message,
                  so it can't ride MessageList's InboxMessage rows. */}
              {inScheduled && !searching ? (
                <ScheduledList
                  messages={scheduled}
                  now={now}
                  accounts={accounts}
                  onCancel={cancelScheduled}
                  onEdit={editScheduled}
                  state={feedState}
                  error={feedError}
                  onRetry={retry}
                />
              ) : (
                <MessageList
                  messages={feedMessages}
                  now={now}
                  state={feedState}
                  error={feedError}
                  onRetry={searching ? () => setSearchNonce((n) => n + 1) : retry}
                  // A lane says what it would have held rather than "No messages yet." — and names
                  // its known limit underneath where "empty" would otherwise mislead (see LANE_EMPTY).
                  emptyLabel={searching ? 'No results.' : lane ? LANE_EMPTY[lane].line : undefined}
                  emptyDetail={searching || !lane ? undefined : LANE_EMPTY[lane].detail}
                  // In the Drafts scope a click reopens the composer (#159); elsewhere (inbox / search) it
                  // opens the reading pane (#29). A draft has no thread to read — you edit it, not view it.
                  onOpen={inDrafts && !searching ? openDraft : setOpenMessageId}
                  // Search results are a read-only snapshot, and drafts are edited not triaged — so read/star,
                  // delete/archive, move, multi-select and the context menu are all off in both (#32).
                  onToggleFlag={searching || inDrafts ? undefined : toggleFlag}
                  onMove={searching || inDrafts ? undefined : moveMessage}
                  onMoveToFolder={searching || inDrafts ? undefined : moveToFolder}
                  accounts={accounts}
                  selectedIds={searching ? NO_IDS : selection.ids}
                  onToggleSelect={searching || inDrafts ? undefined : toggleSelect}
                  onContextMenu={searching || inDrafts ? undefined : openContextMenu}
                  selectedId={openMessageId}
                />
              )}
            </div>
          </>
        )}
      </main>
      {previewAttachment != null ? (
        <aside className="reading-pane">
          <AttachmentPreview
            key={previewAttachment.id}
            attachment={previewAttachment}
            onJump={jumpToMessage}
            onDownload={downloadAttachment}
            onClose={() => setPreviewAttachment(null)}
          />
        </aside>
      ) : openMessageId != null ? (
        <aside className="reading-pane">
          <ThreadView
            key={openMessageId}
            messageId={openMessageId}
            now={now}
            onReply={openReply}
            replyOnOpen={replyOnOpen === openMessageId}
            onClose={() => setOpenMessageId(null)}
            accounts={accounts}
            onSetLabel={handleSetLabel}
          />
        </aside>
      ) : null}
      {composing ? (
        <Composer
          accounts={accounts}
          defaultAccountId={composeDefault}
          initialDraft={composing.kind === 'new' ? undefined : composing.draft}
          title={
            composing.kind === 'prefilled'
              ? composing.title
              : composing.kind === 'draft'
                ? 'Edit draft'
                : undefined
          }
          originDraftId={composing.kind === 'draft' ? composing.originDraftId : undefined}
          onClose={closeComposer}
          onAuthFailure={flagAuthFailure}
          onReconnect={openSignIn}
          onUndoScheduled={(id, deadline) => {
            // #225: the composer scheduled the send and hands back the queue row id + deadline.
            // A timer clears the bar just after the window — until then Undo can pull it back.
            setComposing(null)
            setPendingUndo({ id, deadline })
            window.setTimeout(
              () => setPendingUndo((cur) => (cur && cur.id === id ? null : cur)),
              UNDO_SEND_SECONDS * 1000 + 500
            )
          }}
        />
      ) : null}
      {/* #38: closing refreshes the feed — a manual run may have moved or marked mail underneath it. */}
      {managingRules ? (
        <RulesManager
          accounts={accounts}
          onClose={() => {
            setManagingRules(false)
            reload()
          }}
        />
      ) : null}
      {managingIntegrations ? (
        <IntegrationManager
          onChanged={() => {
            reloadIntegrations()
            // An app that just got disabled or removed must not stay on screen.
            setOpenIntegration(null)
          }}
          onClose={() => setManagingIntegrations(false)}
        />
      ) : null}
      {showShortcuts ? (
        <ShortcutHelp
          keymap={keymap}
          onChange={(next) => {
            setKeymap(next)
            saveKeyMap(window.localStorage, next)
          }}
          onClose={() => setShowShortcuts(false)}
        />
      ) : null}
      {managingContacts ? (
        <ContactManager accounts={accounts} now={now} onClose={() => setManagingContacts(false)} />
      ) : null}
      {pendingUndo ? (
        <UndoSendBar deadline={pendingUndo.deadline} onUndo={() => undoSend(pendingUndo.id)} />
      ) : null}
      {backingUp ? <BackupModal onClose={() => setBackingUp(false)} /> : null}
      {importingMail ? (
        <ImportMailModal accounts={accounts} onClose={() => setImportingMail(false)} />
      ) : null}
      {showingHelp ? <HelpModal onClose={() => setShowingHelp(false)} /> : null}
      {/* #214: the accounts panel — every account, how it signs in, and the one that needs a hand. */}
      {managingAccounts ? (
        <AccountsPanel
          accounts={accounts}
          needsReconnect={needsReconnect}
          onReconnect={openSignIn}
          onClose={() => setManagingAccounts(false)}
        />
      ) : null}
      {addingAccount ? (
        <div
          className="compose-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={reconnecting != null ? 'Reconnect account' : 'Add account'}
        >
          <div className="compose add-account-modal">
            <header className="compose__header">
              {/* Same wizard, honest title: arriving here from a Reconnect button is a reconnect. */}
              <span className="compose__title">
                {reconnecting != null ? 'Reconnect account' : 'Add account'}
              </span>
              <button
                type="button"
                className="compose__close acct-close"
                aria-label="Close"
                onClick={() => setAddingAccount(false)}
              >
                <Icon name="close" size={15} />
              </button>
            </header>
            <div className="add-account-modal__body">
              {/* The wizard says which account it is putting back — the panel and the composer
                  both name it, so the screen they open must not go vague. */}
              <AddAccount
                reconnectEmail={accounts.find((a) => a.id === reconnecting)?.email}
                onClose={
                  window.mailAPI.offlineAccountRehearsal
                    ? () => {
                        setAddingAccount(false)
                        reload()
                      }
                    : undefined
                }
              />
            </div>
          </div>
        </div>
      ) : null}
      {managingSignatures ? (
        <SignatureManager accounts={accounts} onClose={() => setManagingSignatures(false)} />
      ) : null}
      {menu}
    </div>
  )
}

export default InboxApp
