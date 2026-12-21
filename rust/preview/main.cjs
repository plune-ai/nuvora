const { app, BrowserWindow, ipcMain } = require('electron')
const { execFile } = require('node:child_process')
const { join } = require('node:path')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')

app.setPath('userData', mkdtempSync(join(tmpdir(), 'nuvora-rust-preview-')))

const binary = join(
  __dirname,
  '..',
  'target',
  'debug',
  'examples',
  process.platform === 'win32' ? 'preview_mail.exe' : 'preview_mail'
)
let window

function register(name, buildArgs) {
  ipcMain.handle(name, (event, value) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    ) {
      throw new Error('Invalid preview caller')
    }
    const args = buildArgs(value)
    return new Promise((resolve, reject) => {
      execFile(binary, args, { timeout: 5000, windowsHide: true }, (error, stdout) => {
        if (error)
          return reject(new Error('Rust preview command failed. Build preview_mail first.'))
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error('Invalid preview response'))
        }
      })
    })
  })
}

register('preview:inbox', (cursor) => {
  if (cursor === null) return ['inbox']
  if (
    !Number.isSafeInteger(cursor?.id) ||
    cursor.id < 1 ||
    (cursor.date !== null && !Number.isSafeInteger(cursor.date))
  ) {
    throw new Error('Invalid Inbox cursor')
  }
  return ['inbox', String(cursor.id), String(cursor.date)]
})
register('preview:search', (value) => {
  if (typeof value !== 'string' || value.length > 200) throw new Error('Invalid search')
  return ['search', value]
})
register('preview:read', (id) => {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid message')
  return ['read', String(id)]
})

app.whenReady().then(() => {
  window = new BrowserWindow({
    title: 'Nuvora Rust preview',
    width: 820,
    height: 540,
    show: process.env.NUVORA_DEMO_TEST !== '1',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.loadFile(join(__dirname, 'index.html'))
})
app.on('window-all-closed', () => app.quit())
