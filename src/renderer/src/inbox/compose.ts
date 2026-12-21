import type { ComposedMessage, MailSignature, PickedAttachment } from '@shared/ipc'

/**
 * Pure compose logic for the plain-text composer (#157). The `Compose` component is untested
 * glue (Vitest has no DOM here), so recipient parsing, validation and the draft→wire mapping all
 * live here where they can be unit-tested. Rich-text body + inline images are a follow-up; this
 * slice sends a plain-text body only.
 */

/** The mutable form state the composer edits. Recipients are raw strings until send. */
export interface ComposeDraft {
  accountId: number | null
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  attachments: PickedAttachment[]
  /** RFC 5322 threading headers when this draft is a reply (#158); absent for a fresh compose. */
  inReplyTo?: string
  references?: string
  /**
   * The signature appended to this message (#39), or null for none. Held apart from `body` so the
   * user can switch signatures without their text being edited around it — and so the HTML form
   * survives, which is what makes the sent message multipart.
   */
  signature?: MailSignature | null
}

/** Escape text for embedding in the HTML part. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * The body as HTML: the user's plain text escaped and line-broken, then the signature's HTML.
 *
 * This is the whole of the "HTML signature over a plain-text composer" decision (#39). The body is
 * never authored as HTML — it is escaped, so nothing a user types can inject markup — and only the
 * signature contributes real HTML. Returns null when there is no signature, which is what keeps an
 * ordinary message a plain-text one rather than needlessly multipart.
 */
export function toHtmlBody(draft: ComposeDraft): string | null {
  const signature = draft.signature
  if (!signature || signature.bodyHtml.trim() === '') return null
  const body = escapeHtml(draft.body).replace(/\r?\n/g, '<br>')
  return `<div>${body}</div><br>${signature.bodyHtml}`
}

/** The body as plain text: the user's text, then the signature's text form after a separator. */
export function toTextBody(draft: ComposeDraft): string {
  const signature = draft.signature
  if (!signature || signature.bodyText.trim() === '') return draft.body
  // `-- ` is the RFC 3676 signature delimiter; clients that trim signatures on reply look for it.
  return `${draft.body}\n\n-- \n${signature.bodyText}`
}

/** A blank draft, optionally pre-selecting the sending account. */
export function emptyDraft(accountId: number | null): ComposeDraft {
  return { accountId, to: '', cc: '', bcc: '', subject: '', body: '', attachments: [] }
}

/** Split a recipients field (comma / semicolon / newline separated) into trimmed, non-empty addresses. */
export function parseRecipients(field: string): string[] {
  return field
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * Validate a draft for sending: an account must be chosen and at least one `To` recipient present.
 * Returns a human message for the first problem, or null when the draft is ready to send. Address
 * *format* isn't checked here — the SMTP server is the authority (a bad address comes back as a
 * `permanent` {@link SendMessageResult}).
 */
export function validateDraft(draft: ComposeDraft): string | null {
  if (draft.accountId == null) return 'Choose an account to send from'
  if (parseRecipients(draft.to).length === 0) return 'Add at least one recipient'
  return null
}

/** Build the wire message from a draft. Empty cc/bcc/attachments are omitted, not sent as `[]`. */
export function toComposedMessage(draft: ComposeDraft): ComposedMessage {
  const cc = parseRecipients(draft.cc)
  const bcc = parseRecipients(draft.bcc)
  const html = toHtmlBody(draft)
  return {
    to: parseRecipients(draft.to),
    ...(cc.length > 0 ? { cc } : {}),
    ...(bcc.length > 0 ? { bcc } : {}),
    subject: draft.subject,
    text: toTextBody(draft),
    // #39: only a signature makes the message multipart — without one it stays plain text.
    ...(html ? { html } : {}),
    // Threading headers ride along only for a reply (#158) — a fresh compose leaves them unset.
    ...(draft.inReplyTo ? { inReplyTo: draft.inReplyTo } : {}),
    ...(draft.references ? { references: draft.references } : {}),
    ...(draft.attachments.length > 0
      ? { attachments: draft.attachments.map((a) => ({ filename: a.filename, path: a.path })) }
      : {})
  }
}

/**
 * The inverse of {@link toComposedMessage}: rebuild an editable draft from a wire message. Used to
 * reopen a cancelled scheduled send in the composer (#37) — editing one is cancel + reopen.
 *
 * Attachment sizes are lost on the round-trip (the wire form carries only filename + path, which is
 * all a re-send needs), so they come back as `null` — the composer shows the name without a size.
 * A path-less attachment (inline `content`, which this composer never produces) is dropped: the
 * draft's attachment list is a list of files on disk.
 */
export function draftFromComposed(accountId: number, message: ComposedMessage): ComposeDraft {
  return {
    accountId,
    to: message.to.join(', '),
    cc: message.cc?.join(', ') ?? '',
    bcc: message.bcc?.join(', ') ?? '',
    subject: message.subject,
    body: message.text ?? '',
    attachments: (message.attachments ?? [])
      .filter((a): a is typeof a & { path: string } => a.path != null)
      .map((a) => ({ path: a.path, filename: a.filename, size: null })),
    ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
    ...(message.references ? { references: message.references } : {})
  }
}
