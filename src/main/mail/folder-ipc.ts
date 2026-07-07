import type { IpcMain } from 'electron'
import { IpcChannel } from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { MailFolders } from './folders'

/**
 * Folder CRUD write handlers (#35): create / rename / delete a mailbox on the server and mirror it
 * locally. Thin pass-throughs to {@link MailFolders} (which owns the semantics); a failure the
 * service throws — a bad name, a delete the server refuses — is normalized by {@link handleIpc} into
 * the standard IPC-error envelope, so the renderer's `invoke` rejects with the reason to show.
 *
 * Kept apart from the reading-pane (`message.ts`) and send (`send-ipc.ts`) handlers — folders are
 * their own surface. The service is injected, so this wiring needs no test of its own.
 */
export function registerFolderHandlers(ipcMain: IpcMain, folders: MailFolders): void {
  handleIpc(ipcMain, IpcChannel.FolderCreate, (req): Promise<void> =>
    folders.createFolder(req.accountId, req.name)
  )

  handleIpc(ipcMain, IpcChannel.FolderRename, (req): Promise<void> =>
    folders.renameFolder(req.folderId, req.name)
  )

  handleIpc(ipcMain, IpcChannel.FolderDelete, (req): Promise<void> =>
    folders.deleteFolder(req.folderId)
  )
}
