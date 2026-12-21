import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { importVcfContacts } from '../src/main/mail/import'

// The vCard import (#95): FN/N names + first EMAIL per card, upserted idempotently.
// Runs against node:sqlite seeded from the shipped migration.

const VCF = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'FN:John Doe',
  'N:Doe;John;;;',
  'EMAIL;TYPE=INTERNET:john@x.com',
  'END:VCARD',
  'BEGIN:VCARD',
  'VERSION:3.0',
  'N:Smith;Jane;;;',
  'EMAIL:jane@y.com',
  'END:VCARD',
  'BEGIN:VCARD',
  'VERSION:3.0',
  'FN:No Email',
  'END:VCARD'
].join('\r\n')

let raw: DatabaseSync
let dao: Dao
let acc: number

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  dao = createDao(raw as unknown as Database)
  acc = dao.accounts.create({ email: 'me@x.com', provider: 'imap', auth_type: 'password' })
})

describe('importVcfContacts (#95)', () => {
  it('imports FN-named and N-derived contacts; skips cards without an email', () => {
    const result = importVcfContacts(dao, acc, Buffer.from(VCF))
    expect(result.imported).toBe(2)
    expect(result.skipped).toBe(1)

    const contacts = dao.contacts.listByAccount(acc)
    expect(contacts.map((c) => c.email).sort()).toEqual(['jane@y.com', 'john@x.com'])
    expect(contacts.find((c) => c.email === 'john@x.com')?.name).toBe('John Doe')
    // N:Doe;John renders Given Family.
    expect(contacts.find((c) => c.email === 'jane@y.com')?.name).toBe('Jane Smith')
  })

  it('does not duplicate on re-import; refreshes a changed name instead', async () => {
    importVcfContacts(dao, acc, Buffer.from(VCF))
    const updated = VCF.replace('FN:John Doe', 'FN:John Doe Jr.')
    const result = importVcfContacts(dao, acc, Buffer.from(updated))

    expect(result.imported).toBe(0)
    expect(result.skipped).toBe(3)
    const contacts = dao.contacts.listByAccount(acc)
    expect(contacts).toHaveLength(2)
    expect(contacts.find((c) => c.email === 'john@x.com')?.name).toBe('John Doe Jr.')
  })
})
