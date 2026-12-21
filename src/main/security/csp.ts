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
    // 'https:' lets the reading pane load remote email images *after* the user opts in (#29). The
    // email renders in a sandboxed iframe whose own <meta> CSP blocks remote images by default
    // (img-src data:) and widens to `data: https:` on "show images". A document's effective policy
    // is the *intersection* of the inherited parent policy and its own, so the parent must permit
    // https: for that opt-in to take effect. The trusted app UI never loads remote images itself,
    // and untrusted mail is isolated in an opaque-origin sandbox that can't reach the app DOM.
    'img-src': ["'self'", 'data:', 'https:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    // The reading pane renders email in an <iframe srcdoc> (#29). A srcdoc frame is NOT governed by
    // frame-src (its content answers to the parent's other directives + its own <meta> CSP), so this
    // stays 'none' — which still blocks any URL-loading frame (e.g. <iframe src="https://…">).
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
