import type { AutoconfigResult, ServerConfig } from '@shared/ipc'

/**
 * Guess IMAP/SMTP settings from an email address (#90).
 *
 * Two sources, cheapest first: a small bundled table for the providers we care
 * about, then Thunderbird's public ISPDB for the long tail. Anything not found
 * falls through to `{ found: false }` so the onboarding form drops to manual
 * entry — autoconfig is a convenience, never a hard dependency.
 */

interface BuiltinProvider {
  displayName: string
  imap: ServerConfig
  smtp: ServerConfig
  /**
   * Provider disables basic password login (needs OAuth or an app-specific
   * password). We surface the branch; the OAuth flow itself is Sprint 1.2.
   */
  oauthRequired: boolean
}

// Canonical providers. Consumer Gmail/Outlook/Yahoo block plain-password IMAP,
// so they are flagged oauthRequired; iCloud accepts app-specific passwords.
const BUILTIN: Record<string, BuiltinProvider> = {
  'gmail.com': {
    displayName: 'Gmail',
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
    oauthRequired: true
  },
  'outlook.com': {
    displayName: 'Outlook',
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    smtp: { host: 'smtp.office365.com', port: 587, secure: false },
    oauthRequired: true
  },
  'yahoo.com': {
    displayName: 'Yahoo',
    imap: { host: 'imap.mail.yahoo.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true },
    oauthRequired: true
  },
  'icloud.com': {
    displayName: 'iCloud',
    imap: { host: 'imap.mail.me.com', port: 993, secure: true },
    smtp: { host: 'smtp.mail.me.com', port: 587, secure: false },
    oauthRequired: false
  }
}

// Common alias domains that share another provider's servers.
const ALIASES: Record<string, string> = {
  'googlemail.com': 'gmail.com',
  'hotmail.com': 'outlook.com',
  'live.com': 'outlook.com',
  'msn.com': 'outlook.com',
  'ymail.com': 'yahoo.com',
  'rocketmail.com': 'yahoo.com',
  'me.com': 'icloud.com',
  'mac.com': 'icloud.com'
}

const ISPDB_BASE = 'https://autoconfig.thunderbird.net/v1.1/'
const ISPDB_TIMEOUT_MS = 5000

/** Lower-cased domain part of an email, or null when the address is malformed. */
function domainOf(email: string): string | null {
  const at = email.lastIndexOf('@')
  if (at < 1 || at === email.length - 1) return null
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
  return domain.includes('.') ? domain : null
}

/**
 * Pull `<incomingServer type="imap">` / `<outgoingServer type="smtp">` details out
 * of an ISPDB document.
 *
 * ponytail: focused regex over machine-generated, stable ISPDB XML — we only ever
 * read a handful of fields from one server of each kind. Swap in `fast-xml-parser`
 * if we ever need POP3, multiple servers, or attribute-order tolerance.
 */
export function parseIspdbXml(xml: string): {
  imap?: ServerConfig
  smtp?: ServerConfig
  oauthRequired: boolean
  displayName?: string
} {
  const incoming = serverFromBlock(extractBlock(xml, 'incomingServer', 'imap'))
  const outgoing = serverFromBlock(extractBlock(xml, 'outgoingServer', 'smtp'))
  const auths = [...incoming.auths, ...outgoing.auths]
  const hasOAuth = auths.includes('oauth2')
  const hasPassword = auths.some((a) => a.startsWith('password'))
  return {
    imap: incoming.config,
    smtp: outgoing.config,
    // OAuth is mandatory only when the provider offers it and no password scheme.
    oauthRequired: hasOAuth && !hasPassword,
    displayName: field(xml, 'displayName')
  }
}

function extractBlock(xml: string, tag: string, type: string): string | null {
  const re = new RegExp(`<${tag}\\b[^>]*\\btype=["']${type}["'][^>]*>([\\s\\S]*?)</${tag}>`, 'i')
  return xml.match(re)?.[1] ?? null
}

function field(source: string, tag: string): string | undefined {
  return source.match(new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`, 'i'))?.[1].trim()
}

function allFields(source: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>\\s*([\\s\\S]*?)\\s*</${tag}>`, 'gi')
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) out.push(m[1].trim())
  return out
}

function serverFromBlock(block: string | null): { config?: ServerConfig; auths: string[] } {
  if (!block) return { auths: [] }
  const auths = allFields(block, 'authentication').map((a) => a.toLowerCase())
  const host = field(block, 'hostname')
  const port = Number(field(block, 'port'))
  if (!host || !Number.isFinite(port)) return { auths }
  // socketType SSL → implicit TLS; STARTTLS/plain/auto → upgrade or none.
  const secure = (field(block, 'socketType') ?? '').toUpperCase() === 'SSL'
  return { config: { host, port, secure }, auths }
}

/**
 * Resolve settings for `email`. `fetchFn` is injectable so the ISPDB path can be
 * exercised in tests without real network access.
 */
export async function resolveAutoconfig(
  email: string,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<AutoconfigResult> {
  const domain = domainOf(email)
  if (!domain) return { found: false, source: 'none', oauthRequired: false }

  const builtin = BUILTIN[ALIASES[domain] ?? domain]
  if (builtin) {
    return {
      found: true,
      source: 'builtin',
      imap: builtin.imap,
      smtp: builtin.smtp,
      oauthRequired: builtin.oauthRequired,
      displayName: builtin.displayName
    }
  }

  try {
    const res = await fetchFn(ISPDB_BASE + encodeURIComponent(domain), {
      signal: AbortSignal.timeout(ISPDB_TIMEOUT_MS)
    })
    if (!res.ok) return { found: false, source: 'none', oauthRequired: false }
    const parsed = parseIspdbXml(await res.text())
    if (!parsed.imap && !parsed.smtp) return { found: false, source: 'none', oauthRequired: false }
    return {
      found: true,
      source: 'ispdb',
      imap: parsed.imap,
      smtp: parsed.smtp,
      oauthRequired: parsed.oauthRequired,
      displayName: parsed.displayName
    }
  } catch {
    // DNS/network/timeout: not fatal — the user can still type settings by hand.
    return { found: false, source: 'none', oauthRequired: false }
  }
}
