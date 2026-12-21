/**
 * OAuth2 + PKCE sign-in for Google (#21), following RFC 8252 (native apps):
 * authorization-code flow with PKCE, the system browser (never an embedded
 * WebView), and a loopback redirect on `127.0.0.1`.
 *
 * The pieces are small pure functions (PKCE, auth URL, token exchange, id-token
 * decode) wrapped by `runGoogleOAuth`, which injects its side-effecting
 * collaborators (`fetch`, the browser opener) so the whole flow is unit-testable
 * with no real network, browser or Electron.
 *
 * Out of scope here (own issues): using the tokens for IMAP/SMTP via XOAUTH2 (#75),
 * auto-refresh (#76), durable secret storage (#24/#72), Microsoft/Yahoo (#22/#23).
 */

import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { shell } from 'electron'
import { bundledGoogleOAuthConfig } from './bundled-config'

// Google's native-app OAuth endpoints and the scopes we request. Full-mailbox
// access (`https://mail.google.com/`) is what XOAUTH2 IMAP/SMTP needs (#75);
// `openid email` is only so the token response tells us which account signed in.
// https://developers.google.com/identity/protocols/oauth2/native-app
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const GOOGLE_SCOPES = ['https://mail.google.com/', 'openid', 'email']

/** How long we keep the loopback listener open waiting for Google's redirect. */
const DEFAULT_TIMEOUT_MS = 3 * 60_000
/** Cap on the token exchange so a hung endpoint can't wedge the sign-in forever. */
const TOKEN_TIMEOUT_MS = 15_000

/** Tokens as returned by Google's token endpoint (snake_case, verbatim). */
export interface OAuthTokens {
  access_token: string
  refresh_token?: string
  expires_in: number
  token_type: string
  id_token?: string
  scope?: string
}

export interface GoogleOAuthConfig {
  clientId: string
  /**
   * Google "Desktop app" clients are issued a secret, but for a native app it is
   * not confidential (RFC 8252 §8.5 — PKCE is what protects the exchange). Sent
   * when present because Google's token endpoint still expects it for such clients.
   */
  clientSecret?: string
}

export interface GoogleOAuthOutcome {
  /** Signed-in account address, decoded from the OpenID `id_token`. */
  email: string
  tokens: OAuthTokens
}

/**
 * A coded OAuth failure. Carried as `code` so the IPC handler can turn it into a
 * `{ ok: false, code }` data result (like `account:add`'s DUPLICATE), rather than a
 * generic thrown IPC error. `OAUTH_NOT_CONFIGURED` and `CANCELLED` are the ones the
 * UI reacts to; the rest are surfaced as-is.
 */
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'OAuthError'
  }
}

/** RFC 7636 PKCE pair: a random verifier and its S256 challenge. */
export function generatePkce(): { verifier: string; challenge: string } {
  // 32 random bytes → 43 base64url chars, inside RFC 7636's 43–128 range.
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

/** Opaque anti-CSRF value echoed through the redirect and checked on return. */
export function generateState(): string {
  return randomBytes(16).toString('base64url')
}

/** Build Google's consent URL for the code+PKCE flow. */
export function buildGoogleAuthUrl(params: {
  clientId: string
  redirectUri: string
  challenge: string
  state: string
  scopes?: string[]
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT)
  url.search = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: (params.scopes ?? GOOGLE_SCOPES).join(' '),
    code_challenge: params.challenge,
    code_challenge_method: 'S256',
    state: params.state,
    // `offline` asks for a refresh token; `consent` forces the prompt so we still
    // get one on re-auth (Google omits it on silent re-grants otherwise).
    access_type: 'offline',
    prompt: 'consent'
  }).toString()
  return url.toString()
}

/**
 * POST a form body to Google's token endpoint and parse the token JSON. Shared by the
 * initial code exchange and the refresh call — they differ only in the body and in the
 * code reported on a non-2xx (`failCode`). A network failure / the 15s abort is always
 * `NETWORK`, so a hung endpoint can't wedge sign-in or a refresh: the handler returns a
 * data result (not a stuck "Signing in…") like every other OAuth stop.
 */
async function requestGoogleToken(
  body: URLSearchParams,
  fetchFn: typeof fetch,
  failCode: string
): Promise<OAuthTokens> {
  let res: Response
  try {
    res = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS)
    })
  } catch (err) {
    throw new OAuthError('NETWORK', `Could not reach Google's token endpoint: ${String(err)}`)
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    // `invalid_grant` is Google's verdict that the durable grant itself is dead — a revoked
    // approval, or a refresh token expired by Google (consent screens in Testing status issue
    // 7-day tokens). Retrying can never fix it; only an interactive sign-in can (#214). Say
    // that instead of dumping the endpoint body into a composer error line.
    if (detail.includes('invalid_grant')) {
      throw new OAuthError(
        'NEEDS_REAUTH',
        'Your Google sign-in has expired or was revoked — reconnect the account to continue.'
      )
    }
    throw new OAuthError(
      failCode,
      `Google token endpoint returned ${res.status}: ${detail.slice(0, 200)}`
    )
  }
  return (await res.json()) as OAuthTokens
}

