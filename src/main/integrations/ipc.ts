import type { IpcMain } from 'electron'
import {
  IpcChannel,
  type CatalogIntegration,
  type CatalogSaveResult,
  type IntegrationSummary
} from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Integration } from './contract'
import type { IntegrationHost } from './manager'
import type { Catalog, CatalogEntry } from './catalog'

/**
 * Integration handlers (#43): the renderer's control surface over the embedded views.
 *
 * The renderer never learns an integration's URL and never navigates to it — the view lives in the
 * main process, so which page a panel shows is main's decision alone. What crosses the boundary is
 * an id and a rectangle.
 *
 * Bounds are rounded here rather than trusted as sent: they arrive from a layout measurement, so
 * fractional CSS pixels are normal, and Electron wants integers.
 */
function toSummary(integration: Integration): IntegrationSummary {
  return {
    id: integration.id,
    name: integration.name,
    icon: integration.icon,
    permissions: [...integration.permissions]
  }
}

/** A catalog entry for the wire — the URL rides along, since the manager shows and edits it. */
function toCatalogIntegration(entry: CatalogEntry): CatalogIntegration {
  return {
    id: entry.id,
    name: entry.name,
    url: entry.url,
    icon: entry.icon,
    permissions: [...entry.permissions],
    enabled: entry.enabled,
    builtIn: entry.builtIn
  }
}

export interface IntegrationHandlerDeps {
  host: IntegrationHost
  /** The catalog (#44) — the manager's read/write surface. */
  catalog: Catalog
  /** The enabled integrations, read per call — the catalog (#44) changes at runtime. */
  getIntegrations: () => Integration[]
}

export function registerIntegrationHandlers(ipcMain: IpcMain, deps: IntegrationHandlerDeps): void {
  const { host, getIntegrations, catalog } = deps

  handleIpc(ipcMain, IpcChannel.IntegrationsList, (): IntegrationSummary[] =>
    getIntegrations().map(toSummary)
  )

  handleIpc(ipcMain, IpcChannel.IntegrationsShow, (req): void => {
    const { x, y, width, height } = req.bounds
    // A zero-sized panel would embed an invisible view that still runs; treat it as "not yet laid
    // out" and do nothing until real bounds arrive.
    if (width <= 0 || height <= 0) return
    host.show(req.id, {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    })
  })

  handleIpc(ipcMain, IpcChannel.IntegrationsHide, (): void => host.hide())

  handleIpc(ipcMain, IpcChannel.IntegrationsSetBounds, (req): void => {
    const { x, y, width, height } = req.bounds
    if (width <= 0 || height <= 0) return
    host.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    })
  })

  handleIpc(ipcMain, IpcChannel.IntegrationsUnload, (req): void => host.unload(req.id))

  // #44: the catalog — everything, enabled or not. The panel list (`integration:list`) stays the
  // enabled subset, so disabling one removes it from the sidebar without touching this.
  handleIpc(ipcMain, IpcChannel.IntegrationsCatalog, (): CatalogIntegration[] =>
    catalog.list().map(toCatalogIntegration)
  )

  handleIpc(ipcMain, IpcChannel.IntegrationsSave, (req): CatalogSaveResult => {
    const result = catalog.save(req.integration)
    return result.ok ? { ok: true } : result
  })

  handleIpc(ipcMain, IpcChannel.IntegrationsSetEnabled, (req): void => {
    catalog.setEnabled(req.id, req.enabled)
    // A disabled integration must stop running, not just vanish from the list — otherwise its
    // process would linger, still logged in, with no way to reach it.
    if (!req.enabled) host.unload(req.id)
  })

  handleIpc(ipcMain, IpcChannel.IntegrationsRemove, (req): CatalogSaveResult => {
    const result = catalog.remove(req.id)
    if (result.ok) host.unload(req.id)
    return result
  })
}
