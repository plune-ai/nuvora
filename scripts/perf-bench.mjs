/* eslint-disable @typescript-eslint/explicit-function-return-type -- benchmark script, plain .mjs */
// Performance benchmark (#58): seeds a large synthetic mailbox into node:sqlite
// (same SQL surface as production better-sqlite3) and measures the hot queries the
// UI runs every day — inbox feed, FTS search, attachment search, contacts, thread
// reads, and the calendar range.
//
// Run: node --experimental-sqlite scripts/perf-bench.mjs
//      PERF_SCALE=50 node --experimental-sqlite scripts/perf-bench.mjs   (×2k messages)
//
// Reports per-query timings over several runs (min / median), so a regression or a
// missing index shows up as a number, not a feeling. The seed mirrors the real sync
// write path: message inserts fire the FTS triggers, so search indexes fill too.

import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCALE = Number(process.env['PERF_SCALE'] ?? 20) // ×2000 messages ≈ 40k
const RUNS = 5

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const mig = (name) => readFileSync(join(root, 'src/main/db/migrations', name), 'utf8')

const db = new DatabaseSync(':memory:')
db.exec('PRAGMA foreign_keys = ON')
for (const name of [
  '001_init.sql',
  '005_message_flags.sql',
  '006_messages_fts.sql',
  '007_attachments_fts.sql',
  '008_gmail_labels.sql',
  '009_message_snooze.sql',
  '013_contact_groups.sql'
]) {
  db.exec(mig(name))
}

// ---- seed (mirrors the sync write path; FTS triggers index each insert) ----
console.log(`seeding ${SCALE * 2000} messages…`)
const seedStart = performance.now()

db.prepare(
  "INSERT INTO accounts (email, provider, auth_type) VALUES ('perf@x.com', 'imap', 'password')"
).run()
const folders = []
for (let f = 0; f < 5; f++) {
  folders.push(
    Number(
      db
        .prepare("INSERT INTO folders (account_id, name, role) VALUES (1, ?, 'inbox')")
        .run(`INBOX-${f}`).lastInsertRowid
    )
  )
}
const insMsg = db.prepare(
  `INSERT INTO messages (account_id, folder_id, uid, message_id, in_reply_to, subject,
   from_name, from_address, to_addresses, date, seen, snippet, body_text, body_fetched)
   VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
)
const senders = Array.from({ length: 40 }, (_, s) => `sender${s}@example.com`)
const words =
  'agenda invoice meeting project deadline update report summary notes budget review travel'.split(
    ' '
  )

for (let i = 0; i < SCALE * 2000; i++) {
  const folder = folders[i % folders.length]
  const sender = senders[i % senders.length]
  const subject = `${words[i % words.length]} ${words[(i * 7) % words.length]} — thread ${i}`
  const date = Date.now() - i * 60_000
  const body =
    `Message ${i} about the ${words[i % words.length]}. ${words[(i * 3) % words.length]} details follow. `.repeat(
      6
    )
  // Every 10th message is a reply to the previous one — threads exist to assemble.
  const replyTo = i % 10 === 9 ? `perf-${i - 1}@x.com` : null
  insMsg.run(
    folder,
    i + 1,
    `perf-${i}@x.com`,
    replyTo,
    subject,
    `Sender ${i % senders.length}`,
    sender,
    'perf@x.com',
    date,
    i % 3 === 0 ? 0 : 1,
    body.slice(0, 200),
    body
  )
}
// Contacts for the completion query.
const insContact = db.prepare('INSERT INTO contacts (account_id, email, name) VALUES (1, ?, ?)')
for (const [s, sender] of senders.entries()) insContact.run(sender, `Sender ${s}`)
// A few attachments for the attachment-search index.
for (let i = 0; i < SCALE * 50; i++) {
  const msgId = ((i * 137) % (SCALE * 2000)) + 1
  db.prepare(
    'INSERT INTO attachments (message_id, filename, mime_type, size) VALUES (?, ?, ?, ?)'
  ).run(msgId, `file-${i}.pdf`, 'application/pdf', 100_000 + i)
}
console.log(`seed took ${Math.round(performance.now() - seedStart)}ms`)

// ---- measurement ----
function bench(label, run) {
  const times = []
  for (let r = 0; r < RUNS; r++) {
    const start = performance.now()
    const rows = run()
    times.push(performance.now() - start)
    if (r === 0) bench[`${label} rows`] = Array.isArray(rows) ? rows.length : rows
  }
  times.sort((a, b) => a - b)
  const median = times[Math.floor(times.length / 2)]
  console.log(
    `${label.padEnd(38)} min ${times[0].toFixed(1)}ms · med ${median.toFixed(1)}ms · max ${times[times.length - 1].toFixed(1)}ms`
  )
  return median
}

console.log(`\n— queries over ${SCALE * 2000} messages, ${RUNS} runs —`)
const inboxFeed = db.prepare(
  `SELECT m.id, m.account_id, m.subject, m.from_name, m.date, m.seen, m.snippet
   FROM messages m JOIN folders f ON f.id = m.folder_id
   WHERE f.name = 'INBOX-0' AND m.deleted = 0 AND m.snooze_until IS NULL
   ORDER BY m.date DESC, m.id DESC`
)
bench('inbox feed (one folder, 8k)', () => inboxFeed.all())

const fts = db.prepare(
  `SELECT m.id, m.subject, snippet(messages_fts, -1, '<mark>', '</mark>', '…', 12) AS highlight
   FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
   WHERE messages_fts MATCH ? AND m.deleted = 0
   ORDER BY bm25(messages_fts), m.date DESC LIMIT 200`
)
bench('FTS search "invoice*"', () => fts.all('"invoice"*'))

const ftsAll = db.prepare(
  `SELECT m.id FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
   WHERE messages_fts MATCH ? AND m.deleted = 0 ORDER BY bm25(messages_fts) LIMIT 200`
)
bench('FTS search "agenda* OR update*"', () => ftsAll.all('agenda* OR update*'))

const atts = db.prepare(
  `SELECT a.id, a.filename FROM attachments_fts
   JOIN attachments a ON a.id = attachments_fts.rowid
   WHERE attachments_fts MATCH ? LIMIT 50`
)
bench('attachment search "file*"', () => atts.all('file*'))

const contacts = db.prepare(
  `SELECT c.*, COUNT(m.id) AS message_count, MAX(m.date) AS last_seen
   FROM contacts c LEFT JOIN messages m
     ON m.account_id = c.account_id AND lower(m.from_address) = lower(c.email) AND m.deleted = 0
   GROUP BY c.id ORDER BY last_seen DESC`
)
bench('contacts with stats (40)', () => contacts.all())

const threadOf = db.prepare('SELECT id FROM messages WHERE message_id = ?')
bench('thread assembly (10 messages)', () => {
  const baseId = threadOf.get('perf-10@x.com')?.id
  if (baseId == null) return 0
  const base = db.prepare('SELECT thread_id, subject FROM messages WHERE id = ?').get(baseId)
  return db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY date ASC')
    .all(base.thread_id ?? 0)
})

bench('unread counts per folder', () =>
  db
    .prepare(
      `SELECT folder_id, COUNT(*) AS unread FROM messages
       WHERE seen = 0 AND deleted = 0 AND snooze_until IS NULL GROUP BY folder_id`
    )
    .all()
)

console.log('\nbench done')
