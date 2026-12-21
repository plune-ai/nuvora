import { importLegacyTheme } from './inbox/theme'
import type { NuvoraApi } from '../../preload/index.d'
import type {
  AccountSummary,
  AttachmentSearchResult,
  ComposedMessage,
  InboxMessage,
  MailFlagsEvent,
  MailRemovedEvent,
  SearchFilters
} from '@shared/ipc'

type Cursor = { id: number; date: number | null }
type WireRow = Omit<InboxMessage, 'labels'>
type WireAccount = {
  id: number
  display_name: string | null
  email: string
  unread: number
  folders: AccountSummary['folders']
}
const host = window as unknown as Window & {
  __TAURI__: { core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> } }
  __NUVORA_SMOKE__?: boolean
  __NUVORA_SMOKE_MIME__?: boolean
  __NUVORA_OFFLINE_REFRESH__?: boolean
  __NUVORA_SMOKE_PREF__?: 'seed' | 'verify'
  __NUVORA_LEGACY_THEME__?: unknown
}
importLegacyTheme(window.localStorage, host.__NUVORA_LEGACY_THEME__)
const invoke = host.__TAURI__.core.invoke
const accountByMessageId = new Map<number, number>()
// Negative UI IDs keep Rust-only drafts out of the positive legacy message namespace.
const accountByDraftId = new Map<number, number>()
type WireDraft = {
  id: number
  accountId: number
  accountEmail: string
  subject: string
  updatedAt: number
}
const flagListeners = new Set<(event: MailFlagsEvent) => void>()
const removalListeners = new Set<(event: MailRemovedEvent) => void>()

async function moveLocal(id: number, folderId?: number): Promise<void> {
  const accountId = accountByMessageId.get(id)
  if (accountId === undefined) return
  if (await invoke<boolean>('move_local', { id, accountId, folderId })) {
    removalListeners.forEach((listener) => listener({ messageId: id }))
  }
}

