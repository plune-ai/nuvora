import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import type { IpcMain } from 'electron'
import { expect, test } from 'vitest'
import { createDao } from '../src/main/db/dao'
import { runMigrations } from '../src/main/db/migrations'
import { registerMailHandlers } from '../src/main/mail/ipc'
import { startOfLocalDay } from '../src/main/mail/lanes'
import { LANE_IDS, type InboxMessage, type ThreadView } from '../src/shared/ipc'

const project = new URL('../', import.meta.url)

type Handler = (event: unknown, request?: unknown) => unknown

/** The answers the Electron app gives its interface for this database. */
function electronAnswers(legacy: Database): (channel: string, request?: unknown) => unknown {
  const handlers = new Map<string, Handler>()
  const ipcMain = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler)
  } as unknown as IpcMain
  registerMailHandlers(ipcMain, { dao: createDao(legacy) })
  return (channel, request = {}) => {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`No handler for ${channel}`)
    return handler({}, request)
  }
}

/** Only the snoozed feed of the Electron app names the return time; the Rust rows always do. */
const comparable = (json: string): unknown =>
  JSON.parse(json, (key, value: unknown) => (key === 'snoozeUntil' ? undefined : value))

test.skipIf(process.env.NUVORA_RUST_PARITY !== '1')(
  'Rust opens a separate WAL-consistent snapshot and gives the interface the same answers as Electron',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nuvora-parity-'))
    const source = join(dir, 'legacy.sqlite')
    const path = join(dir, 'rust.sqlite')
    const now = Date.now()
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
          INSERT INTO folders(id,account_id,name,role) VALUES (5,1,'Sent','sent');
          INSERT INTO threads(id,account_id,subject) VALUES (1,1,'Quarterly report'),(2,1,'Alone');
          UPDATE messages SET thread_id = 1, message_id = '<1@x>' WHERE id = 1;
          INSERT INTO messages(id,account_id,folder_id,date,subject,message_id,thread_id,seen,
              list_id,to_addresses,from_name) VALUES
            (10,1,5,50,'Quarterly report','<10@x>',1,1,NULL,NULL,'Me'),
            (11,1,5,700,'Unanswered','<11@x>',2,1,NULL,NULL,'Me'),
            (12,1,1,${now},'Your ORDER, today','<12@x>',NULL,0,NULL,
                '[{"name":null,"address":"Alpha@Example.test"}]',NULL),
            (13,1,1,${now - 1},'Weekly',NULL,NULL,0,'<list.x>',NULL,'Hotel and Flight news'),
            (14,2,2,${now - 2},'100% checked',NULL,NULL,1,NULL,'alpha@example.test',NULL),
            (15,1,4,800,'My draft answer','<15@x>',2,1,NULL,NULL,'Me'),
            (16,1,3,700,'Unanswered','<11@x>',2,1,NULL,NULL,'Me');
          INSERT INTO labels(id,account_id,name) VALUES (1,1,'Work'),(2,1,'Bills "2026"');
          INSERT INTO message_labels(message_id,label_id) VALUES (1,1),(1,2),(6,1),(4,1);
          INSERT INTO attachments(id,message_id,filename,mime_type,size,storage_path) VALUES
            (1,1,'Quarterly report.pdf','application/pdf',2048,'/files/1/report.pdf'),
            (2,9,'report-final.PDF','application/pdf',NULL,NULL),
            (3,4,'report deleted.pdf','application/pdf',10,NULL),
            (4,6,'звіт report.xlsx',NULL,99,NULL),
            (5,6,NULL,'application/pdf',5,NULL);
          COMMIT;
        `)
        expect(readFileSync(source).equals(baseFile)).toBe(true)
        expect(readFileSync(source + '-wal').length).toBeGreaterThan(32)
        await backup(db, path)
        expect(readFileSync(source).equals(baseFile)).toBe(true)
        expect(db.prepare('SELECT count(*) AS count FROM messages').get()).toMatchObject({
          count: 16
        })

        const ask = electronAnswers(legacy)
        const rows = (channel: string, request?: unknown): InboxMessage[] =>
          ask(channel, request) as InboxMessage[]
        const body = (id: number): Record<string, unknown> =>
          db
            .prepare(
              'SELECT account_id, subject, body_text, body_fetched FROM messages WHERE id = ?'
            )
            .get(id) as Record<string, unknown>
        const message = body(1)
        const inbox = rows('mail:listInbox')
        const scopedInbox = rows('mail:listInbox', { accountId: 1 })
        expected = {
          accounts: ask('mail:accounts'),
          folders: Object.fromEntries(
            [1, 2, 3, 4, 5].map((folderId) => [folderId, rows('mail:listFolder', { folderId })])
          ),
          label: rows('mail:listByLabel', { labelId: 1 }),
          lanes: Object.fromEntries(
            LANE_IDS.map((lane) => [
              lane,
              [rows('mail:listLane', { lane }), rows('mail:listLane', { lane, accountId: 1 })]
            ])
          ),
          laneCounts: ask('mail:laneCounts'),
          thread: (ask('mail:thread', { messageId: 1 }) as ThreadView).messages,
          draft: body(8).body_text,
          inbox,
          scopedInbox,
          inboxPages: inbox.map((row) => [row]),
          scopedInboxPages: scopedInbox.map((row) => [row]),
          search: ask('mail:search', {
            query: 'Quart repo',
            filters: { accountId: 1, folderId: 1, dateFrom: 100, dateTo: 400, hasAttachments: true }
          }),
          files: {
            all: ask('mail:searchAttachments', { query: 'report' }),
            type: ask('mail:searchAttachments', { query: 'pdf' }),
            filtered: ask('mail:searchAttachments', {
              query: 'report',
              filters: { accountId: 1, folderId: 1, dateFrom: 100, dateTo: 400 }
            })
          },
          plain: {
            accountId: message.account_id,
            subject: message.subject,
            bodyText: message.body_text,
            bodyFetched: message.body_fetched === 1
          }
        }
        // A lane that is empty on both sides would prove nothing.
        const empty = LANE_IDS.filter((lane) => rows('mail:listLane', { lane }).length === 0)
        expect(empty).toEqual([])
        expected = comparable(JSON.stringify(expected))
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
            path,
            String(startOfLocalDay(now))
          ],
          { cwd: project, encoding: 'utf8', timeout: 100_000 }
        )
      expect(comparable(reopen())).toEqual(expected)
      expect(comparable(reopen())).toEqual(expected)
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
