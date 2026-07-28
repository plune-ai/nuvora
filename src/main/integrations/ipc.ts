import type { IpcMain } from 'electron'
import { IpcChannel, type IntegrationSummary } from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Integration } from './contract'
import type { IntegrationHost } from './manager'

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

export interface IntegrationHandlerDeps {
  host: IntegrationHost
  integrations: Integration[]
}

export function registerIntegrationHandlers(ipcMain: IpcMain, deps: IntegrationHandlerDeps): void {
  const { host, integrations } = deps

  handleIpc(ipcMain, IpcChannel.IntegrationsList, (): IntegrationSummary[] =>
    integrations.map(toSummary)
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
}
