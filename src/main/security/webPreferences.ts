import type { BrowserWindowConstructorOptions } from 'electron'

type WebPreferences = NonNullable<BrowserWindowConstructorOptions['webPreferences']>

/**
 * Secure-by-default `webPreferences` for every BrowserWindow.
 *
 * The flags here are the security baseline mandated by #10 and must stay strict —
 * the email renderer (#29) will run untrusted HTML inside a sandboxed iframe on
 * top of this window, so loosening any of these for convenience is not allowed.
 *
 * Exposed as a pure factory (no `electron` runtime import) so the individual
 * flags can be asserted in a unit test without spinning up a real window.
 *
 * @param preloadPath Absolute path to the compiled preload bundle.
 */
export function secureWebPreferences(preloadPath: string): WebPreferences {
  return {
    preload: preloadPath,
    // Isolate the preload/Electron internals from the renderer's `window`.
    contextIsolation: true,
    // Never expose Node.js (`require`, `process`, ...) to renderer-loaded content.
    nodeIntegration: false,
    // Run the renderer in an OS-level sandbox.
    sandbox: true,
    // Enforce same-origin policy and block insecure resource loads.
    webSecurity: true
  }
}
