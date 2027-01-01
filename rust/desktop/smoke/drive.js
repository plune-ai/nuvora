// Works the interface the way a person does and reports through the window title.
// `__SMOKE_PORTS__` holds the ports of the mail servers on the first launch and is null on the
// second one, which runs without any server.
;(() => {
  if (window.top !== window) return
  const ports = window.__SMOKE_PORTS__
  let step = 'start'
  // What a person would paste into the settings of an agent.
  let pasted = ''

  const all = (selector) => [...document.querySelectorAll(selector)]
  const one = (selector) => document.querySelector(selector)
  const named = (selector, text) => all(selector).find((e) => e.textContent.trim() === text)
  const row = (subject) => named('.msg-row__subject', subject)?.closest('.msg-row')

  // What the core told the interface lately, the newest first: macOS cuts a long message off.
  const told = []
  function listenIn() {
    for (const name of ['mail:flags', 'sync:progress']) {
      window.__TAURI__.event.listen(name, ({ payload }) => {
        if (name === 'sync:progress' && !payload.done && !payload.stored) return
        told.unshift(`${Math.round(performance.now())} ${name} ${JSON.stringify(payload)}`)
        if (told.length > 20) told.pop()
      })
    }
  }

  async function until(what, check) {
    step = what
    document.title = `SMOKE STEP ${what}`
    const deadline = performance.now() + 30_000
    for (;;) {
      const found = check()
      if (found) return found
      if (performance.now() > deadline) {
        const { tagName, className } = document.activeElement
        throw new Error(
          `never happened: ${what}. Window ${innerWidth} × ${innerHeight}, ` +
            `focus on ${tagName} ${className}. Errors: ${all('[role="alert"]').map((e) => e.textContent)}. ` +
            `At ${Math.round(performance.now())} the core had told: ${told.join('; ')}. On screen: ${document.body.innerText.slice(0, 900)}`
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  const click = async (what, find) => (await until(what, find)).click()
  async function type(selector, text) {
    const input = await until(`the field ${selector}`, () => one(selector))
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const openFolder = (name) =>
    click(`the folder ${name}`, () => named('.sidebar__folder-name', name))
  const showing = (...subjects) =>
    until(`the list ${subjects.join(', ')}`, () => {
      const shown = all('.msg-row__subject').map((e) => e.textContent.trim())
      return shown.sort().join('|') === subjects.sort().join('|')
    })
  const bodyShows = (text) =>
    until(`the body "${text}"`, () => {
      const frame = one('.msg-body__frame')
      return (
        frame?.getAttribute('sandbox') === 'allow-popups' && frame.srcdoc.includes(text) && frame
      )
    })
  // Everything that is set up once is a tab of one window.
  async function openTab(name) {
    await click('the settings', () => named('.sidebar__label', 'Settings'))
    await click(`the tab ${name}`, () => named('.settings__tab', name))
    await until(`the tab ${name} to open`, () => named('.settings__tab[aria-selected="true"]', name))
  }
  const closeSettings = () => {
    one('.settings .compose__close').click()
    return until('the settings to close', () => !one('.settings'))
  }
  const themeButton = (name) => named('.settings .cal-seg__btn', name)

  async function addAccount(email, protocol, port) {
    await click('the provider list', () =>
      named('.provider-row__label', 'Other mailbox')
        ?.closest('.provider-row')
        .querySelector('button')
    )
    await type('#email', email)
    if (protocol === 'pop3') {
      all('.onb-protocol__opt')
        .find((e) => e.textContent.startsWith('POP3'))
        .click()
    }
    await type('#username', email)
    await type('#password', 'correct horse')
    await type('#imap-host', 'localhost')
    await type('#imap-port', String(port))
    await type('#smtp-host', 'localhost')
    await type('#smtp-port', String(ports[1]))
    for (const server of ['imap', 'smtp']) {
      const security = one(`#${server}-security`)
      if (security.value !== 'tls') throw new Error(`${server} security is ${security.value}`)
    }
    one('.onb-form button[type="submit"]').click()
  }

  async function compose(subject, text) {
    await click('the compose button', () => one('.inbox-header__compose:not(:disabled)'))
    await type('#compose-to', 'ann@example.test')
    await type('.compose__form input.compose__input[type="text"]', subject)
    await type('.compose__body', text)
  }

  // The draft that is opened again later must not have it in its text.
  async function addSignature() {
    await openTab('Signatures')
    await click('the new signature', () => named('.compose__attach', '+ New signature'))
    await until('the editor to take the focus', () =>
      document.activeElement?.closest('.rules__editor')
    )
    const surface = one('.sig-editor__surface')
    surface.textContent = 'John Doe'
    surface.dispatchEvent(new Event('input', { bubbles: true }))
    one('.rules__toggle input').click()
    await click('the save button', () => named('.compose__send', 'Save signature'))
    await until('the signature', () => named('.rules__item-name', 'Untitled signature · default'))
    one('.compose__close').click()
    await click('the compose button', () => one('.inbox-header__compose:not(:disabled)'))
    await until('the signature under the text', () =>
      named('.compose__signature-preview', 'John Doe')
    )
    one('.compose__close').click()
    await until('the composer to close', () => !one('.compose__form'))
  }

  // A message does not leave while a field of its template is empty.
  async function useTemplate() {
    await click('the compose button', () => one('.inbox-header__compose:not(:disabled)'))
    await type('#compose-to', 'Ann Example <ann@example.test>')
    await click('the templates', () => one('[data-tip="Insert a template"]'))
    await click('the way to the editor', () => named('.inbox-ctxmenu__item', 'Edit templates…'))
    await click('the new template', () => named('.templates__new', 'New template'))
    await until('the template editor', () => one('.templates__editor'))
    const [name, subject] = all('.templates__editor input')
    name.value = 'Invoice sent'
    subject.value = 'Invoice for {month}'
    for (const field of [name, subject]) field.dispatchEvent(new Event('input', { bubbles: true }))
    await type('.templates__editor textarea', 'Hello , for {month}.')
    one('.templates__editor textarea').setSelectionRange(6, 6)
    named('.templates__field', 'First name').click()
    one('.templates__editor .compose__send').click()
    await until('the template', () => named('.templates .rules__item-name', 'Invoice sent'))
    await closeSettings()
    one('[data-tip="Insert a template"]').click()
    await click('the template in the list', () => named('.inbox-ctxmenu__item', 'Invoice sent'))
    const text = one('.compose__form .compose__body')
    await until('the text of the template', () => text.value === 'Hello Ann, for {month}.')
    await until('the note', () =>
      named('.compose__form [role="status"]', 'Fill in {month} before sending.')
    )
    one('.compose__form .compose__send').click()
    await until('the empty field', () => {
      const chosen = text.value.slice(text.selectionStart, text.selectionEnd)
      return document.activeElement === text && chosen === '{month}'
    })
    await type('.compose__form .compose__body', 'Hello Ann, for May.')
    await type('.compose__form input.compose__input[type="text"]', 'Invoice for May')
    await until('the note to go', () => !one('.compose__form [role="status"]'))
    one('.compose__close').click()
    await click('the discard button', () => named('.compose__footer button', 'Discard'))
    await until('the composer to close', () => !one('.compose__form'))
  }

  // The sender of a received message is a contact, and a group is enough to write to its people.
  async function completeRecipient() {
    await openTab('Contacts')
    const person = await until('the contact', () =>
      all('.rules__item').find((e) => e.textContent.includes('ann@example.test'))
    )
    person.querySelector('button').click()
    await type('.rules__editor input[placeholder="Family, Work"]', 'Friends')
    one('.rules__editor .compose__send').click()
    await until('the group', () => named('.contacts__group', 'Friends'))
    one('.compose__close').click()
    await click('the compose button', () => one('.inbox-header__compose:not(:disabled)'))
    await type('#compose-to', 'fri')
    await until('the group to be offered', () => named('.recipients__name', 'Friends'))
    one('#compose-to').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    await until('the chosen address', () => one('#compose-to').value.includes('ann@example.test'))
    await until('the list of contacts to close', () => !one('.recipients__list'))
    one('.compose__close').click()
    await click('the discard button', () => named('.compose__footer button', 'Discard'))
    await until('the composer to close', () => !one('.compose__form'))
  }

  // Nothing here reads the message again, so the mark comes from the window that shows it.
  async function openWindow() {
    row('Design review').click()
    await bodyShows('Please review the layout.')
    row('Design review').querySelector('[aria-label="Mark as unread"]').click()
    await until('the unread message', () =>
      row('Design review').querySelector('[aria-label="Mark as read"]')
    )
    await click('the window button', () => one('.icon-btn[aria-label="Open in window"]'))
    await until('the message to be read in its own window', () =>
      row('Design review').querySelector('[aria-label="Mark as unread"]')
    )
  }

  const ruleText = 'When Subject contains “design”: mark as read'

  // The rule stays for the second launch.
  async function sortMail() {
    row('Design review').querySelector('[aria-label="Mark as unread"]').click()
    await until('the message to be unread for the rule', () =>
      row('Design review').querySelector('[aria-label="Mark as read"]')
    )
    await openTab('Rules')
    await click('the new rule', () => named('.compose__attach', '+ New rule'))
    const field = await until('the condition', () => one('[aria-label="Condition field"]'))
    field.value = '2'
    field.dispatchEvent(new Event('change', { bubbles: true }))
    await type('.rules__row input', 'design')
    one('.rules__editor .compose__send').click()
    await until('the rule', () => named('.rules__item-summary', ruleText))
    await click('the run button', () => named('.compose__attach', 'Run on the inbox'))
    await until('the result', () => named('.rules__status', '1 message changed.'))
    one('.compose__close').click()
    await until('the message to be read', () =>
      row('Design review')?.querySelector('[aria-label="Mark as unread"]')
    )
  }

  const keepRunning = () => all('.settings-modal .switch')[0]
  const notify = () => all('.settings-modal .switch')[1]

  // The choice stays for the second launch.
  async function chooseSettings() {
    await openTab('General')
    await until('the choices', () => notify()?.checked && !notify().disabled)
    // Nothing is asked here: there is no network.
    await until('the version', () => named('.settings-modal__text', 'Not checked yet.'))
    if (!named('.update__btn', 'Check now')) throw new Error('no way to look for an update')
    notify().click()
    await until('the choice', () => !notify().checked)
    // Without a tray there is no such choice.
    if (!keepRunning().disabled) {
      keepRunning().click()
      await until('the choice about the tray', () => keepRunning().checked)
    }
    one('.compose__close').click()
  }

  // Its own server, a key that is refused and the right one. The second launch has the choice.
  async function connectAssistant() {
    const key = 'sk-smoke-only'
    const change = (field, value) => {
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const save = (value) => {
      one('.assistant__key input').value = value
      one('.assistant__key button').click()
    }
    await openTab('Assistant')
    const choice = await until('the assistant to be off', () => {
      const choice = one('.settings-modal .switch')
      return choice?.disabled === false && !choice.checked && choice
    })
    choice.click()
    const provider = await until('the providers', () => one('[aria-label="Provider"]:enabled'))
    change(provider, 'Own server')
    const address = await until('the address', () => one('[aria-label="Address"]:not([readonly])'))
    change(address, 'http://ai.example.test/v1')
    await until('the unencrypted address to be refused', () =>
      one('.assistant__refusal')?.textContent.includes('https://')
    )
    await until('the address again', () => one('[aria-label="Address"]:not([readonly])'))
    change(address, ports[3])
    await until('the server to ask for a key', () =>
      one('.assistant__failed')?.textContent.includes('refused this key')
    )
    save('sk-wrong')
    await until('the refusal', () => one('.assistant__key input[aria-invalid="true"]:not([readonly])'))
    save(key)
    await until('the key to be saved', () => one('.assistant__saved'))
    const model = await until('the models', () => one('[aria-label="Model"]:enabled'))
    if (model.options.length !== 3 || model.value) throw new Error('a model was chosen unasked')
    change(model, 'smoke-small')
    await until('the model', () => one('[aria-label="Model"]:enabled')?.value === 'smoke-small')
    await until('the check', () =>
      one('.settings-modal [role="status"]')?.textContent.startsWith('Works. Checked today at')
    )
    if (document.documentElement.outerHTML.includes(key)) throw new Error('the page has the key')
    await closeSettings()
  }

  // With one account it is chosen already.
  async function addAgent() {
    await openTab('Agents')
    const choice = await until('the agents to be off', () => {
      const choice = one('.settings-modal .switch')
      return choice?.disabled === false && !choice.checked && choice
    })
    if (one('.agents__add')) throw new Error('an agent can be added while agents are off')
    choice.click()
    await click('the new agent', () => one('.agents__add:enabled'))
    const settings = await until('what to paste', () => one('.agents__settings'))
    pasted = `{${settings.textContent}}`
    await type('.agents__name input', 'Smoke agent')
    named('.agents__rights button', 'Everything').click()
    one('.agents__foot [type="submit"]').click()
    await until('the agent', () =>
      named('.agents__row .settings-modal__text', 'Everything · me@example.test · not used yet')
    )
    if (document.documentElement.outerHTML.includes('nva_')) throw new Error('the page has the key')
    await closeSettings()
  }

  async function useAssistant() {
    const button = (text) => () => all('.ai-row button:not(:disabled)').find((e) => e.textContent === text)
    const field = () => one('.inline-reply__text')
    const reads = (text) => until(`the reply "${text}"`, () => field().value === text)
    row('Design review').click()
    await bodyShows('Please review the layout.')
    await click('the summary button', () => named('.ai-pill', 'Summarize'))
    await until('the summary', () =>
      button('Close')() && one('.ai-card__text').textContent === 'Ann asks for a review.'
    )
    button('Close')().click()
    await until('the summary to close', () => !one('.ai-card'))

    await click('the reply button', () => one('.icon-btn[aria-label="Reply"]'))
    await click('the draft button', button('Draft a reply'))
    await until('the draft to end', button('Rewrite'))
    await reads('Hi Ann,\n\nLooks good.')
    button('Undo')().click()
    await reads('')
    await type('.inline-reply__text', 'Thanks, I')
    await click('the button to go on', button('Continue my text'))
    await reads('Thanks, I will look')
    if (!one('.inline-reply .compose__send').disabled) throw new Error('half a text can be sent')
    button('Stop')().click()
    await until('the writing to stop', button('Rewrite'))
    await reads('Thanks, I will look')

    const tone = one('.ai-tone')
    tone.value = 'formal'
    tone.dispatchEvent(new Event('change', { bubbles: true }))
    button('Rewrite')().click()
    await until('the failure', () => one('.ai-failure')?.textContent.includes('too many requests'))
    await reads('Thanks, I')
    one('.inline-reply .compose__cancel').click()
    await until('the reply to close', () => !field())
  }

  // It stays for the second launch. Its window is not opened: there is no network here.
  async function addApp() {
    await openTab('Apps')
    await until('the known apps', () => named('.rules__item-name', 'Slack'))
    await click('the new app', () => named('.compose__attach', '+ Add app'))
    await until('the fields', () => all('.rules__editor input').length === 3)
    const [name, address] = all('.rules__editor input')
    for (const [field, text] of [
      [name, 'Notes'],
      [address, 'http://notes.example.test']
    ]) {
      field.value = text
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    one('.rules__editor .compose__send').click()
    await until('the refusal', () => one('.compose__error')?.textContent.includes('https://'))
    address.value = 'notes.example.test'
    address.dispatchEvent(new Event('input', { bubbles: true }))
    one('.rules__editor .compose__send').click()
    await until('the app in the list', () =>
      named('.rules__item-summary', 'https://notes.example.test/')
    )
    one('.compose__close').click()
    await until('the app in the sidebar', () => named('.sidebar__label', 'Notes'))
  }

  // The server is silent about the last page of this folder: without the button it never ends.
  async function stopDownload() {
    await until('the progress of the download', () =>
      /me@example\.test · Letters, folder \d of \d · 200 messages/.test(
        one('.sync-progress__label')?.textContent
      )
    )
    one('.sync-progress__cancel').click()
    await until('the download to stop', () => !one('.sync-progress'))
  }

  // The message that was chosen opens, not the newest of its conversation, and it is in sight.
  async function openOlder() {
    await openFolder('Letters')
    // The hidden window on Linux has no size: only the first few rows are there.
    await click('an older letter', () => row('Letter 197'))
    await until('the chosen letter', () => {
      const messages = all('.thread-msg')
      const list = one('.thread-view__messages')?.getBoundingClientRect()
      const chosen = messages[3]
      return (
        messages.length === 200 &&
        messages.findIndex((e) => e.matches('.thread-msg--open')) === 3 &&
        chosen.querySelector('.msg-body__frame') &&
        (!list.height || Math.abs(chosen.getBoundingClientRect().top - list.top) < 2)
      )
    })
  }

  async function firstLaunch() {
    await addAccount('me@example.test', 'imap', ports[0])
    await showing('Design review', 'Roadmap notes')
    // The tips come with the first account, and go for good.
    await until('the first tip', () => named('.tour__title', 'Your mail, in one list'))
    one('.tour__next').click()
    await until('the second tip', () => named('.tour__title', 'Lanes sort the mail for you'))
    one('.tour__skip').click()
    await until('the tips to go', () => !one('.tour'))
    await stopDownload()
    await until('the exported theme', () => document.documentElement.dataset.theme === 'dark')

    row('Design review').click()
    const frame = await bodyShows('Please review the layout.')
    if (/<script/i.test(frame.srcdoc)) throw new Error('a script from the message was kept')
    await until('the tracking pixel to be named', () =>
      one('.msg-body .msg-body__banner')?.textContent.includes('1 tracking pixel (t.example.test)')
    )
    await until('the opened message to be read', () =>
      row('Design review')?.querySelector('[aria-label="Mark as unread"]')
    )
    row('Design review').querySelector('[aria-label="Star"]').click()
    await until('the star', () => row('Design review').querySelector('[aria-label="Remove star"]'))

    row('Roadmap notes').click()
    await bodyShows('The notes are here.')
    await until('one stop for Tab in the list', () => all('.msg-row[tabindex="0"]').length === 1)
    const archive = () => row('Roadmap notes').querySelector('[aria-label="Archive"]').click()
    archive()
    await showing('Design review')
    await click('the way back', () => named('.undo-bar__btn', 'Undo'))
    await showing('Design review', 'Roadmap notes')
    archive()
    await showing('Design review')

    await openWindow()
    await sortMail()
    await chooseSettings()
    await connectAssistant()
    await addAgent()
    await useAssistant()
    await addApp()
    await completeRecipient()
    await addSignature()
    await useTemplate()
    await compose('Smoke draft', 'Not finished yet.')
    one('.compose__save-draft').click()
    await until('the draft to be saved', () => !one('.compose__form'))
    await compose('Smoke answer', 'Sent from the smoke run.')
    one('.compose__send[type="submit"]').click()

    await click('the account', () => named('.sidebar__label', 'me@example.test'))
    await openOlder()
    await openFolder('Archive')
    await showing('Roadmap notes')
    await openFolder('Drafts')
    await showing('Smoke draft')
    await changeDraft()
    await fileMail()
    await findFile()
    // Sending waits for the undo time; then the copy goes to the Sent folder.
    await openFolder('Sent')
    await showing('Smoke answer')
    const whom = row('Smoke answer').querySelector('.msg-row__sender').textContent
    if (!whom.startsWith('To ')) throw new Error(`a sent message is shown as from ${whom}`)
    row('Smoke answer').click()
    await click('the reminder', () => named('.thread-msg .remind', 'Remind me'))
    await click('three days', () => [...document.querySelectorAll('.inbox-ctxmenu__item')].find((item) => item.textContent.startsWith('In 3 days')))
    await until('the reminder to be kept', () => one('.thread-msg .remind--on'))

    await openTab('General')
    await click('the system theme', () => themeButton('System'))
    await until('the system theme', () => themeButton('System').ariaPressed === 'true')
    await click('the tab Accounts', () => named('.settings__tab', 'Accounts'))
    await click('the add account button', () => named('.accounts-panel button', 'Add account'))
    await addAccount('old@example.test', 'pop3', ports[2])
    await click('the POP3 account', () => named('.sidebar__label', 'old@example.test'))
    await showing('Old mailbox')
    row('Old mailbox').click()
    await bodyShows('Fetched over POP3.')
    await answerInvitation()
    await answerAgent()
  }

  // The agent asks four times. Nothing leaves and nothing moves without a click.
  async function answerAgent() {
    // Not through `step`: this title has to stay until the other side has seen it.
    document.title = `SMOKE AGENT ${pasted}`
    const shown = (text) => () => one('.question__fields')?.textContent.includes(text)
    const button = (name) => () => named('.question button:not(:disabled)', name)
    while (!shown('Tostranger@example.test')()) await new Promise((resolve) => setTimeout(resolve, 50))
    if (one('.question__text').textContent !== 'Hi Ann,\n\nThe layout is fine.') {
      throw new Error('the question does not show the whole text')
    }
    if (!one('.question [role="note"]').textContent.startsWith('stranger@example.test is not in')) {
      throw new Error('nobody warns about the stranger')
    }
    await click('the refusal', button('Do not send'))
    await until('the second question', shown('Toann@example.test'))
    if (one('.question [role="note"]')) throw new Error('Ann is in the conversation')
    await click('the permission', button('Send'))
    await until('the question about the invitation', shown('EventStudio visit'))
    if (!shown('Organizerann@example.test')() || !shown('AnswerAccept')()) {
      throw new Error(`the invitation reads ${one('.question__fields').textContent}`)
    }
    await click('the answer to the invitation', button('Send'))
    await until('the question about the event', shown('EventSmoke move'))
    if (!shown('1 Jul 2030 · All day')() || !shown('5 Jul 2030')()) {
      throw new Error(`the event reads ${one('.question__fields').textContent}`)
    }
    if (button('Edit first')()) throw new Error('there is nothing to edit')
    await click('the change', button('Change'))
    await until('the question to go', () => !one('.question'))
  }

  const everyDay = () =>
    until('the event on every day of the week', () => {
      const titles = all('.cal-card__title')
      return titles.length === 7 && titles.every((e) => e.textContent === 'Stand-up') && titles[0]
    })

  async function answerInvitation() {
    await click('the answer', () => named('.invite-card__btn', 'Accept'))
    await until('the answer to stay', () => one('.invite-card__btn[aria-pressed="true"]'))
    await click('the calendar', () => named('.sidebar__label', 'Calendar'))
    await everyDay()
    await click('the new event', () => named('.cal-new', 'New event'))
    await type('.cal-modal input[placeholder="Add a title"]', 'Lunch')
    const [from, to] = all('.cal-modal input[type="time"]')
    from.value = '08:15'
    from.dispatchEvent(new Event('input', { bubbles: true }))
    if (to.value !== '09:15') throw new Error(`the end does not follow the start: ${to.value}`)
    one('.cal-modal button[type="submit"]').click()
    await until('the event', () => named('.cal-card__title', 'Lunch'))
    named('.cal-card__title', 'Lunch').closest('button').click()
    await click('the delete button', () => named('.cal-btn', 'Delete'))
    await until('the window to close', () => !one('.cal-modal'))
    await everyDay()
  }

  // The server must hold one draft after this: the new one replaces the old one.
  async function changeDraft() {
    await click('the Drafts lane', () => named('.sidebar__lane .sidebar__label', 'Drafts'))
    await showing('Smoke draft')
    row('Smoke draft').click()
    const text = await until('the stored draft', () => one('.compose__body'))
    if (text.value.trim() !== 'Not finished yet.') throw new Error(`the draft reads ${text.value}`)
    if (one('#compose-to').value !== 'ann@example.test') throw new Error('the recipient is lost')
    await type('.compose__form input.compose__input[type="text"]', 'Changed draft')
    one('.compose__save-draft').click()
    await showing('Changed draft')
    await click('the account', () => named('.sidebar__label', 'me@example.test'))
  }

  // The menu of an element, opened as the mouse and the menu key do.
  async function menu(element, choice) {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await click(`the choice ${choice}`, () => named('[role="menuitem"]', choice))
  }

  // Everything ends where it was: the message in the archive, and no folder left over.
  async function fileMail() {
    await click('the new folder button', () => named('.sidebar__folder-new', 'New folder'))
    await type('.sidebar__folder-input', 'Projects')
    one('.sidebar__folder-input').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
    await until('the new folder', () => named('.sidebar__folder-name', 'Projects'))
    await openFolder('Archive')
    await showing('Roadmap notes')
    row('Roadmap notes').querySelector('.msg-row__select').click()
    await click('the button that moves them', () =>
      one('.inbox-bulkbar [aria-label="Move to folder"]')
    )
    await click('the folder to move to', () => named('[role="menuitem"]', 'Projects'))
    await until('the archive to be empty', () => !row('Roadmap notes'))
    if (one('.inbox-bulkbar')) throw new Error('a message that is gone is still selected')
    await openFolder('Projects')
    await showing('Roadmap notes')
    // Put off, and called back before its time.
    await menu(row('Roadmap notes'), 'Snooze: Tomorrow morning')
    // A folder shows everything that lives in it, so the row stays and says when.
    await until('the message to be put off', () =>
      row('Roadmap notes')?.querySelector('.msg-row__time').textContent.includes('Tomorrow')
    )
    await click('the Snoozed lane', () => named('.sidebar__lane .sidebar__label', 'Snoozed'))
    await showing('Roadmap notes')
    await menu(row('Roadmap notes'), 'Show again now')
    await until('the message to come back', () => !row('Roadmap notes'))
    await click('the account', () => named('.sidebar__label', 'me@example.test'))
    await openFolder('Projects')
    await showing('Roadmap notes')
    // From where it is read.
    row('Roadmap notes').click()
    await click('the button that moves it', () =>
      one('.thread-view__filing [aria-label="Move to folder"]')
    )
    await click('the folder Archive', () => named('[role="menuitem"]', 'Archive'))
    await until('the message to close', () => !one('.reading-pane'))
    await openFolder('Archive')
    await showing('Roadmap notes')
    await menu(named('.sidebar__folder-name', 'Projects').closest('button'), 'Delete…')
    await click('the question', () => named('.sidebar__folder-confirm-btn', 'Delete'))
    await until('the folder to go', () => !named('.sidebar__folder-name', 'Projects'))
  }

  async function findFile() {
    const choose = (label, text) => {
      const list = one(`.inbox-filters [aria-label="${label}"]`)
      list.value = [...list.options].find((e) => e.textContent === text).value
      list.dispatchEvent(new Event('change', { bubbles: true }))
    }
    // Mail that was moved meanwhile asked for a new pass, and it went on where the first stopped.
    await type('input[aria-label="Search mail"]', 'beginning')
    await showing('The beginning')
    await type('input[aria-label="Search mail"]', 'plan')
    await until('the filters', () => one('.inbox-filters'))
    choose('Look for', 'Files')
    await click('the file', () => one('.attach-row [aria-label="Preview plan.txt"]'))
    await until('the text of the file', () =>
      one('.attach-preview__text')?.textContent.includes('Ship the search. Знайди.')
    )
    choose('Folder', 'INBOX')
    await until('no file in another folder', () => !one('.attach-row'))
    choose('Folder', 'Archive')
    await click('the message of the file', () => one('.attach-row'))
    await bodyShows('The notes are here.')
  }

  // A font file without letters loads well, and the system draws the text with another font.
  async function lettersOfInter() {
    const pen = document.createElement('canvas').getContext('2d')
    for (const letter of ['W', 'Ж']) {
      await document.fonts.load('40px Inter', letter)
      const [ours, other] = ['Inter, monospace', 'monospace'].map((family) => {
        pen.font = `40px ${family}`
        return pen.measureText(letter).width
      })
      if (ours === other) throw new Error(`Inter has no ${letter}`)
    }
  }

  // An agent on this computer needs no server. Nobody has chosen one, so none is started.
  async function askAgent() {
    const change = async (name, value) => {
      const field = await until(`the field ${name}`, () =>
        one(`[aria-label="${name}"]:enabled:not([readonly])`)
      )
      field.value = value
      field.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await change('Provider', 'Agent on this computer')
    const agent = await until('the agents', () => one('[aria-label="Agent"]:enabled'))
    if (agent.options.length > 1 && agent.value) throw new Error('an agent was chosen unasked')
    if (one('.assistant__key, [aria-label="Model"]')) throw new Error('an agent was asked for a key')
    if (!one('[aria-label="Command"]')) await change('Agent', 'A')
    await change('Command', 'no-such-agent')
    await until('the missing agent', () =>
      one('.assistant__failed')?.textContent.includes('is not found on this computer')
    )
    await change('Command', window.__SMOKE_AGENT__)
    await until('the agent to work', () =>
      one('.settings-modal [role="status"]')?.textContent.startsWith('Works. Checked today at')
    )
    const model = one('[aria-label="Model"]')
    if (model.options.length !== 3 || model.value) throw new Error('the models of the agent')
    await change('Model', 'smoke-small')
    await until('its model', () => one('[aria-label="Model"]:enabled')?.value === 'smoke-small')
    await closeSettings()
    // This one is whole on the disk.
    row('Old mailbox').click()
    await bodyShows('Fetched over POP3.')
    await click('the summary button', () => named('.ai-pill', 'Summarize'))
    await until('the summary of the agent', () =>
      one('.ai-card__text')?.textContent === 'The agent has read it.'
    )
  }

  // The star that the agent took off after the first launch comes back.
  async function undoAgent() {
    if (row('Design review').querySelector('[aria-label="Remove star"]')) {
      throw new Error('the agent did not take the star off')
    }
    await openTab('Agents')
    await until('the agent of the first launch', () =>
      one('.agents__row .settings-modal__text')?.textContent.includes('me@example.test · last used ')
    )
    one('.agents__log').click()
    await until('what it looked for', () => named('.agents__row span', 'Searched for “layout”'))
    await click('the way back', () => one('[aria-label="Undo: Took the star off 1 message"]'))
    await until('the line to be undone', () => one('.agents__undone'))
    await click('the event of the agent', () => one('[aria-label="Undo: Added an event: Smoke plan"]:enabled'))
    await until('the event to be gone', () => all('.agents__undone').length === 2)
    one('.agents__back').click()
    await until('the list of agents', () => one('.agents__log'))
    await closeSettings()
  }

  async function secondLaunch() {
    await lettersOfInter()
    await openTab('General')
    await until('the choice of the first launch', () => notify()?.disabled === false)
    if (notify().checked) throw new Error('the settings were not kept')
    if (!keepRunning().disabled && !keepRunning().checked) {
      throw new Error('the choice about the tray was not kept')
    }
    one('.compose__close').click()
    await showing('Design review', 'Old mailbox')
    if (one('.tour')) throw new Error('the tips came again')
    await undoAgent()
    row('Old mailbox').click()
    await bodyShows('Fetched over POP3.')
    row('Design review').click()
    await bodyShows('Please review the layout.')
    if (!row('Design review').querySelector('[aria-label="Remove star"]')) {
      throw new Error('the star is lost')
    }
    await openTab('Assistant')
    await until('the stored model', () => one('[aria-label="Model"]:enabled')?.value === 'smoke-small')
    await until('the missing server', () => one('.assistant__failed'))
    await askAgent()
    await openTab('Rules')
    await until('the stored rule', () => named('.rules__item-summary', ruleText))
    one('.compose__close').click()
    await until('the rules to close', () => !one('.rules'))
    await until('the stored app', () => named('.sidebar__label', 'Notes'))
    await click('the calendar', () => named('.sidebar__label', 'Calendar'))
    ;(await everyDay()).closest('button').click()
    await until('the stored answer', () => named('.cal-rsvp__btn--active', 'Going'))
    one('.cal-modal__close').click()
    await until('the event to close', () => !one('.cal-modal'))
    await click('all accounts', () => named('.sidebar__label', 'All accounts'))
    await until('the inbox', () => row('Design review'))
    row('Design review').click()
    await bodyShows('Please review the layout.')
    await pressKeys()
    // The exported theme is imported once. A later choice must win over it.
    await openTab('General')
    await until('the chosen theme', () => themeButton('System')?.ariaPressed === 'true')
    await closeSettings()
    await click('the account', () => named('.sidebar__label', 'me@example.test'))
    await openFolder('Archive')
    await showing('Roadmap notes')
    await openFolder('Drafts')
    await showing('Changed draft')
    await openFolder('Sent')
    await until('what the agent sent', () => row('Re: Design review') && row('Smoke answer'))
    await type('input[aria-label="Search mail"]', 'layout')
    await showing('Design review')
    await writeOffline()
  }

  // The second key is `r` as a Ukrainian keyboard sends it.
  async function pressKeys() {
    const press = (key, code) =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true })
      )
    const open = () => one('.msg-row--selected')
    const before = await until('an open message', open)
    press(before.nextElementSibling ? 'ArrowDown' : 'ArrowUp')
    await until('the next message', () => open() && open() !== before)
    // In a narrow window, as the hidden one is on Linux, the message covers the list.
    await until(
      'the focus on its row',
      () => document.activeElement === open() || getComputedStyle(open()).visibility === 'hidden'
    )
    await until('its text', () => one('.thread-msg__actions'))
    const had = document.activeElement
    press('к', 'KeyR')
    await until('the reply field', () => document.activeElement.matches('.inline-reply__text'))
    press('Escape', 'Escape')
    await until('the focus to come back', () => document.activeElement === had)
  }

  // The queue needs no server: a message is on disk first, and it can be taken back.
  async function writeOffline() {
    row('Design review').click()
    await click('the reply button', () => one('.icon-btn[aria-label="Reply"]'))
    await type('.inline-reply__text', 'Looks good.')
    await click('the send button', () => one('.inline-reply .compose__send:not(:disabled)'))
    await click('the undo button', () => one('.undo-bar__btn'))
    const text = await until('the message to come back', () => one('.compose__body'))
    if (!/^Looks good\.\n\n.*wrote:\n> /s.test(text.value)) {
      throw new Error(`the reply reads ${text.value}`)
    }
    await until('the focus in the composer', () =>
      one('dialog[open]')?.contains(document.activeElement)
    )
    await type('.compose__body', 'Changed.')
    one('.compose__close').click()
    await click('the question', () => named('.compose__footer button', 'Discard'))
    await until('the composer to close', () => !one('.compose__form'))

    await compose('Smoke schedule', 'Later.')
    await type('#compose-to', 'not an address')
    one('.compose__schedule-open').click()
    await click('the schedule button', () => one('.compose__schedule-confirm'))
    await until('the wrong address', () => one('.compose__form [role="alert"]'))
    await type('#compose-to', 'ann@example.test')
    one('.compose__schedule-confirm').click()
    await until('the message to be scheduled', () => !one('.compose__form'))
    await click('the outbox', () => named('.sidebar__label', 'Outbox'))
    await until('the scheduled message', () => named('.scheduled-row__subject', 'Smoke schedule'))
  }

  window.addEventListener('DOMContentLoaded', () => {
    listenIn()
    ;(ports ? firstLaunch() : secondLaunch()).then(
      () => (document.title = 'SMOKE PASS'),
      (error) => (document.title = `SMOKE FAIL ${step}: ${error}`.replace(/\s+/g, ' '))
    )
  })
})()
