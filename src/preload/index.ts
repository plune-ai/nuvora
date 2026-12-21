import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import {
  IpcChannel,
  IpcEventChannels,
  parseIpcError,
  type AppInfo,
  type IpcEventMap,
  type IpcRequestMap,
  type LaneId,
  type MailNewEvent
} from '@shared/ipc'
import type { NuvoraApi } from './index.d'

/**
 * Typed `invoke`: sends a request on `channel` and awaits its response, both typed
 * from {@link IpcRequestMap} (so a channel/payload mismatch is a compile error). A
 * rejected call — a handler that threw — is decoded back into the uniform
 * {@link IpcError} envelope and re-thrown, so callers always catch that one shape.
 */
async function invokeIpc<C extends keyof IpcRequestMap>(
  channel: C,
  request: IpcRequestMap[C]['request']
): Promise<IpcRequestMap[C]['response']> {
  try {
    return (await ipcRenderer.invoke(channel, request)) as IpcRequestMap[C]['response']
  } catch (reason) {
    throw parseIpcError(reason)
  }
}

// Push channels the renderer is allowed to subscribe to. A single generic `on` is
// convenient, but the preload is a trust boundary — so we refuse any channel that
// isn't a known event channel (never a request/response or arbitrary IPC channel).
const eventChannels = new Set<string>(IpcEventChannels)

