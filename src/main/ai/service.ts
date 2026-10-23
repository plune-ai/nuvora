import type { Dao } from '@main/db/dao'
import { aiComplete, type AiResult } from './provider'
import { loadAiConfig } from './config'

/**
 * The AI features over the provider (#51/#52): thread summaries and reply drafts.
 *
 * The mail content comes from the DAO in the main process — the renderer never ships
 * mail text anywhere except to the user's own configured AI provider. Every function
 * is config-aware: without a usable AI configuration the features don't exist (the
 * UI hides them), and every failure — network, key, rate limit — is data.
 *
 * Prompts are deliberately plain and short: the tone rules come from the DS (calm,
 * declarative), and the model is instructed to answer in the language of the thread.
 */

/** One mail in the thread text: sender, date, body. */
function renderMessage(from: string | null, date: number | null, body: string | null): string {
  const when = date ? new Date(date).toISOString().slice(0, 16).replace('T', ' ') : 'unknown date'
  return `From ${from ?? 'unknown'} at ${when}:\n${body ?? '(no text)'}`
}

/** Assemble the thread's text for a prompt, oldest first, bodies when fetched. */
function threadText(dao: Dao, messageId: number): { subject: string; text: string } | null {
  const base = dao.messages.get(messageId)
  if (!base) return null
  const rows = base.thread_id != null ? dao.messages.listByThread(base.thread_id) : [base]
  const subject = base.subject ?? '(no subject)'
  const parts = rows.map((m) => renderMessage(m.from_name ?? m.from_address, m.date, m.body_text))
  return { subject, text: parts.join('\n\n---\n\n') }
}

const SUMMARY_SYSTEM =
  'You are an email assistant. Summarize email threads. Answer in the same language the ' +
  'thread is written in. Be concise and factual: 2–4 sentences, plain text, no greetings, ' +
  'no markdown, no lists unless the thread itself enumerates items. Name what is asked of ' +
  'the reader and any deadline.'

const REPLY_SYSTEM =
  'You are an email assistant. Draft replies to email threads. Answer in the same language ' +
  "the thread is written in. Match the thread's tone: short, calm, declarative. Output only " +
  "the reply body — no subject, no greeting block that repeats the recipient's name, no " +
  'signature, no markdown.'

export interface AiService {
  /** Whether AI affordances should exist at all (a usable config is present). */
  available(): boolean
  /** Why AI is unavailable — shown once in the UI when a feature is attempted. */
  unavailableReason(): string | null
  /** #52: a short summary of the thread containing `messageId`. */
  summarize(messageId: number): Promise<AiResult>
  /**
   * #51/#52: a drafted reply to the thread, as plain text for the composer. `tone`
   * restyles the draft; `continueFrom` extends the user's half-written text instead of
   * starting over.
   */
  draftReply(
    messageId: number,
    options?: { tone?: string; continueFrom?: string }
  ): Promise<AiResult>
}

export interface AiServiceDeps {
  dao: Dao
  env?: Record<string, string | undefined>
  /** Overrides for tests. */
  complete?: typeof aiComplete
}

export function createAiService(deps: AiServiceDeps): AiService {
  const loaded = loadAiConfig(deps.env ?? process.env)
  const config = loaded.ok ? loaded.config : null
  const complete = deps.complete ?? aiComplete

  return {
    available: () => config != null,
    unavailableReason: () => (config ? null : loaded.ok === false ? loaded.reason : null),

    async summarize(messageId: number): Promise<AiResult> {
      if (!config) return { ok: false, message: loaded.ok === false ? loaded.reason : '' }
      const thread = threadText(deps.dao, messageId)
      if (!thread) return { ok: false, message: 'That message no longer exists.' }
      return complete(
        { config, fetchFn: (deps as { fetchFn?: typeof fetch }).fetchFn },
        {
          system: SUMMARY_SYSTEM,
          prompt: `Summarize this email thread ("${thread.subject}"):\n\n${thread.text}`
        }
      )
    },

    async draftReply(
      messageId: number,
      options?: { tone?: string; continueFrom?: string }
    ): Promise<AiResult> {
      if (!config) return { ok: false, message: loaded.ok === false ? loaded.reason : '' }
      const thread = threadText(deps.dao, messageId)
      if (!thread) return { ok: false, message: 'That message no longer exists.' }
      const toneLine = options?.tone ? ` Write in a ${options.tone} tone.` : ''
      const prompt = options?.continueFrom
        ? `Continue this half-written reply to the email thread ("${thread.subject}").${toneLine} ` +
          `Do not repeat what is already written — pick up exactly where it stops:\n\n` +
          `---\n${options.continueFrom}\n---\n\nThe thread being replied to:\n\n${thread.text}`
        : `Draft a reply to this email thread ("${thread.subject}") from the recipient's point of view.${toneLine} The last message is the one to answer:\n\n${thread.text}`
      return complete(
        { config, fetchFn: (deps as { fetchFn?: typeof fetch }).fetchFn },
        { system: REPLY_SYSTEM, prompt }
      )
    }
  }
}