/** Exchange an authorization code for tokens at Google's token endpoint. */
export async function exchangeCodeForTokens(
  params: {
    code: string
    verifier: string
    clientId: string
    clientSecret?: string
    redirectUri: string
  },
  fetchFn: typeof fetch = globalThis.fetch
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    code_verifier: params.verifier,
    redirect_uri: params.redirectUri,
    grant_type: 'authorization_code'
  })
  if (params.clientSecret) body.set('client_secret', params.clientSecret)
  return requestGoogleToken(body, fetchFn, 'TOKEN_EXCHANGE_FAILED')
}

/**
 * Mint a fresh access token from a stored refresh token (#25). Google usually OMITS a
 * new `refresh_token` here (it keeps the existing one), so the response's `refresh_token`
 * may be undefined — the caller (`AuthProvider`) preserves the old one. Non-2xx →
 * `TOKEN_REFRESH_FAILED`; network/abort → `NETWORK`, mirroring the exchange.
 */
export async function refreshGoogleTokens(
  params: { refreshToken: string; clientId: string; clientSecret?: string },
  fetchFn: typeof fetch = globalThis.fetch
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    client_id: params.clientId,
    refresh_token: params.refreshToken,
    grant_type: 'refresh_token'
  })
  if (params.clientSecret) body.set('client_secret', params.clientSecret)
  return requestGoogleToken(body, fetchFn, 'TOKEN_REFRESH_FAILED')
}

/**
 * Pull the account email out of an OpenID `id_token`.
 *
 * ponytail: decodes the JWT payload WITHOUT verifying the signature — safe here
 * because the token came straight from Google's TLS token endpoint, not via the
 * browser (OpenID Connect §3.1.3.7 permits skipping validation for the code flow
 * when the token is received directly). Verify against Google's JWKS if an
 * id_token ever arrives over a less-trusted path.
 */
export function decodeIdTokenEmail(idToken: string): string | null {
  const parts = idToken.split('.')
  if (parts.length !== 3) return null
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8')
    const payload = JSON.parse(json) as { email?: unknown }
    return typeof payload.email === 'string' ? payload.email : null
  } catch {
    return null
  }
}

/**
 * Read the Google OAuth client, preferring the live environment and falling back to the build-time
 * bundled config (#131).
 *
 * The client id (and Google's non-confidential Desktop-app secret) are not true secrets for a native
 * app, so config is fine — no vault. **Environment wins** so the dev `.env` (loaded via
 * `process.loadEnvFile`, #130) and any real deployment env override the baked-in default; a **packaged
 * build** — which can't read `.env` — falls back to `bundledGoogleOAuthConfig`, the client injected at
 * compile time. Throws a coded `OAUTH_NOT_CONFIGURED` when neither supplies a client id, so the handler
 * can tell the user to register an app and set `GOOGLE_OAUTH_CLIENT_ID`.
 *
 * `bundled` is injectable (like `env`) purely so the fallback is unit-testable without a real build.
 */
export function loadGoogleOAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
  bundled: { clientId?: string; clientSecret?: string } = bundledGoogleOAuthConfig
): GoogleOAuthConfig {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim() || bundled.clientId?.trim()
  if (!clientId) {
    throw new OAuthError(
      'OAUTH_NOT_CONFIGURED',
      'Google OAuth is not configured — register a Desktop OAuth client and set GOOGLE_OAUTH_CLIENT_ID.'
    )
  }
  const clientSecret =
    env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() || bundled.clientSecret?.trim() || undefined
  return { clientId, clientSecret }
}

function redirectResponse(heading: string): string {
  return (
    `<!doctype html><meta charset="utf-8"><title>${heading}</title>` +
    `<body style="font:16px system-ui;margin:0;padding:3rem;text-align:center">` +
    `<h1>${heading}</h1><p>You can close this tab and return to the app.</p></body>`
  )
}

/**
 * Run the loopback leg: bind an ephemeral port on `127.0.0.1`, open the system
 * browser at the consent URL, and resolve the authorization `code` from the single
 * redirect the provider makes back. `state` is checked to reject a forged/mismatched
 * callback (CSRF / mix-up). Rejects on `error=` (e.g. the user denied consent) or a
 * timeout. Returns the exact `redirectUri` used so the caller can replay it in the
 * token exchange (providers require an exact match). Shared by Google (#21) and
 * Microsoft (#22).
 */
