import { mkdirSync, mkdtempSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  applyPendingRestore,
  defaultFs,
  RESTORE_DIR,
  RESTORE_MARKER,
  safetyName,
  stageRestore
} from '../src/main/restore'

// The staged restore (#94): stage while running, apply before the DB opens. The
// orchestration runs against real temp directories — the copies and renames ARE the
// feature; faking the fs would prove nothing.

const NOW = new Date(2026, 8, 10, 14, 30, 5).getTime()

function makeBackup(withAttachments = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'nuvora-restore-backup-'))
  writeFileSync(join(dir, 'mailbird.db'), 'BACKUP-DB-CONTENT')
  if (withAttachments) {
    mkdirSync(join(dir, 'attachments', '1'), { recursive: true })
    writeFileSync(join(dir, 'attachments', '1', '2'), 'attachment bytes')
  }
  return dir
}

function makeUserData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nuvora-restore-user-'))
  return dir
}

describe('stageRestore (#94)', () => {
  it('stages the DB + attachments and writes the marker; touches nothing else', () => {
    const backup = makeBackup()
    const userData = makeUserData()
    writeFileSync(join(userData, 'mailbird.db'), 'CURRENT-DB')

    const result = stageRestore(defaultFs, { userData, backupDir: backup })
    expect(result.ok).toBe(true)

    const staging = join(userData, RESTORE_DIR)
    expect(result.ok && result.stagingDir).toBe(staging)
    expect(existsSync(join(staging, 'mailbird.db'))).toBe(true)
    expect(existsSync(join(staging, 'attachments', '1', '2'))).toBe(true)
    expect(existsSync(join(userData, RESTORE_MARKER))).toBe(true)
    // Nothing replaced yet — the current store is untouched while the app runs.
    expect((defaultFs.readText as (p: string) => string)(join(userData, 'mailbird.db'))).toBe(
      'CURRENT-DB'
    )
    rmSync(backup, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
  })

  it('refuses a folder without a database, as data', () => {
    const empty = mkdtempSync(join(tmpdir(), 'nuvora-restore-empty-'))
    const userData = makeUserData()
    const result = stageRestore(defaultFs, { userData, backupDir: empty })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('not a Nuvora backup')
    rmSync(empty, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
  })
})

describe('applyPendingRestore (#94)', () => {
  it('is a no-op without a marker', () => {
    const userData = makeUserData()
    const result = applyPendingRestore(defaultFs, userData, NOW)
    expect(result).toEqual({ ok: true, safetyDir: null })
    rmSync(userData, { recursive: true, force: true })
  })

  it('replaces the store, keeping the previous one in a safety directory', () => {
    const backup = makeBackup()
    const userData = makeUserData()
    writeFileSync(join(userData, 'mailbird.db'), 'CURRENT-DB')
    stageRestore(defaultFs, { userData, backupDir: backup })

    const result = applyPendingRestore(defaultFs, userData, NOW)
    expect(result.ok).toBe(true)

    // The new (backup) DB is in place; the current one was kept, not deleted.
    expect((defaultFs.readText as (p: string) => string)(join(userData, 'mailbird.db'))).toBe(
      'BACKUP-DB-CONTENT'
    )
    if (!result.ok) throw new Error('unreachable')
    expect(result.safetyDir).toBeTruthy()
    const safety = result.safetyDir!
    expect(safety).toBe(safetyName(userData, NOW))
    expect((defaultFs.readText as (p: string) => string)(join(safety, 'mailbird.db'))).toBe(
      'CURRENT-DB'
    )

    // Staging + marker cleared after a successful apply.
    expect(existsSync(join(userData, RESTORE_DIR))).toBe(false)
    expect(existsSync(join(userData, RESTORE_MARKER))).toBe(false)
    rmSync(backup, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
  })

  it('moves attachments along in both directions', () => {
    const backup = makeBackup()
    const userData = makeUserData()
    mkdirSync(join(userData, 'attachments'), { recursive: true })
    writeFileSync(join(userData, 'attachments', 'old'), 'old bytes')
    stageRestore(defaultFs, { userData, backupDir: backup })

    applyPendingRestore(defaultFs, userData, NOW)
    expect(existsSync(join(userData, 'attachments', '1', '2'))).toBe(true)
    expect(existsSync(join(userData, 'attachments', 'old'))).toBe(false)
    rmSync(backup, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
  })

  it('handles a bare backup (no attachments tree) onto a user with attachments', () => {
    const backup = makeBackup(false)
    const userData = makeUserData()
    mkdirSync(join(userData, 'attachments'), { recursive: true })
    writeFileSync(join(userData, 'attachments', 'old'), 'old bytes')
    stageRestore(defaultFs, { userData, backupDir: backup })

    applyPendingRestore(defaultFs, userData, NOW)
    // The backup had no attachments tree — the old one stays in the safety copy and
    // the live attachments directory is simply gone with the restored bare backup.
    expect(existsSync(join(userData, 'attachments'))).toBe(false)
    rmSync(backup, { recursive: true, force: true })
    rmSync(userData, { recursive: true, force: true })
  })

  it('clears a broken hand-off (marker without staging) and boots normally', () => {
    const userData = makeUserData()
    writeFileSync(join(userData, RESTORE_MARKER), '{}')
    writeFileSync(join(userData, 'mailbird.db'), 'CURRENT-DB')

    const result = applyPendingRestore(defaultFs, userData, NOW)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toContain('incomplete')
    // The current store survived untouched.
    expect((defaultFs.readText as (p: string) => string)(join(userData, 'mailbird.db'))).toBe(
      'CURRENT-DB'
    )
    expect(existsSync(join(userData, RESTORE_MARKER))).toBe(false)
    rmSync(userData, { recursive: true, force: true })
  })
})