function row(data: WireRow): InboxMessage {
  const result = { ...data, labels: [] }
  accountByMessageId.set(result.id, result.accountId)
  return result
}
async function listInbox(accountId?: number): Promise<InboxMessage[]> {
  const all: InboxMessage[] = []
  let cursor: Cursor | null = null
  do {
    const page: { rows: WireRow[]; next: Cursor | null } = await invoke('inbox', {
      cursor,
      accountId
    })
    all.push(...page.rows.map(row))
    cursor = page.next
  } while (cursor !== null)
  return all
}
async function listAccounts(): Promise<AccountSummary[]> {
  const accounts = await invoke<WireAccount[]>('accounts')
  return accounts.map((account) => ({
    id: account.id,
    email: account.email,
    displayName: account.display_name,
    provider: 'imap',
    unread: account.unread,
    folders: account.folders,
    labels: []
  }))
}
const implemented: Partial<NuvoraApi> = {
  offlineAccountRehearsal: true,
  ...(host.__NUVORA_OFFLINE_REFRESH__
    ? { refreshOfflineFixture: () => invoke<void>('refresh_fixture') }
    : {}),
  async addAccount(input) {
    if (input.protocol === 'pop3')
      return {
        ok: false,
        code: 'offline-test',
        message: 'Only IMAP settings can be rehearsed here.'
      }
    // Intentionally do not pass a username or password, even if a caller supplied one.
    const { email, displayName, imap, smtp } = input
    try {
      const accountId = await invoke<number>('add_rehearsal_account', {
        input: { email, displayName, imap, smtp }
      })
      return { ok: true, accountId }
    } catch (error) {
      return { ok: false, code: 'offline-test', message: String(error) }
    }
  },
  listAccounts,
  listInbox,
  async listFolder(folderId) {
    return (await invoke<WireRow[]>('folder', { folderId })).map(row)
  },
  async search(query: string, filters?: SearchFilters) {
    return (await invoke<(WireRow & { highlight: string })[]>('search', { query, filters })).map(
      ({ highlight, ...data }) => ({ ...row(data), highlight })
    )
  },
  async searchAttachments(query, filters) {
    const results = await invoke<AttachmentSearchResult[]>('search_attachments', { query, filters })
    for (const hit of results) accountByMessageId.set(hit.messageId, hit.accountId)
    return results
  },
  async getThread(id) {
    const accountId = accountByMessageId.get(id)
    if (accountId === undefined) return { subject: null, messages: [] }
    const messages = (await invoke<WireRow[]>('thread', { id, accountId })).map(row)
    return { subject: messages[0]?.subject ?? null, messages }
  },
  async getMessageBody(id) {
    const accountId = accountByMessageId.get(id)
    const value =
      accountId === undefined
        ? null
        : await invoke<{ body: string | null; fetched: boolean } | null>('message', {
            id,
            accountId
          })
    return {
      id,
      bodyText: value?.body ?? null,
      fetched: value?.fetched ?? false,
      bodyUnavailable: value?.fetched === true && value.body === null,
      bodyHtml: null,
      attachments: []
    }
  },
  async listDrafts() {
    const drafts = await invoke<WireDraft[]>('local_drafts')
    return drafts.map((draft) => {
      const id = -draft.id
      accountByDraftId.set(id, draft.accountId)
      return {
        id,
        accountId: draft.accountId,
        threadId: null,
        subject: draft.subject,
        fromName: null,
        fromAddress: draft.accountEmail,
        date: draft.updatedAt,
        seen: true,
        flagged: false,
        hasAttachments: false,
        snippet: null,
        labels: []
      }
    })
  },
  async getLocalDraft(id) {
    const accountId = accountByDraftId.get(id)
    if (id >= 0 || accountId === undefined) return null
    const draft = await invoke<ComposedMessage | null>('local_draft', { accountId, draftId: -id })
    return draft ? { ...draft, accountId } : null
  },
  async saveLocalDraft(accountId, message, existingId) {
    if (message.attachments?.length || message.inReplyTo || message.references) {
      return { ok: false, message: 'The Rust preview saves standalone drafts without attachments.' }
    }
    if (
      existingId !== undefined &&
      (existingId >= 0 || accountByDraftId.get(existingId) !== accountId)
    ) {
      return { ok: false, message: 'This draft belongs to another account or no longer exists.' }
    }
    const id = await invoke<number | null>('save_local_draft', {
      accountId,
      draftId: existingId === undefined ? undefined : -existingId,
      draft: {
        to: message.to,
        cc: message.cc ?? [],
        bcc: message.bcc ?? [],
        subject: message.subject,
        text: message.text ?? '',
        html: message.html
      }
    })
    return id === null
      ? { ok: false, message: 'This draft or account no longer exists.' }
      : { ok: true }
  },
  async getReplyContext() {
    return null
  },
  async listIntegrations() {
    return []
  },
  async hideIntegration() {
    // No integrations exist in the Rust host yet, so nothing can be showing.
  },
  async setCloseBehavior() {
    // The Rust host has no tray yet; closing always quits.
  },
  async notifyNetworkChanged() {
    return { rearmed: false }
  },
  async aiAvailable() {
    return { available: false, reason: 'Not migrated to the Rust host' }
  },
  onMailNew() {
    return () => {}
  },
  async setFlags(id, changes) {
    const accountId = accountByMessageId.get(id)
    if (accountId === undefined) return
    const event = await invoke<MailFlagsEvent | null>('set_flags', { id, accountId, changes })
    if (event) flagListeners.forEach((listener) => listener(event))
  },
  async move(id, target) {
    if (target !== 'archive') throw new Error('Deleting mail is not supported in the Rust preview')
    await moveLocal(id)
  },
  moveToFolder: moveLocal,
  on(channel, listener) {
    if (channel === 'mail:flags') {
      const onFlags = listener as (event: MailFlagsEvent) => void
      flagListeners.add(onFlags)
      return () => {
        flagListeners.delete(onFlags)
      }
    }
    if (channel === 'mail:removed') {
      const onRemoved = listener as (event: MailRemovedEvent) => void
      removalListeners.add(onRemoved)
      return () => {
        removalListeners.delete(onRemoved)
      }
    }
    return () => {}
  }
}

