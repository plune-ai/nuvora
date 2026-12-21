import { useEffect, useState } from 'react'
import {
  LANE_IDS,
  type AccountSummary,
  type IntegrationSummary,
  type LaneCounts,
  type LaneId
} from '@shared/ipc'
import { accountColor, accountLabel, initial, labelColour, totalUnread } from './util'
import {
  nextPreference,
  saveThemePreference,
  themeIcon,
  themeLabel,
  type ThemePreference
} from './theme'
import {
  closeBehaviorLabel,
  saveCloseBehavior,
  toggleCloseBehavior,
  type CloseBehavior
} from './close-behavior'
import { LANES, loadVisibleLanes, saveVisibleLanes, toggleLane } from './lanes'
import { MESSAGE_DRAG_TYPE, readMessageDrag } from './dnd'
import ContextMenu from './ContextMenu'
import Icon from './icons'
import { isIconName } from './icon-shapes'

/**
 * What the message feed is scoped to: every account's INBOX, one account's INBOX, all drafts
 * (#159), the snoozed messages waiting to return (#36), the messages queued to send later (#37),
 * the attachments search across all mail (#34.2), one Gmail label's feed (#35 — `{ label }`
 * carries the label id so it can't collide with an account id), or one folder's contents
 * (#217 — `{ folder }` carries the folder id; ids are unique across accounts), or one smart lane's
 * feed (`{ lane }` carries a canon lane id from `@shared/ipc`).
 *
 * The Drafts and Snoozed lanes are defined as today's drafts/snoozed scopes, so their rows keep
 * emitting the existing `'drafts'`/`'snoozed'` values — same feed, and the behaviour hung off them
 * (reopening a draft in the composer, the unsnooze action) stays reachable.
 */
export type InboxSelection =
  | number
  | 'all'
  | 'drafts'
  | 'snoozed'
  | 'scheduled'
  | 'attachments'
  | { label: number }
  | { folder: number }
  | { lane: LaneId }

export interface SidebarProps {
  accounts: AccountSummary[]
  selected: InboxSelection
  onSelect: (selection: InboxSelection) => void
  /** Drop a dragged message row (#35.1) onto a folder → move it there (the whole selection if it was selected). */
  onDropToFolder?: (messageId: number, folderId: number) => void
  /** Re-fetch accounts/folders after a folder create/rename/delete lands (#35.2), so the list updates. */
  onFoldersChanged?: () => void
  /** Open the inbox-rule builder (#38). A modal, not a feed scope — rules aren't mail. */
  onManageRules?: () => void
  /** Open the signature manager (#39). A modal, for the same reason. */
  onManageSignatures?: () => void
  /** Open the contact manager (#40). A modal, for the same reason. */
  onManageContacts?: () => void
  /** Open the add-account wizard (#214) — also the reconnect path for an expired OAuth grant. */
  onAddAccount?: () => void
  /** Open the accounts panel: connection health per account, and the reconnect action. */
  onManageAccounts?: () => void
  /** Open the backup modal (#94): copy the local store to a chosen folder. */
  onBackup?: () => void
  /** Theme preference + its setter (#56): the sidebar hosts the cycle toggle. */
  themePreference?: ThemePreference
  onThemePreference?: (preference: ThemePreference) => void
  /** Close behavior + setter (#280): the sidebar hosts the toggle; main is notified. */
  closeBehavior: CloseBehavior
  onCloseBehavior: (value: CloseBehavior) => void
  /** Open the .eml import modal (#95): parse exported messages into an account. */
  onImportMail?: () => void
  /** Open the in-app user guide (#64). */
  onHelp?: () => void
  /** Integrations available to embed (#43); each is a button that opens its panel. */
  integrations?: IntegrationSummary[]
  /** Which integration's panel is open, if any. */
  openIntegration?: string | null
  onOpenIntegration?: (id: string) => void
  /** Unread counts per integration id, pushed from the embedded page titles (#46). */
  integrationBadges?: Record<string, number | null>
  /** Open the app catalog (#44) — enable, disable, or add your own. */
  onManageIntegrations?: () => void
  /** Open the Google Calendar panel (#45), which reads the API with the account's own tokens. */
  onOpenCalendar?: () => void
  calendarOpen?: boolean
}

function Badge({ count, muted }: { count: number; muted?: boolean }): React.JSX.Element | null {
  if (count <= 0) return null
  return <span className={`sidebar__badge${muted ? ' sidebar__badge--muted' : ''}`}>{count}</span>
}

