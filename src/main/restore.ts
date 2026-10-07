import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

/**
 * Backup restore, staged across a restart (#94).
 *
 * Replacing a live SQLite database is how you corrupt a store — the app holds it open
 * from boot to quit. So a restore never touches the files in place: it **stages** the
 * backup into `userData/restore-pending/` with a marker file and quits, and the next
 * launch **applies** the staging before `initDatabase()` opens anything. Applying is
 * reversible: the *current* database and attachments move aside to a timestamped safety
 * directory rather than being deleted.
 *
 * All fs is injected so the orchestration unit-tests against real temp directories
 * with no Electron.
 */

/** The staging directory and marker, inside userData. */
export const RESTORE_DIR = 'restore-pending'
export const RESTORE_MARKER = 'restore-pending.json'
/** The DB filename the rest of the app expects (src/main/db/index.ts DB_FILENAME). */
export const DB_FILENAME = 'mailbird.db'
const ATTACHMENTS_DIR = 'attachments'

export interface RestoreFs {
  exists: (path: string) => boolean
  copyFile: typeof copyFileSync
  copyTree: typeof cpSync
  mkdir: (path: string) => void
  rename: typeof renameSync
  rmTree: (path: string) => void
  writeFile: (path: string, data: string) => void
  readText: (path: string) => string
}

export const defaultFs: RestoreFs = {
  exists: existsSync,
  copyFile: copyFileSync,
  copyTree: (from, to) => cpSync(from, to, { recursive: true }),
  mkdir: (p) => mkdirSync(p, { recursive: true }),
  rename: renameSync,
  rmTree: (p) => rmSync(p, { recursive: true, force: true }),
  writeFile: (p, data) => writeFileSync(p, data, 'utf8'),
  readText: (p) => readFileSync(p, 'utf8')
}

export interface RestorePaths {
  userData: string
  /** The user-chosen backup folder (its layout matches runBackup's output). */
  backupDir: string
}

export type StageResult = { ok: true; stagingDir: string } | { ok: false; message: string }

/**
 * Stage a restore: copy the backup's DB + attachments into `userData/restore-pending/`
 * and write the marker the boot check looks for. Nothing existing is touched — safe
 * while the app is running.
 */
export function stageRestore(fs: RestoreFs, paths: RestorePaths): StageResult {
  const dbInBackup = join(paths.backupDir, DB_FILENAME)
  if (!fs.exists(dbInBackup)) {
    return { ok: false, message: `That folder has no ${DB_FILENAME} — it is not a Nuvora backup.` }
  }
  try {
    const staging = join(paths.userData, RESTORE_DIR)
    fs.mkdir(staging)
    fs.copyFile(dbInBackup, join(staging, DB_FILENAME))
    const attsInBackup = join(paths.backupDir, ATTACHMENTS_DIR)
    if (fs.exists(attsInBackup)) {
      const attsTarget = join(staging, ATTACHMENTS_DIR)
      if (fs.exists(attsTarget)) fs.rmTree(attsTarget)
      fs.copyTree(attsInBackup, attsTarget)
    }
    fs.writeFile(join(paths.userData, RESTORE_MARKER), JSON.stringify({ stagedAt: Date.now() }))
    return { ok: true, stagingDir: staging }
  } catch (e) {
    return { ok: false, message: `Restore staging failed: ${String(e)}` }
  }
}

export type ApplyResult =
  | {
      ok: true
      /** Where the replaced (previous) store was kept; null when there was none. */ safetyDir:
        string | null
    }
  | { ok: false; message: string }

/**
 * Apply a staged restore if one is pending. Called at boot **before** the database
 * opens. The current store moves to `pre-restore-<timestamp>/` (reversible), the
 * staged files take its place, staging and marker are cleared. No staging → no-op.
 */
export function applyPendingRestore(
  fs: RestoreFs,
  userData: string,
  now: number = Date.now()
): ApplyResult {
  const markerPath = join(userData, RESTORE_MARKER)
  if (!fs.exists(markerPath)) return { ok: true, safetyDir: null }
  try {
    const staging = join(userData, RESTORE_DIR)
    const stagedDb = join(staging, DB_FILENAME)
    if (!fs.exists(stagedDb)) {
      // A marker without staging is a broken hand-off — clear it and boot normally
      // rather than half-restoring.
      fs.rmTree(staging)
      fs.rmTree(markerPath)
      return { ok: false, message: 'Staged restore was incomplete — starting normally.' }
    }

    let safetyDir: string | null = null
    const currentDb = join(userData, DB_FILENAME)
    if (fs.exists(currentDb)) {
      safetyDir = safetyName(userData, now)
      fs.mkdir(safetyDir)
      fs.rename(currentDb, join(safetyDir, DB_FILENAME))
      const currentAtts = join(userData, ATTACHMENTS_DIR)
      if (fs.exists(currentAtts)) {
        fs.rename(currentAtts, join(safetyDir, ATTACHMENTS_DIR))
      }
    }

    fs.copyFile(stagedDb, currentDb)
    // The attachments tree must match the restored DB exactly: copied when the backup
    // carries one, removed when it doesn't (a bare backup has no fetched bodies, so no
    // live references exist — leftovers would be orphans).
    const stagedAtts = join(staging, ATTACHMENTS_DIR)
    const attsTarget = join(userData, ATTACHMENTS_DIR)
    if (fs.exists(stagedAtts)) {
      if (fs.exists(attsTarget)) fs.rmTree(attsTarget)
      fs.copyTree(stagedAtts, attsTarget)
    } else if (fs.exists(attsTarget)) {
      fs.rmTree(attsTarget)
    }

    fs.rmTree(staging)
    fs.rmTree(markerPath)
    return { ok: true, safetyDir }
  } catch (e) {
    return { ok: false, message: `Restore failed: ${String(e)}` }
  }
}

/** `pre-restore-<yyyymmdd>-<hhmmss>` — unique per second, sorts naturally. */
export function safetyName(userData: string, now: number): string {
  const d = new Date(now)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return join(
    userData,
    `pre-restore-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
      d.getHours()
    )}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  )
}
