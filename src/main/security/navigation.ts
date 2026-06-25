import { shell, type WebContents } from 'electron'

/** True for `http:` / `https:` URLs we are willing to hand off to the OS browser. */
function isExternalWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** Same-origin check that never throws on malformed/empty URLs. */
function isSameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

/**
 * Lock down navigation for a window's web contents (#10).
 *
 * - `will-navigate`: only same-origin navigations are allowed (so in-app loads
 *   and the dev-server full reload keep working); any cross-origin navigation is
 *   blocked, and external `http(s)` targets are opened in the user's browser.
 * - `setWindowOpenHandler`: every `window.open` / `target=_blank` is denied;
 *   external `http(s)` URLs are routed to the OS browser via `shell.openExternal`.
 *
 * Renderer content can therefore never replace the app frame or spawn an
 * Electron-controlled popup window.
 */
export function installNavigationGuards(contents: WebContents): void {
  contents.on('will-navigate', (event, url) => {
    if (isSameOrigin(url, contents.getURL())) {
      return
    }
    event.preventDefault()
    if (isExternalWebUrl(url)) {
      void shell.openExternal(url)
    }
  })

  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
}
