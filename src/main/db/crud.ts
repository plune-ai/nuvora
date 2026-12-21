import type { Database } from 'better-sqlite3'

/**
 * Generic CRUD primitives shared by every entity in the DAO (#18).
 *
 * These build small parameterised statements at call time: values are always
 * bound (`?`), never interpolated, so there is no injection surface from data.
 * Table and column *identifiers* are interpolated, but they only ever come from
 * the DAO's own typed models — never from caller-supplied strings.
 *
 * The API is the common subset of `better-sqlite3` (production) and `node:sqlite`
 * (unit tests): `prepare().get/all/run`, `exec`. Transactions go through
 * `withTransaction` (BEGIN/COMMIT via `exec`) rather than better-sqlite3's
 * `db.transaction()` so the same code runs under both drivers.
 *
 * ponytail: statements are re-prepared per call. Fine at desktop DAO call rates;
 * cache prepared statements only if profiling ever shows it matters.
 */

export type SqlValue = string | number | bigint | Uint8Array | null

type WriteData = Record<string, SqlValue | undefined>

/** Insert a row and return its new integer id. Undefined fields are omitted. */
export function insert(db: Database, table: string, data: WriteData): number {
  const entries = definedEntries(data)
  if (entries.length === 0) throw new Error(`insert into ${table} with no columns`)
  const cols = entries.map(([k]) => k).join(', ')
  const placeholders = entries.map(() => '?').join(', ')
  const info = db
    .prepare(`INSERT INTO ${table} (${cols}) VALUES (${placeholders})`)
    .run(...entries.map(([, v]) => v as SqlValue))
  return Number(info.lastInsertRowid)
}

/**
 * Insert a row, or update the conflicting one when `conflictColumns` collide, and
 * return its id (new or existing). Only defined columns are written; conflict-key
 * columns are excluded from the UPDATE SET (no point rewriting them to themselves).
 * Uses `RETURNING id` because on the update path `lastInsertRowid` is *not* the
 * conflicting row. `conflictColumns` must be a real UNIQUE/PK constraint on `table`.
 */
export function upsert(
  db: Database,
  table: string,
  data: WriteData,
  conflictColumns: string[]
): number {
  const entries = definedEntries(data)
  if (entries.length === 0) throw new Error(`upsert into ${table} with no columns`)
  const cols = entries.map(([k]) => k).join(', ')
  const placeholders = entries.map(() => '?').join(', ')
  const updatable = entries.filter(([k]) => !conflictColumns.includes(k)).map(([k]) => k)
  // If every provided column is a conflict key there is nothing new to write; setting a
  // key to its own excluded value keeps the row and still triggers RETURNING.
  const setCols = updatable.length > 0 ? updatable : conflictColumns
  const assignments = setCols.map((k) => `${k} = excluded.${k}`).join(', ')
  const row = db
    .prepare(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders})
       ON CONFLICT (${conflictColumns.join(', ')}) DO UPDATE SET ${assignments}
       RETURNING id`
    )
    .get(...entries.map(([, v]) => v as SqlValue)) as { id: number }
  return row.id
}

/** Fetch a row by primary key, or `undefined` if absent. */
export function getById<T>(db: Database, table: string, id: number): T | undefined {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as T | undefined
}

/**
 * Apply a partial patch by id. `id`/`created_at` are ignored if present. Returns
 * false when nothing was written (no fields and no `touchUpdatedAt`). Set
 * `touchUpdatedAt` for tables that carry an `updated_at` column.
 */
export function updateById(
  db: Database,
  table: string,
  // TEXT keys exist too (#44: an integration's id names its session partition), so the primitive
  // takes either rather than being copied per key type.
  id: number | string,
  patch: WriteData,
  options: { touchUpdatedAt?: boolean } = {}
): boolean {
  // id / created_at are DB-owned — never overwrite them via a patch.
  const entries = definedEntries(patch).filter(([k]) => k !== 'id' && k !== 'created_at')
  if (entries.length === 0 && !options.touchUpdatedAt) return false

  const assignments = entries.map(([k]) => `${k} = ?`)
  if (options.touchUpdatedAt) assignments.push('updated_at = CURRENT_TIMESTAMP')

  const info = db
    .prepare(`UPDATE ${table} SET ${assignments.join(', ')} WHERE id = ?`)
    .run(...entries.map(([, v]) => v as SqlValue), id)
  return info.changes > 0
}

/** Delete a row by primary key. Returns true if a row was removed. */
export function deleteById(db: Database, table: string, id: number): boolean {
  return db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes > 0
}

/**
 * Run `fn` inside a single transaction, committing on success and rolling back
 * if it throws. Not reentrant — SQLite has no nested `BEGIN`; call it at the top
 * level of a compound operation, not from within another `withTransaction`.
 */
export function withTransaction<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

function definedEntries(data: WriteData): Array<[string, SqlValue]> {
  return Object.entries(data).filter(([, v]) => v !== undefined) as Array<[string, SqlValue]>
}
