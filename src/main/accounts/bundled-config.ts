/**
 * Build-time OAuth defaults for a packaged build (#131).
 *
 * A packaged app can't read `.env` — it's excluded from the bundle (`electron-builder.yml`) so no
 * secret is ever shipped in the repo or the installer. Instead the release build injects the client
 * id at compile time: `electron.vite.config.ts` `define`s these tokens from the build machine's
 * environment (a CI secret), and Rollup replaces them with string literals in the main bundle.
 *
 * This module is the ONE place that touches the injected tokens, keeping the Vite-`define` magic out
 * of the testable config logic (`loadGoogleOAuthConfig` takes this as an injectable default). Under
 * Vitest there is no `define`, so the tokens are undeclared at runtime — `typeof` is the only read
 * that won't `ReferenceError`, and it yields `''` there, so tests exercise the env-only path.
 */

declare const __GOOGLE_OAUTH_CLIENT_ID__: string | undefined
declare const __GOOGLE_OAUTH_CLIENT_SECRET__: string | undefined

const clientId = typeof __GOOGLE_OAUTH_CLIENT_ID__ === 'string' ? __GOOGLE_OAUTH_CLIENT_ID__ : ''
const clientSecret =
  typeof __GOOGLE_OAUTH_CLIENT_SECRET__ === 'string' ? __GOOGLE_OAUTH_CLIENT_SECRET__ : ''

/**
 * The client id/secret baked into a release build, or `undefined` fields in dev/test (nothing
 * injected). `loadGoogleOAuthConfig` uses this only as a fallback behind the live environment.
 */
export const bundledGoogleOAuthConfig: { clientId?: string; clientSecret?: string } = {
  clientId: clientId.trim() || undefined,
  clientSecret: clientSecret.trim() || undefined
}