// Unknown operations reject locally: no arbitrary IPC forwarding, fake successful
// writes, or access to the original Electron profile. The renderer stays shared.
Object.defineProperty(window, 'mailAPI', {
  value: new Proxy(implemented, {
    get(target, key) {
      if (key === 'refreshOfflineFixture' && !host.__NUVORA_OFFLINE_REFRESH__) return undefined
      return Object.hasOwn(target, key)
        ? Reflect.get(target, key)
        : async () => {
            throw new Error(`Not migrated to the Rust host: ${String(key)}`)
          }
    }
  })
})
void import('./main')

async function until(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 10000
  while (!predicate()) {
    if (performance.now() > deadline)
      throw new Error(
        'Original renderer did not reach expected state: ' + document.body.innerText.slice(0, 1300)
      )
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
function changeSearchInput(selector: string, next: string): void {
  const input = document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    selector
  )
  if (!input) throw new Error('Search input not found: ' + selector)
  // Use the native setter so React sees the event as a new value.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set?.call(input, next)
  input.dispatchEvent(
    new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
  )
}

async function smokeSearchFilters(): Promise<void> {
  const value = changeSearchInput
  const expectSubjects = (...subjects: string[]): Promise<void> =>
    until(() => {
      const actual = [...document.querySelectorAll('.msg-row__subject')]
        .map((item) => item.textContent?.trim())
        .sort()
      return actual.join('|') === subjects.sort().join('|')
    })
  const localDay = (day: number): string => {
    const date = new Date(Date.UTC(2026, 5, day, 12))
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0')
    ].join('-')
  }
  const account = 'select[aria-label="Account"]'
  const folder = 'select[aria-label="Folder"]'
  const from = '.inbox-filters__date:first-of-type input'
  const to = '.inbox-filters__date:nth-of-type(2) input'
  value('input[aria-label="Search mail"]', 'Design')
  await expectSubjects('Design review', 'Design kickoff', 'Studio brief')
  await until(() => {
    const studio = [...document.querySelectorAll('.msg-row')].find(
      (item) => item.querySelector('.msg-row__subject')?.textContent === 'Studio brief'
    )
    const mark = studio?.querySelector('.msg-row__snippet mark')
    return (
      mark?.textContent === 'design' &&
      studio
        ?.querySelector('.msg-row__snippet')
        ?.textContent?.includes('Bring the studio design brief') === true
    )
  })
  value(account, '1')
  await expectSubjects('Design review', 'Design kickoff')
  value(folder, '3')
  await expectSubjects('Design kickoff')
  await until(() => document.querySelector('.msg-row__snippet mark')?.textContent === 'Design')
  value(folder, '')
  await expectSubjects('Design review', 'Design kickoff')
  document.querySelector<HTMLInputElement>('.inbox-filters__attach input')?.click()
  await expectSubjects('Design kickoff')
  document.querySelector<HTMLInputElement>('.inbox-filters__attach input')?.click()
  await expectSubjects('Design review', 'Design kickoff')
  value(from, localDay(15))
  await expectSubjects('Design review')
  value(from, '')
  await expectSubjects('Design review', 'Design kickoff')
  value(to, localDay(10))
  await expectSubjects('Design kickoff')
  value('input[aria-label="Search mail"]', '')
}

