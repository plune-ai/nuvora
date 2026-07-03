import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema002 from '../src/main/db/migrations/002_account_secrets.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'

// Same node:sqlite harness as dao.test.ts: real SQLite engine, real DDL from the
// shipped migrations, so the secrets repo can't drift from production SQL.
let raw: DatabaseSync
let dao: Dao

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema002)
  dao = createDao(raw as unknown as Database)
})

function makeAccount(email = 'a@x.com'): number {
  return dao.accounts.create({ email, provider: 'imap', auth_type: 'password' })
}

describe('secrets DAO', () => {
  it('stores and reads back the ciphertext bytes', () => {
    const acc = makeAccount()
    const blob = new Uint8Array([1, 2, 3, 4])
    dao.secrets.put(acc, blob)
    expect(Buffer.from(dao.secrets.get(acc)!)).toEqual(Buffer.from(blob))
  })

  it('upserts — a second put overwrites the first', () => {
    const acc = makeAccount()
    dao.secrets.put(acc, new Uint8Array([1]))
    dao.secrets.put(acc, new Uint8Array([9, 9]))
    expect(Buffer.from(dao.secrets.get(acc)!)).toEqual(Buffer.from(new Uint8Array([9, 9])))
  })

  it('returns undefined for an account with no secret', () => {
    expect(dao.secrets.get(makeAccount())).toBeUndefined()
  })

  it('removes a secret and reports whether a row was deleted', () => {
    const acc = makeAccount()
    dao.secrets.put(acc, new Uint8Array([1]))
    expect(dao.secrets.remove(acc)).toBe(true)
    expect(dao.secrets.get(acc)).toBeUndefined()
    expect(dao.secrets.remove(acc)).toBe(false)
  })

  it('cascades — deleting the account deletes its secret', () => {
    const acc = makeAccount()
    dao.secrets.put(acc, new Uint8Array([1, 2, 3]))
    dao.accounts.remove(acc)
    expect(dao.secrets.get(acc)).toBeUndefined()
  })
})
