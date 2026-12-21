import { describe, it, expect } from 'vitest'
import type { Database } from 'better-sqlite3'

import { runMigrations, MIGRATIONS, type Migration } from '../src/main/db/migrations'

// `better-sqlite3` is a native addon rebuilt against Electron's ABI, so it can't
// load under Vitest (plain Node). The runner's logic — ordering, skip-applied,
// per-migration transaction/rollback — is engine-agnostic, so we exercise it
// against a minimal fake that records what it's asked to do. Real SQL execution
// against the actual engine is covered by scripts/db-smoke.mjs (run under Electron).

interface FakeOptions {
  /** Migration SQL containing this marker makes `exec` throw (to test rollback). */
  failOn?: string
}

function createFakeDb(options: FakeOptions = {}): {
  db: Database
  applied: Array<{ version: number; name: string }>
  execCalls: string[]
} {
  const applied: Array<{ version: number; name: string }> = []
  const execCalls: string[] = []

  const fake = {
    exec(sql: string): void {
      execCalls.push(sql)
      if (options.failOn && sql.includes(options.failOn)) {
        throw new Error(`boom: ${options.failOn}`)
      }
    },
    prepare(sql: string) {
      if (sql.includes('MAX(version)')) {
        return {
          get: () => ({
            v: applied.length ? Math.max(...applied.map((m) => m.version)) : null
          })
        }
      }
      if (sql.includes('INSERT INTO schema_migrations')) {
        return {
          run: (version: number, name: string) => {
            applied.push({ version, name })
          }
        }
      }
      throw new Error(`unexpected prepare: ${sql}`)
    },
    transaction<F extends (...args: never[]) => unknown>(fn: F): F {
      return ((...args: never[]) => {
        const snapshot = [...applied]
        try {
          return fn(...args)
        } catch (err) {
          // Emulate SQLite rollback: undo rows inserted within the transaction.
          applied.length = 0
          applied.push(...snapshot)
          throw err
        }
      }) as F
    }
  }

  return { db: fake as unknown as Database, applied, execCalls }
}

const M = (version: number, sql = `-- v${version}`): Migration => ({
  version,
  name: `m${version}`,
  sql
})

describe('runMigrations', () => {
  it('applies all migrations in version order on a fresh database', () => {
    const { db, applied, execCalls } = createFakeDb()
    const result = runMigrations(db, [M(2), M(1)])

    expect(applied).toEqual([
      { version: 1, name: 'm1' },
      { version: 2, name: 'm2' }
    ])
    expect(result).toBe(2)
    // migration bodies executed, ascending
    expect(execCalls).toContain('-- v1')
    expect(execCalls).toContain('-- v2')
  })

  it('skips already-applied migrations (idempotent)', () => {
    const { db, applied, execCalls } = createFakeDb()
    applied.push({ version: 1, name: 'm1' }) // pretend v1 already ran

    const result = runMigrations(db, [M(1), M(2)])

    expect(result).toBe(2)
    expect(applied).toEqual([
      { version: 1, name: 'm1' },
      { version: 2, name: 'm2' }
    ])
    expect(execCalls).not.toContain('-- v1') // v1 not re-run
    expect(execCalls).toContain('-- v2')
  })

  it('rolls back and aborts when a migration fails', () => {
    const { db, applied } = createFakeDb({ failOn: '-- v2' })

    expect(() => runMigrations(db, [M(1), M(2), M(3)])).toThrow('boom')

    // v1 committed; failed v2 not recorded; v3 never reached
    expect(applied).toEqual([{ version: 1, name: 'm1' }])
  })

  it('rejects duplicate migration versions', () => {
    const { db } = createFakeDb()
    expect(() => runMigrations(db, [M(1), M(1)])).toThrow('duplicate migration version 1')
  })

  it('ships an init migration covering every schema table', () => {
    expect(MIGRATIONS[0].version).toBe(1)
    for (const table of [
      'accounts',
      'folders',
      'threads',
      'messages',
      'contacts',
      'attachments',
      'outbox_queue'
    ]) {
      expect(MIGRATIONS[0].sql).toContain(`CREATE TABLE ${table}`)
    }
  })

  it('ships a v2 migration that creates the account_secrets table', () => {
    const v2 = MIGRATIONS.find((m) => m.version === 2)
    expect(v2).toBeDefined()
    expect(v2?.name).toBe('account_secrets')
    expect(v2?.sql).toContain('CREATE TABLE account_secrets')
    expect(v2?.sql).toContain('ON DELETE CASCADE')
  })

  it('ships a v6 migration that creates the messages_fts full-text index (#33)', () => {
    const v6 = MIGRATIONS.find((m) => m.version === 6)
    expect(v6).toBeDefined()
    expect(v6?.name).toBe('messages_fts')
    expect(v6?.sql).toContain('CREATE VIRTUAL TABLE messages_fts')
    expect(v6?.sql).toContain('fts5')
    // The external-content triggers ARE the incremental indexing — they must ship with it.
    expect(v6?.sql).toContain('CREATE TRIGGER messages_fts_ai')
    expect(v6?.sql).toContain('CREATE TRIGGER messages_fts_au')
    expect(v6?.sql).toContain('CREATE TRIGGER messages_fts_ad')
  })

  it('ships a v17 migration adding messages.list_id with a partial index', () => {
    const v17 = MIGRATIONS.find((m) => m.version === 17)
    expect(v17).toBeDefined()
    expect(v17?.name).toBe('message_list_id')
    expect(v17?.sql).toContain('ALTER TABLE messages ADD COLUMN list_id TEXT')
    // Partial, like the v9 snooze index: the Newsletters lane only ever reads non-NULL rows.
    expect(v17?.sql).toContain('CREATE INDEX idx_messages_list_id')
    expect(v17?.sql).toContain('WHERE list_id IS NOT NULL')
  })

  it('ships a v7 migration that creates the attachments_fts full-text index (#34)', () => {
    const v7 = MIGRATIONS.find((m) => m.version === 7)
    expect(v7).toBeDefined()
    expect(v7?.name).toBe('attachments_fts')
    expect(v7?.sql).toContain('CREATE VIRTUAL TABLE attachments_fts')
    expect(v7?.sql).toContain('fts5')
    // Same external-content pattern as #33 — the triggers are the incremental indexing.
    expect(v7?.sql).toContain('CREATE TRIGGER attachments_fts_ai')
    expect(v7?.sql).toContain('CREATE TRIGGER attachments_fts_au')
    expect(v7?.sql).toContain('CREATE TRIGGER attachments_fts_ad')
  })
})