async function smokeArchiveRoundTrip(): Promise<void> {
  const account = [...document.querySelectorAll<HTMLElement>('.sidebar__label')].find(
    (label) => label.textContent === 'Personal demo'
  )
  account?.click()
  const roadmap = (): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('.msg-row')].find(
      (item) => item.querySelector('.msg-row__subject')?.textContent === 'Roadmap notes'
    )
  await until(() => roadmap() !== undefined)
  roadmap()?.querySelector<HTMLButtonElement>('button[aria-label="Archive"]')?.click()
  await until(() => roadmap() === undefined)
  const folder = (name: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('.sidebar__folder-name')].find(
      (item) => item.textContent === name
    )
  folder('Archive')?.click()
  await until(() => roadmap() !== undefined)
  const index = [...document.querySelectorAll<HTMLElement>('.msg-row')].indexOf(roadmap()!)
  changeSearchInput(
    '.msg-row:nth-child(' + (index + 1) + ') select[aria-label="Move to folder"]',
    '1'
  )
  await until(() => roadmap() === undefined)
  folder('INBOX')?.click()
  await until(
    () =>
      roadmap()?.querySelector('button[aria-label="Remove star"]') != null &&
      roadmap()?.querySelector('button[aria-label="Mark as unread"]') != null
  )
}

async function smokeAttachmentSearch(): Promise<void> {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.sidebar__item')].find(
    (item) => item.textContent === 'Attachment search'
  )
  if (!button) throw new Error('Attachment search entry not found')
  button.click()
  const search = 'input[aria-label="Search attachments"]'
  await until(() => document.querySelector(search) !== null)
  const names = (...expected: string[]): Promise<void> =>
    until(
      () =>
        [...document.querySelectorAll('.attach-row__name')]
          .map((item) => item.textContent)
          .sort()
          .join('|') === expected.sort().join('|')
    )
  changeSearchInput(search, 'design')
  await names('design.txt', 'studio-design.pdf')
  changeSearchInput(search, 'application')
  await names('studio-design.pdf')
  document.querySelector<HTMLElement>('.attach-row')?.click()
  await until(() => document.querySelector('.thread-view__subject')?.textContent === 'Studio brief')
  changeSearchInput(search, 'design')
  await names('design.txt', 'studio-design.pdf')
  changeSearchInput(
    '.inbox-filters[aria-label="Attachment filters"] select[aria-label="Account"]',
    '1'
  )
  await names('design.txt')
  changeSearchInput(
    '.inbox-filters[aria-label="Attachment filters"] select[aria-label="Folder"]',
    '1'
  )
  await until(
    () =>
      document.querySelector('.inbox-state')?.textContent?.includes('No attachments found.') ===
      true
  )
  changeSearchInput(
    '.inbox-filters[aria-label="Attachment filters"] select[aria-label="Folder"]',
    '3'
  )
  await names('design.txt')
}

