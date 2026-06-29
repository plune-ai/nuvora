import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'path'

/**
 * Thin SQLite engine bootstrap for the main process (#11).
 *
 * Scope is deliberately the engine only: open a connection, pick sane pragmas,
 * own the lifecycle. No schema, migrations or DAO live here — those land in
 * #17/#18/#87 and will build on top of `openDatabase`/`initDatabase`.
 *
 * `better-sqlite3` is a native module rebuilt against Electron's ABI by the
 * `postinstall` (`@electron/rebuild`) and kept out of the bundle via
 * `externalizeDepsPlugin` in `electron.vite.config.ts`, so it must only ever be
 * imported from the main process — never preload/renderer (consistent with #10).
 */

/** On-disk database file name, resolved under the OS-specific userData dir. */
export const DB_FILENAME = 'mailbird.db'

let connection: Database.Database | null = null

/** Absolute path to the database file inside `app.getPath('userData')`. */
export function getDatabasePath(): string {
  return join(app.getPath('userData'), DB_FILENAME)
}

/**
 * Open a connection at `filePath` with the project's baseline pragmas.
 *
 * Takes an explicit path (rather than reaching for `app`) so it can be exercised
 * without a running Electron app — see `scripts/db-smoke.mjs`.
 */
export function openDatabase(filePath: string): Database.Database {
  const db = new Database(filePath)
  // WAL: readers don't block the single writer — the right default for a
  // local-first desktop client; durable across crashes.
  db.pragma('journal_mode = WAL')
  return db
}

/** Open (once) the app's database under userData and return the shared handle. */
export function initDatabase(): Database.Database {
  if (!connection) connection = openDatabase(getDatabasePath())
  return connection
}

/** Close the shared connection if open. Safe to call when never opened. */
export function closeDatabase(): void {
  connection?.close()
  connection = null
}
