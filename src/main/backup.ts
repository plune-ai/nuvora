import { cp, mkdir, copyFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

/**
 * Local backup (#94 slice): copy the SQLite database plus the attachment tree
 * into a timestamped folder of the user's choosing.
 *
 * Nuvora is local-first — the DB and the attachment files are the user's entire
 * mail history, and nothing backs them up. This is the safe copy-out half of
 * #94; restore stays **manual and documented** (quit the app, replace the files
 * in the userData directory): an in-app restore would fight the open DB handle
 * and risks corrupting the store it is trying to save.
 *
 * The copy orchestration takes its IO injected so it unit-tests against real
 * temp directories with no Electron dialog.
 */

/** The name of the backup folder, unique to the second. */
export function backupFolderName(now: number): string {
  const d = new Date(now)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `nuvora-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  )
}

export interface BackupSource {
  /** Absolute path of the SQLite database file. */
  dbPath: string
  /** Absolute path of the attachments tree (copied whole; absent is fine). */
  attachmentsDir: string
}

export interface BackupDeps {
  source: BackupSource
  /** The directory the user chose to write into. */
  targetDir: string
  /** The clock, injected for a deterministic folder name. Defaults to `Date.now`. */
  now?: () => number
  /** IO seams, defaulted to node:fs/promises; injectable for tests. */
  io?: {
    copyFile: typeof copyFile
    cp: typeof cp
    mkdir: typeof mkdir
  }
}

export type BackupResult =
  | { ok: true; /** The created backup folder (absolute path). */ path: string }
  | { ok: false; message: string }

/**
 * Run the backup: create `nuvora-backup-<timestamp>/` under `targetDir`, copy the
 * database file and the attachments tree into it. Failures (unwritable target,
 * disk full) are data, not throws — the modal shows the reason.
 */
export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  const io = deps.io ?? { copyFile, cp, mkdir }
  const folder = join(deps.targetDir, backupFolderName(deps.now?.() ?? Date.now()))

  try {
    await io.mkdir(folder, { recursive: true })
    await io.copyFile(deps.source.dbPath, join(folder, basename(deps.source.dbPath)))
    // Attachments are optional until the first message body is fetched (#80) — an absent
    // tree (cp's ENOENT) is an empty backup's normal shape, not an error.
    try {
      await io.cp(deps.source.attachmentsDir, join(folder, 'attachments'), {
        recursive: true,
        force: false,
        errorOnExist: false
      })
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e
    }
    return { ok: true, path: folder }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return { ok: false, message: `Backup failed: ${message}` }
  }
}
