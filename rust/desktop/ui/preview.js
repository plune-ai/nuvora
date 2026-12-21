const invoke = window.__TAURI__.core.invoke
const status = document.querySelector('#status')
const messages = document.querySelector('#messages')
const more = document.querySelector('#more')
const subject = document.querySelector('#subject')
const body = document.querySelector('#body')
const mailbox = document.querySelector('#account')
const searchForm = document.querySelector('#search')
const query = document.querySelector('#query')
const submitSearch = document.querySelector('#submit-search')
const clearSearch = document.querySelector('#clear-search')
const scheduled = document.querySelector('#scheduled')
const scheduledStatus = document.querySelector('#scheduled-status')
let terms = ''
let next = null
let generation = 0
let opening = 0

function selectedAccount() {
  return mailbox.value === '' ? null : Number(mailbox.value)
}

async function open(row) {
  const request = ++opening
  subject.textContent = 'Loading message…'
  body.textContent = ''
  try {
    const message = await invoke('message', { id: row.id, accountId: row.account_id })
    if (request !== opening) return
    subject.textContent = message?.subject ?? 'Message unavailable'
    body.textContent = message?.body ?? ''
  } catch {
    if (request === opening) subject.textContent = 'Could not open the message.'
  }
}

async function load(cursor) {
  const request = generation
  more.hidden = true
  status.textContent = 'Loading…'
  try {
    const accountId = selectedAccount()
    const page = terms
      ? { rows: await invoke('search', { query: terms, accountId }), next: null }
      : await invoke('inbox', { cursor, accountId })
    if (request !== generation) return
    for (const row of page.rows) {
      const li = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = row.subject ?? '(No subject)'
      button.addEventListener('click', () => open(row))
      li.append(button)
      messages.append(li)
    }
    next = page.next
    const count = messages.children.length
    status.textContent = count === 1 ? '1 message' : count ? `${count} messages` : terms ? 'No messages found.' : 'Inbox is empty.'
  } catch {
    if (request === generation) status.textContent = 'Could not load messages.'
  } finally {
    if (request === generation) more.hidden = next === null
  }
}

async function loadScheduled() {
  const request = generation
  scheduled.replaceChildren()
  scheduledStatus.textContent = 'Loading scheduled sends…'
  try {
    const rows = await invoke('scheduled', { accountId: selectedAccount() })
    if (request !== generation) return
    for (const row of rows) {
      const item = document.createElement('li')
      const time = new Date(row.send_at)
      const when = Number.isNaN(time.getTime()) ? 'Unknown send time' : time.toISOString()
      item.textContent = `#${row.id} · ${when}`
      scheduled.append(item)
    }
    scheduledStatus.textContent = rows.length === 0
      ? 'No scheduled sends.'
      : rows.length === 100 ? 'First 100 scheduled sends.' : ''
  } catch {
    if (request === generation) scheduledStatus.textContent = 'Could not load scheduled sends.'
  }
}

function refresh() {
  ++generation
  ++opening
  next = null
  messages.replaceChildren()
  subject.textContent = 'Select a message'
  body.textContent = ''
  load(null)
  loadScheduled()
}

mailbox.addEventListener('change', refresh)
searchForm.addEventListener('submit', (event) => {
  event.preventDefault()
  if (mailbox.disabled) return
  terms = query.value.trim()
  refresh()
})
clearSearch.addEventListener('click', () => {
  query.value = ''
  terms = ''
  refresh()
})
more.addEventListener('click', () => {
  if (next && !more.hidden) load(next)
})

async function start() {
  try {
    for (const account of await invoke('accounts')) {
      const option = document.createElement('option')
      option.value = String(account.id)
      option.textContent = account.display_name ?? account.email
      mailbox.append(option)
    }
    mailbox.disabled = false
    submitSearch.disabled = false
    clearSearch.disabled = false
    refresh()
  } catch {
    status.textContent = 'Could not load accounts.'
  }
}

async function waitFor(predicate, label) {
  const deadline = performance.now() + 8000
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error(label)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function smoke() {
  const list = () => [...messages.querySelectorAll('button')].map((button) => button.textContent)
  function choose(id) {
    mailbox.value = id
    mailbox.dispatchEvent(new Event('change'))
  }
  try {
    await waitFor(() => !mailbox.disabled && list().join() === 'Design review' && !more.hidden, 'Unified first page missing')
    if ([...mailbox.options].map((option) => option.textContent).join() !== 'All accounts,Personal demo,studio@example.test') {
      throw new Error('Unexpected account list')
    }
    more.click()
    await waitFor(() => list().join() === 'Design review,Studio brief' && !more.hidden, 'Unified second page missing')
    messages.querySelector('li:last-child button').click()
    await waitFor(() => body.textContent === 'Bring the studio brief on Thursday.', 'Unified message could not be opened')
    choose('1')
    if (body.textContent !== '' || subject.textContent !== 'Select a message') throw new Error('Stale message on account switch')
    await waitFor(() => list().join() === 'Design review' && !more.hidden, 'Personal first page missing')
    more.click()
    await waitFor(() => list().join() === 'Design review,Roadmap notes' && more.hidden, 'Personal second page missing')
    choose('2')
    await waitFor(() => list().join() === 'Studio brief' && more.hidden, 'Studio Inbox missing')
    if (await invoke('message', { id: 1, accountId: 2 }) !== null) throw new Error('Wrong account message read')
    messages.querySelector('li button').click()
    await waitFor(() => body.textContent === 'Bring the studio brief on Thursday.', 'Scoped message could not be opened')
    choose('')
    await waitFor(() => list().join() === 'Design review' && !more.hidden, 'Unified scope could not be restored')
    query.value = 'Stud bri'
    searchForm.requestSubmit()
    await waitFor(() => list().join() === 'Studio brief' && more.hidden, 'Unified prefix search failed')
    choose('1')
    await waitFor(() => status.textContent === 'No messages found.' && list().length === 0, 'Search leaked across account scope')
    choose('2')
    await waitFor(() => list().join() === 'Studio brief' && more.hidden, 'Account search failed')
    messages.querySelector('li button').click()
    await waitFor(() => body.textContent === 'Bring the studio brief on Thursday.', 'Search result could not be opened')
    clearSearch.click()
    await waitFor(() => query.value === '' && status.textContent === '1 message' && body.textContent === '', 'Clear search did not reset the view')
    const scheduledIds = () => [...scheduled.children].map((item) => item.textContent.split(' ')[0]).join()
    await waitFor(() => scheduledIds() === '#2', 'Studio schedule was not scoped')
    choose('')
    await waitFor(() => scheduledIds() === '#2,#1', 'Unified schedule order incorrect')
    choose('1')
    await waitFor(() => scheduledIds() === '#1', 'Personal schedule was not scoped')
    if (typeof window.require !== 'undefined') throw new Error('Node API present')
    await invoke('smoke_result', { error: null })
  } catch (error) {
    await invoke('smoke_result', { error: String(error) })
  }
}

start()
if (window.__NUVORA_SMOKE__ === true) smoke()
