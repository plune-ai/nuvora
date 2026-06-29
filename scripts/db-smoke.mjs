// Smoke test for the native SQLite engine (#11).
//
// Runs as an Electron main process (no window) via `npm run smoke:db`, so
// better-sqlite3 is loaded against the exact Electron ABI it was rebuilt for by
// `@electron/rebuild` in postinstall — a plain `node` run uses a different ABI
// and would fail to load the binary. Proves: engine loads + create DB + write +
// read back + WAL is active. No app schema/DAO here (that is #17/#18).
//
// ponytail: mirrors the open+pragma from src/main/db/index.ts (a .mjs script
// can't import the TS module without a build step). Keep the two in sync; if
// this drifts often, build the main bundle first and import from out/.

import Database from 'better-sqlite3'
import assert from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let app
try {
  ;({ app } = await import('electron'))
} catch {
  // running under plain node — no app to quit
}

const dir = mkdtempSync(join(tmpdir(), 'mailbird-db-smoke-'))
const file = join(dir, 'smoke.db')
const db = new Database(file)
let code = 0
try {
  db.pragma('journal_mode = WAL')
  db.exec('CREATE TABLE smoke (id INTEGER PRIMARY KEY, note TEXT NOT NULL)')
  db.prepare('INSERT INTO smoke (note) VALUES (?)').run('hello')
  const row = db.prepare('SELECT note FROM smoke WHERE id = 1').get()
  assert.strictEqual(row.note, 'hello', 'round-trip value mismatch')

  const mode = db.pragma('journal_mode', { simple: true })
  assert.strictEqual(mode, 'wal', `expected WAL, got "${mode}"`)

  console.log(
    `[db-smoke] OK — wrote+read row, journal_mode=${mode}, abi=${process.versions.modules}`
  )
} catch (err) {
  console.error('[db-smoke] FAILED', err)
  code = 1
} finally {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}

// Electron keeps the event loop alive, so exit explicitly; plain node falls through.
if (app && typeof app.exit === 'function') app.exit(code)
else process.exit(code)
