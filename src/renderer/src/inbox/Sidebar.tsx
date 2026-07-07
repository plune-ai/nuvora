import { useState } from 'react'
import type { AccountSummary } from '@shared/ipc'
import { accountColor, accountLabel, totalUnread } from './util'
import { MESSAGE_DRAG_TYPE, readMessageDrag } from './dnd'

/**
 * What the message feed is scoped to: every account's INBOX, one account's INBOX, all drafts
 * (#159), or the attachments search across all mail (#34.2).
 */
export type InboxSelection = number | 'all' | 'drafts' | 'attachments'

export interface SidebarProps {
  accounts: AccountSummary[]
  selected: InboxSelection
  onSelect: (selection: InboxSelection) => void
  /** Drop a dragged message row (#35.1) onto a folder → move it there (the whole selection if it was selected). */
  onDropToFolder?: (messageId: number, folderId: number) => void
}

function Badge({ count, muted }: { count: number; muted?: boolean }): React.JSX.Element | null {
  if (count <= 0) return null
  return <span className={`sidebar__badge${muted ? ' sidebar__badge--muted' : ''}`}>{count}</span>
}

/**
 * Accounts navigation: a unified "All accounts" entry plus one row per account (colour
 * square + unread badge). The selected account expands to show its folders — kept out of
 * the unified view so the rail stays compact. Folders are informational for now; filtering
 * the feed by a specific folder is a follow-up (the feed is INBOX-scoped today).
 */
function Sidebar({
  accounts,
  selected,
  onSelect,
  onDropToFolder
}: SidebarProps): React.JSX.Element {
  // The folder currently under a message drag (#35.1), highlighted as the drop target; null when none.
  const [dragOverId, setDragOverId] = useState<number | null>(null)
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

          {selected === account.id && account.folders.length > 0 ? (
            <div className="sidebar__folders">
              {account.folders.map((folder) => (
                <div
                  key={folder.id}
                  className={`sidebar__folder${
                    dragOverId === folder.id ? ' sidebar__folder--drag-over' : ''
                  }`}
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
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </nav>
  )
}

export default Sidebar
