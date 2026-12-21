import { ElectronAPI } from '@electron-toolkit/preload'
import type {
  AccountSummary,
  AddAccountResult,
  AppInfo,
  AttachmentBytes,
  AutoconfigResult,
  BackupResult,
  CalendarCreateResult,
  CalendarEventDto,
  CalendarEventInput,
  CalendarEventPatch,
  CalendarRsvp,
  CalendarRsvpResult,
  CatalogIntegration,
  CatalogIntegrationInput,
  CatalogSaveResult,
  ComposedMessage,
  ConnectionTestResult,
  DownloadResult,
  GoogleAccessResult,
  GoogleAttachResult,
  GoogleDriveResult,
  GoogleCalendarResult,
  ImportInviteResult,
  InboxMessage,
  InspectInviteResult,
  IntegrationSummary,
  IpcEventMap,
  LaneCounts,
  LaneId,
  MailContact,
  MailContactGroup,
  MailContactInput,
  MailMoveTarget,
  MailNewEvent,
  MailRule,
  MailRuleInput,
  MailRuleRunResult,
  MailSignature,
  MailSignatureInput,
  ManualAccountInput,
  MessageBody,
  MessageFlagChanges,
  NetworkChangedResult,
  OAuthAccountResult,
  PanelBounds,
  PickedAttachment,
  ReplyContext,
  AttachmentSearchFilters,
  AttachmentSearchResult,
  SaveDraftResult,
  ScheduledMessage,
  ScheduleSendResult,
  SearchFilters,
  SearchResultMessage,
  SendMessageResult,
  SnoozedMessage,
  SyncCancelResult,
  ThreadView
} from '@shared/ipc'

