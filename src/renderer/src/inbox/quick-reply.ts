import type { ComposeDraft } from './compose'

/**
 * Pure quick-reply logic (#41): the canned templates, and how typed text is joined to the quoted
 * body a reply already carries.
 *
 * The inline form reuses the whole #158 reply path — `getReplyContext` for addressing and quoting,
 * `buildReplyDraft` to assemble it, `mail:send` to deliver. All that differs is the shell: no
 * modal, one field. So the only new decision is where the user's text goes relative to the quote,
 * which is this module.
 */

/**
 * The canned replies offered under the input. Short, tone-neutral acknowledgements — the messages
 * worth sending without opening a composer. Deliberately a fixed list rather than a stored,
 * user-editable one: that would be a table, a manager and a migration to answer "ok, thanks".
 * ponytail: make them editable if anyone asks for a fifth.
 */
export const QUICK_TEMPLATES: readonly string[] = [
  'Thanks!',
  'Got it — I’ll take a look.',
  'Sounds good.',
  'Can we discuss this?'
]

/**
 * Put the user's text above the quoted material a reply draft already holds.
 *
 * Top-posting is the convention every mail client's reply box follows, and `buildReplyDraft`
 * produces a body that is entirely quote. A blank message returns the draft untouched — the caller
 * refuses to send it, and this stays a pure join.
 */
export function withReplyText(draft: ComposeDraft, text: string): ComposeDraft {
  const written = text.trim()
  if (written === '') return draft
  return { ...draft, body: draft.body ? `${written}\n\n${draft.body}` : written }
}

/**
 * Is this inline reply ready to send? Only the text matters — the recipients and subject came from
 * the message being replied to, so there is nothing else for the user to get wrong.
 */
export function canSendReply(text: string): boolean {
  return text.trim() !== ''
}
