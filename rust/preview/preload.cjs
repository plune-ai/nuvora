const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('previewMail', {
  inbox: (cursor) => ipcRenderer.invoke('preview:inbox', cursor),
  search: (value) => ipcRenderer.invoke('preview:search', value),
  read: (id) => ipcRenderer.invoke('preview:read', id)
})
