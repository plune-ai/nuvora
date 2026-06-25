import type { Session } from 'electron'

/** A CSP directive name mapped to its allowed source list. */
type CspDirectives = Record<string, string[]>

/**
 * Build the Content-Security-Policy string applied to renderer responses (#10).
 *
 * Production is strict: no `unsafe-eval`, no remote script/connect sources.
 * Development relaxes *only* what electron-vite's HMR needs — see the comment on
 * the dev branch — and those relaxations never reach a packaged build.
 *
 * @param isDev Whether the app is running under the electron-vite dev server.
 */
export function buildContentSecurityPolicy(isDev: boolean): string {
  const directives: CspDirectives = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    // Vite injects critical CSS as inline <style> tags; inline styles are low-risk.
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    // Email rendering will introduce a sandboxed iframe in #29; until then no frames.
    'frame-src': ["'none'"],
    'form-action': ["'self'"]
  }

  if (isDev) {
    // DEV-ONLY: React Fast Refresh injects an inline preamble (and Vite uses eval
    // for some transforms), and the HMR client opens a WebSocket back to the dev
    // server. None of these relaxations apply to production builds.
    directives['script-src'].push("'unsafe-inline'", "'unsafe-eval'")
    directives['connect-src'].push('ws://localhost:*', 'http://localhost:*')
  }

  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ')
}

/**
 * Attach the CSP as a response header on every request in `targetSession`.
 *
 * A header (via `onHeadersReceived`) is used instead of a `<meta>` tag so the
 * policy covers all renderer responses from a single source of truth and can
 * differ between dev and prod without editing markup.
 */
export function installContentSecurityPolicy(targetSession: Session, isDev: boolean): void {
  const policy = buildContentSecurityPolicy(isDev)
  targetSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [policy]
      }
    })
  })
}