export async function runLoopbackAuth(deps: {
  expectedState: string
  // May be async: msal's getAuthCodeUrl (#22) returns a Promise; Google builds it sync.
  buildAuthUrl: (redirectUri: string) => string | Promise<string>
  openExternal?: (url: string) => Promise<void>
  timeoutMs?: number
  // Host used in the redirect_uri sent to the provider. Google requires the IP literal
  // `127.0.0.1` (it rejects `localhost`); Microsoft/Entra is the opposite — it ignores
  // the ephemeral port only when the host is `localhost` (`127.0.0.1` would need an exact
  // pre-registered port, impossible with a random port). The listener always binds
  // 127.0.0.1 and Chromium resolves `localhost` back to it. ponytail: if some browser
  // ever resolves localhost to IPv6 only, also bind [::1] — Entra rejects ::1 redirects.
  redirectHost?: string
}): Promise<{ code: string; redirectUri: string }> {
  const open = deps.openExternal ?? ((url: string) => shell.openExternal(url))
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const redirectHost = deps.redirectHost ?? '127.0.0.1'

  return new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined
    // Settle exactly once — a late redirect racing the timeout must not double-close.
    let settled = false
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const params = url.searchParams
      // Ignore favicon/stray hits — only the redirect carries code or error.
      if (!params.has('code') && !params.has('error')) {
        res.writeHead(404).end()
        return
      }
      const settle = (status: number, heading: string, outcome: () => void): void => {
        // Always answer the browser; only the promise + server-close run once.
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(redirectResponse(heading))
        if (settled) return
        settled = true
        clearTimeout(timer)
        server.close()
        outcome()
      }
      const error = params.get('error')
      if (error) {
        const code = error === 'access_denied' ? 'CANCELLED' : 'AUTH_ERROR'
        return settle(400, 'Sign-in failed', () =>
          reject(new OAuthError(code, `OAuth provider returned error=${error}`))
        )
      }
      if (params.get('state') !== deps.expectedState) {
        return settle(400, 'Sign-in failed', () =>
          reject(new OAuthError('STATE_MISMATCH', 'OAuth state mismatch — aborting sign-in'))
        )
      }
      const code = params.get('code')
      if (!code) {
        return settle(400, 'Sign-in failed', () =>
          reject(new OAuthError('NO_CODE', 'Redirect carried no authorization code'))
        )
      }
      const { port } = server.address() as AddressInfo
      settle(200, 'Signed in', () =>
        resolve({ code, redirectUri: `http://${redirectHost}:${port}` })
      )
    })

    const failClosed = (err: OAuthError): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      server.close()
      reject(err)
    }
    server.on('error', (err) => failClosed(new OAuthError('LOOPBACK_FAILED', err.message)))
    // Bind to 127.0.0.1 (not 0.0.0.0) so the redirect catcher is never reachable
    // from the network — only this machine's browser can hit it.
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (addr === null || typeof addr === 'string') {
        return failClosed(new OAuthError('LOOPBACK_FAILED', 'could not determine loopback port'))
      }
      const redirectUri = `http://${redirectHost}:${addr.port}`
      timer = setTimeout(
        () => failClosed(new OAuthError('TIMEOUT', 'Timed out waiting for the OAuth redirect')),
        timeoutMs
      )
      // buildAuthUrl may be async (msal getAuthCodeUrl); resolve before opening.
      void Promise.resolve(deps.buildAuthUrl(redirectUri))
        .then((url) => open(url))
        .catch((err: unknown) =>
          failClosed(new OAuthError('BROWSER_FAILED', `Could not open the browser: ${String(err)}`))
        )
    })
  })
}

export interface GoogleOAuthDeps {
  env?: NodeJS.ProcessEnv
  fetchFn?: typeof fetch
  openExternal?: (url: string) => Promise<void>
  timeoutMs?: number
}

/**
 * Full Google sign-in: config → PKCE/state → loopback + system browser →
 * code→token exchange → account email. Every side effect is injectable so the
 * flow runs end to end under test with no real Google, browser or Electron.
 */
export async function runGoogleOAuth(deps: GoogleOAuthDeps = {}): Promise<GoogleOAuthOutcome> {
  const config = loadGoogleOAuthConfig(deps.env)
  const { verifier, challenge } = generatePkce()
  const state = generateState()

  const { code, redirectUri } = await runLoopbackAuth({
    expectedState: state,
    buildAuthUrl: (uri) =>
      buildGoogleAuthUrl({ clientId: config.clientId, redirectUri: uri, challenge, state }),
    openExternal: deps.openExternal,
    timeoutMs: deps.timeoutMs
  })

  const tokens = await exchangeCodeForTokens(
    { code, verifier, clientId: config.clientId, clientSecret: config.clientSecret, redirectUri },
    deps.fetchFn
  )

  const email = decodeIdTokenEmail(tokens.id_token ?? '')
  if (!email) {
    throw new OAuthError('NO_EMAIL', 'Google token response carried no account email')
  }
  return { email, tokens }
}
