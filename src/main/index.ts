import {
  app,
  dialog,
  session,
  BrowserWindow,
  ipcMain,
  powerMonitor,
  Notification,
  Tray,
  Menu
} from 'electron'
import type { OpenDialogOptions } from 'electron'
import { join, basename } from 'path'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { registerIpcHandlers, handleIpc, emitToWindow } from '@main/ipc'
import { registerAccountHandlers } from '@main/accounts/ipc'
import { registerMailHandlers } from '@main/mail/ipc'
import {
  registerMessageHandlers,
  type ReadAttachment,
  type SaveAttachment
} from '@main/mail/message'
import { registerSendHandlers } from '@main/mail/send-ipc'
import { registerFolderHandlers } from '@main/mail/folder-ipc'
import { registerRuleHandlers } from '@main/mail/rules-ipc'
import { createRuleRunner } from '@main/mail/rules-runner'
import { registerSignatureHandlers } from '@main/mail/signature-ipc'
import { registerContactHandlers } from '@main/mail/contact-ipc'
import { createIntegrationHost } from '@main/integrations/manager'
import { registerIntegrationHandlers } from '@main/integrations/ipc'
import { createCatalog } from '@main/integrations/catalog'
import { createGoogleService } from '@main/google/service'
import { registerGoogleHandlers } from '@main/google/ipc'
import { createCalendarService } from '@main/calendar/service'
import { createCalendarReminders } from '@main/calendar/reminders'
import { registerCalendarHandlers } from '@main/calendar/ipc'
import type { IntegrationHost } from '@main/integrations/manager'
import { createOutbox } from '@main/mail/outbox'
import { importEmlFiles, importVcfContacts, splitMbox } from '@main/mail/import'
import { createMailFlags } from '@main/mail/flags'
import { createMailLabels } from '@main/mail/labels'
import { createMailMoves } from '@main/mail/moves'
import { createMailSnooze } from '@main/mail/snooze'
import { createMailFolders } from '@main/mail/folders'
import { createSecretStore } from '@main/accounts/secrets'
import { createSyncManager } from '@main/sync/manager'
import { createFsAttachmentStore } from '@main/sync/bodies'
import { IpcChannel, type DownloadResult, type PickedAttachment } from '@shared/ipc'
import { buildPrintDocument } from '@shared/print-document'
import { fileLogger as logger } from './log-sink'
import { applyPendingRestore, defaultFs as restoreFs, stageRestore } from './restore'
import { createAiService } from '@main/ai/service'
import { registerAiHandlers } from '@main/ai/ipc'
import { secureWebPreferences } from '@main/security/webPreferences'
import { installNavigationGuards } from '@main/security/navigation'
import { installContentSecurityPolicy } from '@main/security/csp'
import { initDatabase, closeDatabase, DB_FILENAME } from '@main/db'
import { runBackup } from '@main/backup'
import { createDao } from '@main/db/dao'
import icon from '../../resources/icon.png?asset'

/**
 * The integration host (#43), held at module scope so the shutdown handler below can reach it —
 * its views are children of the window but not owned by it, so nothing tears them down implicitly.
 */
let integrationHost: IntegrationHost | undefined

/**
 * The system tray (#93), held at module scope so the garbage collector can't eat it — a Tray
 * with no strong reference vanishes from the OS tray area within seconds.
 */
let tray: Tray | undefined

/**
 * Close-to-tray (#280): when set (from the sidebar toggle), the main window's close hides it
 * instead of quitting. A real quit — menu Quit, `app.quit()` — sets `quitting` first and is
 * never intercepted.
 */
let closeToTray = false
let quitting = false

/** Create the tray icon (#93): left-click shows and focuses the window; menu is Show + Quit.
 *  Deliberately conservative — minimize-to-tray on close would be a settings decision and is
 *  NOT changed here: closing still quits (Windows/Linux) or stays (macOS), as before. */
