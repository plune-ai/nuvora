import { useState } from 'react'
import type { AccountSummary, IntegrationSummary } from '@shared/ipc'
import { accountColor, accountLabel, labelColour, totalUnread } from './util'
import { nextPreference, saveThemePreference, themeLabel, type ThemePreference } from './theme'
import { MESSAGE_DRAG_TYPE, readMessageDrag } from './dnd'
import ContextMenu from './ContextMenu'

/**
 * What the message feed is scoped to: every account's INBOX, one account's INBOX, all drafts
 * (#159), the snoozed messages waiting to return (#36), the messages queued to send later (#37),
 * the attachments search across all mail (#34.2), one Gmail label's feed (#35 — `{ label }`
 * carries the label id so it can't collide with an account id), or one folder's contents
 * (#217 — `{ folder }` carries the folder id; ids are unique across accounts).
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
  /** Open the backup modal (#94): copy the local store to a chosen folder. */
  onBackup?: () => void
  /** Theme preference + its setter (#56): the sidebar hosts the cycle toggle. */
  themePreference?: ThemePreference
  onThemePreference?: (preference: ThemePreference) => void
  /** Open the .eml import modal (#95): parse exported messages into an account. */
  onImportMail?: () => void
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
 * Accounts navigation: a unified "All accounts" entry plus one row per account (colour
 * square + unread badge). The selected account expands to show its folders, each of which is a
 * drop target (#35.1) and a right-click surface for rename/delete (#35.2); a "+ New folder" action
 * sits at the end. Folder management runs the `folder:*` IPC directly and calls `onFoldersChanged`
 * to refresh — there's no push for folder structure. Selecting a specific folder to scope the feed
 * is still a follow-up (the feed is INBOX-scoped today).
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
  onBackup,
  onImportMail,
  themePreference,
  onThemePreference,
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
        <span className="sidebar__square sidebar__square--all" aria-hidden="true" />
        <span className="sidebar__label">All accounts</span>
        <Badge count={totalUnread(accounts)} />
      </button>

      {/* Drafts feed (#159): every account's Drafts folder, one global entry. No count badge —
          the drafts tally isn't fetched yet (a follow-up); clicking a draft reopens the composer. */}
      <button
        type="button"
        className={`sidebar__item${selected === 'drafts' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'drafts' ? 'true' : undefined}
        onClick={() => onSelect('drafts')}
      >
        <span className="sidebar__square sidebar__square--drafts" aria-hidden="true" />
        <span className="sidebar__label">Drafts</span>
      </button>

      {/* Snoozed feed (#36): messages hidden from the inbox until their return time, soonest
          first. Cross-account like Drafts, and likewise unbadged — a waiting message isn't
          "unread mail to deal with", which is what the badges count. */}
      <button
        type="button"
        className={`sidebar__item${selected === 'snoozed' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'snoozed' ? 'true' : undefined}
        onClick={() => onSelect('snoozed')}
      >
        <span className="sidebar__square sidebar__square--snoozed" aria-hidden="true" />
        <span className="sidebar__label">Snoozed</span>
      </button>

      {/* Scheduled feed (#37): messages queued for a chosen moment. Cross-account and unbadged
          like Drafts and Snoozed — outbound mail waiting on a clock isn't unread mail. */}
      <button
        type="button"
        className={`sidebar__item${selected === 'scheduled' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'scheduled' ? 'true' : undefined}
        onClick={() => onSelect('scheduled')}
      >
        <span className="sidebar__square sidebar__square--scheduled" aria-hidden="true" />
        <span className="sidebar__label">Scheduled</span>
      </button>

      {/* Attachments search (#34.2): a global entry that searches attachment names/types across
          every account and jumps to the containing message. No badge — it's a search, not a feed. */}
      <button
        type="button"
        className={`sidebar__item${selected === 'attachments' ? ' sidebar__item--active' : ''}`}
        aria-current={selected === 'attachments' ? 'true' : undefined}
        onClick={() => onSelect('attachments')}
      >
        <span className="sidebar__square sidebar__square--attachments" aria-hidden="true" />
        <span className="sidebar__label">Attachments</span>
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
              className="sidebar__square"
              style={{ background: accountColor(account.id) }}
              aria-hidden="true"
            />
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
                  + New folder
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
                        className={`sidebar__label${active ? ' sidebar__label--active' : ''}`}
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

      {/* Rules (#38): a modal, not a feed scope — every scope above answers "which messages am I
          looking at", and rules aren't mail. Sits at the end, below the mailboxes it configures. */}
      {onManageRules ? (
        <button type="button" className="sidebar__item sidebar__rules" onClick={onManageRules}>
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
          <span className="sidebar__label">Rules…</span>
        </button>
      ) : null}

      {/* Signatures (#39): configuration, like Rules — a modal rather than a feed scope. */}
      {onManageSignatures ? (
        <button type="button" className="sidebar__item" onClick={onManageSignatures}>
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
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
              <span className="sidebar__square sidebar__square--app" aria-hidden="true">
                📅
              </span>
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
                aria-label={showBadge ? `${integration.name}, ${unread} unread` : integration.name}
                onClick={() => onOpenIntegration?.(integration.id)}
              >
                <span className="sidebar__square sidebar__square--app" aria-hidden="true">
                  {integration.icon}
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
              <span className="sidebar__square sidebar__square--app" aria-hidden="true">
                ＋
              </span>
              <span className="sidebar__label">Manage apps…</span>
            </button>
          ) : null}
        </>
      ) : null}

      {/* Contacts (#40): configuration alongside Rules and Signatures. */}
      {onManageContacts ? (
        <button type="button" className="sidebar__item" onClick={onManageContacts}>
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
          <span className="sidebar__label">Contacts…</span>
        </button>
      ) : null}

      {/* #214: re-running the OAuth flow for a known email refreshes that account's tokens in
          place (accounts/ipc.ts), so "Add account…" doubles as the reconnect path — reachable
          with accounts present, which the onboarding-only picker never allowed. */}
      {onAddAccount ? (
        <button type="button" className="sidebar__item" onClick={onAddAccount}>
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
          <span className="sidebar__label">Add account…</span>
        </button>
      ) : null}

      {/* #94: copy the local store (DB + attachments) to a chosen folder. */}
      {onBackup ? (
        <button type="button" className="sidebar__item" onClick={onBackup}>
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
          <span className="sidebar__label">Backup…</span>
        </button>
      ) : null}

      {/* #95: import .eml exports from another client into an account. */}
      {onImportMail ? (
        <button type="button" className="sidebar__item" onClick={onImportMail}>
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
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
          <span className="sidebar__square sidebar__square--rules" aria-hidden="true" />
          <span className="sidebar__label">{themeLabel(themePreference)}</span>
        </button>
      ) : null}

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
