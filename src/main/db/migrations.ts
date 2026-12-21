import type { Database } from 'better-sqlite3'
import schema001 from './migrations/001_init.sql?raw'
import schema002 from './migrations/002_account_secrets.sql?raw'
import schema003 from './migrations/003_folder_sync_state.sql?raw'
import schema004 from './migrations/004_sync_checkpoint.sql?raw'
import schema005 from './migrations/005_message_flags.sql?raw'
import schema006 from './migrations/006_messages_fts.sql?raw'
import schema007 from './migrations/007_attachments_fts.sql?raw'
import schema008 from './migrations/008_gmail_labels.sql?raw'
import schema009 from './migrations/009_message_snooze.sql?raw'
import schema010 from './migrations/010_outbox_schedule.sql?raw'
import schema011 from './migrations/011_rules.sql?raw'
import schema012 from './migrations/012_signatures.sql?raw'
import schema013 from './migrations/013_contact_groups.sql?raw'
import schema014 from './migrations/014_integrations.sql?raw'
import schema015 from './migrations/015_calendar_events.sql?raw'
import schema016 from './migrations/016_remove_google_calendar_builtin.sql?raw'
import schema017 from './migrations/017_message_list_id.sql?raw'

/**
 * Versioned schema migrations (#17).
 *
 * Each migration is a numbered SQL step. The runner applies every step newer
 * than the database's recorded version, one transaction per step, and records
 * it in `schema_migrations`. A failing step rolls back whole and aborts the run,
 * so the database is never left half-migrated.
 *
 * The list is APPEND-ONLY: never edit or reorder a shipped migration — add a new
 * entry with the next version. See docs/architecture.md → "Adding a migration".
 */

export interface Migration {
  version: number
  name: string
  sql: string
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'init', sql: schema001 },
  { version: 2, name: 'account_secrets', sql: schema002 },
  { version: 3, name: 'folder_sync_state', sql: schema003 },
  { version: 4, name: 'sync_checkpoint', sql: schema004 },
  { version: 5, name: 'message_flags', sql: schema005 },
  { version: 6, name: 'messages_fts', sql: schema006 },
  { version: 7, name: 'attachments_fts', sql: schema007 },
  { version: 8, name: 'gmail_labels', sql: schema008 },
  { version: 9, name: 'message_snooze', sql: schema009 },
  { version: 10, name: 'outbox_schedule', sql: schema010 },
  { version: 11, name: 'rules', sql: schema011 },
  { version: 12, name: 'signatures', sql: schema012 },
  { version: 13, name: 'contact_groups', sql: schema013 },
  { version: 14, name: 'integrations', sql: schema014 },
  { version: 15, name: 'calendar_events', sql: schema015 },
  { version: 16, name: 'remove_google_calendar_builtin', sql: schema016 },
  { version: 17, name: 'message_list_id', sql: schema017 }
]

/** Runner-owned bookkeeping table; created before any migration runs. */
const SCHEMA_MIGRATIONS_DDL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  applied_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
)`

/**
 * Apply all pending migrations in version order and return the resulting schema
 * version. Idempotent: already-applied versions are skipped, so it is safe to
 * call on every startup.
 */
export function runMigrations(db: Database, migrations: readonly Migration[] = MIGRATIONS): number {
  const ordered = [...migrations].sort((a, b) => a.version - b.version)
  assertValidVersions(ordered)

  db.exec(SCHEMA_MIGRATIONS_DDL)
  const current = currentVersion(db)

  for (const migration of ordered) {
    if (migration.version <= current) continue
    const apply = db.transaction(() => {
      db.exec(migration.sql)
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
        migration.version,
        migration.name
      )
    })
    apply() // throws on failure → transaction rolls back, run aborts
  }

  return currentVersion(db)
}

function currentVersion(db: Database): number {
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as {
    v: number | null
  }
  return row.v ?? 0
}

function assertValidVersions(ordered: readonly Migration[]): void {
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].version < 1) {
      throw new Error(`migration versions must be >= 1; got ${ordered[i].version}`)
    }
    if (i > 0 && ordered[i].version === ordered[i - 1].version) {
      throw new Error(`duplicate migration version ${ordered[i].version}`)
    }
  }
}
