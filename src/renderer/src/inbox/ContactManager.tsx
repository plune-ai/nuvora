import { useCallback, useEffect, useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import type { AccountSummary, MailContact, MailContactGroup } from '@shared/ipc'
import { accountColor, accountLabel, errorText, formatMessageTime } from './util'
import { contactInitials, contactLabel, contactStats } from './contacts'
import Icon from './icons'

/**
 * The contact manager (#40): a modal listing contacts with their correspondence stats and groups,
 * plus an editor for one at a time. Same shape as the rule builder and signature manager.
 *
 * Avatars are **initials**, not Gravatar: fetching one would send a hash of every correspondent's
 * address to a third party each time this list opens, which is a poor trade in a local-first mail
 * client. The monogram reuses the account palette so a contact's colour is stable.
 */

interface Draft {
  id?: number
  accountId: number
  email: string
  name: string
}

export interface ContactManagerProps {
  accounts: AccountSummary[]
  now: number
  onClose: () => void
}

function ContactManager({ accounts, now, onClose }: ContactManagerProps): React.JSX.Element {
  useEscapeToClose(onClose)
  const [contacts, setContacts] = useState<MailContact[]>([])
  const [groups, setGroups] = useState<MailContactGroup[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [newGroup, setNewGroup] = useState('')

  const load = useCallback((): void => {
    Promise.all([window.mailAPI.listContacts(), window.mailAPI.listContactGroups()])
      .then(([c, g]) => {
        setContacts(c)
        setGroups(g)
      })
      .catch((e) => setError(errorText(e)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const run = useCallback(
    (op: Promise<unknown>): void => {
      setError(null)
      op.then(() => load()).catch((e) => setError(errorText(e)))
    },
    [load]
  )

  const save = useCallback((): void => {
    if (!draft) return
    if (draft.email.trim() === '') {
      setError('A contact needs an address')
      return
    }
    const op = window.mailAPI.saveContact({
      id: draft.id,
      accountId: draft.accountId,
      email: draft.email,
      name: draft.name.trim() || null
    })
    setDraft(null)
    run(op)
  }, [draft, run])

  // Filter locally: the whole list is already loaded, and a round-trip per keystroke would be
  // slower than scanning an array of contacts.
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? contacts.filter(
        (c) =>
          c.email.toLowerCase().includes(needle) || (c.name ?? '').toLowerCase().includes(needle)
      )
    : contacts

  return (
    <div className="compose-overlay" role="presentation">
      <section className="compose rules" role="dialog" aria-modal="true" aria-label="Contacts">
        <header className="compose__header">
          <span className="compose__title">Contacts</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>

        {error ? (
          <p className="compose__error" role="alert">
            {error}
          </p>
        ) : null}

        {draft ? (
          <div className="rules__editor">
            <label className="compose__field">
              <span className="compose__label">Name</span>
              <input
                className="compose__input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="compose__field">
              <span className="compose__label">Address</span>
              <input
                className="compose__input"
                value={draft.email}
                onChange={(e) => setDraft({ ...draft, email: e.target.value })}
              />
            </label>
            <label className="compose__field">
              <span className="compose__label">Account</span>
              <select
                className="compose__input"
                value={draft.accountId}
                disabled={draft.id != null}
                onChange={(e) => setDraft({ ...draft, accountId: Number(e.target.value) })}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            </label>
            <footer className="compose__footer">
              <span className="compose__spacer" />
              <button type="button" className="compose__cancel" onClick={() => setDraft(null)}>
                Cancel
              </button>
              <button type="button" className="compose__send" onClick={save}>
                Save contact
              </button>
            </footer>
          </div>
        ) : (
          <div className="rules__list-wrap">
            <div className="contacts__filter">
              <input
                className="compose__input"
                placeholder="Filter contacts…"
                aria-label="Filter contacts"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <ul className="rules__list">
              {shown.map((c) => (
                <li key={c.id} className="rules__item">
                  <span
                    className="contacts__avatar"
                    style={{ background: accountColor(c.id) }}
                    aria-hidden="true"
                  >
                    {contactInitials(c)}
                  </span>
                  <span className="rules__item-body">
                    <span className="rules__item-name">{contactLabel(c)}</span>
                    <span className="rules__item-summary">
                      {c.email}
                      {contactStats(c) ? ` · ${contactStats(c)}` : ''}
                      {c.lastSeen != null ? ` · last ${formatMessageTime(c.lastSeen, now)}` : ''}
                    </span>
                    {groups.length > 0 ? (
                      <span className="contacts__groups">
                        {groups
                          .filter((g) => g.accountId === c.accountId)
                          .map((g) => {
                            const member = c.groupIds.includes(g.id)
                            return (
                              <button
                                key={g.id}
                                type="button"
                                className={`contacts__group${member ? ' contacts__group--on' : ''}`}
                                aria-pressed={member}
                                onClick={() =>
                                  run(window.mailAPI.setContactGroupMember(g.id, c.id, !member))
                                }
                              >
                                {g.name}
                              </button>
                            )
                          })}
                      </span>
                    ) : null}
                  </span>
                  <span className="rules__item-actions">
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({
                          id: c.id,
                          accountId: c.accountId,
                          email: c.email,
                          name: c.name ?? ''
                        })
                      }
                    >
                      Edit
                    </button>
                    <button type="button" onClick={() => run(window.mailAPI.deleteContact(c.id))}>
                      Delete
                    </button>
                  </span>
                </li>
              ))}
              {shown.length === 0 ? (
                <li className="msg-list__empty">
                  {contacts.length === 0 ? 'No contacts yet.' : 'Nothing matches.'}
                </li>
              ) : null}
            </ul>

            <footer className="compose__footer">
              <button
                type="button"
                className="compose__attach"
                onClick={() => {
                  const accountId = accounts[0]?.id
                  if (accountId == null) {
                    setError('Add an account first')
                    return
                  }
                  setDraft({ accountId, email: '', name: '' })
                }}
              >
                + New contact
              </button>
              {/* Groups are created here rather than in their own screen — there is one field's
                  worth of them, and they only mean anything next to the contacts they hold. */}
              <input
                className="contacts__new-group"
                placeholder="New group…"
                aria-label="New group name"
                value={newGroup}
                onChange={(e) => setNewGroup(e.target.value)}
                onKeyDown={(e) => {
                  const accountId = accounts[0]?.id
                  if (e.key !== 'Enter' || !newGroup.trim() || accountId == null) return
                  run(window.mailAPI.createContactGroup(accountId, newGroup.trim()))
                  setNewGroup('')
                }}
              />
              <span className="compose__spacer" />
              <button type="button" className="compose__cancel" onClick={onClose}>
                Close
              </button>
            </footer>
          </div>
        )}
      </section>
    </div>
  )
}

export default ContactManager
