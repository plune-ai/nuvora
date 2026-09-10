import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from './icons'

/**
 * The HTML signature editor (#39): a `contenteditable` surface with a small formatting toolbar.
 *
 * `contenteditable` is the platform's own rich-text editor — no dependency, and the browser handles
 * selection, undo and IME for free. The formatting commands go through `document.execCommand`,
 * which is deprecated but has no replacement short of implementing selection surgery by hand; it
 * works in every Chromium, which is the only engine this app runs on.
 * ponytail: execCommand until it actually breaks; a Selection-API rewrite is a lot of code to buy
 * the same four buttons.
 *
 * **Paste is forced to plain text.** That is the security posture, not a convenience: it means the
 * only markup in a signature is what this toolbar produced, so nothing arbitrary — a script tag, an
 * event handler, a tracking pixel — can arrive by pasting from a web page and then be mailed out
 * under the user's name. It also removes any need to sanitize on save.
 */

export interface SignatureEditorProps {
  /** The stored HTML; read once to seed the surface (the DOM owns it while editing). */
  value: string
  /** Both forms, on every edit — the caller stores the pair. */
  onChange: (html: string, text: string) => void
}

function SignatureEditor({ value, onChange }: SignatureEditorProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  // Seed the surface once per edited signature. Not a controlled component: writing `innerHTML` on
  // every render would move the caret to the start on each keystroke, which is exactly the bug
  // contenteditable is notorious for. `value` is the initial content, the DOM is the truth after.
  useEffect(() => {
    const el = ref.current
    if (el && el.innerHTML !== value) el.innerHTML = value
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed only; see above
  }, [])

  const emit = useCallback((): void => {
    const el = ref.current
    if (el) onChange(el.innerHTML, el.innerText)
  }, [onChange])

  /** Run a formatting command on the current selection, then report the new content. */
  const exec = useCallback(
    (command: string, argument?: string): void => {
      ref.current?.focus()
      document.execCommand(command, false, argument)
      emit()
    },
    [emit]
  )

  // An inline URL field rather than `window.prompt` — Electron doesn't implement prompt(), and a
  // modal dialog over a modal is worse UX anyway. Null while closed.
  const [urlFor, setUrlFor] = useState<'link' | 'image' | null>(null)
  const [url, setUrl] = useState('')

  const commitUrl = useCallback((): void => {
    const value = url.trim()
    // Only http(s) — and mailto for links. A `javascript:` href in a signature would be a script
    // the user mails to other people, which is the one thing this editor must never produce.
    const ok = urlFor === 'link' ? /^(https?:|mailto:)/i.test(value) : /^https?:/i.test(value)
    if (ok) exec(urlFor === 'link' ? 'createLink' : 'insertImage', value)
    setUrlFor(null)
    setUrl('')
  }, [url, urlFor, exec])

  return (
    <div className="sig-editor">
      <div className="sig-editor__toolbar" role="toolbar" aria-label="Signature formatting">
        <button type="button" aria-label="Bold" title="Bold" onClick={() => exec('bold')}>
          <b>B</b>
        </button>
        <button type="button" aria-label="Italic" title="Italic" onClick={() => exec('italic')}>
          <i>I</i>
        </button>
        <button
          type="button"
          aria-label="Underline"
          title="Underline"
          onClick={() => exec('underline')}
        >
          <u>U</u>
        </button>
        <button
          type="button"
          aria-label="Add link"
          title="Add link"
          onClick={() => setUrlFor('link')}
        >
          Link
        </button>
        <button
          type="button"
          aria-label="Add image"
          title="Add image"
          onClick={() => setUrlFor('image')}
        >
          Image
        </button>
        {urlFor ? (
          <input
            className="sig-editor__url"
            autoFocus
            aria-label={urlFor === 'link' ? 'Link URL' : 'Image URL'}
            placeholder={urlFor === 'link' ? 'https:// or mailto:' : 'https://…'}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitUrl()
              else if (e.key === 'Escape') setUrlFor(null)
            }}
          />
        ) : null}
        <button
          type="button"
          aria-label="Clear formatting"
          title="Clear formatting"
          onClick={() => exec('removeFormat')}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div
        ref={ref}
        className="sig-editor__surface compose__body"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Signature content"
        onInput={emit}
        onPaste={(e) => {
          // Plain text only — see the note above: it keeps the markup to what the toolbar made.
          e.preventDefault()
          document.execCommand('insertText', false, e.clipboardData.getData('text/plain'))
          emit()
        }}
      />
    </div>
  )
}

export default SignatureEditor
