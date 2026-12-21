import { useCallback, useState } from 'react'
import { AiBlock, AiChip } from './ai-chip'
import { runAi, useAiAvailable, type AiChipState } from './ai-hooks'
import { toComposedMessage } from './compose'
import { buildReplyDraft } from './reply'
import { canSendReply, QUICK_TEMPLATES, withReplyText } from './quick-reply'
import { errorText } from './util'

/**
 * The inline reply box (#41): send a short reply from under a message, without opening the
 * composer.
 *
 * It reuses the entire #158 reply path — `mail:replyContext` for addressing and quoting,
 * `buildReplyDraft` to assemble the draft, `mail:send` to deliver. The only thing that differs from
 * the modal composer is the shell, which is why this file is short: recipients, subject, threading
 * headers and quoting are all decided by code that already existed.
 *
 * The reply context is fetched **on send**, not on open. Opening the box is a cheap, frequent
 * gesture and often gets abandoned; the round trip belongs on the action that actually needs it.
 */

export interface InlineReplyProps {
  messageId: number
  /** Hand off to the full composer, carrying whatever has been typed so far. */
  onExpand: (text: string) => void
  onClose: () => void
  /** A sent reply refreshes the thread, so the reply shows up in it. */
  onSent: () => void
}

function InlineReply({
  messageId,
  onExpand,
  onClose,
  onSent
}: InlineReplyProps): React.JSX.Element {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // #52: smart reply — an AI-drafted reply fills the box for the user to edit before sending.
  const aiAvailable = useAiAvailable()
  const [ai, setAi] = useState<AiChipState>({ running: false, text: null, error: null })
  // #51: tone select + continue — the two small AI controls. Tone restyles a fresh
  // draft; Continue extends whatever is half-written in the box instead of starting over.
  const [tone, setTone] = useState('neutral')
  const draftAi = (continueFrom?: string): void => {
    void runAi(setAi, () =>
      window.mailAPI.aiDraftReply(messageId, {
        tone: tone !== 'neutral' ? tone : undefined,
        continueFrom: continueFrom?.trim() ? continueFrom : undefined
      })
    ).then(() =>
      setAi((cur) => {
        if (cur.text != null) {
          setText(continueFrom?.trim() ? `${continueFrom.trim()} ${cur.text}` : cur.text)
        }
        return cur
      })
    )
  }

  const send = useCallback(async (): Promise<void> => {
    if (sending || !canSendReply(text)) return
    setSending(true)
    setError(null)
    try {
      const ctx = await window.mailAPI.getReplyContext(messageId)
      if (!ctx) {
        setError('That message is no longer available to reply to.')
        setSending(false)
        return
      }
      const draft = withReplyText(buildReplyDraft(ctx, 'reply'), text)
      const result = await window.mailAPI.sendMessage(ctx.accountId, toComposedMessage(draft))
      if (!result.ok) {
        setError(result.message)
        setSending(false)
        return
      }
      // Queued counts as sent here: the outbox (#31) owns delivery from that point, and holding the
      // box open would suggest the user still has something to do.
      onSent()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setSending(false)
    }
  }, [messageId, text, sending, onSent, onClose])

  return (
    <div className="inline-reply">
      <div className="ai-row">
        <AiChip
          available={aiAvailable}
          running={ai.running}
          label="Draft reply"
          onClick={() => draftAi()}
        />
        {text.trim() && aiAvailable ? (
          <button
            type="button"
            className="ai-chip"
            disabled={ai.running}
            onClick={() => draftAi(text)}
          >
            ✨ Continue
          </button>
        ) : null}
        {aiAvailable ? (
          <select
            className="ai-tone"
            aria-label="Reply tone"
            value={tone}
            onChange={(e) => setTone(e.target.value)}
          >
            <option value="neutral">Neutral</option>
            <option value="formal">Formal</option>
            <option value="casual">Casual</option>
            <option value="friendly">Friendly</option>
            <option value="concise">Concise</option>
          </select>
        ) : null}
      </div>
      <AiBlock state={ai} />
      <textarea
        className="inline-reply__text"
        autoFocus
        rows={3}
        placeholder="Write a quick reply…"
        aria-label="Quick reply"
        value={text}
        disabled={sending}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Ctrl/Cmd+Enter sends — the convention every mail client shares. Escape closes the box
          // without touching the thread; stopPropagation so it doesn't also close the reading pane.
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void send()
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            onClose()
          }
        }}
      />

      {error ? (
        <p className="compose__error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="inline-reply__templates">
        {QUICK_TEMPLATES.map((template) => (
          <button
            key={template}
            type="button"
            className="inline-reply__template"
            disabled={sending}
            // Append rather than replace: a template is a starting phrase, not the whole message.
            onClick={() => setText((t) => (t.trim() ? `${t.trimEnd()} ${template}` : template))}
          >
            {template}
          </button>
        ))}
      </div>

      <div className="inline-reply__actions">
        <button
          type="button"
          className="compose__send"
          disabled={sending || !canSendReply(text)}
          onClick={() => void send()}
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
        <button
          type="button"
          className="compose__cancel"
          disabled={sending}
          onClick={() => onExpand(text)}
        >
          Open composer
        </button>
        <button type="button" className="compose__cancel" disabled={sending} onClick={onClose}>
          Cancel
        </button>
        <span className="inline-reply__hint">Ctrl+Enter to send</span>
      </div>
    </div>
  )
}

export default InlineReply