/** Subscribe to a typed push channel; returns an unsubscribe fn (no leaked listeners). */
function subscribe<C extends keyof IpcEventMap>(
  channel: C,
  listener: (payload: IpcEventMap[C]) => void
): () => void {
  if (!eventChannels.has(channel)) {
    // Typed callers can't reach here — a bad channel means a forgotten `IpcEventChannels`
    // entry or a non-TS caller. Refuse to wire it, but make the silent no-op visible.
    console.warn(`[ipc] refusing subscription to non-event channel: ${channel}`)
    return () => {}
  }
  const handler = (_event: IpcRendererEvent, payload: IpcEventMap[C]): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

// The only sanctioned surface the renderer may touch — a thin, typed bridge over
// the shared IPC contract. Request/response goes through `invokeIpc`; push events are
// exposed as subscriptions that hand back an unsubscribe fn, so the renderer never
// leaks `ipcRenderer` listeners.
// Typed as the public surface the renderer compiles against (src/preload/index.d.ts): a method
// added to the bridge without its declaration — or the reverse — is now a compile error, not a
// silent d.ts drift that surfaces as `window.mailAPI.x is not a function` in production.
const mailAPI: NuvoraApi = {
  /** Request/response: fetch static app/runtime facts from main. */
  getInfo: (): Promise<AppInfo> => invokeIpc(IpcChannel.GetInfo, undefined),

  /** Guess IMAP/SMTP settings for an email domain (#90). */
  autoconfigAccount: (email: string) => invokeIpc(IpcChannel.AccountAutoconfig, { email }),

  /** Probe IMAP + SMTP login with the entered credentials (#20). */
  testConnection: (input: IpcRequestMap['account:testConnection']['request']) =>
    invokeIpc(IpcChannel.AccountTestConnection, input),

  /** Persist a validated manual account (#20). */
  addAccount: (input: IpcRequestMap['account:add']['request']) =>
    invokeIpc(IpcChannel.AccountAdd, input),

  /** Run the Google OAuth2 sign-in flow (system browser) and add the account (#21). */
  startGoogleOAuth: () => invokeIpc(IpcChannel.AccountStartOauth, { provider: 'google' }),

  /** Run the Microsoft OAuth2 sign-in flow (system browser) and add the account (#22). */
  startMicrosoftOAuth: () => invokeIpc(IpcChannel.AccountStartOauth, { provider: 'microsoft' }),

  /** Unified inbox feed; pass an accountId to scope it to one account, omit for all (#28). */
  listInbox: (accountId?: number) => invokeIpc(IpcChannel.MailListInbox, { accountId }),

  /** Accounts + folders + unread counts for the sidebar (#28). */
  listAccounts: () => invokeIpc(IpcChannel.MailAccounts, undefined),

  /** A thread's messages (headers, newest first) for the reading pane (#29). */
  getThread: (messageId: number) => invokeIpc(IpcChannel.MailThread, { messageId }),

  /** A message's body + attachments, live-fetched on demand when it is opened (#29). */
  getMessageBody: (messageId: number) => invokeIpc(IpcChannel.MailMessageBody, { messageId }),

  /** Reply/forward addressing + threading + quoted body for a message; null if it's gone (#158). */
  getReplyContext: (messageId: number) => invokeIpc(IpcChannel.MailReplyContext, { messageId }),

  /** Save an attachment to a user-chosen path; resolves with where it landed or a cancel (#29). */
  downloadAttachment: (attachmentId: number) =>
    invokeIpc(IpcChannel.MailDownloadAttachment, { attachmentId }),
  /** An attachment's bytes as a data: URL for inline preview; null when not previewable (#34). */
  attachmentBytes: (attachmentId: number) =>
    invokeIpc(IpcChannel.MailAttachmentBytes, { attachmentId }),

  /** Send a composed message via SMTP for the given account; resolves with a typed outcome (#157). */
  sendMessage: (accountId: number, message: IpcRequestMap['mail:send']['request']['message']) =>
    invokeIpc(IpcChannel.MailSend, { accountId, message }),

  /** Open a native file picker for attachments; resolves with the chosen files (or empty) (#157). */
  pickAttachments: () => invokeIpc(IpcChannel.MailPickAttachments, undefined),

  /** Save a composed message as an IMAP draft for the given account (#159). */
  saveDraft: (accountId: number, message: IpcRequestMap['mail:saveDraft']['request']['message']) =>
    invokeIpc(IpcChannel.MailSaveDraft, { accountId, message }),

  /** Delete a stored draft — server expunge + local remove (#159). */
  deleteDraft: (messageId: number) => invokeIpc(IpcChannel.MailDeleteDraft, { messageId }),

  /** Queue a composed message for delivery at `sendAt` (epoch ms) instead of now (#37). */
  scheduleSend: (
    accountId: number,
    message: IpcRequestMap['mail:scheduleSend']['request']['message'],
    sendAt: number
  ) => invokeIpc(IpcChannel.MailScheduleSend, { accountId, message, sendAt }),

  /** Messages waiting to be sent, soonest first (#37). */
  listScheduled: () => invokeIpc(IpcChannel.MailListScheduled, undefined),

  /** Cancel a scheduled message; resolves with its content (to reopen in the composer) or null (#37). */
  cancelScheduled: (id: number) => invokeIpc(IpcChannel.MailCancelScheduled, { id }),

  /** The drafts feed (Drafts-folder messages across accounts) for the sidebar's "Drafts" entry (#159). */
  listDrafts: () => invokeIpc(IpcChannel.MailListDrafts, undefined),

  /** The label feed (messages carrying a Gmail label, across folders) for a sidebar label entry (#35). */
  listByLabel: (labelId: number) => invokeIpc(IpcChannel.MailListByLabel, { labelId }),

  /** One folder's contents, newest first, for a sidebar folder entry (#217). */
  listFolder: (folderId: number) => invokeIpc(IpcChannel.MailListFolder, { folderId }),

  /** One smart lane's feed; pass an accountId to scope it to one account, omit for all. */
  listLane: (lane: LaneId, accountId?: number) =>
    invokeIpc(IpcChannel.MailListLane, { lane, accountId }),

  /** Unread count per smart lane, for the sidebar badges. */
  laneCounts: () => invokeIpc(IpcChannel.MailLaneCounts, undefined),

  /** Full-text search across all stored mail, with optional filters (FTS5, #33). */
  search: (query: string, filters?: IpcRequestMap['mail:search']['request']['filters']) =>
    invokeIpc(IpcChannel.MailSearch, { query, filters }),

  /** Full-text search over attachment filename + MIME type, with optional filters (FTS5, #34). */
  searchAttachments: (
    query: string,
    filters?: IpcRequestMap['mail:searchAttachments']['request']['filters']
  ) => invokeIpc(IpcChannel.MailSearchAttachments, { query, filters }),

  /** Set a message's read/star flags (#32); optimistic — resolves once main has queued the change. */
  setFlags: (messageId: number, changes: IpcRequestMap['mail:setFlags']['request']['changes']) =>
    invokeIpc(IpcChannel.MailSetFlags, { messageId, changes }),

  /** Add/remove a Gmail label on a message (#35); optimistic — resolves once main has queued the STORE. */
  setLabel: (messageId: number, name: string, op: 'add' | 'remove') =>
    invokeIpc(IpcChannel.MailSetLabel, { messageId, name, op }),

  /** Hide a message from the inbox until `until` (epoch ms), or bring it back now with `null` (#36). */
  snooze: (messageId: number, until: number | null) =>
    invokeIpc(IpcChannel.MailSnooze, { messageId, until }),

  /** The snoozed feed — messages waiting to return, soonest first (#36). */
  listSnoozed: () => invokeIpc(IpcChannel.MailListSnoozed, undefined),

  /** Delete (→ Trash) or archive a message (#32); optimistic — resolves once main has queued the move. */
  move: (messageId: number, target: IpcRequestMap['mail:move']['request']['target']) =>
    invokeIpc(IpcChannel.MailMove, { messageId, target }),

  /** Move a message to any folder — same account or cross-account (#32); optimistic, resolves once queued. */
  moveToFolder: (messageId: number, folderId: number) =>
    invokeIpc(IpcChannel.MailMoveToFolder, { messageId, folderId }),

  /** Every inbox rule, in evaluation order (#38). */
  listRules: () => invokeIpc(IpcChannel.RulesList, undefined),

  /** Create an inbox rule; it appends to the end of the evaluation order (#38). */
  createRule: (rule: IpcRequestMap['rules:create']['request']['rule']) =>
    invokeIpc(IpcChannel.RulesCreate, { rule }),

  /** Patch a rule — only the fields present are touched (#38); resolves null for an unknown id. */
  updateRule: (id: number, patch: IpcRequestMap['rules:update']['request']['patch']) =>
    invokeIpc(IpcChannel.RulesUpdate, { id, patch }),

  /** Delete an inbox rule (#38). */
  deleteRule: (id: number) => invokeIpc(IpcChannel.RulesDelete, { id }),

  /** Run the rules over existing inbox mail — all accounts, or one (#38). */
  runRules: (accountId?: number) => invokeIpc(IpcChannel.RulesRun, { accountId }),

  /** The integrations available to embed beside the mail UI (#43). */
  listIntegrations: () => invokeIpc(IpcChannel.IntegrationsList, undefined),

  /** Show an integration in the given panel bounds, loading it on first use (#43). */
  showIntegration: (id: string, bounds: IpcRequestMap['integration:show']['request']['bounds']) =>
    invokeIpc(IpcChannel.IntegrationsShow, { id, bounds }),

  /** Hide the visible integration without unloading it (#43). */
  hideIntegration: () => invokeIpc(IpcChannel.IntegrationsHide, undefined),

  /** Move/resize the visible integration as its panel changes (#43). */
  setIntegrationBounds: (bounds: IpcRequestMap['integration:setBounds']['request']['bounds']) =>
    invokeIpc(IpcChannel.IntegrationsSetBounds, { bounds }),

  /** Unload an integration completely, freeing its process (#43). */
  unloadIntegration: (id: string) => invokeIpc(IpcChannel.IntegrationsUnload, { id }),

  /** Which Google services this account has granted (#45). */
  googleGrants: (accountId: number) => invokeIpc(IpcChannel.GoogleGrants, { accountId }),

  /** Run consent for a Google service on an account (#45). */
  connectGoogle: (accountId: number, service: string) =>
    invokeIpc(IpcChannel.GoogleConnect, { accountId, service }),

  /** Forget a Google service grant, keeping the mailbox signed in (#45). */
  disconnectGoogle: (accountId: number, service: string) =>
    invokeIpc(IpcChannel.GoogleDisconnect, { accountId, service }),

  /** The account's calendar events in a window (#45). */
  googleCalendarEvents: (accountId: number, timeMin: number, timeMax: number) =>
    invokeIpc(IpcChannel.GoogleCalendarEvents, { accountId, timeMin, timeMax }),

  /** Search the account's Drive files (#45). */
  googleDriveFiles: (accountId: number, query?: string) =>
    invokeIpc(IpcChannel.GoogleDriveFiles, { accountId, query }),

  /** Download a Drive file so the composer can attach it (#45). */
  googleDriveAttach: (accountId: number, fileId: string) =>
    invokeIpc(IpcChannel.GoogleDriveAttach, { accountId, fileId }),

  /** The whole integration catalog, enabled or not (#44). */
  listIntegrationCatalog: () => invokeIpc(IpcChannel.IntegrationsCatalog, undefined),

  /** Add or edit a custom integration (#44); resolves with a typed refusal rather than throwing. */
  saveIntegration: (integration: IpcRequestMap['integration:save']['request']['integration']) =>
    invokeIpc(IpcChannel.IntegrationsSave, { integration }),

  /** Enable or disable an integration (#44); disabling also unloads it. */
  setIntegrationEnabled: (id: string, enabled: boolean) =>
    invokeIpc(IpcChannel.IntegrationsSetEnabled, { id, enabled }),

  /** Remove a custom integration (#44); a built-in is refused. */
  removeIntegration: (id: string) => invokeIpc(IpcChannel.IntegrationsRemove, { id }),

  /** Every contact with its correspondence stats and group membership (#40). */
  listContacts: () => invokeIpc(IpcChannel.ContactsList, undefined),

  /** Create or update a contact by hand (#40); resolves null when the address is blank. */
  saveContact: (contact: IpcRequestMap['contact:save']['request']['contact']) =>
    invokeIpc(IpcChannel.ContactsSave, { contact }),

  /** Delete a contact (#40). */
  deleteContact: (id: number) => invokeIpc(IpcChannel.ContactsDelete, { id }),

  /** Address-completion candidates for a recipient field, best-known first (#40). */
  completeContacts: (query: string, limit?: number) =>
    invokeIpc(IpcChannel.ContactsComplete, { query, limit }),

  /** Every contact group across accounts (#40). */
  listContactGroups: () => invokeIpc(IpcChannel.ContactGroupsList, undefined),

  /** Create a contact group; an existing name resolves to that group (#40). */
  createContactGroup: (accountId: number, name: string) =>
    invokeIpc(IpcChannel.ContactGroupsCreate, { accountId, name }),

  /** Delete a contact group; its memberships cascade (#40). */
  deleteContactGroup: (id: number) => invokeIpc(IpcChannel.ContactGroupsDelete, { id }),

  /** Add or remove a contact's membership of a group (#40). */
  setContactGroupMember: (groupId: number, contactId: number, member: boolean) =>
    invokeIpc(IpcChannel.ContactGroupsSetMember, { groupId, contactId, member }),

  /** Every signature across accounts, default first within each (#39). */
  listSignatures: () => invokeIpc(IpcChannel.SignaturesList, undefined),

  /** Create a signature for an account (#39). */
  createSignature: (signature: IpcRequestMap['signature:create']['request']['signature']) =>
    invokeIpc(IpcChannel.SignaturesCreate, { signature }),

  /** Patch a signature — only the fields present are touched (#39). */
  updateSignature: (id: number, patch: IpcRequestMap['signature:update']['request']['patch']) =>
    invokeIpc(IpcChannel.SignaturesUpdate, { id, patch }),

  /** Delete a signature (#39). */
  deleteSignature: (id: number) => invokeIpc(IpcChannel.SignaturesDelete, { id }),

  /** Create a folder on an account's server + record it locally (#35); rejects with the reason on failure. */
  createFolder: (accountId: number, name: string) =>
    invokeIpc(IpcChannel.FolderCreate, { accountId, name }),

  /** Rename a folder (by id) on its server + update the local row (#35); rejects with the reason on failure. */
  renameFolder: (folderId: number, name: string) =>
    invokeIpc(IpcChannel.FolderRename, { folderId, name }),

  /** Delete a folder (by id) on its server + drop the local row and its mail (#35); rejects on failure. */
  deleteFolder: (folderId: number) => invokeIpc(IpcChannel.FolderDelete, { folderId }),

  /** The local calendar's events overlapping the [from, to) window (#50). */
  listCalendarEvents: (from: number, to: number, accountId?: number) =>
    invokeIpc(IpcChannel.CalendarList, { from, to, accountId }),

  /** Create a local calendar event (#50). */
  createCalendarEvent: (event: IpcRequestMap['calendar:create']['request']['event']) =>
    invokeIpc(IpcChannel.CalendarCreate, { event }),

  /** Patch a local calendar event; resolves null when it's gone (#50). */
  updateCalendarEvent: (id: number, patch: IpcRequestMap['calendar:update']['request']['patch']) =>
    invokeIpc(IpcChannel.CalendarUpdate, { id, patch }),

  /** Delete a local calendar event (#50). */
  deleteCalendarEvent: (id: number) => invokeIpc(IpcChannel.CalendarDelete, { id }),

  /** Preview an .ics attachment without importing it; ok:false when it isn't a readable invitation (#50). */
  inspectInvite: (attachmentId: number) =>
    invokeIpc(IpcChannel.CalendarInspectInvite, { attachmentId }),

  /** Import an .ics attachment as a calendar event, optionally RSVP-ing on the spot (#50). */
  importInvite: (
    attachmentId: number,
    reply?: IpcRequestMap['calendar:importInvite']['request']['reply']
  ) => invokeIpc(IpcChannel.CalendarImportInvite, { attachmentId, reply }),

  /** Answer an already-imported invitation — accept / tentative / decline (#50). */
  setCalendarRsvp: (id: number, reply: IpcRequestMap['calendar:setRsvp']['request']['reply']) =>
    invokeIpc(IpcChannel.CalendarSetRsvp, { id, reply }),

  /** Copy the local store (DB + attachments) into a user-chosen folder (#94). */
  runBackup: () => invokeIpc(IpcChannel.BackupRun, undefined),

  /** Export a message's raw RFC 822 source as .eml to a user-chosen path (#230). */
  exportMessage: (messageId: number) => invokeIpc(IpcChannel.MailExportMessage, { messageId }),

  /** Print a message through the system dialog (#275). */
  printMessage: (messageId: number) => invokeIpc(IpcChannel.MailPrintMessage, { messageId }),

  /** Set what closing the window does — quit, or hide to the tray (#280). */
  setCloseBehavior: (close: 'quit' | 'tray') =>
    invokeIpc(IpcChannel.ShellSetCloseBehavior, { close }),

  /** Open a message in its own window (#97). */
  openMessageWindow: (messageId: number) =>
    invokeIpc(IpcChannel.ShellOpenMessageWindow, { messageId }),

  /** Stage a backup restore; the app quits and applies on next launch (#94). */
  startRestore: () => invokeIpc(IpcChannel.RestoreStart, undefined),

  /** AI (#51/#52): availability, a thread summary, a drafted reply. */
  aiAvailable: () => invokeIpc(IpcChannel.AiAvailable, undefined),
  aiSummarize: (messageId: number) => invokeIpc(IpcChannel.AiSummarize, { messageId }),
  aiDraftReply: (messageId: number, options?: { tone?: string; continueFrom?: string }) =>
    invokeIpc(IpcChannel.AiDraftReply, { messageId, ...options }),

  /** Import .eml files (picked natively) into the given account (#95/#234). */
  importEml: (accountId: number) => invokeIpc(IpcChannel.MailImportEml, { accountId }),

  /** Cancel an account's in-flight initial sync (#82). */
  cancelSync: (accountId: number) => invokeIpc(IpcChannel.SyncCancel, { accountId }),

  /** Report a network online/offline transition so main can re-arm push on restore (#86). */
  notifyNetworkChanged: (online: boolean) => invokeIpc(IpcChannel.NetworkChanged, { online }),

  /** Subscribe to any typed push channel; returns an unsubscribe function. */
  on: subscribe,

  /** Subscribe to new-mail push events; returns an unsubscribe function (alias of `on`). */
  onMailNew: (listener: (event: MailNewEvent) => void): (() => void) =>
    subscribe(IpcChannel.MailNew, listener)
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('mailAPI', mailAPI)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.mailAPI = mailAPI
}
