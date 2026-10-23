import { describe, expect, it, vi } from 'vitest'

import { endpointFor, loadAiConfig } from '../src/main/ai/config'
import { aiComplete } from '../src/main/ai/provider'
import { createAiService } from '../src/main/ai/service'

// The AI layer (#51/#52): the provider wires (Anthropic Messages vs OpenAI-compatible
// Chat Completions), the config reader, and the service's thread→prompt assembly.
// `fetch` is a mock — no network, per repo convention for protocol/IO code.

describe('loadAiConfig', () => {
  it('reads provider, key and model; model falls back per provider', () => {
    const result = loadAiConfig({
      AI_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or',
      OPENROUTER_MODEL: 'deepseek/deepseek-v4.1-flash'
    })
    expect(result).toEqual({
      ok: true,
      config: { provider: 'openrouter', apiKey: 'sk-or', model: 'deepseek/deepseek-v4.1-flash' }
    })
    expect(loadAiConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k', AI_MODEL: 'gpt-x' })).toEqual(
      { ok: true, config: { provider: 'openai', apiKey: 'k', model: 'gpt-x' } }
    )
    expect(
      loadAiConfig({
        AI_PROVIDER: 'anthropic',
        ANTHROPIC_API_KEY: 'k',
        ANTHROPIC_MODEL: 'claude-x'
      })
    ).toEqual({ ok: true, config: { provider: 'anthropic', apiKey: 'k', model: 'claude-x' } })
  })

  it('refuses missing pieces as data with reasons', () => {
    expect(loadAiConfig({}).ok).toBe(false)
    expect(loadAiConfig({ AI_PROVIDER: 'azure' }).ok).toBe(false)
    const noKey = loadAiConfig({ AI_PROVIDER: 'anthropic', ANTHROPIC_MODEL: 'm' })
    expect(noKey.ok).toBe(false)
    if (!noKey.ok) expect(noKey.reason).toContain('ANTHROPIC_API_KEY')
    const noModel = loadAiConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k' })
    expect(noModel.ok).toBe(false)
    if (!noModel.ok) expect(noModel.reason).toContain('model')
  })
})

