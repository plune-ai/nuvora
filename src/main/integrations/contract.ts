/**
 * The integration contract (#43): what an embedded web app declares about itself, and what the
 * host is willing to grant it.
 *
 * Pure — no `electron` import — so the policy decisions (which permissions are grantable, what a
 * session partition is called, whether a URL may be embedded at all) are unit-testable without a
 * window. The runtime that acts on them lives in `manager.ts`.
 */

/**
 * Permissions an integration may ask for. Deliberately a short allow-list rather than a pass-
 * through of Electron's permission names: anything not named here is refused outright, so a new
 * capability has to be added on purpose rather than inherited by default.
 *
 * `media` (camera/microphone) is absent on purpose — a mail client embedding a chat app has no
 * business granting it silently, and a call belongs in the real app.
 */
export const GRANTABLE_PERMISSIONS = ['notifications', 'clipboard-read', 'fullscreen'] as const

export type IntegrationPermission = (typeof GRANTABLE_PERMISSIONS)[number]

/** What an integration declares. Nothing here is trusted beyond what the checks below allow. */
export interface Integration {
  /** Stable identity: the session partition and every IPC reference key off it. */
  id: string
  name: string
  /** The page to embed. Must be `https:` — see {@link isEmbeddableUrl}. */
  url: string
  /**
   * Sidebar glyph. A Lucide line-icon NAME for the built-ins (the DS forbids emoji as
   * icons); the renderer draws a known name via the icon set and falls back to raw text
   * for anything else — custom apps may still carry a user-chosen glyph.
   */
  icon: string
  /** Which permissions the integration is allowed to be granted; everything else is refused. */
  permissions: IntegrationPermission[]
}

/**
 * The built-in set. A user-editable catalog is #44 — this is the shape that one will produce, and
 * enough to prove the framework end to end.
 */
export const BUILT_IN_INTEGRATIONS: Integration[] = [
  {
    id: 'slack',
    name: 'Slack',
    url: 'https://app.slack.com/client',
    icon: 'hash',
    permissions: ['notifications']
  },
  {
    id: 'telegram',
    name: 'Telegram',
    url: 'https://web.telegram.org/',
    icon: 'send',
    permissions: ['notifications']
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    url: 'https://web.whatsapp.com/',
    icon: 'messageCircle',
    permissions: ['notifications']
  },
  // The embedded "Google Calendar" built-in was removed (#222): signed out, calendar.google.com
  // opens Google's sign-in / Workspace onboarding inside the app's main pane — a dead end. The
  // first-party Calendar panel (#45/#50) reads the same data with the account's own tokens; a
  // user who still wants the web app can add it as a custom integration.
  {
    id: 'asana',
    name: 'Asana',
    url: 'https://app.asana.com/',
    icon: 'triangle',
    permissions: ['notifications']
  },
  {
    id: 'todoist',
    name: 'Todoist',
    url: 'https://app.todoist.com/',
    icon: 'squareCheck',
    permissions: ['notifications']
  },
  {
    id: 'trello',
    name: 'Trello',
    url: 'https://trello.com/',
    icon: 'trello',
    permissions: ['notifications']
  }
]

/**
 * May this URL be embedded?
 *
 * **`https:` only.** An integration is third-party content running inside the mail client; over
 * plain http its traffic — and any session it holds — is readable and rewritable on the wire.
 * `file:` and custom schemes are refused for the more obvious reason: they would reach the user's
 * own disk and the app's own protocol handlers.
 */
export function isEmbeddableUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * The session partition for an integration — `persist:` so a login survives a restart, and one per
 * integration so cookies never cross between them. Signing into Slack must not be visible to
 * Telegram, and neither may see the mail account's own session.
 *
 * The id is slugged rather than interpolated raw: a partition name is a namespace, and an id
 * carrying a slash or a colon would silently land in someone else's.
 */
export function partitionFor(integrationId: string): string {
  const slug = integrationId.toLowerCase().replace(/[^a-z0-9-]/g, '-')
  return `persist:integration-${slug}`
}

/**
 * Should a permission request from this integration be granted?
 *
 * Default-deny: a permission must be both in the global allow-list *and* declared by the
 * integration. An unknown permission name is refused, so Electron gaining a new one can't widen
 * what an existing integration gets.
 */
export function isPermissionGranted(integration: Integration, permission: string): boolean {
  return (
    (GRANTABLE_PERMISSIONS as readonly string[]).includes(permission) &&
    (integration.permissions as readonly string[]).includes(permission)
  )
}

/**
 * Validate a declared integration. Returns the reason it's unusable, or null when it's fine.
 * Used for the built-ins at startup and (later, #44) for anything a user adds.
 */
export function validateIntegration(integration: Integration): string | null {
  if (!integration.id.trim()) return 'An integration needs an id'
  if (!integration.name.trim()) return 'An integration needs a name'
  if (!isEmbeddableUrl(integration.url)) return 'An integration URL must be https:'
  const unknown = integration.permissions.find(
    (p) => !(GRANTABLE_PERMISSIONS as readonly string[]).includes(p)
  )
  if (unknown) return `Unknown permission: ${unknown}`
  return null
}

/**
 * Extract an unread count from an embedded page's title, or null when the title carries none.
 *
 * A chat web app (Slack web, Telegram web, WhatsApp web) surfaces unread counts in the document
 * title — `(3) Slack | …` — and the title is the one signal an embedded view gives the host from
 * the outside: the host has no preload inside the page (that is the isolation contract), so the
 * badge rides the one channel every web app already maintains for its browser tab. `null` means
 * "no information" — the caller keeps whatever badge it last knew rather than clearing it.
 *
 * `0` is a real answer ("nothing unread") and clears the chip.
 */
export function parseUnreadBadge(title: string): number | null {
  const match = /^\((\d{1,4})\)/.exec(title.trim())
  if (!match) return null
  return Number(match[1])
}
