import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { expect, test } from 'vitest'
import { createDao, type InboxListRow } from '../src/main/db/dao'
import { runMigrations } from '../src/main/db/migrations'
import { buildMatchQuery } from '../src/main/mail/search'
import type { InboxMessage } from '../src/shared/ipc'

const project = new URL('../', import.meta.url)

function normalize(row: InboxListRow): Omit<InboxMessage, 'labels'> {
  return {
    id: row.id,
    accountId: row.account_id,
    threadId: row.thread_id,
    subject: row.subject,
    fromName: row.from_name,
    fromAddress: row.from_address,
    date: row.date,
    seen: row.seen === 1,
    flagged: row.flagged === 1,
    hasAttachments: row.has_attachments === 1,
    snippet: row.snippet
  }
}

test.skipIf(process.env.NUVORA_RUST_PARITY !== '1')(
  'Rust opens a separate WAL-consistent snapshot and agrees with legacy inbox and folder data',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nuvora-parity-'))
    const source = join(dir, 'legacy.sqlite')
    const path = join(dir, 'rust.sqlite')
    try {
      const db = new DatabaseSync(source)
      // The shipped runner uses better-sqlite3's transaction helper. Bind its
      // three operations to the real node:sqlite connection for this fixture.
      const legacy = {
        exec: db.exec.bind(db),
        prepare: db.prepare.bind(db),
        transaction:
          (fn: () => void): (() => void) =>
          () => {
            db.exec('BEGIN')
            try {
              fn()
              db.exec('COMMIT')
            } catch (error) {
              db.exec('ROLLBACK')
              throw error
            }
          }
      } as unknown as Database
      let expected: unknown
      try {
        db.exec('PRAGMA foreign_keys = ON')
        runMigrations(legacy)
        db.exec(`
          INSERT INTO accounts(id,email,provider,auth_type) VALUES
            (1,'alpha@example.test','imap','password'),(2,'beta@example.test','imap','password');
          INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX'),(2,2,'INBOX'),(3,1,'Archive');
          INSERT INTO messages(id,account_id,folder_id,date,subject,body_text,body_html,body_fetched,
              has_attachments,deleted,snooze_until,from_name,from_address,snippet,seen,flagged) VALUES
            (1,1,1,100,'Quarterly report','Чверть і résumé','<p>unused</p>',1,1,0,NULL,
                'Synthetic Sender','sender@example.test','quarterly summary',1,1),
            (2,2,2,100,'Quarterly report',NULL,NULL,0,1,0,NULL,NULL,NULL,NULL,0,0),
            (3,1,1,NULL,'Undated',NULL,NULL,0,0,0,NULL,NULL,NULL,NULL,0,0),
            (4,1,1,300,'Quarterly report deleted',NULL,NULL,0,1,1,NULL,NULL,NULL,NULL,0,0),
            (5,1,1,200,'Not visible yet',NULL,NULL,0,0,0,300,NULL,NULL,NULL,0,0),
            (6,1,3,400,'Quarterly report',NULL,NULL,0,1,0,NULL,NULL,NULL,NULL,0,0),
            (7,2,2,NULL,'Another undated',NULL,NULL,0,0,0,NULL,NULL,NULL,NULL,0,0);
        `)
        // Keep this checkpointed baseline distinct from the later committed WAL transaction.
        db.exec(
          'PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA wal_checkpoint(TRUNCATE)'
        )
        const baseFile = readFileSync(source)
        db.exec(`BEGIN;
          INSERT INTO folders(id,account_id,name,role) VALUES (4,1,'Drafts','drafts');
          INSERT INTO messages (id,account_id,folder_id,date,subject,seen,body_text,body_fetched) VALUES
            (8,1,4,500,'Saved draft',1,'Still working on this.',1),
            (9,2,2,600,'Committed in WAL',0,'Latest message.',1);
          COMMIT;
        `)
        expect(readFileSync(source).equals(baseFile)).toBe(true)
        expect(readFileSync(source + '-wal').length).toBeGreaterThan(32)
        await backup(db, path)
        expect(readFileSync(source).equals(baseFile)).toBe(true)
        expect(db.prepare('SELECT count(*) AS count FROM messages').get()).toMatchObject({
          count: 9
        })

        const dao = createDao(legacy)
        const message = dao.messages.get(1)
        if (!message) throw new Error('Synthetic message missing')
        const expression = buildMatchQuery('Quart repo')
        if (!expression) throw new Error('Synthetic search query is empty')
        const inbox = dao.messages.listInbox().map(normalize)
        const scopedInbox = dao.messages.listInbox({ accountId: 1 }).map(normalize)
        // Match the user-facing original mailbox projections, including two
        // distinct accounts, cached drafts and per-folder unread counts.
        const folderMessages = (folder: number): (InboxListRow & { visible_unread: number })[] =>
          db
            .prepare(
              `SELECT *, (snooze_until IS NULL AND seen = 0) AS visible_unread
            FROM messages WHERE folder_id = ? AND deleted = 0 ORDER BY date DESC, id DESC`
            )
            .all(folder) as unknown as (InboxListRow & { visible_unread: number })[]
        const profile = dao.accounts.list().map((account) => ({
          id: account.id,
          email: account.email,
          folders: db
            .prepare('SELECT id, name FROM folders WHERE account_id = ? ORDER BY name, id')
            .all(account.id)
            .map(({ id, name }) => {
              const rows = folderMessages(id as number)
              return {
                id,
                name,
                unread: rows.filter((row) => row.visible_unread).length,
                messages: rows.map(normalize)
              }
            })
        }))
        expected = {
          profile,
          draft: dao.messages.get(8)?.body_text,
          inbox,
          scopedInbox,
          inboxPages: inbox.map((row) => [row]),
          scopedInboxPages: scopedInbox.map((row) => [row]),
          search: dao.messages
            .search(expression, {
              accountId: 1,
              folderId: 1,
              dateFrom: 100,
              dateTo: 400,
              hasAttachments: true
            })
            .map((hit) => ({ ...normalize(hit), highlight: hit.highlight })),
          plain: {
            id: message.id,
            accountId: message.account_id,
            subject: message.subject,
            bodyText: message.body_text,
            bodyFetched: message.body_fetched === 1
          },
          wrongAccount: message.account_id === 2
        }
      } finally {
        db.close()
      }

      const before = readFileSync(path)
      const reopen = (): string =>
        execFileSync(
          'cargo',
          [
            'run',
            '--quiet',
            '--locked',
            '--offline',
            '--manifest-path',
            'rust/Cargo.toml',
            '-p',
            'nuvora-store',
            '--example',
            'parity_fixture',
            '--',
            path
          ],
          { cwd: project, encoding: 'utf8', timeout: 100_000 }
        )
      expect(JSON.parse(reopen())).toEqual(expected)
      expect(JSON.parse(reopen())).toEqual(expected)
      expect(readFileSync(path).equals(before)).toBe(true)
    } finally {
      // Only the known file and this test's private temporary directory.
      for (const file of [source, path].flatMap((db) => [db, db + '-wal', db + '-shm'])) {
        rmSync(file, { force: true })
      }
      rmdirSync(dir)
    }
  },
  120_000
)
