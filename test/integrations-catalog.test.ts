import { DatabaseSync } from 'node:sqlite'
import type { Database } from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'

import schema001 from '../src/main/db/migrations/001_init.sql?raw'
import schema014 from '../src/main/db/migrations/014_integrations.sql?raw'
import { createDao, type Dao } from '../src/main/db/dao'
import { createCatalog, deriveId, type Catalog } from '../src/main/integrations/catalog'
import { BUILT_IN_INTEGRATIONS } from '../src/main/integrations/contract'

// The integration catalog (#44) over a real node:sqlite DAO. The interesting parts are the seeding
// contract (idempotent, and it must never overwrite the user's own state) and the refusals.

let raw: DatabaseSync
let dao: Dao
let catalog: Catalog

beforeEach(() => {
  raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  raw.exec(schema001)
  raw.exec(schema014)
  dao = createDao(raw as unknown as Database)
  catalog = createCatalog(dao) // seeds on construction, as it does at launch
})

describe('seeding the built-ins', () => {
  it('puts every built-in in the catalog, enabled, on first run', () => {
    const listed = catalog.list()
    expect(listed).toHaveLength(BUILT_IN_INTEGRATIONS.length)
    for (const entry of listed) {
      expect(entry.builtIn).toBe(true)
      expect(entry.enabled).toBe(true)
    }
  })

  it('is idempotent across launches', () => {
    createCatalog(dao)
    createCatalog(dao)
    expect(catalog.list()).toHaveLength(BUILT_IN_INTEGRATIONS.length)
  })

  it('never re-enables something the user turned off', () => {
    // The seed refreshes shipped metadata, but `enabled` belongs to the user — a launch must not
    // quietly bring back an app they disabled.
    const [first] = catalog.list()
    catalog.setEnabled(first.id, false)

    createCatalog(dao)

    expect(catalog.list().find((e) => e.id === first.id)?.enabled).toBe(false)
  })

  it('refreshes shipped metadata on an existing install', () => {
    dao.integrations.update(BUILT_IN_INTEGRATIONS[0].id, { name: 'Stale name' })
    createCatalog(dao)

    expect(catalog.list().find((e) => e.id === BUILT_IN_INTEGRATIONS[0].id)?.name).toBe(
      BUILT_IN_INTEGRATIONS[0].name
    )
  })
})

describe('enabled()', () => {
  it('is the subset the host will embed', () => {
    const [first] = catalog.list()
    catalog.setEnabled(first.id, false)

    const enabled = catalog.enabled()
    expect(enabled).toHaveLength(BUILT_IN_INTEGRATIONS.length - 1)
    expect(enabled.find((i) => i.id === first.id)).toBeUndefined()
  })
})

describe('save — adding a custom app', () => {
  it('derives a slug id from the name and appends it', () => {
    const result = catalog.save({ name: 'My Dashboard', url: 'https://dash.example.com' })

    expect(result.ok).toBe(true)
    const added = catalog.list().find((e) => e.name === 'My Dashboard')
    expect(added?.id).toBe('my-dashboard')
    expect(added?.builtIn).toBe(false)
    expect(added?.enabled).toBe(true)
  })

  it('suffixes a colliding id rather than overwriting — two apps must not share a session', () => {
    catalog.save({ name: 'Dash', url: 'https://a.example.com' })
    catalog.save({ name: 'Dash', url: 'https://b.example.com' })

    const ids = catalog
      .list()
      .filter((e) => e.name === 'Dash')
      .map((e) => e.id)
    expect(ids).toEqual(['dash', 'dash-2'])
  })

  it('refuses a non-https URL, telling the user now rather than at embed time', () => {
    const result = catalog.save({ name: 'Insecure', url: 'http://example.com' })
    expect(result).toEqual({ ok: false, message: expect.stringContaining('https') })
    expect(catalog.list().find((e) => e.name === 'Insecure')).toBeUndefined()
  })

  it('refuses a blank name', () => {
    expect(catalog.save({ name: '  ', url: 'https://example.com' }).ok).toBe(false)
  })

  it('drops permissions the host would never grant', () => {
    catalog.save({
      name: 'Greedy',
      url: 'https://example.com',
      permissions: ['notifications', 'media', 'geolocation']
    })

    expect(catalog.list().find((e) => e.name === 'Greedy')?.permissions).toEqual(['notifications'])
  })

  it('falls back to a generic icon', () => {
    catalog.save({ name: 'Plain', url: 'https://example.com' })
    expect(catalog.list().find((e) => e.name === 'Plain')?.icon).toBe('🌐')
  })
})

describe('save — editing', () => {
  it('updates a custom app in place, keeping its id and enabled state', () => {
    catalog.save({ name: 'Dash', url: 'https://a.example.com' })
    catalog.setEnabled('dash', false)

    catalog.save({ id: 'dash', name: 'Dashboard', url: 'https://b.example.com' })

    const entry = catalog.list().find((e) => e.id === 'dash')
    expect(entry).toMatchObject({ name: 'Dashboard', url: 'https://b.example.com', enabled: false })
    expect(catalog.list().filter((e) => e.id === 'dash')).toHaveLength(1)
  })

  it("refuses to move a built-in's URL, which would keep its session but change where it points", () => {
    const built = BUILT_IN_INTEGRATIONS[0]
    catalog.save({ id: built.id, name: 'Renamed', url: 'https://evil.example.com' })

    const entry = catalog.list().find((e) => e.id === built.id)
    expect(entry?.url).toBe(built.url) // unchanged
    expect(entry?.name).toBe('Renamed') // the rest of the edit still applies
  })

  it('refuses an id that no longer exists', () => {
    expect(catalog.save({ id: 'gone', name: 'x', url: 'https://example.com' }).ok).toBe(false)
  })
})

describe('remove', () => {
  it('deletes a custom app', () => {
    catalog.save({ name: 'Dash', url: 'https://a.example.com' })
    expect(catalog.remove('dash')).toEqual({ ok: true })
    expect(catalog.list().find((e) => e.id === 'dash')).toBeUndefined()
  })

  it('refuses a built-in — the seed would bring it straight back', () => {
    const built = BUILT_IN_INTEGRATIONS[0]
    const result = catalog.remove(built.id)

    expect(result.ok).toBe(false)
    expect(catalog.list().find((e) => e.id === built.id)).toBeDefined()
  })

  it('treats an unknown id as already gone', () => {
    expect(catalog.remove('never-existed')).toEqual({ ok: true })
  })
})

describe('the id is never patchable', () => {
  it('ignores an id in an update patch — it names the session partition', () => {
    // Letting one through would hand an app someone else's cookies.
    const built = BUILT_IN_INTEGRATIONS[0]
    dao.integrations.update(built.id, { id: 'hijacked', name: 'Renamed' } as never)

    expect(dao.integrations.get(built.id)?.name).toBe('Renamed')
    expect(dao.integrations.get('hijacked')).toBeUndefined()
  })
})

describe('deriveId', () => {
  it('slugs a name', () => {
    expect(deriveId('My Dashboard!', () => false)).toBe('my-dashboard')
    expect(deriveId('  Spaced  Out  ', () => false)).toBe('spaced-out')
  })

  it('falls back when a name has nothing sluggable in it', () => {
    expect(deriveId('!!!', () => false)).toBe('app')
  })

  it('suffixes until free', () => {
    const taken = new Set(['dash', 'dash-2'])
    expect(deriveId('Dash', (id) => taken.has(id))).toBe('dash-3')
  })
})
