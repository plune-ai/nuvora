import type { IpcMain } from 'electron'
import { IpcChannel, type AccountSummary, type InboxMessage } from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Dao, InboxListRow } from '@main/db/dao'

/**
 * Register the unified-inbox read handlers (#28) on `ipcMain`.
 *
 * Pure read-path over the {@link Dao}: no sync, no network. `dao` is injected (like
 * `registerAccountHandlers`) so the wiring unit-tests against a fake ipcMain + real
 * node:sqlite DAO. The DB↔wire mapping (snake_case → camelCase, 0|1 → boolean) lives
 * here so the renderer only ever sees the {@link InboxMessage}/{@link AccountSummary}
 * contract, never raw rows.
 */
const bool = (n: number): boolean => n === 1

function toInboxMessage(r: InboxListRow): InboxMessage {
  return {
    id: r.id,
    accountId: r.account_id,
    threadId: r.thread_id,
    subject: r.subject,
    fromName: r.from_name,
    fromAddress: r.from_address,
    date: r.date,
    seen: bool(r.seen),
    flagged: bool(r.flagged),
    hasAttachments: bool(r.has_attachments),
    snippet: r.snippet
  }
}

export function registerMailHandlers(ipcMain: IpcMain, deps: { dao: Dao }): void {
  const { dao } = deps

  handleIpc(ipcMain, IpcChannel.MailListInbox, (req): InboxMessage[] =>
    dao.messages.listInbox(req).map(toInboxMessage)
  )

  handleIpc(ipcMain, IpcChannel.MailAccounts, (): AccountSummary[] => {
    // One grouped tally each, then O(1) lookups while shaping — avoids a per-account
    // COUNT round-trip (N+1) as the account/folder list grows.
    const inboxUnread = new Map(dao.messages.inboxUnreadByAccount().map((t) => [t.id, t.unread]))
    const folderUnread = new Map(dao.messages.unreadByFolder().map((t) => [t.id, t.unread]))
    return dao.accounts.list().map((a) => ({
      id: a.id,
      email: a.email,
      displayName: a.display_name,
      unread: inboxUnread.get(a.id) ?? 0,
      folders: dao.folders.listByAccount(a.id).map((f) => ({
        id: f.id,
        name: f.name,
        unread: folderUnread.get(f.id) ?? 0
      }))
    }))
  })
}
