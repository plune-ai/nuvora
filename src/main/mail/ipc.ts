import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type AccountSummary,
  type AttachmentSearchResult,
  type InboxMessage,
  type LaneCounts,
  type SearchResultMessage,
  type SnoozedMessage,
  type ThreadView
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import { buildMatchQuery } from '@main/mail/search'
import type { AttachmentSearchRow, Dao, InboxListRow } from '@main/db/dao'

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

function toInboxMessage(r: InboxListRow, labels: string[]): InboxMessage {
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
    snippet: r.snippet,
    labels
  }
}

function toAttachmentResult(r: AttachmentSearchRow): AttachmentSearchResult {
  return {
    id: r.id,
    messageId: r.message_id,
    filename: r.filename,
    mimeType: r.mime_type,
    size: r.size,
    hasFile: bool(r.has_file),
    accountId: r.account_id,
    subject: r.subject,
    fromName: r.from_name,
    fromAddress: r.from_address,
    date: r.date
  }
}

export function registerMailHandlers(ipcMain: IpcMain, deps: { dao: Dao }): void {
  const { dao } = deps

  // #35: fold each row's Gmail labels onto the DTO in one batched lookup (avoids an N+1 over the
  // feed). Rows are InboxListRow (or Message, a structural superset) — only `id` is read here.
  const withLabels = (rows: InboxListRow[]): InboxMessage[] => {
    const byMsg = dao.messageLabels.listForMessages(rows.map((r) => r.id))
    return rows.map((r) => toInboxMessage(r, byMsg.get(r.id) ?? []))
  }

  handleIpc(ipcMain, IpcChannel.MailListInbox, (req): InboxMessage[] =>
    withLabels(dao.messages.listInbox(req))
  )

  // #159: the drafts feed behind the sidebar's "Drafts" entry — Drafts-folder messages across
  // accounts. Same lean projection as the inbox; the composer reopens one on click.
  handleIpc(ipcMain, IpcChannel.MailListDrafts, (): InboxMessage[] =>
    withLabels(dao.messages.listDrafts())
  )

  // #35: the label feed behind a sidebar label entry — messages carrying that label across
  // folders. Same lean projection + label fold as the inbox; opening a row opens its thread.
  handleIpc(ipcMain, IpcChannel.MailListByLabel, (req): InboxMessage[] =>
    withLabels(dao.messages.listByLabel(req.labelId))
  )

  // #217: the folder feed behind a sidebar folder row — that folder's contents, newest first.
  // Same lean projection + label fold as the inbox; triage actions ride the same services.
  handleIpc(ipcMain, IpcChannel.MailListFolder, (req): InboxMessage[] =>
    withLabels(dao.messages.listFolder(req.folderId))
  )

  // Smart lanes: one feed per lane of the product concept (§13.3). The lane id is all that
  // crosses the boundary — its meaning is the SQL predicate in `src/main/mail/lanes.ts`, which
  // the DAO composes into the same lean projection + label fold as every other feed. Purely
  // local: no lane consults anything off this machine.
  handleIpc(ipcMain, IpcChannel.MailListLane, (req): InboxMessage[] =>
    withLabels(dao.messages.listLane(req.lane, { accountId: req.accountId }))
  )

  // The sidebar's per-lane unread badges, in one call rather than eleven feed reads.
  handleIpc(ipcMain, IpcChannel.MailLaneCounts, (): LaneCounts => dao.messages.laneCounts())

  // #36: the snoozed feed — messages waiting to return, soonest first. Same lean projection +
  // label fold as the inbox, plus the return time each row is sorted by.
  handleIpc(ipcMain, IpcChannel.MailListSnoozed, (): SnoozedMessage[] => {
    const rows = dao.messages.listSnoozed()
    const byMsg = dao.messageLabels.listForMessages(rows.map((r) => r.id))
    return rows.map((r) => ({
      ...toInboxMessage(r, byMsg.get(r.id) ?? []),
      snoozeUntil: r.snooze_until
    }))
  })

  // #33: full-text search over all stored mail. buildMatchQuery sanitises the raw text into
  // a safe FTS5 MATCH expression (empty → no results, not an error); the DAO ranks by bm25 and
  // returns a <mark>-highlighted snippet per hit. Filters (account/folder/date/attachments) pass
  // straight through as bound params.
  handleIpc(ipcMain, IpcChannel.MailSearch, (req): SearchResultMessage[] => {
    const match = buildMatchQuery(req.query)
    if (!match) return []
    const rows = dao.messages.search(match, req.filters)
    const byMsg = dao.messageLabels.listForMessages(rows.map((r) => r.id))
    return rows.map((r) => ({
      ...toInboxMessage(r, byMsg.get(r.id) ?? []),
      highlight: r.highlight
    }))
  })

  // #34: full-text search over attachment filename + MIME type. Same buildMatchQuery sanitiser as
  // #33; the DAO ranks by bm25 and joins each hit to its message for the "jump to message" context.
  handleIpc(ipcMain, IpcChannel.MailSearchAttachments, (req): AttachmentSearchResult[] => {
    const match = buildMatchQuery(req.query)
    if (!match) return []
    return dao.attachments.search(match, req.filters).map(toAttachmentResult)
  })

  // #29: a thread's messages for the reading pane. Pure DAO read (no network) — the heavy
  // bodies load per-message on expand via mail:messageBody. An unthreaded message (thread_id
  // NULL, e.g. threading hasn't grouped it) opens as a one-message thread.
  handleIpc(ipcMain, IpcChannel.MailThread, (req): ThreadView => {
    const base = dao.messages.get(req.messageId)
    if (!base) return { subject: null, messages: [] }
    const rows = base.thread_id != null ? dao.messages.listByThread(base.thread_id) : [base]
    // listByThread is oldest-first (date ASC); the pane collapses newest-first ("останній лист першим").
    const messages = withLabels(rows).reverse()
    return { subject: messages[0]?.subject ?? null, messages }
  })

  handleIpc(ipcMain, IpcChannel.MailAccounts, (): AccountSummary[] => {
    // One grouped tally each, then O(1) lookups while shaping — avoids a per-account
    // COUNT round-trip (N+1) as the account/folder list grows.
    const inboxUnread = new Map(dao.messages.inboxUnreadByAccount().map((t) => [t.id, t.unread]))
    const folderUnread = new Map(dao.messages.unreadByFolder().map((t) => [t.id, t.unread]))
    return dao.accounts.list().map((a) => ({
      id: a.id,
      email: a.email,
      provider: a.provider,
      displayName: a.display_name,
      unread: inboxUnread.get(a.id) ?? 0,
      folders: dao.folders.listByAccount(a.id).map((f) => ({
        id: f.id,
        name: f.name,
        unread: folderUnread.get(f.id) ?? 0
      })),
      // #35: the account's Gmail label catalog — the sidebar's per-label feed filters. Empty for
      // non-Gmail accounts (nothing captured), so the sidebar's Labels section just doesn't render.
      labels: dao.labels.listByAccount(a.id).map((l) => ({ id: l.id, name: l.name }))
    }))
  })
}
