import { useCallback, useEffect, useRef, useState } from 'react'
import type { MailContact } from '@shared/ipc'
import { completeRecipients, contactLabel, splitRecipients } from './contacts'

/**
 * A recipient input with contact completion (#40).
 *
 * Only the fragment after the last separator is queried, so a half-typed third address doesn't
 * search on the two already entered — and choosing a suggestion replaces just that fragment
 * (`completeRecipients`), leaving settled addresses untouched.
 *
 * The dropdown is a plain absolutely-positioned list rather than `<datalist>`: datalist can only
 * offer one string per entry, and a contact needs its name *and* address shown while inserting a
 * combined `Name <address>` value.
 */

export interface RecipientFieldProps {
  id?: string
  className?: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}

function RecipientField({
  id,
  className,
  value,
  disabled,
  onChange
}: RecipientFieldProps): React.JSX.Element {
  const [suggestions, setSuggestions] = useState<MailContact[]>([])
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  // Query on the fragment being typed. Debounced like the mail search (#33) so a fast typist
  // doesn't fire a query per keystroke; `active` drops a slow response for a superseded fragment.
  const fragment = splitRecipients(value).typing
  useEffect(() => {
    if (!open) return
    let active = true
    const timer = setTimeout(() => {
      window.mailAPI
        .completeContacts(fragment, 8)
        .then((list) => {
          if (active) setSuggestions(list)
        })
        .catch((e) => console.error('[compose] contact completion failed:', e))
    }, 120)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [fragment, open])

  // Close when focus or a click leaves the field+list; a click *inside* must not close before the
  // suggestion's own handler runs.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  const choose = useCallback(
    (contact: MailContact): void => {
      onChange(completeRecipients(value, contact))
      setOpen(false)
    },
    [onChange, value]
  )

  return (
    <div className="recipients" ref={wrapRef}>
      <input
        id={id}
        className={className}
        value={value}
        disabled={disabled}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.stopPropagation() // don't close the composer — just the dropdown
            setOpen(false)
          }
        }}
      />
      {open && suggestions.length > 0 ? (
        <ul className="recipients__list" role="listbox">
          {suggestions.map((c) => (
            <li key={c.id} role="none">
              <button
                type="button"
                role="option"
                aria-selected="false"
                className="recipients__option"
                // mousedown, not click: the input's blur would otherwise close the list first.
                onMouseDown={(e) => {
                  e.preventDefault()
                  choose(c)
                }}
              >
                <span className="recipients__name">{contactLabel(c)}</span>
                <span className="recipients__email">{c.email}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export default RecipientField
