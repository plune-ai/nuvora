import { cp, mkdir, copyFile, rm } from 'node:fs/promises'
import { mkdtempSync, existsSync, statSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { backupFolderName, runBackup } from '../src/main/backup'

// The backup orchestrator (#94) runs against real temp directories — the copy is the
// feature, so faking the fs would prove nothing. Only the failure path uses injected
// throwing IO, to prove failures come back as data rather than crashes.

// Local components — the folder name is built from local time on purpose.
const NOW = new Date(2026, 8, 6, 14, 30, 5).getTime()

describe('backupFolderName', () => {
  it('names the folder so backups sort and never collide within a run', () => {
    expect(backupFolderName(NOW)).toBe('nuvora-backup-20260906-143005')
  })
})

describe('runBackup', () => {
  it('copies the database and the attachment tree into a timestamped folder', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'nuvora-backup-src-'))
    const target = mkdtempSync(join(tmpdir(), 'nuvora-backup-dst-'))
    try {
      // A source shaped like the real userData: the DB file, a couple of attachment
      // files nested per account/message, and an unrelated neighbor that must not leak in.
      const db = join(userData, 'nuvora.db')
      const atts = join(userData, 'attachments')
      await mkdir(join(atts, '1', '2'), { recursive: true })
      await cp(dbPlaceholder(), db)
      await cp(dbPlaceholder(), join(atts, '1', '2', '3'))
      await cp(dbPlaceholder(), join(userData, 'unrelated.txt'))

      const result = await runBackup({
        source: { dbPath: db, attachmentsDir: atts },
        targetDir: target,
        now: () => NOW
      })

      expect(result.ok).toBe(true)
      if (!result.ok) return
      const folder = result.path
      expect(existsSync(join(folder, 'nuvora.db'))).toBe(true)
      expect(existsSync(join(folder, 'attachments', '1', '2', '3'))).toBe(true)
      expect(existsSync(join(folder, 'unrelated.txt'))).toBe(false)
      // A second backup lands in its own folder, not a merge into the first.
      const later = await runBackup({
        source: { dbPath: db, attachmentsDir: atts },
        targetDir: target,
        now: () => NOW + 1000
      })
      expect(later.ok).toBe(true)
      if (later.ok) expect(later.path).not.toBe(folder)
      expect(readdirSync(target)).toHaveLength(2)
    } finally {
      await rm(userData, { recursive: true, force: true })
      await rm(target, { recursive: true, force: true })
    }
  })

  it('treats a missing attachment tree as an empty backup, not an error', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'nuvora-backup-bare-'))
    const target = mkdtempSync(join(tmpdir(), 'nuvora-backup-dst2-'))
    try {
      const db = join(userData, 'nuvora.db')
      await cp(dbPlaceholder(), db) // nothing fetched yet → no attachments/ directory (#80)
      const result = await runBackup({
        source: { dbPath: db, attachmentsDir: join(userData, 'attachments') },
        targetDir: target,
        now: () => NOW
      })
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(existsSync(join(result.path, 'nuvora.db'))).toBe(true)
        expect(existsSync(join(result.path, 'attachments'))).toBe(false)
      }
    } finally {
      await rm(userData, { recursive: true, force: true })
      await rm(target, { recursive: true, force: true })
    }
  })

  it('reports IO failures as data with the reason', async () => {
    const boom = new Error('disk full')
    const result = await runBackup({
      source: { dbPath: '/x/nuvora.db', attachmentsDir: '/x/attachments' },
      targetDir: '/y',
      now: () => NOW,
      io: {
        copyFile,
        cp,
        mkdir: async () => {
          throw boom
        }
      }
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('disk full')
  })
})

const placeholders = mkdtempSync(join(tmpdir(), 'nuvora-backup-ph-'))
afterAll(() => rmSync(placeholders, { recursive: true, force: true }))

/** A non-empty placeholder file standing in for the database / an attachment. */
function dbPlaceholder(): string {
  const file = join(placeholders, 'ph')
  writeFileSync(file, 'sqlite placeholder')
  expect(statSync(file).size).toBeGreaterThan(0)
  return file
}
