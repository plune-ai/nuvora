import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Legacy profile filename from before the project settled on the Nuvora name (#329).
 * Kept here (not in `index.ts`) so it can be unit-tested without Electron or the
 * native SQLite addon.
 */
export const LEGACY_DB_FILENAME = 'mailbird.db'

/**
 * Move a pre-rename profile database to the Nuvora filename before the engine opens it.
 *
 * Runs only when the legacy file exists and the new one does not — a profile that
 * already uses `nuvora.db` (or a fresh profile with neither file) is untouched.
 * SQLite's WAL sidecars (`-wal`, `-shm`) move with the database so committed but
 * uncheckpointed pages are not lost.
 */
export function migrateLegacyDatabaseFilename(userData: string, newFilename: string): boolean {
  const legacy = join(userData, LEGACY_DB_FILENAME)
  const target = join(userData, newFilename)
  if (!existsSync(legacy) || existsSync(target)) return false
  renameSync(legacy, target)
  for (const suffix of ['-wal', '-shm']) {
    if (existsSync(legacy + suffix)) renameSync(legacy + suffix, target + suffix)
  }
  return true
}