async function smokeOfflineDraft(phase: 'seed' | 'verify'): Promise<void> {
  const mailBox = (name: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('.sidebar__label')].find(
      (item) => item.textContent === name
    )
  const recipientTo = '#compose-to'
  const recipientCc = '#compose-cc'
  const recipientBcc = '#compose-bcc'
  const subject = '.compose__form input.compose__input[type="text"]'
  const body = '.compose__body'
  const draftOne = 'Offline composer draft'
  const draftTwo = 'Offline composer draft updated'
  const draftBody = 'A first offline draft.'
  const editedBody = 'Updated offline; no message was sent.'
  const recipientValues = [
    [recipientTo, 'recipient@example.test'],
    [recipientCc, 'copy@example.test'],
    [recipientBcc, 'blind@example.test']
  ]
  const save = (): void =>
    document.querySelector<HTMLButtonElement>('.compose__save-draft')?.click()
  const checkDraft = (expected: string, expectedBody: string): Promise<void> =>
    until(
      () =>
        document.querySelector<HTMLInputElement>(subject)?.value === expected &&
        document.querySelector<HTMLTextAreaElement>(body)?.value === expectedBody &&
        recipientValues.every(
          ([selector, address]) =>
            document.querySelector<HTMLInputElement>(selector)?.value === address
        ) &&
        document.querySelector<HTMLButtonElement>('.compose__send[type="submit"]')?.disabled ===
          true &&
        document.querySelector<HTMLButtonElement>('.compose__schedule-open')?.disabled === true
    )
  const openDraft = async (expected: string): Promise<void> => {
    const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.msg-row')]
    await until(
      () =>
        rows().length === 1 &&
        rows()[0]?.querySelector('.msg-row__subject')?.textContent === expected
    )
    rows()[0]?.click()
  }
  if (phase === 'seed') {
    mailBox('All accounts')?.click()
    await until(() => document.querySelector('.inbox-header__compose:not([aria-label])') !== null)
    document.querySelector<HTMLButtonElement>('.inbox-header__compose:not([aria-label])')?.click()
    await until(() => document.querySelector(recipientTo) !== null)
    for (const [selector, address] of recipientValues) changeSearchInput(selector, address)
    changeSearchInput(subject, draftOne)
    changeSearchInput(body, draftBody)
    await checkDraft(draftOne, draftBody)
    save()
    await until(() => document.querySelector('.compose__form') === null)
  }
  mailBox('Drafts')?.click()
  if (phase === 'seed') {
    await openDraft(draftOne)
    await checkDraft(draftOne, draftBody)
    changeSearchInput(subject, draftTwo)
    changeSearchInput(body, editedBody)
    save()
    await until(() => document.querySelector('.compose__form') === null)
    await openDraft(draftTwo)
  } else {
    await openDraft(draftTwo)
  }
  await checkDraft(draftTwo, editedBody)
  document.querySelector<HTMLButtonElement>('.compose__cancel')?.click()
  await until(() => document.querySelector('.compose__form') === null)
}

async function smokeOfflineAccount(phase: 'seed' | 'verify'): Promise<void> {
  const sidebarLabel = (label: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('.sidebar__label')].find(
      (item) => item.textContent === label
    )
  const names = (): number =>
    [...document.querySelectorAll('.sidebar__label')].filter(
      (item) => item.textContent === 'Rehearsal mailbox'
    ).length
  if (phase === 'verify') await until(() => names() === 1)
  sidebarLabel('Add account…')?.click()
  await until(() => document.querySelector('.onb-form') !== null)
  if (document.querySelector('.onb-form input[type="password"]')) {
    throw new Error('The offline test form must not request a password.')
  }
  const submit = (): void =>
    document.querySelector<HTMLButtonElement>('.onb-form button[type="submit"]')?.click()
  changeSearchInput('.onb-form #email', 'nuvora-rehearsal@example.test')
  changeSearchInput('.onb-form #displayName', 'Rehearsal mailbox')
  changeSearchInput('.onb-form #imap-host', phase === 'seed' ? '192.0.2.1' : '127.0.0.1')
  changeSearchInput('.onb-form #smtp-host', '127.0.0.1')
  submit()
  if (phase === 'seed') {
    await until(
      () =>
        document.querySelector('.onb-form [role="alert"]')?.textContent?.includes('127.0.0.1') ===
        true
    )
    if (names() !== 0) throw new Error('Invalid settings created an account.')
    changeSearchInput('.onb-form #imap-host', '127.0.0.1')
    submit()
    await until(
      () =>
        document
          .querySelector('.onb-done .onb-head__sub')
          ?.textContent?.includes('No connection was attempted.') === true
    )
    document.querySelector<HTMLButtonElement>('.onb-done .onb-btn--primary')?.click()
  } else {
    await until(
      () =>
        document
          .querySelector('.onb-form [role="alert"]')
          ?.textContent?.includes('already exists') === true
    )
    document.querySelector<HTMLButtonElement>('.add-account-modal button.acct-close')?.click()
  }
  await until(() => names() === 1 && document.querySelector('.onb-form') === null)
  sidebarLabel('Rehearsal mailbox')?.click()
  await until(() => {
    const folders = [...document.querySelectorAll('.sidebar__folder-name')]
      .map((item) => item.textContent)
      .sort()
      .join('|')
    return folders === 'Archive|Drafts|INBOX'
  })
  await until(
    () => document.querySelector('.inbox-state') !== null && !document.querySelector('.msg-row')
  )
}

