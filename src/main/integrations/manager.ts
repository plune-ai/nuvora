import { session, shell, WebContentsView, type BrowserWindow, type Rectangle } from 'electron'
import {
  isEmbeddableUrl,
  isPermissionGranted,
  parseUnreadBadge,
  partitionFor,
  type Integration
} from './contract'

/**
 * The integration host (#43): embeds a third-party web app beside the mail UI, isolated from it and
 * from the other integrations.
 *
 * Built on **`WebContentsView`**, not `BrowserView` — the latter is deprecated as of Electron 30
 * and this app runs 43. (The issue predates the rename.) A `<webview>` tag would let the renderer
 * own the layout, but Electron itself advises against it, so the small cost here is that bounds
 * come across IPC from the renderer, which is the side that knows where the panel is.
 *
 * **Isolation** is the whole point of the module:
 * - one **persistent session partition per integration**, so a login survives a restart and cookies
 *   never cross between integrations — or into the session the mail accounts use;
 * - `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, and **no preload at all**,
 *   so nothing of the app's API surface exists inside the embedded page;
 * - **default-deny permissions**: a request is granted only if the integration declared it *and*
 *   it's on the global allow-list;
 * - navigation to a non-`https:` URL is refused, and `window.open` goes to the OS browser rather
 *   than spawning an Electron window the app would then own.
 */

/** How many integrations stay loaded at once; the least recently shown is unloaded past this. */
const MAX_LOADED = 3

export interface IntegrationHost {
  /** Show an integration in the given bounds, loading it on first use. */
  show(integrationId: string, bounds: Rectangle): void
  /** Hide the visible integration without unloading it. */
  hide(): void
  /** Move/resize the visible integration — the renderer reports its panel's box. */
  setBounds(bounds: Rectangle): void
  /** Unload an integration completely, freeing its process. */
  unload(integrationId: string): void
  /** Destroy every view — called when the window goes away. */
  destroyAll(): void
}

interface Loaded {
  view: WebContentsView
  /** Bumped each time it's shown, so the least recently used one can be evicted. */
  lastShown: number
}

export interface IntegrationHostDeps {
  /** The window to embed into; null when none is open. */
  getWindow: () => BrowserWindow | null
  /**
   * The integrations this host will serve, read on each lookup — the catalog (#44) changes at
   * runtime, so a snapshot taken at construction would go stale the moment one is added.
   */
  getIntegrations: () => Integration[]
  /**
   * An integration's unread badge changed (#46): a count read off the page's title, or null when
   * the view was unloaded and the badge must clear. Injected so the host stays Electron-window-free
   * beyond the views themselves and the push pipe stays the caller's business.
   */
  onBadge?: (integrationId: string, count: number | null) => void
  /** Injected for tests. Defaults to a monotonic counter, not a clock. */
  now?: () => number
}

export function createIntegrationHost(deps: IntegrationHostDeps): IntegrationHost {
  const { getWindow, getIntegrations } = deps
  let tick = 0
  const now = deps.now ?? ((): number => ++tick)

  const loaded = new Map<string, Loaded>()
  let showing: string | null = null

  const find = (id: string): Integration | undefined => getIntegrations().find((i) => i.id === id)

  /** Build the view for an integration, wired shut. */
  const create = (integration: Integration): WebContentsView => {
    const view = new WebContentsView({
      webPreferences: {
        // One persistent partition per integration — the isolation boundary this module exists for.
        session: session.fromPartition(partitionFor(integration.id)),
        // No preload: the embedded page gets none of the app's API surface, not even a narrowed one.
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    })

    const contents = view.webContents

    // Default-deny permissions. Electron asks for every capability by name; anything the
    // integration didn't declare — or that isn't grantable at all — is refused without a prompt.
    contents.session.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(isPermissionGranted(integration, permission))
    })
    // The synchronous variant covers checks made without a request (e.g. `navigator.permissions`).
    contents.session.setPermissionCheckHandler((_wc, permission) =>
      isPermissionGranted(integration, permission)
    )

    // Keep the embedded app on https. A redirect to http would otherwise downgrade a live session.
    contents.on('will-navigate', (event, url) => {
      if (!isEmbeddableUrl(url)) event.preventDefault()
    })
    // Popups open in the user's browser rather than an Electron window the app would own and have
    // to secure separately — the same rule the main window follows (#10).
    contents.setWindowOpenHandler(({ url }) => {
      if (isEmbeddableUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    // Unread badge (#46): the page's tab title is the one channel an embedded app gives the host
    // from outside its isolation boundary — Slack & co. put the unread count there for the browser
    // tab. Only changes are pushed, so a chatty title doesn't spam the renderer; a title with no
    // count carries no information and leaves the last known badge alone.
    let lastBadge: number | null = null
    contents.on('page-title-updated', (_event, title) => {
      const count = parseUnreadBadge(title)
      if (count == null || count === lastBadge) return
      lastBadge = count
      deps.onBadge?.(integration.id, count)
    })

    void contents.loadURL(integration.url)
    return view
  }

  /** Drop the least recently shown integration once too many are loaded. */
  const evict = (): void => {
    while (loaded.size > MAX_LOADED) {
      let oldest: string | null = null
      for (const [id, entry] of loaded) {
        if (id === showing) continue // never evict what's on screen
        if (oldest == null || entry.lastShown < (loaded.get(oldest)?.lastShown ?? 0)) oldest = id
      }
      if (oldest == null) return
      unload(oldest)
    }
  }

  function unload(integrationId: string): void {
    const entry = loaded.get(integrationId)
    if (!entry) return
    getWindow()?.contentView.removeChildView(entry.view)
    // Closing the contents is what actually frees the renderer process behind it; dropping the
    // reference alone would leave it running.
    entry.view.webContents.close()
    loaded.delete(integrationId)
    if (showing === integrationId) showing = null
    // The app's process is gone — whatever its title said is no longer information (#46).
    deps.onBadge?.(integrationId, null)
  }

  const hide = (): void => {
    if (showing == null) return
    const entry = loaded.get(showing)
    const win = getWindow()
    // Detach rather than destroy: hiding is a frequent, cheap gesture, and reloading a chat app on
    // every tab switch would be the opposite of cheap. Unloading is what `unload`/eviction is for.
    if (entry && win) win.contentView.removeChildView(entry.view)
    showing = null
  }

  return {
    show(integrationId, bounds): void {
      const integration = find(integrationId)
      const win = getWindow()
      if (!integration || !win) return
      if (showing === integrationId) {
        loaded.get(integrationId)?.view.setBounds(bounds)
        return
      }
      hide()

      let entry = loaded.get(integrationId)
      if (!entry) {
        entry = { view: create(integration), lastShown: 0 }
        loaded.set(integrationId, entry)
      }
      entry.lastShown = now()
      win.contentView.addChildView(entry.view)
      entry.view.setBounds(bounds)
      showing = integrationId
      evict()
    },

    hide,

    setBounds(bounds): void {
      if (showing == null) return
      loaded.get(showing)?.view.setBounds(bounds)
    },

    unload,

    destroyAll(): void {
      for (const id of [...loaded.keys()]) unload(id)
    }
  }
}