/**
 * The inline name editor for a New / Rename folder action (#35.2). Its own local value state so a
 * parent re-render (e.g. the drag-highlight) doesn't reset what's being typed. Enter commits a
 * non-empty (trimmed) name — the main side is the real validator — Escape or blur cancels.
 */
function FolderInput({
  initial,
  onCommit,
  onCancel
}: {
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [value, setValue] = useState(initial)
  return (
    <input
      className="sidebar__folder-input"
      autoFocus
      aria-label="Folder name"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && value.trim()) onCommit(value.trim())
        else if (e.key === 'Escape') onCancel()
      }}
      onBlur={onCancel}
    />
  )
}

/** Which folder action is mid-edit: creating a new one on an account, or renaming an existing row. */
type FolderEdit = { kind: 'new'; accountId: number } | { kind: 'rename'; folderId: number }

/**
 * The two lanes that already had a scope before the lanes existed. Their definitions are literally
 * today's feeds (Drafts = listDrafts, Snoozed = listSnoozed, soonest first), so the lane row
 * selects the old value rather than a second, parallel path to the same mail — which is also what
 * keeps the composer reopen (#159) and the unsnooze action (#36) attached to it.
 */
const LANE_SCOPE: Partial<Record<LaneId, InboxSelection>> = { drafts: 'drafts', snoozed: 'snoozed' }

/** Is this lane's row the current scope? */
function laneActive(selected: InboxSelection, lane: LaneId): boolean {
  const scope = LANE_SCOPE[lane]
  if (scope !== undefined) return selected === scope
  return typeof selected === 'object' && 'lane' in selected && selected.lane === lane
}

/**
 * Accounts navigation: a unified "All accounts" entry plus one row per account (colour
 * square + unread badge). The selected account expands to show its folders, each of which is a
 * drop target (#35.1) and a right-click surface for rename/delete (#35.2); a "+ New folder" action
 * sits at the end. Folder management runs the `folder:*` IPC directly and calls `onFoldersChanged`
 * to refresh — there's no push for folder structure. Selecting a folder scopes the feed to it
 * (#217), and the smart-lane section above scopes it to a lane.
 */
