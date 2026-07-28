import type { Dao } from '@main/db/dao'
import type { IntegrationRow } from '@main/db/models'
import {
  BUILT_IN_INTEGRATIONS,
  GRANTABLE_PERMISSIONS,
  isEmbeddableUrl,
  type Integration,
  type IntegrationPermission
} from './contract'

/**
 * The integration catalog (#44): the table is the single source of truth for which apps exist,
 * which are enabled, and what a user added themselves.
 *
 * #43 declared its integrations in code. Seeding those same declarations into the table on every
 * launch — idempotently, without touching the user's own `enabled` or `position` — means enabling
 * a built-in and adding a custom app are the same operation on the same rows, rather than a code
 * list plus an override list that have to be reconciled.
 */

/** A catalog entry: an {@link Integration} plus the state the framework itself doesn't care about. */
export interface CatalogEntry extends Integration {
  enabled: boolean
  builtIn: boolean
  position: number
}

/** Parse a stored permission list, dropping anything the host wouldn't grant anyway. */
function parsePermissions(raw: string): IntegrationPermission[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((p): p is IntegrationPermission =>
      (GRANTABLE_PERMISSIONS as readonly string[]).includes(p as string)
    )
  } catch {
    return []
  }
}

function toEntry(row: IntegrationRow): CatalogEntry {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    icon: row.icon,
    permissions: parsePermissions(row.permissions),
    enabled: row.enabled === 1,
    builtIn: row.built_in === 1,
    position: row.position
  }
}

/** What a user may send when adding or editing an integration. */
export interface CatalogInput {
  /** Absent when adding — an id is derived from the name so it can name a session partition. */
  id?: string
  name: string
  url: string
  icon?: string
  permissions?: string[]
}

/**
 * Derive a stable id from a name. It names a session partition, so it must be a slug — and it is
 * suffixed on collision rather than overwriting, since two apps sharing an id would share cookies.
 */
export function deriveId(name: string, taken: (id: string) => boolean): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  const root = base || 'app'
  if (!taken(root)) return root
  for (let n = 2; n < 1000; n++) {
    const candidate = `${root}-${n}`
    if (!taken(candidate)) return candidate
  }
  return `${root}-${Date.now()}`
}

export interface Catalog {
  /** Every integration, in sidebar order. */
  list(): CatalogEntry[]
  /** Only the enabled ones — what the host will actually embed. */
  enabled(): Integration[]
  /** Add or update a user integration. Returns the saved entry, or a reason it was refused. */
  save(input: CatalogInput): { ok: true; entry: CatalogEntry } | { ok: false; message: string }
  setEnabled(id: string, enabled: boolean): void
  /** Delete a user integration. A built-in is refused — the seed would bring it straight back. */
  remove(id: string): { ok: true } | { ok: false; message: string }
}

export function createCatalog(dao: Dao): Catalog {
  /**
   * Seed the built-ins. `upsert` refreshes their name/url/icon/permissions (so a shipped fix
   * reaches an existing install) while deliberately leaving `enabled` and `position` alone — those
   * belong to the user, and a launch must not silently re-enable something they turned off.
   */
  BUILT_IN_INTEGRATIONS.forEach((integration, index) => {
    dao.integrations.upsert({
      id: integration.id,
      name: integration.name,
      url: integration.url,
      icon: integration.icon,
      permissions: JSON.stringify(integration.permissions),
      built_in: 1,
      position: index
    })
  })

  const list = (): CatalogEntry[] => dao.integrations.list().map(toEntry)

  return {
    list,

    enabled: (): Integration[] =>
      list()
        .filter((entry) => entry.enabled)
        .map(({ id, name, url, icon, permissions }) => ({ id, name, url, icon, permissions })),

    save(input): { ok: true; entry: CatalogEntry } | { ok: false; message: string } {
      const name = input.name.trim()
      const url = input.url.trim()
      if (!name) return { ok: false, message: 'Give the app a name.' }
      // The same https-only rule the framework enforces at embed time (#43) — refused here so the
      // user is told now rather than getting a panel that silently refuses to navigate.
      if (!isEmbeddableUrl(url))
        return { ok: false, message: 'The address must start with https://' }

      const permissions = (input.permissions ?? []).filter((p): p is IntegrationPermission =>
        (GRANTABLE_PERMISSIONS as readonly string[]).includes(p)
      )

      const existing = input.id ? dao.integrations.get(input.id) : undefined
      if (input.id && !existing) return { ok: false, message: 'That app no longer exists.' }

      const id =
        existing?.id ?? deriveId(name, (candidate) => dao.integrations.get(candidate) != null)

      dao.integrations.upsert({
        id,
        name,
        // A built-in's URL stays as shipped: editing it would point a trusted-looking entry
        // somewhere else while keeping its established session.
        url: existing?.built_in === 1 ? existing.url : url,
        icon: input.icon?.trim() || existing?.icon || '🌐',
        permissions: JSON.stringify(permissions),
        enabled: existing?.enabled ?? 1,
        built_in: existing?.built_in ?? 0,
        position: existing?.position ?? dao.integrations.nextPosition()
      })

      const saved = dao.integrations.get(id)
      return saved
        ? { ok: true, entry: toEntry(saved) }
        : { ok: false, message: 'Could not save that app.' }
    },

    setEnabled(id, enabled): void {
      dao.integrations.update(id, { enabled: enabled ? 1 : 0 })
    },

    remove(id): { ok: true } | { ok: false; message: string } {
      const row = dao.integrations.get(id)
      if (!row) return { ok: true } // already gone
      if (row.built_in === 1) {
        return { ok: false, message: 'A built-in app can be disabled, but not removed.' }
      }
      dao.integrations.remove(id)
      return { ok: true }
    }
  }
}