async function smokeMimeProjection(): Promise<void> {
  const label = [...document.querySelectorAll<HTMLElement>('.sidebar__label')].find(
    (item) => item.textContent === 'MIME fixture'
  )
  if (!label) throw new Error('MIME fixture account missing')
  label.click()
  const open = async (subject: string): Promise<void> => {
    const find = (): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('.msg-row')].find(
        (row) => row.querySelector('.msg-row__subject')?.textContent === subject
      )
    try {
      await until(() => find() !== undefined)
      find()?.click()
      await until(
        () =>
          document.querySelector('.thread-view__subject')?.textContent === subject &&
          document.querySelector('.thread-msg__content:not(.thread-msg__content--state)') !== null
      )
    } catch (error) {
      throw new Error(
        'Opening ' +
          subject +
          ' saw ' +
          document.querySelector('.thread-view__subject')?.textContent +
          ': ' +
          error,
        { cause: error }
      )
    }
  }
  await open('Café notes')
  await until(() => {
    const frame = document.querySelector<HTMLIFrameElement>('.msg-body__frame')
    return frame?.getAttribute('sandbox') === '' && frame.srcdoc.includes('Café body')
  })
  if (host.__NUVORA_OFFLINE_REFRESH__) {
    const count = (): number =>
      [...document.querySelectorAll('.msg-row__subject')].filter((item) =>
        item.textContent?.startsWith('Offline Refresh')
      ).length
    if (count() !== (host.__NUVORA_SMOKE_PREF__ === 'seed' ? 0 : 2))
      throw new Error('Unexpected demo cursor')
    const button = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Refresh offline fixture"]'
    )
    if (!button) throw new Error('Offline Refresh button missing')
    button.click()
    await until(
      () =>
        count() === 2 &&
        document.querySelector<HTMLButtonElement>('button[aria-label="Refresh offline fixture"]')
          ?.disabled === false
    ).catch((e) => {
      throw new Error('Refresh completion count=' + count() + ': ' + e)
    })
    await open('Offline Refresh plain')
    await until(
      () =>
        document
          .querySelector<HTMLIFrameElement>('.msg-body__frame')
          ?.srcdoc.includes('Text from the local refresh fixture') === true
    ).catch((e) => {
      throw new Error('Refresh plain body: ' + e)
    })
    await open('Offline Refresh metadata')
    await until(
      () =>
        document.querySelector('.thread-msg__notice')?.textContent?.includes('Body unavailable') ===
        true
    ).catch((e) => {
      throw new Error('Refresh metadata notice: ' + e)
    })
    if (count() !== 2) throw new Error('Offline refresh duplicated messages')
  }
  await open('HTML-only specimen')
  await until(
    () =>
      document.querySelector('.thread-msg__notice')?.textContent?.includes('Body unavailable') ===
      true
  )
  const frame = document.querySelector<HTMLIFrameElement>('.msg-body__frame')
  if (
    frame?.getAttribute('sandbox') !== '' ||
    frame.srcdoc.includes('omit-html-smoke') ||
    frame.srcdoc.includes('example.test/never')
  ) {
    throw new Error('HTML-only MIME must not render a body')
  }
}