function Sidebar({
  accounts,
  selected,
  onSelect,
  onDropToFolder,
  onFoldersChanged,
  onManageRules,
  onManageSignatures,
  onManageContacts,
  onAddAccount,
  onManageAccounts,
  onBackup,
  onImportMail,
  onHelp,
  themePreference,
  onThemePreference,
  closeBehavior,
  onCloseBehavior,
  integrations,
  openIntegration,
  onOpenIntegration,
  integrationBadges,
  onManageIntegrations,
  onOpenCalendar,
  calendarOpen
}: SidebarProps): React.JSX.Element {
  // The folder currently under a message drag (#35.1), highlighted as the drop target; null when none.
  const [dragOverId, setDragOverId] = useState<number | null>(null)
  // Folder-management transient UI state (#35.2): the open right-click menu, the in-progress
  // name edit, the delete awaiting confirm, and the last action error (keyed by account to render
  // under the right one). All cleared as each action resolves.
  const [menu, setMenu] = useState<{ folderId: number; name: string; x: number; y: number } | null>(
    null
  )
  const [edit, setEdit] = useState<FolderEdit | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ id: number; name: string } | null>(null)
  const [error, setError] = useState<{ accountId: number; message: string } | null>(null)

  // Smart lanes: which lanes this user keeps in the sidebar (localStorage, like the theme — the
  // mail process never reads it), whether the "More lanes" list is open, and the unread badges.
  const [visibleLanes, setVisibleLanes] = useState(() => loadVisibleLanes(window.localStorage))
  const [moreLanes, setMoreLanes] = useState(false)
  const [laneCounts, setLaneCounts] = useState<LaneCounts | null>(null)

  // Badges follow the accounts prop: the parent replaces it whenever it re-reads mail, which is
  // exactly when a lane's unread tally can have moved. No polling — there is none in this app.
  useEffect(() => {
    if (accounts.length === 0) return
    window.mailAPI
      .laneCounts()
      .then(setLaneCounts)
      .catch((e) => console.error('[sidebar] lane counts failed to load:', e))
  }, [accounts])

  const pinLane = (lane: LaneId): void => {
    const next = toggleLane(visibleLanes, lane)
    setVisibleLanes(next)
    saveVisibleLanes(window.localStorage, next)
  }

  // Run a folder mutation: refresh on success, surface the reason on failure (the IPC rejects with
  // it). The transient state (edit/confirm) is already closed by the caller, so a re-render can't
  // resubmit it.
  const run = async (accountId: number, op: Promise<void>): Promise<void> => {
    setError(null)
    try {
      await op
      onFoldersChanged?.()
    } catch (e) {
      setError({ accountId, message: (e as Error)?.message ?? 'Folder action failed.' })
    }
  }

  return (
    <nav className="inbox-sidebar" aria-label="Accounts">
      <div className="sidebar__title">Mailboxes</div>

      <button
        type="button"
        className={`sidebar__item${selected === 'all' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'all' ? 'true' : undefined}
        onClick={() => onSelect('all')}
      >
        <Icon name="inbox" className="sidebar__icon" />
        <span className="sidebar__label">All accounts</span>
        <Badge count={totalUnread(accounts)} />
      </button>

      {/* Drafts (#159) and Snoozed (#36) moved into the Smart lanes section below — they ARE two of
          the eleven lanes, and their rows still select these same scopes. */}

      {/* Scheduled feed (#37): messages queued for a chosen moment. Cross-account and unbadged —
          outbound mail waiting on a clock isn't unread mail. No lane covers it (Waiting is mail
          you already sent), so it keeps its own row up here. */}
      <button
        type="button"
        className={`sidebar__item${selected === 'scheduled' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'scheduled' ? 'true' : undefined}
        onClick={() => onSelect('scheduled')}
      >
        <Icon name="send" className="sidebar__icon" />
        <span className="sidebar__label">Scheduled</span>
      </button>

      {/* Attachment search (#34.2): searches attachment names/types across every account and jumps
          to the containing message. No badge — it's a search, not a feed. Named for what it does
          now that the Attachments LANE (a feed of mail carrying files) sits below; same scope
          value, same view, and the magnifier says which of the two this is. */}
      <button
        type="button"
        className={`sidebar__item${selected === 'attachments' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'attachments' ? 'true' : undefined}
        onClick={() => onSelect('attachments')}
      >
        <Icon name="search" className="sidebar__icon" />
        <span className="sidebar__label">Attachment search</span>
      </button>

      {accounts.map((account) => (
        <div key={account.id}>
          <button
            type="button"
            className={`sidebar__item${selected === account.id ? ' sidebar__item--active' : ''}`}
            aria-current={selected === account.id ? 'true' : undefined}
            onClick={() => onSelect(account.id)}
          >
            <span
              className="sidebar__avatar"
              style={{ background: accountColor(account.id) }}
              aria-hidden="true"
            >
              {initial(accountLabel(account))}
            </span>
            <span className="sidebar__label">{accountLabel(account)}</span>
            <Badge count={account.unread} />
          </button>

          {/* Expanded while the account is selected OR one of its labels (#35) or folders (#217)
              is — so picking a label or folder doesn't collapse the section out from under the
              next click, exactly the trap the label case closed originally. */}
          {selected === account.id ||
          (typeof selected === 'object' &&
            'label' in selected &&
            account.labels.some((l) => l.id === selected.label)) ||
          (typeof selected === 'object' &&
            'folder' in selected &&
            account.folders.some((f) => f.id === selected.folder)) ? (
            <div className="sidebar__folders">
              {account.folders.map((folder) =>
                edit?.kind === 'rename' && edit.folderId === folder.id ? (
                  // Rename in place — the name becomes an input.
                  <div key={folder.id} className="sidebar__folder">
                    <FolderInput
                      initial={folder.name}
                      onCancel={() => setEdit(null)}
                      onCommit={(name) => {
                        setEdit(null)
                        if (name !== folder.name)
                          void run(account.id, window.mailAPI.renameFolder(folder.id, name))
                      }}
                    />
                  </div>
                ) : pendingDelete?.id === folder.id ? (
                  // Delete awaiting confirm — a destructive action gets an explicit yes.
                  <div key={folder.id} className="sidebar__folder-confirm" role="alert">
                    <span className="sidebar__folder-confirm-text">
                      Delete “{folder.name}” and its mail?
                    </span>
                    <button
                      type="button"
                      className="sidebar__folder-confirm-btn sidebar__folder-confirm-btn--danger"
                      onClick={() => {
                        setPendingDelete(null)
                        void run(account.id, window.mailAPI.deleteFolder(folder.id))
                      }}
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      className="sidebar__folder-confirm-btn"
                      onClick={() => setPendingDelete(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div
                    key={folder.id}
                    className={`sidebar__folder${
                      dragOverId === folder.id ? ' sidebar__folder--drag-over' : ''
                    }${
                      typeof selected === 'object' &&
                      'folder' in selected &&
                      selected.folder === folder.id
                        ? ' sidebar__folder--active'
                        : ''
                    }`}
                    role="button"
                    tabIndex={0}
                    aria-pressed={
                      typeof selected === 'object' &&
                      'folder' in selected &&
                      selected.folder === folder.id
                    }
                    // #217: click a folder to open its contents — the same feed behavior as the
                    // inbox scopes. Context menu and drag-drop are untouched.
                    onClick={() => onSelect({ folder: folder.id })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onSelect({ folder: folder.id })
                      }
                    }}
                    // Right-click → rename/delete menu (#35.2), the same surface as the message rows.
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setError(null) // drop a stale error from a prior failed action on this account
                      setMenu({
                        folderId: folder.id,
                        name: folder.name,
                        x: e.clientX,
                        y: e.clientY
                      })
                    }}
                    // Accept a message drag (#35.1). preventDefault on dragover is what makes this a
                    // valid drop target; guard on our MIME type so foreign drags (files, text) are ignored.
                    onDragOver={
                      onDropToFolder
                        ? (e) => {
                            if (!e.dataTransfer.types.includes(MESSAGE_DRAG_TYPE)) return
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'move'
                            setDragOverId(folder.id)
                          }
                        : undefined
                    }
                    // Only clear when leaving THIS folder — a dragover on the next folder has already
                    // claimed the highlight, so a late dragleave here mustn't wipe it.
                    onDragLeave={
                      onDropToFolder
                        ? () => setDragOverId((id) => (id === folder.id ? null : id))
                        : undefined
                    }
                    onDrop={
                      onDropToFolder
                        ? (e) => {
                            e.preventDefault()
                            setDragOverId(null)
                            const messageId = readMessageDrag(e.dataTransfer)
                            if (messageId != null) onDropToFolder(messageId, folder.id)
                          }
                        : undefined
                    }
                  >
                    <Icon name="folder" size={14} className="sidebar__icon" />
                    <span className="sidebar__folder-name">{folder.name}</span>
                    {folder.unread > 0 ? (
                      <span className="sidebar__folder-count">{folder.unread}</span>
                    ) : null}
                  </div>
                )
              )}

              {/* New folder (#35.2): an inline input when armed, otherwise the affordance to arm it.
                  Shown even with no folders yet, so a first custom folder can be created. */}
              {edit?.kind === 'new' && edit.accountId === account.id ? (
                <div className="sidebar__folder">
                  <FolderInput
                    initial=""
                    onCancel={() => setEdit(null)}
                    onCommit={(name) => {
                      setEdit(null)
                      void run(account.id, window.mailAPI.createFolder(account.id, name))
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className="sidebar__folder-new"
                  onClick={() => {
                    setError(null)
                    setEdit({ kind: 'new', accountId: account.id })
                  }}
                >
                  <Icon name="plus" size={14} className="sidebar__icon" />
                  New folder
                </button>
              )}

              {error?.accountId === account.id ? (
                <div className="sidebar__folder-error" role="alert">
                  {error.message}
                </div>
              ) : null}

              {/* Gmail labels (#35): the account's label catalog (from mail:accounts). Selecting one
                  enters its cross-folder feed; absent for non-Gmail accounts, so nothing renders. */}
              {account.labels.length > 0 ? (
                <div className="sidebar__labels">
                  <div className="sidebar__labels-title">Labels</div>
                  {account.labels.map((label) => {
                    const active =
                      typeof selected === 'object' &&
                      'label' in selected &&
                      selected.label === label.id
                    return (
                      <button
                        key={label.id}
                        type="button"
                        className={`sidebar__labelrow${active ? ' sidebar__labelrow--active' : ''}`}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => onSelect({ label: label.id })}
                      >
                        <span
                          className="sidebar__label-dot"
                          style={{ background: labelColour(label.name) }}
                          aria-hidden="true"
                        />
                        <span className="sidebar__label-name">{label.name}</span>
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}

      {/* Smart lanes (concept §13.3, and the design kit's LANES): the eleven action-shaped scopes,
          in canon order, between the accounts and the configuration footer. Which lanes show is a
          per-user preference (lanes.ts); "More lanes" reveals the rest and pins or unpins one.
          Accounts, their folders and labels above are untouched — a lane is a second way in, not a
          replacement for the folder tree. */}
      <div className="sidebar__title sidebar__title--section">Smart lanes</div>

      {(moreLanes ? LANE_IDS : visibleLanes).map((id) => {
        const lane = LANES[id]
        const active = laneActive(selected, id)
        const count = laneCounts?.[id] ?? 0
        const pinned = visibleLanes.includes(id)
        return (
          <div key={id} className="sidebar__lane">
            <button
              type="button"
              className={`sidebar__item${active ? ' sidebar__item--active' : ''}`}
              aria-current={active ? 'true' : undefined}
              // The badge is a bare number — spell out what it counts for a screen reader.
              aria-label={count > 0 ? `${lane.label}, ${count} unread` : undefined}
              onClick={() => onSelect(LANE_SCOPE[id] ?? { lane: id })}
            >
              <Icon name={lane.icon} className="sidebar__icon" />
              <span className="sidebar__label">{lane.label}</span>
              <Badge count={count} />
            </button>
            {/* Pin toggle, only while the list is open: its own button beside the row, since a
                button can't nest in a button. The glyph carries the state, never the colour alone. */}
            {moreLanes ? (
              <button
                type="button"
                className="sidebar__lane-pin"
                aria-pressed={pinned}
                aria-label={
                  pinned
                    ? `Unpin ${lane.label} from the sidebar`
                    : `Pin ${lane.label} to the sidebar`
                }
                onClick={() => pinLane(id)}
              >
                <Icon name={pinned ? 'check' : 'plus'} size={14} />
              </button>
            ) : null}
          </div>
        )
      })}

      {/* The expander: open, the section lists all eleven with their pin toggles, so pinning and
          unpinning happen in the same place and rows never jump between two lists. */}
      <button
        type="button"
        className="sidebar__item sidebar__lane-more"
        aria-expanded={moreLanes}
        onClick={() => setMoreLanes((open) => !open)}
      >
        <Icon name={moreLanes ? 'chevronDown' : 'chevronRight'} className="sidebar__icon" />
        <span className="sidebar__label">More lanes</span>
      </button>

      {/* Configuration and apps: held to the bottom edge, fenced off from the mail scopes. */}
      <div className="sidebar__footer">
        {/* Rules (#38): a modal, not a feed scope — every scope above answers "which messages am I
            looking at", and rules aren't mail. Sits at the end, below the mailboxes it configures. */}
        {onManageRules ? (
          <button type="button" className="sidebar__item" onClick={onManageRules}>
            <Icon name="settings" className="sidebar__icon" />
            <span className="sidebar__label">Rules…</span>
          </button>
        ) : null}

        {/* Signatures (#39): configuration, like Rules — a modal rather than a feed scope. */}
        {onManageSignatures ? (
          <button type="button" className="sidebar__item" onClick={onManageSignatures}>
            <Icon name="pin" className="sidebar__icon" />
            <span className="sidebar__label">Signatures…</span>
          </button>
        ) : null}

        {/* Integrations (#43): each embeds a third-party web app beside the mail UI, in its own
            isolated session. Their own group, above the configuration entries. */}
        {onOpenCalendar || onManageIntegrations || (integrations && integrations.length > 0) ? (
          <>
            <div className="sidebar__title sidebar__title--section">Apps</div>
            {/* #45: Calendar is first-party — it reads the API with the account's own tokens rather
                than embedding the web app, so it isn't a catalog entry. */}
            {onOpenCalendar ? (
              <button
                type="button"
                className={`sidebar__item${calendarOpen ? ' sidebar__item--active' : ''}`}
                aria-current={calendarOpen ? 'true' : undefined}
                onClick={onOpenCalendar}
              >
                <Icon name="calendar" className="sidebar__icon" />
                <span className="sidebar__label">Calendar</span>
              </button>
            ) : null}
            {(integrations ?? []).map((integration) => {
              // #46: the app's own unread count, read off its page title in main. Hidden while the
              // app is open on screen — you're looking at it — and for a null (no information).
              const unread = integrationBadges?.[integration.id]
              const showBadge =
                typeof unread === 'number' && unread > 0 && openIntegration !== integration.id
              return (
                <button
                  key={integration.id}
                  type="button"
                  className={`sidebar__item${openIntegration === integration.id ? ' sidebar__item--active' : ''}`}
                  aria-current={openIntegration === integration.id ? 'true' : undefined}
                  aria-label={
                    showBadge ? `${integration.name}, ${unread} unread` : integration.name
                  }
                  onClick={() => onOpenIntegration?.(integration.id)}
                >
                  <span className="sidebar__square sidebar__square--app" aria-hidden="true">
                    {isIconName(integration.icon) ? (
                      <Icon name={integration.icon} className="sidebar__icon" />
                    ) : (
                      integration.icon
                    )}
                  </span>
                  <span className="sidebar__label">{integration.name}</span>
                  {showBadge ? (
                    <span className="sidebar__badge">{unread > 99 ? '99+' : unread}</span>
                  ) : null}
                </button>
              )
            })}
            {onManageIntegrations ? (
              <button type="button" className="sidebar__item" onClick={onManageIntegrations}>
                <Icon name="plus" className="sidebar__icon" />
                <span className="sidebar__label">Manage apps…</span>
              </button>
            ) : null}
          </>
        ) : null}

        {/* Contacts (#40): configuration alongside Rules and Signatures. */}
        {onManageContacts ? (
          <button type="button" className="sidebar__item" onClick={onManageContacts}>
            <Icon name="user" className="sidebar__icon" />
            <span className="sidebar__label">Contacts…</span>
          </button>
        ) : null}

        {/* #214: re-running the OAuth flow for a known email refreshes that account's tokens in
            place (accounts/ipc.ts), so "Add account…" doubles as the reconnect path — reachable
            with accounts present, which the onboarding-only picker never allowed. */}
        {onAddAccount ? (
          <button type="button" className="sidebar__item" onClick={onAddAccount}>
            <Icon name="plus" className="sidebar__icon" />
            <span className="sidebar__label">Add account…</span>
          </button>
        ) : null}

        {/* Connected accounts and their connection health; the reconnect lives there. */}
        {onManageAccounts ? (
          <button type="button" className="sidebar__item" onClick={onManageAccounts}>
            <Icon name="atSign" className="sidebar__icon" />
            <span className="sidebar__label">Accounts…</span>
          </button>
        ) : null}

        {/* #94: copy the local store (DB + attachments) to a chosen folder. */}
        {onBackup ? (
          <button type="button" className="sidebar__item" onClick={onBackup}>
            <Icon name="shield" className="sidebar__icon" />
            <span className="sidebar__label">Backup…</span>
          </button>
        ) : null}

        {/* #64: the user guide, in-app. */}
        {onHelp ? (
          <button type="button" className="sidebar__item" onClick={onHelp}>
            <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
            <span className="sidebar__label">Help…</span>
          </button>
        ) : null}

        {/* #95: import .eml exports from another client into an account. */}
        {onImportMail ? (
          <button type="button" className="sidebar__item" onClick={onImportMail}>
            <Icon name="mail" className="sidebar__icon" />
            <span className="sidebar__label">Import mail…</span>
          </button>
        ) : null}

        {/* #56: cycle system → light → dark. Persisted in localStorage; `system` follows the
            OS live via the matchMedia listener in App. */}
        {onThemePreference && themePreference ? (
          <button
            type="button"
            className="sidebar__item"
            onClick={() => {
              const next = nextPreference(themePreference)
              saveThemePreference(window.localStorage, next)
              onThemePreference(next)
            }}
          >
            <Icon name={themeIcon(themePreference)} className="sidebar__icon" />
            <span className="sidebar__label">{themeLabel(themePreference)}</span>
          </button>
        ) : null}

        {/* #280: what closing the window does. Persisted here like the keymap/theme; main is
            notified over shell:setCloseBehavior (main can't read this storage). */}
        {onCloseBehavior ? (
          <button
            type="button"
            className="sidebar__item"
            onClick={() => {
              const next = toggleCloseBehavior(closeBehavior)
              saveCloseBehavior(window.localStorage, next)
              onCloseBehavior(next)
              window.mailAPI
                .setCloseBehavior(next)
                .catch((e) => console.error('[inbox] setCloseBehavior failed:', e))
            }}
          >
            <Icon name="moon" className="sidebar__icon" />
            <span className="sidebar__label">{closeBehaviorLabel(closeBehavior)}</span>
          </button>
        ) : null}
      </div>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: 'Rename',
              onClick: () => setEdit({ kind: 'rename', folderId: menu.folderId })
            },
            {
              label: 'Delete',
              danger: true,
              onClick: () => setPendingDelete({ id: menu.folderId, name: menu.name })
            }
          ]}
        />
      ) : null}
    </nav>
  )
}

export default Sidebar
