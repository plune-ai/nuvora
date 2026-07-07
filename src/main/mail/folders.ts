/**
 * Folder actions (#35): the main-side service behind `folder:create` / `folder:rename` /
 * `folder:delete`.
 *
 * Unlike the message move/flag actions (#32), a folder mutation is a **direct** user request, not an
 * offline-queued change: each op runs the server mailbox command *now* through the sync manager and,
 * only once that resolves, mirrors it into the local `folders` table. Server-first is load-bearing —
 * a failed `CREATE` leaves no phantom local row, and a delete the server refuses (INBOX, a non-empty
 * parent) never drops the local mail. A failure **throws** so the IPC layer rejects the renderer's
 * call with the reason (the composer/sidebar shows it) — the same "surface it, don't swallow it"
 * contract as {@link SyncManager.createFolder} et al.
 *
 * This module owns only the local-mirror semantics; the IMAP itself lives on the sync manager (it
 * owns the connection pool), injected here so the logic unit-tests against a real node:sqlite DAO
 * with a fake manager — no IMAP socket.
 */
import type { Dao } from '@main/db/dao'

/** The sync-manager surface this service drives — the three folder executors, injected for tests. */
export interface FolderManager {
  createFolder(accountId: number, name: string): Promise<void>
  renameFolder(accountId: number, path: string, newPath: string): Promise<void>
  deleteFolder(accountId: number, name: string): Promise<void>
}

export interface MailFoldersDeps {
  dao: Dao
  manager: FolderManager
}

export interface MailFolders {
  /** Create a folder on `accountId`'s server, then record it locally. Rejects an empty name. */
  createFolder(accountId: number, name: string): Promise<void>
  /**
   * Rename a folder (by local id) on its server, then update the local row. No-op for an unknown id
   * (a stale renderer — the folder's already gone) or a rename to the same name; rejects an empty name.
   */
  renameFolder(folderId: number, name: string): Promise<void>
  /**
   * Delete a folder (by local id) on its server, then drop the local row — which cascades to its
   * messages + attachments (and their FTS index). No-op for an unknown id (stale renderer).
   */
  deleteFolder(folderId: number): Promise<void>
}

/** Trim a user-supplied folder name and reject an empty/whitespace one (a trust-boundary input). */
function cleanName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Folder name cannot be empty.')
  return trimmed
}

export function createMailFolders(deps: MailFoldersDeps): MailFolders {
  const { dao, manager } = deps

  return {
    async createFolder(accountId, name): Promise<void> {
      const clean = cleanName(name)
      // Server first — a failed CREATE throws here, so no phantom local row is ever left behind.
      await manager.createFolder(accountId, clean)
      // Mirror it locally, but only if no row already holds this (account, name) — idempotent against
      // a concurrent sweep and, more likely, a stale row left by the not-yet-pruned server delete (#4).
      // Without this, the UNIQUE(account_id, name) constraint would throw *after* the server succeeded.
      // The next sweep's syncFolder reconciles the row's UIDVALIDITY/UIDNEXT either way (#77).
      if (!dao.folders.getByName(accountId, clean)) {
        dao.folders.create({ account_id: accountId, name: clean })
      }
    },

    async renameFolder(folderId, name): Promise<void> {
      const clean = cleanName(name)
      const folder = dao.folders.get(folderId)
      if (!folder) return // stale renderer — the folder was removed between listing and this call
      if (clean === folder.name) return // no change — skip a pointless server round-trip
      await manager.renameFolder(folder.account_id, folder.name, clean)
      dao.folders.update(folderId, { name: clean })
    },

    async deleteFolder(folderId): Promise<void> {
      const folder = dao.folders.get(folderId)
      if (!folder) return
      // ponytail: role/INBOX folders aren't guarded here — the server refuses an illegal delete
      // (it throws, the row stays), and the 35.2b sidebar only offers delete on user folders.
      await manager.deleteFolder(folder.account_id, folder.name)
      dao.folders.remove(folderId) // FK ON DELETE CASCADE reaps its messages + attachments + FTS rows
    }
  }
}
