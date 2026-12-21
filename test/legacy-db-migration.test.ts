import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { migrateLegacyDatabaseFilename } from '../src/main/db/legacy'

const NEW_NAME = 'nuvora.db'

function makeDir(): string {
  return mkdtempSync(join(tmpdir(), 'nuvora-legacy-db-'))
}

describe('migrateLegacyDatabaseFilename (#329)', () => {
  it('renames mailbird.db and its WAL sidecars when nuvora.db does not exist yet', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'mailbird.db'), 'LEGACY-DB')
    writeFileSync(join(dir, 'mailbird.db-wal'), 'WAL')
    writeFileSync(join(dir, 'mailbird.db-shm'), 'SHM')

    expect(migrateLegacyDatabaseFilename(dir, NEW_NAME)).toBe(true)
    expect(existsSync(join(dir, 'mailbird.db'))).toBe(false)
    expect(readFileSync(join(dir, NEW_NAME), 'utf8')).toBe('LEGACY-DB')
    expect(readFileSync(join(dir, NEW_NAME + '-wal'), 'utf8')).toBe('WAL')
    expect(readFileSync(join(dir, NEW_NAME + '-shm'), 'utf8')).toBe('SHM')
    rmSync(dir, { recursive: true, force: true })
  })

  it('leaves an existing nuvora.db untouched even if a legacy file is present', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'mailbird.db'), 'LEGACY')
    writeFileSync(join(dir, NEW_NAME), 'CURRENT')

    expect(migrateLegacyDatabaseFilename(dir, NEW_NAME)).toBe(false)
    expect(readFileSync(join(dir, NEW_NAME), 'utf8')).toBe('CURRENT')
    expect(readFileSync(join(dir, 'mailbird.db'), 'utf8')).toBe('LEGACY')
    rmSync(dir, { recursive: true, force: true })
  })

  it('is a no-op on a fresh profile', () => {
    const dir = makeDir()
    expect(migrateLegacyDatabaseFilename(dir, NEW_NAME)).toBe(false)
    expect(existsSync(join(dir, NEW_NAME))).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})
