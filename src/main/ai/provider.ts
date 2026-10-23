import type { AiConfig } from './config'
import { endpointFor } from './config'

/**
 * The LLM call (#51/#52): one system prompt + one user prompt in, plain text out.
 *
 * All three providers speak over one function: Anthropic's Messages API differs in
 * headers and body shape from the OpenAI-compatible Chat Completions (OpenAI and
 * OpenRouter share it), so the request builders branch but the caller never does.
 * `fetch` is injected — the service unit-tests against a fake with no network.
 *
 * Errors are data, not throws: an over-limit API, a refused key, a hung endpoint —
 * the UI shows the reason and the user retries or moves on.
 */

const TIMEOUT_MS = 30_000
/** Cap the generated draft — a reply or summary never needs more. */
const MAX_TOKENS = 1024

export type AiResult = { ok: true; text: string } | { ok: false; message: string }

export interface AiRequest {
  /** The standing instruction (who the assistant is, what a good answer looks like). */
  system: string
  /** The task: the mail content and what to produce. */
  prompt: string
}

interface ProviderWire {
  headers: (apiKey: string) => Record<string, string>
  body: (config: AiConfig, req: AiRequest) => unknown
  /** Extract the text from a provider-specific success payload. */
  text: (payload: unknown) => string | null
}

const anthropicWire: ProviderWire = {
  headers: (apiKey) => ({
    'content-type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01'
  }),
  body: (config, req) => ({
    model: config.model,
    max_tokens: MAX_TOKENS,
    system: req.system,
    messages: [{ role: 'user', content: req.prompt }]
  }),
  text: (payload) => {
    // Messages API: content is an array of blocks; concatenate the text ones.
    const content = (payload as { content?: { type?: string; text?: string }[] })?.content
    if (!Array.isArray(content)) return null
    return (
      content
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('') || null
    )
  }
}

const chatWire: ProviderWire = {
  headers: (apiKey) => ({
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`
  }),
  body: (config, req) => ({
    model: config.model,
    max_tokens: MAX_TOKENS,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.prompt }
    ]
  }),
  text: (payload) => {
    const choices = (payload as { choices?: { message?: { content?: string } }[] })?.choices
    return choices?.[0]?.message?.content ?? null
  }
}

function wireFor(provider: AiConfig['provider']): ProviderWire {
  return provider === 'anthropic' ? anthropicWire : chatWire
}

export interface AiDeps {
  config: AiConfig
  fetchFn?: typeof fetch
  now?: () => number
}

/** Run one AI completion. All failure shapes — network, HTTP, refusal, junk body — are data. */
export async function aiComplete(deps: AiDeps, req: AiRequest): Promise<AiResult> {
  const wire = wireFor(deps.config.provider)
  let res: Response
  try {
    res = await (deps.fetchFn ?? fetch)(endpointFor(deps.config), {
      method: 'POST',
      headers: wire.headers(deps.config.apiKey),
      body: JSON.stringify(wire.body(deps.config, req)),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, message: `The AI provider could not be reached: ${message}` }
  }

  if (res.status === 401 || res.status === 403) {
    return { ok: false, message: 'The API key was refused — check the AI key in your environment.' }
  }
  if (res.status === 429) {
    return {
      ok: false,
      message: 'The AI provider rate-limited the request — try again in a moment.'
    }
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    return {
      ok: false,
      message: `The AI provider returned ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`
    }
  }

  let payload: unknown
  try {
    payload = await res.json()
  } catch {
    return { ok: false, message: 'The AI provider returned a non-JSON response.' }
  }
  const text = wire.text(payload)
  if (!text?.trim()) return { ok: false, message: 'The AI provider returned an empty response.' }
  return { ok: true, text: text.trim() }
}
