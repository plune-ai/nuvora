const status = document.querySelector('#status')
const messages = document.querySelector('#messages')
const subject = document.querySelector('#subject')
const body = document.querySelector('#body')
const query = document.querySelector('#query')
const more = document.querySelector('#more')
let next = null
let listRequest = 0
let readRequest = 0

async function open(id) {
  const request = ++readRequest
  try {
    const message = await window.previewMail.read(id)
    if (request !== readRequest) return
    subject.textContent = message?.subject || 'Message unavailable'
    body.textContent = message?.body || ''
  } catch {
    if (request === readRequest) status.textContent = 'Could not open the message.'
  }
}

async function load(terms = '', cursor = null) {
  const request = ++listRequest
  if (!cursor) {
    next = null
    ++readRequest
    subject.textContent = 'Select a message'
    body.textContent = ''
    messages.replaceChildren()
  }
  more.hidden = true
  status.textContent = 'Loading…'
  try {
    const page = terms
      ? { rows: await window.previewMail.search(terms), next: null }
      : await window.previewMail.inbox(cursor)
    if (request !== listRequest) return
    for (const row of page.rows) {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = row.subject || '(No subject)'
      button.addEventListener('click', () => open(row.id))
      item.append(button)
      messages.append(item)
    }
    next = page.next
    const count = messages.children.length
    status.textContent =
      count === 1 ? '1 message' : count ? `${count} messages` : 'No messages found.'
  } catch {
    if (request === listRequest) status.textContent = 'Could not load messages.'
  } finally {
    if (request === listRequest) more.hidden = next === null
  }
}
more.addEventListener('click', () => {
  if (next && !more.hidden) load('', next)
})
document.querySelector('#search').addEventListener('submit', (event) => {
  event.preventDefault()
  load(query.value.trim())
})
document.querySelector('#reset').addEventListener('click', () => {
  query.value = ''
  load()
})
load()