/** Public bridge exposed on `window.mailAPI` by the preload process. */
export interface NuvoraApi {
  /** Request/response: fetch static app/runtime facts from main. */
  getInfo: () => Promise<AppInfo>
  /** Rust preview uses an explicit offline test account form, not provider sign-in. */
  offlineAccountRehearsal?: true
  refreshOfflineFixture?: () => Promise<void>
  /** Guess IMAP/SMTP settings for an email domain (#90). */
  autoconfigAccount: (email: string) => Promise<AutoconfigResult>
  /** Probe IMAP + SMTP login with the entered credentials (#20). */
  testConnection: (input: ManualAccountInput) => Promise<ConnectionTestResult>
  /** Persist a validated manual account (#20). */
  addAccount: (input: ManualAccountInput) => Promise<AddAccountResult>
  /** Run the Google OAuth2 sign-in flow (system browser) and add the account (#21). */
  startGoogleOAuth: () => Promise<OAuthAccountResult>
  /** Run the Microsoft OAuth2 sign-in flow (system browser) and add the account (#22). */
  startMicrosoftOAuth: () => Promise<OAuthAccountResult>
  /** Unified inbox feed; pass an accountId to scope it to one account, omit for all (#28). */
  listInbox: (accountId?: number) => Promise<InboxMessage[]>
  /** Accounts + folders + unread counts for the sidebar (#28). */
  listAccounts: () => Promise<AccountSummary[]>
  /** A thread's messages (headers, newest first) for the reading pane (#29). */
  getThread: (messageId: number) => Promise<ThreadView>
  /** A message's body + attachments, live-fetched on demand when it is opened (#29). */
  getMessageBody: (messageId: number) => Promise<MessageBody>
  /** Reply/forward addressing + threading + quoted body for a message; null if it's gone (#158). */
  getReplyContext: (messageId: number) => Promise<ReplyContext | null>
  /** Save an attachment to a user-chosen path; resolves with where it landed or a cancel (#29). */
  downloadAttachment: (attachmentId: number) => Promise<DownloadResult>
  /** An attachment's bytes as a data: URL for inline preview; null when not previewable (#34). */
  attachmentBytes: (attachmentId: number) => Promise<AttachmentBytes | null>
  /** Send a composed message via SMTP for the given account; resolves with a typed outcome (#157). */
  sendMessage: (accountId: number, message: ComposedMessage) => Promise<SendMessageResult>
  /** Open a native file picker for attachments; resolves with the chosen files (or empty) (#157). */
  pickAttachments: () => Promise<PickedAttachment[]>
  /** Save a composed message as an IMAP draft for the given account (#159). */
  saveDraft: (accountId: number, message: ComposedMessage) => Promise<SaveDraftResult>
  /** Rust preview only: create or update a local draft atomically, without IMAP. */
  saveLocalDraft?: (
    accountId: number,
    message: ComposedMessage,
    existingId?: number
  ) => Promise<SaveDraftResult>
  /** Rust preview only: one consistent body/envelope read from its separate draft store. */
  getLocalDraft?: (id: number) => Promise<(ComposedMessage & { accountId: number }) | null>
  /** Delete a stored draft — server expunge + local remove (#159). */
  deleteDraft: (messageId: number) => Promise<void>
  /** Queue a composed message for delivery at `sendAt` (epoch ms) instead of now (#37). */
  scheduleSend: (
    accountId: number,
    message: ComposedMessage,
    sendAt: number
  ) => Promise<ScheduleSendResult>
  /** Messages waiting to be sent, soonest first (#37). */
  listScheduled: () => Promise<ScheduledMessage[]>
  /** Cancel a scheduled message; resolves with its content (to reopen in the composer) or null (#37). */
  cancelScheduled: (id: number) => Promise<ScheduledMessage | null>
  /** The drafts feed (Drafts-folder messages across accounts) for the sidebar's "Drafts" entry (#159). */
  listDrafts: () => Promise<InboxMessage[]>
  /** The label feed (messages carrying a Gmail label, across folders) for a sidebar label entry (#35). */
  listByLabel: (labelId: number) => Promise<InboxMessage[]>
  /** One folder's contents, newest first, for a sidebar folder entry (#217). */
  listFolder: (folderId: number) => Promise<InboxMessage[]>
  /** One smart lane's feed; pass an accountId to scope it to one account, omit for all. */
  listLane: (lane: LaneId, accountId?: number) => Promise<InboxMessage[]>
  /** Unread count per smart lane, for the sidebar badges. */
  laneCounts: () => Promise<LaneCounts>
  /** Full-text search across all stored mail, with optional filters (FTS5, #33). */
  search: (query: string, filters?: SearchFilters) => Promise<SearchResultMessage[]>
  /** Full-text search over attachment filename + MIME type, with optional filters (FTS5, #34). */
  searchAttachments: (
    query: string,
    filters?: AttachmentSearchFilters
  ) => Promise<AttachmentSearchResult[]>
  /** Set a message's read/star flags (#32); optimistic — resolves once main has queued the change. */
  setFlags: (messageId: number, changes: MessageFlagChanges) => Promise<void>
  /** Add/remove a Gmail label on a message (#35); optimistic — resolves once main has queued the STORE. */
  setLabel: (messageId: number, name: string, op: 'add' | 'remove') => Promise<void>
  /** Hide a message from the inbox until `until` (epoch ms), or bring it back now with `null` (#36). */
  snooze: (messageId: number, until: number | null) => Promise<void>
  /** The snoozed feed — messages waiting to return, soonest first (#36). */
  listSnoozed: () => Promise<SnoozedMessage[]>
  /** Delete (→ Trash) or archive a message (#32); optimistic — resolves once main has queued the move. */
  move: (messageId: number, target: MailMoveTarget) => Promise<void>
  /** Move a message to any folder — same account or cross-account (#32); optimistic, resolves once queued. */
  moveToFolder: (messageId: number, folderId: number) => Promise<void>
  /** Every inbox rule, in evaluation order (#38). */
  listRules: () => Promise<MailRule[]>
  /** Create an inbox rule; it appends to the end of the evaluation order (#38). */
  createRule: (rule: MailRuleInput) => Promise<MailRule>
  /** Patch a rule — only the fields present are touched (#38); resolves null for an unknown id. */
  updateRule: (id: number, patch: Partial<MailRuleInput>) => Promise<MailRule | null>
  /** Delete an inbox rule (#38). */
  deleteRule: (id: number) => Promise<void>
  /** Run the rules over existing inbox mail — all accounts, or one (#38). */
  runRules: (accountId?: number) => Promise<MailRuleRunResult>
  /** The integrations available to embed beside the mail UI (#43). */
  listIntegrations: () => Promise<IntegrationSummary[]>
  /** Show an integration in the given panel bounds, loading it on first use (#43). */
  showIntegration: (id: string, bounds: PanelBounds) => Promise<void>
  /** Hide the visible integration without unloading it (#43). */
  hideIntegration: () => Promise<void>
  /** Move/resize the visible integration as its panel changes (#43). */
  setIntegrationBounds: (bounds: PanelBounds) => Promise<void>
  /** Unload an integration completely, freeing its process (#43). */
  unloadIntegration: (id: string) => Promise<void>
  /** Which Google services this account has granted (#45). */
  googleGrants: (accountId: number) => Promise<string[]>
  /** Run consent for a Google service on an account (#45). */
  connectGoogle: (accountId: number, service: string) => Promise<GoogleAccessResult>
  /** Forget a Google service grant, keeping the mailbox signed in (#45). */
  disconnectGoogle: (accountId: number, service: string) => Promise<void>
  /** The account's calendar events in a window (#45). */
  googleCalendarEvents: (
    accountId: number,
    timeMin: number,
    timeMax: number
  ) => Promise<GoogleCalendarResult>
  /** Search the account's Drive files (#45). */
  googleDriveFiles: (accountId: number, query?: string) => Promise<GoogleDriveResult>
  /** Download a Drive file so the composer can attach it (#45). */
  googleDriveAttach: (accountId: number, fileId: string) => Promise<GoogleAttachResult>
  /** The whole integration catalog, enabled or not (#44). */
  listIntegrationCatalog: () => Promise<CatalogIntegration[]>
  /** Add or edit a custom integration (#44); resolves with a typed refusal rather than throwing. */
  saveIntegration: (integration: CatalogIntegrationInput) => Promise<CatalogSaveResult>
  /** Enable or disable an integration (#44); disabling also unloads it. */
  setIntegrationEnabled: (id: string, enabled: boolean) => Promise<void>
  /** Remove a custom integration (#44); a built-in is refused. */
  removeIntegration: (id: string) => Promise<CatalogSaveResult>
  /** Every contact with its correspondence stats and group membership (#40). */
  listContacts: () => Promise<MailContact[]>
  /** Create or update a contact by hand (#40); resolves null when the address is blank. */
  saveContact: (contact: MailContactInput) => Promise<MailContact | null>
  /** Delete a contact (#40). */
  deleteContact: (id: number) => Promise<void>
  /** Address-completion candidates for a recipient field, best-known first (#40). */
  completeContacts: (query: string, limit?: number) => Promise<MailContact[]>
  /** Every contact group across accounts (#40). */
  listContactGroups: () => Promise<MailContactGroup[]>
  /** Create a contact group; an existing name resolves to that group (#40). */
  createContactGroup: (accountId: number, name: string) => Promise<MailContactGroup | null>
  /** Delete a contact group; its memberships cascade (#40). */
  deleteContactGroup: (id: number) => Promise<void>
  /** Add or remove a contact's membership of a group (#40). */
  setContactGroupMember: (groupId: number, contactId: number, member: boolean) => Promise<void>
  /** Every signature across accounts, default first within each (#39). */
  listSignatures: () => Promise<MailSignature[]>
  /** Create a signature for an account (#39). */
  createSignature: (signature: MailSignatureInput) => Promise<MailSignature>
  /** Patch a signature — only the fields present are touched (#39). */
  updateSignature: (id: number, patch: Partial<MailSignatureInput>) => Promise<MailSignature | null>
  /** Delete a signature (#39). */
  deleteSignature: (id: number) => Promise<void>
  /** Create a folder on an account's server + record it locally (#35); rejects with the reason on failure. */
  createFolder: (accountId: number, name: string) => Promise<void>
  /** Rename a folder (by id) on its server + update the local row (#35); rejects with the reason on failure. */
  renameFolder: (folderId: number, name: string) => Promise<void>
  /** Delete a folder (by id) on its server + drop the local row and its mail (#35); rejects on failure. */
  deleteFolder: (folderId: number) => Promise<void>
  /** The local calendar's events overlapping the [from, to) window (#50). */
  listCalendarEvents: (from: number, to: number, accountId?: number) => Promise<CalendarEventDto[]>
  /** Create a local calendar event (#50); a refusal (blank title, backwards window) is data. */
  createCalendarEvent: (event: CalendarEventInput) => Promise<CalendarCreateResult>
  /** Patch a local calendar event (#50); resolves null when it's gone. */
  updateCalendarEvent: (id: number, patch: CalendarEventPatch) => Promise<CalendarEventDto | null>
  /** Delete a local calendar event (#50). */
  deleteCalendarEvent: (id: number) => Promise<void>
  /** Preview an .ics attachment without importing it (#50); ok:false when it isn't a readable invitation. */
  inspectInvite: (attachmentId: number) => Promise<InspectInviteResult>
  /** Import an .ics attachment as a calendar event, optionally RSVP-ing on the spot (#50). */
  importInvite: (attachmentId: number, reply?: CalendarRsvp) => Promise<ImportInviteResult>
  /** Answer an already-imported invitation — accept / tentative / decline (#50). */
  setCalendarRsvp: (id: number, reply: CalendarRsvp) => Promise<CalendarRsvpResult>
  /** Copy the local store (DB + attachments) into a user-chosen folder (#94). */
  runBackup: () => Promise<BackupResult>
  /** Export a message's raw RFC 822 source as .eml to a user-chosen path (#230). */
  exportMessage: (messageId: number) => Promise<DownloadResult>
  /** Print a message through the system dialog (#275). */
  printMessage: (messageId: number) => Promise<{ printed: boolean }>
  /** Set what closing the window does — quit, or hide to the tray (#280). */
  setCloseBehavior: (close: 'quit' | 'tray') => Promise<void>
  /** Open a message in its own window (#97). */
  openMessageWindow: (messageId: number) => Promise<void>
  /** Stage a backup restore; the app quits and applies on next launch (#94). */
  startRestore: () => Promise<RestoreStartResult>
  /** AI (#51/#52): availability, a thread summary, a drafted reply. */
  aiAvailable: () => Promise<{ available: boolean; reason: string | null }>
  aiSummarize: (messageId: number) => Promise<AiTextResult>
  aiDraftReply: (
    messageId: number,
    options?: { tone?: string; continueFrom?: string }
  ) => Promise<AiTextResult>
  /** Import .eml files (picked natively) into the given account (#95/#234). */
  importEml: (accountId: number) => Promise<ImportEmlResult>
  /** Cancel an account's in-flight initial sync (#82). */
  cancelSync: (accountId: number) => Promise<SyncCancelResult>
  /** Report a network online/offline transition so main can re-arm push on restore (#86). */
  notifyNetworkChanged: (online: boolean) => Promise<NetworkChangedResult>
  /** Subscribe to a typed push channel (#89); returns an unsubscribe function. */
  on: <C extends keyof IpcEventMap>(
    channel: C,
    listener: (payload: IpcEventMap[C]) => void
  ) => () => void
  /** Subscribe to new-mail push events; returns an unsubscribe function (alias of `on`). */
  onMailNew: (listener: (event: MailNewEvent) => void) => () => void
}

declare global {
  interface Window {
    electron: ElectronAPI
    mailAPI: NuvoraApi
  }
}