function createTray(): void {
  tray = new Tray(icon)
  tray.setToolTip('Nuvora')
  const show = (): void => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) {
      createWindow()
      return
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Nuvora', click: show },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ])
  )
  // Left-click behavior: Windows shows the context menu on click by default with
  // setContextMenu; a click handler gives macOS/Linux the show affordance too.
  tray.on('click', show)
}

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js'))
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  // #280: with close-to-tray, a window close hides it — the tray's Show brings it back.
  // Real quits set `quitting` via before-quit and pass straight through.
  mainWindow.on('close', (event) => {
    if (closeToTray && !quitting) {
      event.preventDefault()
      mainWindow.hide()
    }
  })

  // Block in-app navigation away from the app origin and deny popup windows (#10).
  installNavigationGuards(mainWindow.webContents)

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
// #62: E2E hook — redirect userData to a throwaway dir BEFORE anything reads it (the DB,
// the logs sink, safeStorage). Playwright sets this per test instance; production never does.
if (process.env['NUVORA_E2E_USER_DATA']) {
  app.setPath('userData', process.env['NUVORA_E2E_USER_DATA'])
}

app.whenReady().then(() => {
  // Dev-only: pull the gitignored `.env` into process.env so the OAuth flow (#21)
  // sees GOOGLE_OAUTH_CLIENT_ID under `npm run dev`. Node auto-loads nothing. A
  // packaged build can't read `.env` (excluded from the bundle), so it falls back to
  // the client baked in at compile time (#131, `bundled-config.ts`). ponytail: stdlib
  // loadEnvFile, no dotenv dep.
  if (is.dev) {
    try {
      process.loadEnvFile()
    } catch {
      // No local .env (or unreadable) — OAuth just stays unconfigured until the env is set.
    }
  }

  // #59: file logging + global handlers. The sink goes to userData/logs; rotation is
  // size-based (1 MB × 3 backups). unhandledRejection logs and continues (the queue and
  // sweeps self-heal); an uncaughtException logs and stays alive too — Electron's default
  // dialog is replaced by a logged, survivable failure, and the outbox/persistence model
  // means a wedged operation simply retries on the next sweep.
  logger.setSink(join(app.getPath('userData'), 'logs'))
  process.on('unhandledRejection', (reason) => {
    logger.error('[process] unhandled rejection', reason)
  })
  process.on('uncaughtException', (error) => {
    logger.error('[process] uncaught exception', error)
  })

  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')

  // Apply the baseline Content-Security-Policy to all renderer responses (#10).
  installContentSecurityPolicy(session.defaultSession, is.dev)

  // #94: apply a staged backup restore BEFORE the database opens — replacing a live
  // SQLite file is how you corrupt a store. Failures log and boot normally (the safety
  // copies keep the previous state reversible).
  const restored = applyPendingRestore(restoreFs, app.getPath('userData'))
  if (!restored.ok) logger.error(`[restore] ${restored.message}`)
  else if (restored.safetyDir)
    logger.info(`[restore] applied; previous store kept at ${restored.safetyDir}`)

  // Open the local SQLite engine in the main process (#11). Schema/DAO are #17/#18.
  const dao = createDao(initDatabase())

  // One shared secret store for onboarding (writes) and the sync manager (reads for
  // XOAUTH2/password), so the keychain-unavailable in-memory fallback tier is shared.
  const secretStore = createSecretStore(dao.secrets)
  // Attachment bytes + fetched bodies live under userData (#80); the on-open body fetch (#29)
  // writes attachment files here, and the download handler copies them out to a chosen path.
  const attachmentStore = createFsAttachmentStore(app.getPath('userData'))
  // The live initial-sync driver (#82): auto-started per account on add, streaming
  // progress to whatever window is open. Also serves the reading pane's on-open body fetch (#29).
  const syncManager = createSyncManager({
    dao,
    store: secretStore,
    attachmentStore,
    getWindow: () => BrowserWindow.getAllWindows()[0] ?? null,
    // #38: the rule engine is built *after* the action services, which are built after this
    // manager — but the manager must call into it when mail arrives. The closure resolves
    // `mailRules` at call time (a finished sweep), long after wiring completes, so the cycle
    // costs nothing but this indirection.
    onNewMessages: (ids) => mailRules.applyToMessages(ids)
  })
  // Offline outbox (#31, #32): every send — and every read/star flag change — is persisted here
  // first, then delivered and replayed with backoff, so it never dies with a dropped connection.
  // SMTP sends use the module's own transport; flag STOREs go through the sync manager's IMAP pool.
  const outbox = createOutbox({
    dao,
    store: secretStore,
    applyFlags: syncManager.applyFlags,
    applyLabels: syncManager.applyLabels,
    applyMove: syncManager.applyMove,
    emit: (counts) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.OutboxChanged, counts)
    }
  })
  // Read/star flag actions (#32): optimistic local write + `mail:flags` push + a queued IMAP STORE
  // through the outbox. Drives both `mail:setFlags` and the mark-read-on-open below.
  const mailFlags = createMailFlags({
    dao,
    outbox,
    emit: (event) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.MailFlags, event)
    }
  })
  // Gmail label actions (#35): optimistic `message_labels` write + `mail:labels` push + a queued
  // X-GM-LABELS STORE through the outbox. Drives `mail:setLabel` (add/remove a label chip).
  const mailLabels = createMailLabels({
    dao,
    outbox,
    emit: (event) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.MailLabels, event)
    }
  })
  // Move actions (#32): optimistic local drop + `mail:removed` push + a queued IMAP move through the
  // outbox. Drives `mail:move` (delete/archive by role) and `mail:moveToFolder` (any folder, incl.
  // cross-account). The cross-account copy-then-delete runs inside the manager's injected `applyMove`.
  const mailMoves = createMailMoves({
    dao,
    outbox,
    emit: (event) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.MailRemoved, event)
    }
  })
  // Folder actions (#35): create/rename/delete a mailbox on the server (direct, not queued) and
  // mirror it into the local `folders` table. The IMAP lives on the sync manager (connection pool);
  // this service owns the server-first ordering + local mirror. No push — the renderer refetches
  // `mail:accounts` to pick up the changed folder list.
  const mailFolders = createMailFolders({ dao, manager: syncManager })
  // Inbox rules (#38): matching lives in `rules.ts`; this only decides which existing action to
  // call, so a rule inherits each one's optimistic write, renderer push and offline replay.
  const mailRules = createRuleRunner({
    dao,
    setFlags: mailFlags.setFlags,
    moveToFolder: mailMoves.moveToFolder,
    moveToRole: mailMoves.moveToRole,
    setLabel: mailLabels.setLabel
  })
  // Snooze (#36): hide a message from the inbox until a chosen time, then bring it back. Local-only
  // — IMAP has no snooze, so this is the one mail action that never touches the outbox. A snooze
  // reuses the `mail:removed` push (the row leaves the feed exactly as a delete/archive would); the
  // return pushes `mail:unsnoozed` and raises an OS notification.
  const mailSnooze = createMailSnooze({
    dao,
    emitRemoved: (event) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.MailRemoved, event)
    },
    emitUnsnoozed: (event) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.MailUnsnoozed, event)
    },
    // Injected so the service stays Electron-free; silently skipped where the OS has no
    // notification support rather than failing the return.
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show()
    }
  })

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Register the typed request/response IPC handlers (@shared/ipc contract).
  registerIpcHandlers(ipcMain)
  // Unified-inbox reads (#28): the renderer's sidebar + message list pull through these.
  registerMailHandlers(ipcMain, { dao })
  // Reading pane (#29): on-open body fetch + attachment download. The save step is the one bit
  // that needs Electron's dialog + fs, injected here so the handler itself stays testable.
  const saveAttachment: SaveAttachment = async (defaultName, sourcePath) => {
    const win = BrowserWindow.getAllWindows()[0]
    const result = win
      ? await dialog.showSaveDialog(win, { defaultPath: defaultName })
      : await dialog.showSaveDialog({ defaultPath: defaultName })
    if (result.canceled || !result.filePath) return { saved: false }
    await copyFile(sourcePath, result.filePath)
    return { saved: true, path: result.filePath }
  }
  // Inline attachment preview (#34): read the stored bytes back off disk. Errors (missing file,
  // permissions) collapse to null so the handler returns "no preview" rather than throwing.
  const readAttachment: ReadAttachment = async (sourcePath) => {
    try {
      return await readFile(sourcePath)
    } catch {
      return null
    }
  }
  // #230: the export dialog — same shape as the attachment save, but the bytes come from the
  // manager's raw fetch, so they're written out directly instead of copied from a stored file.
  const saveRaw = async (name: string, bytes: Buffer): Promise<DownloadResult> => {
    const win = BrowserWindow.getAllWindows()[0]
    const result = win
      ? await dialog.showSaveDialog(win, { defaultPath: name })
      : await dialog.showSaveDialog({ defaultPath: name })
    if (result.canceled || !result.filePath) return { saved: false }
    await writeFile(result.filePath, bytes)
    return { saved: true, path: result.filePath }
  }
  registerMessageHandlers(ipcMain, {
    dao,
    fetchBody: syncManager.fetchBody,
    fetchRawSource: syncManager.fetchRawSource,
    fetchReplyContext: syncManager.fetchReplyContext,
    setFlags: mailFlags.setFlags,
    setLabel: mailLabels.setLabel,
    move: mailMoves.moveToRole,
    moveToFolder: mailMoves.moveToFolder,
    snooze: (messageId, until) =>
      until == null ? mailSnooze.unsnooze(messageId) : mailSnooze.snooze(messageId, until),
    saveAttachment,
    readAttachment,
    saveRaw,
    // #275: a hidden sandboxed window renders the same document the reading pane shows
    // (buildPrintDocument — one source of truth, images allowed: printing is an explicit
    // user act on an already-fetched body), then opens the system print dialog.
    printWindow: async (messageId) => {
      try {
        await syncManager.fetchBody(messageId)
      } catch (error) {
        console.error(`[mail] body fetch for print ${messageId} failed:`, error)
      }
      const msg = dao.messages.get(messageId)
      if (!msg) return { printed: false }
      const html = buildPrintDocument({ html: msg.body_html, text: msg.body_text })

      const win = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      try {
        await win.loadURL('about:blank')
        // document.write keeps the HTML out of a data: URL (no size limit for big mails).
        await win.webContents.executeJavaScript(
          `document.open(); document.write(${JSON.stringify(html)}); document.close();`
        )
        return await new Promise<{ printed: boolean }>((resolve) => {
          win.webContents.print({}, (done) => {
            win.destroy()
            resolve({ printed: done })
          })
        })
      } catch (error) {
        console.error('[mail] print failed:', error)
        win.destroy()
        return { printed: false }
      }
    }
  })
  // Compose/send (#157): send a composed message via SMTP (#156) and let the user attach files.
  // The picker is the one bit that needs Electron's dialog + fs, injected so the handler stays
  // testable. Multi-select; a size stat failure is non-fatal (null size, still attachable).
  const pickAttachments = async (): Promise<PickedAttachment[]> => {
    const win = BrowserWindow.getAllWindows()[0]
    const options: OpenDialogOptions = { properties: ['openFile', 'multiSelections'] }
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return []
    return Promise.all(
      result.filePaths.map(async (path) => ({
        path,
        filename: basename(path),
        size: await stat(path).then(
          (s) => s.size,
          () => null
        )
      }))
    )
  }
  registerSendHandlers(ipcMain, {
    // #31: sends go through the offline outbox (persist → deliver → replay), not straight to SMTP.
    send: outbox.enqueueAndSend,
    pickAttachments,
    // Drafts (#159): the IMAP APPEND / expunge live on the sync manager (it owns the connection pool).
    saveDraft: syncManager.saveDraft,
    deleteDraft: syncManager.deleteDraft,
    // Send later (#37): the outbox owns the schedule too — a scheduled row is the same persisted
    // queue entry an offline send produces, just held back until its time.
    scheduleSend: outbox.scheduleSend,
    listScheduled: outbox.listScheduled,
    cancelScheduled: outbox.cancelScheduled
  })
  // Folder CRUD (#35): create/rename/delete a mailbox — the sidebar's folder-management surface.
  registerFolderHandlers(ipcMain, mailFolders)
  // Rule CRUD (#38): the filter builder's surface. Pure DAO + JSON shaping — applying a rule to
  // mail is a separate slice, and reuses the flag/move/label services rather than adding actions.
  registerRuleHandlers(ipcMain, { dao, runOverInbox: mailRules.runOverInbox })
  // Signature CRUD (#39): pure DAO shaping. The composer assembles the multipart body itself —
  // the signature's HTML is the only markup a message carries.
  registerSignatureHandlers(ipcMain, { dao })
  // Contacts + groups (#40): auto-collected during sync, edited here, and the composer's address
  // completion. Frequency and last-seen are derived from stored mail, never counted.
  registerContactHandlers(ipcMain, { dao })
  // Integrations (#43): third-party web apps embedded beside the mail UI, each in its own session
  // partition with permissions default-denied. A built-in that fails its own contract is dropped
  // rather than shipped broken — a user-editable catalog is #44.
  // #44: the catalog seeds the built-ins into the database on first run and owns which apps are
  // enabled from then on. Both the host and the handlers read it per call, so adding or disabling
  // an app takes effect without a restart.
  // Google services (#45): Calendar and Drive need scopes beyond the mail sign-in, asked for on
  // first use rather than at sign-in, and stored beside the mail credential.
  registerGoogleHandlers(ipcMain, {
    google: createGoogleService({ dao, store: secretStore }),
    // A Drive file becomes an ordinary attachment by landing on disk first (#157 takes a path).
    // Under the app's temp dir so the OS reclaims it — the copy is a staging step, not a download
    // the user asked to keep.
    saveTemp: async (filename, bytes) => {
      const dir = join(app.getPath('temp'), 'nuvora-drive')
      await mkdir(dir, { recursive: true })
      // Prefix with a timestamp so two files of the same name in one session don't collide, and
      // strip any path separators a Drive name might carry.
      const safe = basename(filename).replace(/[\\/]/g, '_')
      const path = join(dir, `${Date.now()}-${safe}`)
      await writeFile(path, bytes)
      return path
    }
  })

  const catalog = createCatalog(dao)
  integrationHost = createIntegrationHost({
    getWindow: () => BrowserWindow.getAllWindows()[0] ?? null,
    getIntegrations: () => catalog.enabled(),
    // #46: an embedded app's unread badge (read off its page title) pushes to the sidebar.
    onBadge: (id, count) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) emitToWindow(win, IpcChannel.IntegrationBadge, { id, count })
    }
  })
  registerIntegrationHandlers(ipcMain, {
    host: integrationHost,
    catalog,
    getIntegrations: () => catalog.enabled()
  })
  // Calendar (#50): the local, writable calendar — hand-made events plus imports of
  // iCal invitations from the mail. An RSVP is composed here and queued as an ordinary
  // outbox message (an answer written offline still goes out on reconnect), and
  // one-shot reminders sweep on the shared 30-second tick below, snooze-style.
  const calendarService = createCalendarService({
    dao,
    sendReply: (accountId, message) => {
      void outbox.enqueueAndSend(accountId, message)
    }
  })
  const calendarReminders = createCalendarReminders({
    dao,
    // Injected so the scheduler stays Electron-free; skipped where the OS has no support.
    notify: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show()
    }
  })
  registerCalendarHandlers(ipcMain, {
    dao,
    service: calendarService,
    fetchBody: syncManager.fetchBody,
    // Same materialize-first read the #34 preview handler injects — an .ics that
    // hasn't landed on disk yet fetches its message body first.
    readAttachment
  })
  // #280: the sidebar's close-behavior toggle drives this flag; the default stays 'quit'.
  handleIpc(ipcMain, IpcChannel.ShellSetCloseBehavior, ({ close }) => {
    closeToTray = close === 'tray'
  })

  // #94: stage a backup restore into restore-pending/ and quit — the next launch applies
  // it before the database opens. The dialog is the injected seam (like backup's).
  handleIpc(ipcMain, IpcChannel.RestoreStart, async () => {
    const win = BrowserWindow.getAllWindows()[0]
    const options: OpenDialogOptions = {
      title: 'Choose the backup folder to restore',
      properties: ['openDirectory']
    }
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: true, staged: false }
    }
    const result = stageRestore(restoreFs, {
      userData: app.getPath('userData'),
      backupDir: picked.filePaths[0]
    })
    if (result.ok) {
      logger.info(`[restore] staged from ${picked.filePaths[0]}; quitting to apply`)
      // A real quit: before-quit stands down the close-to-tray interception (#280).
      app.quit()
    }
    return result.ok ? { ok: true, staged: true } : { ok: false, message: result.message }
  })

  // #97: open a message in its own window — the same renderer, hash-routed to a standalone
  // reading view. Same security posture as the main window; close-to-tray deliberately
  // applies only to the MAIN window (a message window's close is a plain close).
  const openMessageWindows = new Set<BrowserWindow>()
  handleIpc(ipcMain, IpcChannel.ShellOpenMessageWindow, ({ messageId }) => {
    const win = new BrowserWindow({
      width: 720,
      height: 800,
      show: false,
      autoHideMenuBar: true,
      webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js'))
    })
    openMessageWindows.add(win)
    win.on('closed', () => openMessageWindows.delete(win))
    installNavigationGuards(win.webContents)
    win.on('ready-to-show', () => win.show())
    void (
      is.dev && process.env['ELECTRON_RENDERER_URL']
        ? win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#message=${messageId}`)
        : win.loadFile(join(__dirname, '../renderer/index.html'), { hash: `message=${messageId}` })
    ).catch((e) => console.error('[mail] message window load failed:', e))
  })

  // Cancel an in-flight initial sync (#82) — the checkpoint keeps partial state resumable.
  handleIpc(ipcMain, IpcChannel.SyncCancel, ({ accountId }) => ({
    cancelled: syncManager.cancel(accountId)
  }))
  // .eml import (#95/#234): the file picking + reading live here (the dialog seam, like every
  // other filesystem boundary); the import service owns parsing, storage and threading.
  handleIpc(ipcMain, IpcChannel.MailImportEml, async (req) => {
    const win = BrowserWindow.getAllWindows()[0]
    const options: OpenDialogOptions = {
      title: 'Choose .eml, .mbox or .vcf files to import',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Mail and contacts', extensions: ['eml', 'mbox', 'vcf'] }]
    }
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: true, imported: 0, skipped: 0, folderId: 0 }
    }
    // An .mbox holds many messages in one file — split it into .eml chunks first (#95).
    const raw = await Promise.all(
      picked.filePaths.map(async (path) => ({
        name: basename(path),
        bytes: await readFile(path)
      }))
    )
    // .vcf files are contacts, not mail: they upsert into the account's address book
    // and ride the same result shape (#95).
    const mailFiles = raw
      .filter((f) => !f.name.toLowerCase().endsWith('.vcf'))
      .flatMap((f) => (f.name.toLowerCase().endsWith('.mbox') ? splitMbox(f.bytes) : [f]))
    const vcfFiles = raw.filter((f) => f.name.toLowerCase().endsWith('.vcf'))
    const mailResult = importEmlFiles({ dao, attachmentStore }, req.accountId, mailFiles)
    let importedContacts = 0
    for (const f of vcfFiles) {
      importedContacts += importVcfContacts(dao, req.accountId, f.bytes).imported
    }
    return { ...mailResult, importedContacts: vcfFiles.length > 0 ? importedContacts : undefined }
  })
  // Local backup (#94): copy the DB + the attachment tree into a folder the user picks. The
  // dialog is the injected bit (like every other filesystem seam); failures are data (#227).
  handleIpc(ipcMain, IpcChannel.BackupRun, async () => {
    const win = BrowserWindow.getAllWindows()[0]
    const options: OpenDialogOptions = {
      title: 'Choose a folder for the backup',
      properties: ['openDirectory', 'createDirectory']
    }
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (picked.canceled || picked.filePaths.length === 0) {
      return { ok: false, message: 'Backup cancelled.' }
    }
    const userData = app.getPath('userData')
    return runBackup({
      source: {
        dbPath: join(userData, DB_FILENAME),
        attachmentsDir: join(userData, 'attachments')
      },
      targetDir: picked.filePaths[0]
    })
  })
  // #86: re-arm the IMAP-IDLE push watchers when connectivity likely changed under a live
  // socket — OS wake (a slept socket stays half-open with no clean 'close') and network restore
  // (the renderer forwards its 'online' transition). Both just drop the stale IDLE connection and
  // reconnect now, instead of waiting out a backoff or a dead socket's slow TCP timeout.
  // ponytail: not debounced — a wake that also fires 'online' re-arms twice (harmless: the first
  // reconnect is aborted and superseded). Coalesce on a short timer only if that ever churns.
  // #31: connectivity restored also replays the outbox — a queued send retries at once (backoff
  // reset) instead of waiting out its exponential wait, mirroring the push re-arm above.
  // #36: a slept machine doesn't run the snooze interval, so mail due during sleep returns on
  // wake instead of waiting out the next tick.
  powerMonitor.on('resume', () => {
    syncManager.rearmWatchers()
    void outbox.drain({ resetBackoff: true })
    mailSnooze.sweep()
    calendarReminders.sweep() // #50: reminders due during sleep fire on wake, not a tick later
    void outbox.sweepScheduled() // #37: a send due during sleep goes out on wake, not a tick later
  })
  handleIpc(ipcMain, IpcChannel.NetworkChanged, ({ online }) => {
    if (online) {
      syncManager.rearmWatchers()
      void outbox.drain({ resetBackoff: true })
    }
    return { rearmed: online }
  })
  // Replay any mail left queued from a previous session (#31) once the app is up.
  void outbox.drain()
  // Snooze scheduler (#36). The first sweep catches everything that came due while the app was
  // closed — the inbox feed hides a row until its `snooze_until` is cleared, so a message with no
  // sweep behind it would stay hidden past its time.
  // ponytail: a flat 30s poll instead of a timer armed at the next due moment — one line, and the
  // worst case is a message returning up to 30s late. Arm a per-due timer only if that ever matters.
  // #37 rides the same tick: a scheduled send is released the same way a snoozed message returns,
  // and both catch up at startup on whatever came due while the app was closed.
  // #50 rides it too: a due event reminder fires (once — `reminded` guards repeats).
  const sweepTimers = (): void => {
    mailSnooze.sweep()
    void outbox.sweepScheduled()
    calendarReminders.sweep()
  }
  sweepTimers()
  setInterval(sweepTimers, 30_000)
  // AI (#51/#52): summaries and reply drafts. The config comes from the environment
  // (AI_PROVIDER + provider key + model); without it the service reports unavailable
  // and the UI hides the affordances — the key never crosses to the renderer.
  const aiService = createAiService({ dao, env: process.env })
  registerAiHandlers(ipcMain, aiService)
  // Onboarding: autoconfig, connection probe, add-account (#20/#90); on add, auto-starts the
  // initial sync (#82) and begins IMAP-IDLE push (#85) so later mail arrives without re-syncing.
  // ponytail: watch here (the one sync trigger) — resuming watch for pre-existing accounts on
  // launch pairs with a startup sweep that doesn't exist yet (#82 also only runs on add).
  registerAccountHandlers(ipcMain, {
    dao,
    storeSecret: secretStore.set,
    startSync: (accountId: number): void => {
      syncManager.start(accountId)
      syncManager.watch(accountId)
    }
  })

  createWindow()
  createTray()

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// A real quit is starting — the window's close interception must stand down (#280).
app.on('before-quit', () => {
  quitting = true
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  // #43: embedded integration views are children of the window but not owned by it, so their
  // renderer processes would outlive it. Tear them down explicitly — including on macOS, where
  // the app itself stays running.
  integrationHost?.destroyAll()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// Release the SQLite connection before the process exits (no leaked handle).
app.on('will-quit', () => {
  closeDatabase()
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
