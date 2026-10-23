/**
 * AI provider configuration (#51): reads the LLM credentials from the environment —
 * the key never reaches the renderer; every AI call runs in the main process and only
 * the generated text crosses the IPC boundary.
 *
 * Three providers, selected by `AI_PROVIDER`:
 * - `anthropic` — Claude via api.anthropic.com (`x-api-key` header, Messages API).
 * - `openai` — ChatGPT via api.openai.com (Bearer, Chat Completions).
 * - `openrouter` — any OpenRouter model (Bearer, OpenAI-compatible Chat Completions).
 *
 * Keys: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` respectively; the
 * model comes from `AI_MODEL` (or the provider-specific `OPENROUTER_MODEL`/`ANTHROPIC_MODEL`/
 * `OPENAI_MODEL` overrides, first match wins). Dev reads `.env` via `process.loadEnvFile()`
 * (already wired in the entry point); a packaged build reads the machine environment.
 */

export type AiProvider = 'anthropic' | 'openai' | 'openrouter'

export interface AiConfig {
  provider: AiProvider
  apiKey: string
  model: string
}

/** The env names we consult, per provider — first match wins for the model. */
const MODEL_ENV: Record<AiProvider, string[]> = {
  anthropic: ['AI_MODEL', 'ANTHROPIC_MODEL'],
  openai: ['AI_MODEL', 'OPENAI_MODEL'],
  openrouter: ['AI_MODEL', 'OPENROUTER_MODEL']
}

const KEY_ENV: Record<AiProvider, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY'
}

const PROVIDERS: AiProvider[] = ['anthropic', 'openai', 'openrouter']

/**
 * Load the AI config, or `null` with a human reason when it isn't usable — an absent
 * config is an ordinary state (the AI affordances simply don't show), not an error.
 * `env` is injected: tests pass literals, production passes `process.env`.
 */
export function loadAiConfig(
  env: Record<string, string | undefined>
): { ok: true; config: AiConfig } | { ok: false; reason: string } {
  const raw = env['AI_PROVIDER']?.trim().toLowerCase()
  if (!raw) return { ok: false, reason: 'AI_PROVIDER is not set.' }
  if (!PROVIDERS.includes(raw as AiProvider)) {
    return { ok: false, reason: `AI_PROVIDER '${raw}' is not one of: ${PROVIDERS.join(', ')}.` }
  }
  const provider = raw as AiProvider
  const apiKey = env[KEY_ENV[provider]]?.trim()
  if (!apiKey) {
    return { ok: false, reason: `${KEY_ENV[provider]} is not set for the ${provider} provider.` }
  }
  const model = MODEL_ENV[provider].map((k) => env[k]?.trim()).find((m) => m)
  if (!model) {
    return { ok: false, reason: `No model set — set AI_MODEL or ${MODEL_ENV[provider][1]}.` }
  }
  return { ok: true, config: { provider, apiKey, model } }
}

/** The chat-completions endpoint per provider (Anthropic uses its Messages API). */
export function endpointFor(config: AiConfig): string {
  if (config.provider === 'anthropic') return 'https://api.anthropic.com/v1/messages'
  if (config.provider === 'openai') return 'https://api.openai.com/v1/chat/completions'
  return 'https://openrouter.ai/api/v1/chat/completions'
}
