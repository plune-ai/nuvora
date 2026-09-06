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
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let app, safeStorage
try {
  ;({ app, safeStorage } = await import('electron'))
} catch {
  // running under plain node — no app/safeStorage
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

  // Apply the real v1 schema (#17) against the engine — proves the DDL is valid
  // and creates every expected table. Reads the same .sql the migration runner
  // uses (src/main/db/migrations.ts), so the two can't drift.
  db.pragma('foreign_keys = ON')
  const schemaPath = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'src',
    'main',
    'db',
    'migrations',
    '001_init.sql'
  )
  db.exec(readFileSync(schemaPath, 'utf8'))

  // Apply migration v2 (#24) — account_secrets — from the same shipped .sql.
  const schema2Path = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'src',
    'main',
    'db',
    'migrations',
    '002_account_secrets.sql'
  )
  db.exec(readFileSync(schema2Path, 'utf8'))

  // Apply migration v3 (#77) — folder sync-state columns — from the same shipped
  // .sql, then confirm the new columns exist. This is the only place the v3 DDL
  // runs against the real (better-sqlite3 / Electron ABI) engine; Vitest exercises
  // it on node:sqlite.
  const schema3Path = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'src',
    'main',
    'db',
    'migrations',
    '003_folder_sync_state.sql'
  )
  db.exec(readFileSync(schema3Path, 'utf8'))
  const folderCols = new Set(db.pragma('table_info(folders)').map((c) => c.name))
  for (const col of ['highest_modseq', 'needs_resync']) {
    assert.ok(folderCols.has(col), `missing folders.${col} after applying schema v3`)
  }

  // Apply migrations v4 (#82, sync checkpoint) and v5 (#83, message flags) from the same
  // shipped .sql, then confirm v5's new columns exist. Like v3, this is the only place the
  // v4/v5 DDL runs against the real (better-sqlite3 / Electron ABI) engine; Vitest exercises
  // it on node:sqlite.
  const migrationsDir = dirname(schema3Path)
  for (const name of [
    '004_sync_checkpoint.sql',
    '005_message_flags.sql',
    '006_messages_fts.sql',
    '007_attachments_fts.sql',
    '008_gmail_labels.sql',
    '009_message_snooze.sql',
    '010_outbox_schedule.sql',
    '011_rules.sql',
    '012_signatures.sql',
    '013_contact_groups.sql',
    '014_integrations.sql',
    '015_calendar_events.sql',
    '016_remove_google_calendar_builtin.sql'
  ]) {
    db.exec(readFileSync(join(migrationsDir, name), 'utf8'))
  }
  const messageCols = new Set(db.pragma('table_info(messages)').map((c) => c.name))
  for (const col of ['answered', 'deleted']) {
    assert.ok(messageCols.has(col), `missing messages.${col} after applying schema v5`)
  }
  // #36: the snooze column plus its partial index — this is the only place the partial-index
  // DDL (`WHERE snooze_until IS NOT NULL`) runs against the real engine.
  assert.ok(messageCols.has('snooze_until'), 'missing messages.snooze_until after schema v9')
  const indexes = new Set(db.pragma('index_list(messages)').map((i) => i.name))
  assert.ok(indexes.has('idx_messages_snooze_until'), 'missing the v9 snooze partial index')
  // #40: the expression index the contact stats join relies on — an expression index is the one
  // kind SQLite could reject at DDL time, so it must be exercised against the real engine.
  assert.ok(
    new Set(db.pragma('index_list(messages)').map((i) => i.name)).has(
      'idx_messages_from_address_lower'
    ),
    'missing the v13 lower(from_address) expression index'
  )
  // #37: the scheduled-send column + its partial index, same reasoning as v9.
  const outboxCols = new Set(db.pragma('table_info(outbox_queue)').map((c) => c.name))
  assert.ok(outboxCols.has('send_at'), 'missing outbox_queue.send_at after schema v10')
  const outboxIndexes = new Set(db.pragma('index_list(outbox_queue)').map((i) => i.name))
  assert.ok(outboxIndexes.has('idx_outbox_send_at'), 'missing the v10 scheduled-send partial index')
  // #50: the calendar's reminder partial index — same reasoning as v9/v10: partial-index DDL
  // must be exercised against the real engine, not only node:sqlite. The UNIQUE
  // (account_id, uid) index is what invite re-imports upsert against.
  const calendarIndexes = new Set(db.pragma('index_list(calendar_events)').map((i) => i.name))
  assert.ok(
    calendarIndexes.has('idx_calendar_events_reminders'),
    'missing the v15 calendar reminder partial index'
  )
  assert.ok(
    calendarIndexes.has('idx_calendar_events_account_uid'),
    'missing the v15 calendar (account_id, uid) unique index'
  )
  // #222: v16 deletes the seeded google-calendar built-in row (a no-op on a fresh DB, where the
  // seed hasn't run — but the migration must apply cleanly against the real engine).
  db.exec(
    "INSERT INTO integrations (id, name, url) VALUES ('google-calendar', 'Google Calendar', 'https://calendar.google.com/')"
  )
  db.exec("DELETE FROM integrations WHERE id = 'google-calendar'")
  const gcCount = db
    .prepare("SELECT COUNT(*) AS n FROM integrations WHERE id = 'google-calendar'")
    .get().n
  assert.strictEqual(gcCount, 0, 'v16 should leave no google-calendar row behind')

  const expectedTables = [
    'accounts',
    'folders',
    'threads',
    'messages',
    'contacts',
    'attachments',
    'outbox_queue',
    'account_secrets',
    'labels',
    'message_labels',
    'rules',
    'signatures',
    'contact_groups',
    'contact_group_members',
    'integrations',
    'calendar_events'
  ]
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name)
  )
  for (const t of expectedTables) {
    assert.ok(tables.has(t), `missing table "${t}" after applying schema`)
  }

  // #24: BLOB round-trip through the real engine.
  db.prepare(
    "INSERT INTO accounts (email, provider, auth_type) VALUES ('s@x.com','imap','password')"
  ).run()
  const accId = db.prepare("SELECT id FROM accounts WHERE email = 's@x.com'").get().id
  const blob = Buffer.from([1, 2, 3, 4])
  db.prepare('INSERT INTO account_secrets (account_id, ciphertext) VALUES (?, ?)').run(accId, blob)
  const got = db
    .prepare('SELECT ciphertext FROM account_secrets WHERE account_id = ?')
    .get(accId).ciphertext
  assert.ok(Buffer.from(got).equals(blob), 'secret BLOB round-trip mismatch')

  // #24: ON DELETE CASCADE removes the secret with its account.
  db.prepare('DELETE FROM accounts WHERE id = ?').run(accId)
  const after = db.prepare('SELECT ciphertext FROM account_secrets WHERE account_id = ?').get(accId)
  assert.strictEqual(after, undefined, 'secret row did not cascade on account delete')

  // #24: real safeStorage encrypt→store→get→decrypt, when the keychain is available.
  let safeStorageChecked = false
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    db.prepare(
      "INSERT INTO accounts (email, provider, auth_type) VALUES ('e@x.com','imap','password')"
    ).run()
    const encId = db.prepare("SELECT id FROM accounts WHERE email = 'e@x.com'").get().id
    const ct = safeStorage.encryptString('smoke-secret')
    db.prepare('INSERT INTO account_secrets (account_id, ciphertext) VALUES (?, ?)').run(encId, ct)
    const back = db
      .prepare('SELECT ciphertext FROM account_secrets WHERE account_id = ?')
      .get(encId).ciphertext
    assert.strictEqual(
      safeStorage.decryptString(Buffer.from(back)),
      'smoke-secret',
      'safeStorage round-trip mismatch'
    )
    safeStorageChecked = true
  }
  console.log(
    `[db-smoke] #24 secrets OK — BLOB+cascade, safeStorage=${safeStorageChecked ? 'checked' : 'unavailable'}`
  )

  // #79: upsert-by-(folder_id, uid) with RETURNING id — the one construct the sync
  // envelope store (dao.messages.upsert) leans on that Vitest only exercises on
  // node:sqlite. Prove the real engine returns the conflicting row's id on the UPDATE
  // path (lastInsertRowid does not) and updates in place instead of duplicating.
  db.prepare(
    "INSERT INTO accounts (email, provider, auth_type) VALUES ('m@x.com','imap','password')"
  ).run()
  const mAcc = db.prepare("SELECT id FROM accounts WHERE email = 'm@x.com'").get().id
  const mFolder = Number(
    db.prepare("INSERT INTO folders (account_id, name) VALUES (?, 'INBOX')").run(mAcc)
      .lastInsertRowid
  )
  const upsertSql = `INSERT INTO messages (account_id, folder_id, uid, subject) VALUES (?, ?, 42, ?)
     ON CONFLICT (folder_id, uid) DO UPDATE SET subject = excluded.subject
     RETURNING id`
  const firstId = db.prepare(upsertSql).get(mAcc, mFolder, 'v1').id
  const secondId = db.prepare(upsertSql).get(mAcc, mFolder, 'v2').id
  assert.strictEqual(secondId, firstId, 'upsert RETURNING did not yield the conflicting row id')
  const msgCount = db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE folder_id = ? AND uid = 42')
    .get(mFolder).n
  assert.strictEqual(msgCount, 1, 'upsert duplicated a (folder, uid) row')
  const finalSubject = db.prepare('SELECT subject FROM messages WHERE id = ?').get(firstId).subject
  assert.strictEqual(finalSubject, 'v2', 'upsert did not update the row in place')
  console.log('[db-smoke] #79 messages upsert OK — RETURNING id stable on update, no duplicate')

  // #33: FTS5 full-text search against the real engine — the virtual table + triggers from
  // migration v6. Vitest exercises the query logic on node:sqlite; this is the only place the
  // FTS DDL/triggers run under the actual better-sqlite3 / Electron ABI, proving it ships FTS5.
  db.prepare(
    "INSERT INTO accounts (email, provider, auth_type) VALUES ('fts@x.com','imap','password')"
  ).run()
  const ftsAcc = db.prepare("SELECT id FROM accounts WHERE email = 'fts@x.com'").get().id
  const ftsFolder = Number(
    db.prepare("INSERT INTO folders (account_id, name) VALUES (?, 'INBOX')").run(ftsAcc)
      .lastInsertRowid
  )
  const insMsg = db.prepare(
    'INSERT INTO messages (account_id, folder_id, uid, subject, body_text) VALUES (?, ?, ?, ?, ?)'
  )
  insMsg.run(ftsAcc, ftsFolder, 1, 'Invoice for April', 'Your payment is due next week')
  insMsg.run(ftsAcc, ftsFolder, 2, 'Lunch plans', 'see you at noon')
  // AI trigger indexed both; MATCH finds only the invoice by a body term, with a highlighted snippet.
  const hits = db
    .prepare(
      `SELECT m.subject AS subject, snippet(messages_fts, -1, '[', ']', '…', 8) AS snip
       FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
       WHERE messages_fts MATCH '"payment"*' ORDER BY bm25(messages_fts) LIMIT 5`
    )
    .all()
  assert.strictEqual(hits.length, 1, 'FTS MATCH should find exactly the invoice message')
  assert.strictEqual(hits[0].subject, 'Invoice for April', 'FTS returned the wrong message')
  assert.ok(hits[0].snip.includes('[payment]'), 'snippet() should highlight the matched term')
  const countMatch = db.prepare('SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH ?')
  // AU trigger: change the indexed body, the index follows (old term gone, new term found).
  const invId = db
    .prepare('SELECT id FROM messages WHERE uid = 1 AND folder_id = ?')
    .get(ftsFolder).id
  db.prepare("UPDATE messages SET body_text = 'refund processed' WHERE id = ?").run(invId)
  assert.strictEqual(
    countMatch.get('"payment"*').n,
    0,
    'AU trigger should re-index the old term away'
  )
  assert.strictEqual(countMatch.get('"refund"*').n, 1, 'AU trigger should index the new body term')
  // AD trigger: deleting the message drops it from the index.
  db.prepare('DELETE FROM messages WHERE id = ?').run(invId)
  assert.strictEqual(countMatch.get('"refund"*').n, 0, 'AD trigger should remove a deleted row')
  console.log('[db-smoke] #33 FTS5 OK — MATCH+bm25+snippet, AI/AU/AD triggers maintain the index')

  // #34: attachment FTS5 — the attachments_fts virtual table + triggers from migration v7. Same
  // proof as #33 for the attachment index: MATCH over filename/mime_type, joined to the message for
  // "jump to message" context. Vitest exercises the DAO query on node:sqlite; this is the only place
  // the attachment FTS DDL/triggers run under the actual better-sqlite3 / Electron ABI.
  const attMsg = Number(
    db
      .prepare('INSERT INTO messages (account_id, folder_id, uid, subject) VALUES (?, ?, ?, ?)')
      .run(ftsAcc, ftsFolder, 3, 'With attachments').lastInsertRowid
  )
  const insAtt = db.prepare(
    'INSERT INTO attachments (message_id, filename, mime_type, storage_path) VALUES (?, ?, ?, ?)'
  )
  const attId = Number(
    insAtt.run(attMsg, 'quarterly-report.pdf', 'application/pdf', null).lastInsertRowid
  )
  insAtt.run(attMsg, 'notes.txt', 'text/plain', null)
  const attMatch = db.prepare(
    'SELECT COUNT(*) AS n FROM attachments_fts WHERE attachments_fts MATCH ?'
  )
  // AI trigger indexed both; MATCH by a filename term finds only the report, joined to its message.
  const attHits = db
    .prepare(
      `SELECT a.filename AS filename, m.subject AS subject
       FROM attachments_fts JOIN attachments a ON a.id = attachments_fts.rowid
       JOIN messages m ON m.id = a.message_id
       WHERE attachments_fts MATCH '"report"*' ORDER BY bm25(attachments_fts) LIMIT 5`
    )
    .all()
  assert.strictEqual(attHits.length, 1, 'attachment FTS MATCH should find exactly the report')
  assert.strictEqual(
    attHits[0].filename,
    'quarterly-report.pdf',
    'attachment FTS returned wrong row'
  )
  assert.strictEqual(
    attHits[0].subject,
    'With attachments',
    'attachment FTS lost its message context'
  )
  // The MIME type tokenizes and is indexed too.
  assert.strictEqual(
    attMatch.get('"application"*').n,
    1,
    'attachment FTS should index the MIME type'
  )
  // AD trigger: deleting the attachment drops it from the index.
  db.prepare('DELETE FROM attachments WHERE id = ?').run(attId)
  assert.strictEqual(
    attMatch.get('"report"*').n,
    0,
    'AD trigger should remove a deleted attachment'
  )
  console.log(
    '[db-smoke] #34 attachment FTS5 OK — MATCH+bm25 over filename/MIME, AI/AD triggers maintain the index'
  )

  console.log(
    `[db-smoke] OK — wrote+read row, journal_mode=${mode}, schema tables=${expectedTables.length}, abi=${process.versions.modules}`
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