if (host.__NUVORA_SMOKE__) {
  void (async () => {
    try {
      await until(() => (document.body.textContent ?? '').includes('Design review'))
      if (host.__NUVORA_SMOKE_PREF__) {
        const roadmap = (): HTMLElement | undefined =>
          [...document.querySelectorAll<HTMLElement>('.msg-row')].find(
            (item) => item.querySelector('.msg-row__subject')?.textContent === 'Roadmap notes'
          )
        await until(() => roadmap() !== undefined)
        if (host.__NUVORA_SMOKE_PREF__ === 'seed') {
          roadmap()?.querySelector<HTMLButtonElement>('button[aria-label="Mark as read"]')?.click()
          await until(() => roadmap()?.querySelector('button[aria-label="Mark as unread"]') != null)
          roadmap()?.querySelector<HTMLButtonElement>('button[aria-label="Star"]')?.click()
        }
        await until(
          () =>
            roadmap()?.querySelector('button[aria-label="Mark as unread"]') != null &&
            roadmap()?.querySelector('button[aria-label="Remove star"]') != null
        )
      }
      const row = [...document.querySelectorAll<HTMLElement>('.msg-row')].find((element) =>
        element.textContent?.includes('Design review')
      )
      if (!row) throw new Error('Original message row not found')
      row.click()
      await until(() => {
        const frame = document.querySelector<HTMLIFrameElement>('.msg-body__frame')
        return (
          frame?.getAttribute('sandbox') === '' &&
          frame.srcdoc.includes('Please review the new inbox layout.')
        )
      })
      await until(() => {
        const thread = document.querySelector('.thread-view')
        const senders = [...(thread?.querySelectorAll('.thread-msg__sender') ?? [])].map((item) =>
          item.textContent?.trim()
        )
        return senders.join('|') === 'Synthetic Morgan|Synthetic Riley'
      })
      const older = [...document.querySelectorAll<HTMLButtonElement>('.thread-msg__header')].find(
        (item) => item.textContent?.includes('Synthetic Riley')
      )
      older?.click()
      await until(() =>
        [...document.querySelectorAll<HTMLIFrameElement>('.msg-body__frame')].some(
          (item) =>
            item.getAttribute('sandbox') === '' &&
            item.srcdoc.includes('The kickoff notes are in the shared draft.')
        )
      )
      const personal = [...document.querySelectorAll<HTMLButtonElement>('button')].find((element) =>
        element.textContent?.includes('Personal demo')
      )
      if (!personal) throw new Error('Personal account not found')
      personal.click()
      await until(() =>
        [...document.querySelectorAll('.sidebar__folder-name')].some(
          (item) => item.textContent === 'Archive'
        )
      )
      const archive = [...document.querySelectorAll<HTMLElement>('.sidebar__folder-name')].find(
        (item) => item.textContent === 'Archive'
      )
      archive?.click()
      await until(
        () =>
          [...document.querySelectorAll('.msg-row')].some((item) =>
            item.textContent?.includes('Archived receipt')
          ) &&
          ![...document.querySelectorAll('.msg-row')].some((item) =>
            item.textContent?.includes('Studio brief')
          )
      )
      const themeButton = (): HTMLButtonElement | undefined =>
        [...document.querySelectorAll<HTMLButtonElement>('.sidebar__item')].find((button) =>
          button.textContent?.startsWith('Theme:')
        )
      if (host.__NUVORA_SMOKE_PREF__ === 'seed') {
        await until(
          () =>
            themeButton()?.textContent === 'Theme: dark' &&
            document.documentElement.dataset.theme === 'dark'
        )
        themeButton()?.click()
      }
      if (host.__NUVORA_SMOKE_PREF__) {
        // Dark was imported once. Even an explicit return to system (which
        // removes the normal setting) must take precedence over the old export.
        await until(
          () =>
            themeButton()?.textContent === 'Theme: system' &&
            window.localStorage.getItem('nv-theme') === null
        )
      }
      await smokeSearchFilters()
      if (host.__NUVORA_SMOKE_PREF__) await smokeArchiveRoundTrip()
      await smokeAttachmentSearch()
      if (host.__NUVORA_SMOKE_PREF__) await smokeOfflineDraft(host.__NUVORA_SMOKE_PREF__)
      if (host.__NUVORA_SMOKE_PREF__) await smokeOfflineAccount(host.__NUVORA_SMOKE_PREF__)
      if (host.__NUVORA_SMOKE_MIME__) await smokeMimeProjection()
      await invoke('smoke_result', { error: null })
    } catch (error) {
      await invoke('smoke_result', { error: String(error) })
    }
  })()
}
