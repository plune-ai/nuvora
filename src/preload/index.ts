import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import { IpcChannel } from '@shared/ipc'

// Custom APIs for renderer — a thin, typed bridge over the shared IPC contract.
// This is the only sanctioned surface the renderer should touch; it stays a stub
// here and grows in #10/#11 as real channels are added.
const api = {
  ping: (): void => ipcRenderer.send(IpcChannel.Ping)
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
