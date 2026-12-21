/**
 * `window.mailAPI` on the Rust host. The commands return the shapes of `@shared/ipc`, so this
 * file only gives them names. What the host cannot do yet rejects and says so.
 */
import { importLegacyTheme } from './inbox/theme'
import type { NuvoraApi } from '../../preload/index.d'
import type { InboxMessage, LaneId } from '@shared/ipc'

const host = window as unknown as Window & {
  __TAURI__: {
    core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> }
    event: {
      listen<T>(name: string, handler: (event: { payload: T }) => void): Promise<() => void>
    }
  }
  __NUVORA_LEGACY_THEME__?: unknown
}
importLegacyTheme(window.localStorage, host.__NUVORA_LEGACY_THEME__)
const { invoke } = host.__TAURI__.core

const lane = <T = InboxMessage[]>(name: LaneId, accountId?: number): Promise<T> =>
  invoke('list_lane', { lane: name, accountId })

const on: NuvoraApi['on'] = (channel, listener) => {
  const subscribed = host.__TAURI__.event.listen(channel, (event) =>
    listener(event.payload as Parameters<typeof listener>[0])
  )
  // The caller may leave before the subscription exists.
  return () => void subscribed.then((unsubscribe) => unsubscribe())
}

const implemented: Partial<NuvoraApi> = {
  autoconfigAccount: (email) => invoke('autoconfig', { email }),
  testConnection: (input) => invoke('test_connection', { input }),
  addAccount: (input) => invoke('add_account', { input }),
  startGoogleOAuth: () => invoke('connect_provider', { provider: 'google' }),
  startMicrosoftOAuth: () => invoke('connect_provider', { provider: 'microsoft' }),

  listAccounts: () => invoke('list_accounts'),
  listInbox: (accountId) => lane('inbox', accountId),
  listDrafts: () => lane('drafts'),
  listSnoozed: () => lane('snoozed'),
  listLane: lane,
  laneCounts: () => invoke('lane_counts'),
  listFolder: (folderId) => invoke('list_folder', { folderId }),
  listByLabel: (labelId) => invoke('list_label', { labelId }),
  search: (query, filters) => invoke('search', { query, filters }),
  searchAttachments: (query, filters) => invoke('search_attachments', { query, filters }),

  async getThread(messageId) {
    const messages = await invoke<InboxMessage[]>('thread', { messageId })
    return { subject: messages[0]?.subject ?? null, messages }
  },
  getMessageBody: (messageId) => invoke('message_body', { messageId }),
  getReplyContext: (messageId) => invoke('reply_context', { messageId }),
  downloadAttachment: (attachmentId) => invoke('download_attachment', { attachmentId }),
  attachmentBytes: (attachmentId) => invoke('attachment_bytes', { attachmentId }),
  exportMessage: (messageId) => invoke('export_message', { messageId }),

  sendMessage: (accountId, message) => invoke('send_message', { accountId, message }),
  pickAttachments: () => invoke('pick_attachments'),
  saveDraft: (accountId, message) => invoke('save_draft', { accountId, message }),
  deleteDraft: (messageId) => invoke('delete_draft', { messageId }),
  scheduleSend: (accountId, message, sendAt) =>
    invoke('schedule_send', { accountId, message, sendAt }),
  listScheduled: () => invoke('list_scheduled'),
  cancelScheduled: (id) => invoke('cancel_scheduled', { id }),

  setFlags: (messageId, changes) => invoke('set_flags', { messageId, changes }),
  setLabel: (messageId, name, op) => invoke('set_label', { messageId, name, op }),
  snooze: (messageId, until) => invoke('snooze', { messageId, until }),
  move: (messageId, target) => invoke('move_message', { messageId, target }),
  moveToFolder: (messageId, folderId) => invoke('move_to_folder', { messageId, folderId }),

  createFolder: (accountId, name) => invoke('create_folder', { accountId, name }),
  renameFolder: (folderId, name) => invoke('rename_folder', { folderId, name }),
  deleteFolder: (folderId) => invoke('delete_folder', { folderId }),

  cancelSync: (accountId) => invoke('cancel_sync', { accountId }),
  notifyNetworkChanged: (online) => invoke('network_changed', { online }),
  on,
  onMailNew: (listener) => on('mail:new', listener),

  // Nothing of this exists here yet, so an empty answer is the true one.
  listIntegrations: async () => [],
  hideIntegration: async () => {},
  setCloseBehavior: async () => {},
  aiAvailable: async () => ({ available: false, reason: 'Not available in this version yet' })
}

Object.defineProperty(window, 'mailAPI', {
  value: new Proxy(implemented, {
    get: (target, key) =>
      Object.hasOwn(target, key)
        ? Reflect.get(target, key)
        : async () => {
            throw new Error(`Not available in this version yet: ${String(key)}`)
          }
  })
})
void import('./main')