describe('aiComplete (#51)', () => {
  const config = { provider: 'openrouter' as const, apiKey: 'sk-or', model: 'm1' }

  const jsonOk = (payload: unknown) => async () =>
    new Response(JSON.stringify(payload), { status: 200 })

  it('speaks the OpenAI-compatible wire and extracts the text', async () => {
    const fetchFn = vi.fn(jsonOk({ choices: [{ message: { content: '  Draft text.  ' } }] }))
    const result = await aiComplete(
      { config, fetchFn: fetchFn as unknown as typeof fetch },
      { system: 'be calm', prompt: 'write it' }
    )
    expect(result).toEqual({ ok: true, text: 'Draft text.' })

    const [url, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions')
    const body = JSON.parse(String(init.body))
    expect(body.model).toBe('m1')
    expect(body.messages).toEqual([
      { role: 'system', content: 'be calm' },
      { role: 'user', content: 'write it' }
    ])
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-or')
  })

  it('speaks the Anthropic Messages wire for the anthropic provider', async () => {
    const fetchFn = vi.fn(jsonOk({ content: [{ type: 'text', text: 'Claude says hi' }] }))
    const result = await aiComplete(
      {
        config: { provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-x' },
        fetchFn: fetchFn as unknown as typeof fetch
      },
      { system: 's', prompt: 'p' }
    )
    expect(result).toEqual({ ok: true, text: 'Claude says hi' })
    const [url, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('sk-ant')
    const body = JSON.parse(String(init.body))
    expect(body.system).toBe('s')
    expect(body.messages[0].content).toBe('p')
  })

  it('maps refusals, rate limits and HTTP failures to data', async () => {
    const refusal = await aiComplete(
      {
        config,
        fetchFn: (async () => new Response('denied', { status: 401 })) as unknown as typeof fetch
      },
      { system: 's', prompt: 'p' }
    )
    expect(refusal.ok).toBe(false)
    if (!refusal.ok) expect(refusal.message).toContain('API key')

    const limited = await aiComplete(
      {
        config,
        fetchFn: (async () => new Response('', { status: 429 })) as unknown as typeof fetch
      },
      { system: 's', prompt: 'p' }
    )
    expect(limited.ok).toBe(false)
    if (!limited.ok) expect(limited.message).toContain('rate-limited')

    const http = await aiComplete(
      {
        config,
        fetchFn: (async () =>
          new Response('boom detail', { status: 500 })) as unknown as typeof fetch
      },
      { system: 's', prompt: 'p' }
    )
    expect(http.ok).toBe(false)
    if (!http.ok) expect(http.message).toContain('boom detail')
  })

  it('reports network failures and empty responses as data', async () => {
    const offline = await aiComplete(
      {
        config,
        fetchFn: (async () => {
          throw new Error('ENETDOWN')
        }) as unknown as typeof fetch
      },
      { system: 's', prompt: 'p' }
    )
    expect(offline.ok).toBe(false)
    if (!offline.ok) expect(offline.message).toContain('could not be reached')

    const empty = await aiComplete(
      {
        config,
        fetchFn: jsonOk({ choices: [{ message: { content: '' } }] }) as unknown as typeof fetch
      },
      { system: 's', prompt: 'p' }
    )
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.message).toContain('empty')
  })

  it('builds the per-provider endpoint', () => {
    expect(endpointFor({ provider: 'openai', apiKey: 'k', model: 'm' })).toContain('api.openai.com')
  })
})

describe('createAiService — thread assembly (#52)', () => {
  /** A DAO fake with one two-message thread, bodies fetched. */
  function harness(): {
    service: ReturnType<typeof createAiService>
    captured: { system: string; prompt: string }[]
  } {
    const rows = [
      {
        id: 1,
        thread_id: 9,
        subject: 'Invoice',
        from_name: 'Alice',
        from_address: 'alice@x.com',
        date: Date.parse('2026-09-10T10:00:00Z'),
        body_text: 'Please pay by Friday.'
      },
      {
        id: 2,
        thread_id: 9,
        subject: 'Invoice',
        from_name: 'Bob',
        from_address: 'bob@y.com',
        date: Date.parse('2026-09-10T11:00:00Z'),
        body_text: 'Will do today.'
      }
    ]
    const captured: { system: string; prompt: string }[] = []
    const complete = vi.fn(async (_deps: unknown, req: { system: string; prompt: string }) => {
      captured.push(req)
      return { ok: true, text: 'AI output' }
    })
    const service = createAiService({
      dao: {
        messages: {
          get: (id: number) => rows.find((r) => r.id === id),
          listByThread: (tid: number) => rows.filter((r) => r.thread_id === tid)
        }
      } as never,
      env: {
        AI_PROVIDER: 'openrouter',
        OPENROUTER_API_KEY: 'k',
        OPENROUTER_MODEL: 'm'
      },
      complete: complete as never
    })
    return { service, captured }
  }

  it('summarize feeds the whole thread, oldest first, into the prompt', async () => {
    const { service, captured } = harness()
    const result = await service.summarize(2)
    expect(result.ok).toBe(true)
    expect(captured[0].prompt).toContain('Please pay by Friday.')
    expect(captured[0].prompt).toContain('Will do today.')
    expect(captured[0].prompt.indexOf('Friday')).toBeLessThan(captured[0].prompt.indexOf('today'))
  })

  it('draftReply asks for a reply from the recipient point of view', async () => {
    const { service, captured } = harness()
    await service.draftReply(1)
    expect(captured[0].prompt).toContain('Draft a reply')
  })

  it('carries tone and continueFrom into the prompt (#51)', async () => {
    const { service, captured } = harness()
    await service.draftReply(1, { tone: 'formal', continueFrom: 'Thanks for the update —' })
    expect(captured[0].prompt).toContain('formal tone')
    expect(captured[0].prompt).toContain('Continue this half-written reply')
    expect(captured[0].prompt).toContain('Thanks for the update —')
  })

  it('omits the tone line for neutral', async () => {
    const { service, captured } = harness()
    await service.draftReply(1)
    expect(captured[0].prompt).not.toContain('tone')
  })

  it('reports a missing message as data', async () => {
    const { service } = harness()
    expect((await service.summarize(999)).ok).toBe(false)
  })

  it('is unavailable without a config — features hide, reasons explain', async () => {
    const service = createAiService({ dao: {} as never, env: {} })
    expect(service.available()).toBe(false)
    expect(service.unavailableReason()).toContain('AI_PROVIDER')
    expect((await service.summarize(1)).ok).toBe(false)
  })
})
