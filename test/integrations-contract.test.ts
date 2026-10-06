import { describe, expect, it } from 'vitest'

import {
  BUILT_IN_INTEGRATIONS,
  GRANTABLE_PERMISSIONS,
  isEmbeddableUrl,
  isPermissionGranted,
  parseUnreadBadge,
  partitionFor,
  validateIntegration,
  type Integration
} from '../src/main/integrations/contract'

// The integration contract (#43). This is the security policy for embedded third-party pages, so
// the tests are mostly about what is REFUSED — the runtime that acts on these answers needs a real
// window, but every decision it makes is here.

const integration = (over: Partial<Integration> = {}): Integration => ({
  id: 'slack',
  name: 'Slack',
  url: 'https://app.slack.com/client',
  icon: '💬',
  permissions: ['notifications'],
  ...over
})

describe('isEmbeddableUrl', () => {
  it('accepts https only', () => {
    expect(isEmbeddableUrl('https://example.com/app')).toBe(true)
    // Plain http would put the embedded session on the wire in the clear.
    expect(isEmbeddableUrl('http://example.com/app')).toBe(false)
  })

  it('refuses schemes that would reach the local machine or the app itself', () => {
    expect(isEmbeddableUrl('file:///etc/passwd')).toBe(false)
    expect(isEmbeddableUrl('javascript:alert(1)')).toBe(false)
    expect(isEmbeddableUrl('nuvora://internal')).toBe(false)
  })

  it('refuses anything unparseable rather than throwing', () => {
    expect(isEmbeddableUrl('')).toBe(false)
    expect(isEmbeddableUrl('not a url')).toBe(false)
  })
})

describe('partitionFor', () => {
  it('is persistent and namespaced per integration', () => {
    expect(partitionFor('slack')).toBe('persist:integration-slack')
    expect(partitionFor('slack')).not.toBe(partitionFor('telegram'))
  })

  it('slugs an id so it cannot escape into another namespace', () => {
    // An id carrying a separator would otherwise land in someone else's partition.
    expect(partitionFor('a/b')).toBe('persist:integration-a-b')
    expect(partitionFor('persist:other')).toBe('persist:integration-persist-other')
    expect(partitionFor('MiXeD')).toBe('persist:integration-mixed')
  })
})

describe('isPermissionGranted', () => {
  it('grants only what the integration declared', () => {
    expect(isPermissionGranted(integration(), 'notifications')).toBe(true)
    expect(isPermissionGranted(integration(), 'clipboard-read')).toBe(false)
  })

  it('refuses anything outside the allow-list, even if declared', () => {
    // A new Electron permission must not be inherited by an existing integration.
    const greedy = integration({ permissions: ['media' as never, 'geolocation' as never] })
    expect(isPermissionGranted(greedy, 'media')).toBe(false)
    expect(isPermissionGranted(greedy, 'geolocation')).toBe(false)
  })

  it('refuses an unknown permission name', () => {
    expect(isPermissionGranted(integration(), 'something-new')).toBe(false)
    expect(isPermissionGranted(integration(), '')).toBe(false)
  })

  it('never grants camera or microphone — they are not on the list at all', () => {
    expect((GRANTABLE_PERMISSIONS as readonly string[]).includes('media')).toBe(false)
  })
})

describe('validateIntegration', () => {
  it('accepts a well-formed integration', () => {
    expect(validateIntegration(integration())).toBeNull()
  })

  it('rejects a blank id or name', () => {
    expect(validateIntegration(integration({ id: ' ' }))).toMatch(/id/i)
    expect(validateIntegration(integration({ name: '' }))).toMatch(/name/i)
  })

  it('rejects a non-https URL', () => {
    expect(validateIntegration(integration({ url: 'http://example.com' }))).toMatch(/https/i)
    expect(validateIntegration(integration({ url: 'nope' }))).toMatch(/https/i)
  })

  it('rejects an undeclarable permission', () => {
    expect(validateIntegration(integration({ permissions: ['media' as never] }))).toMatch(
      /unknown permission/i
    )
  })
})

describe('the built-in catalog', () => {
  it('ships only integrations that pass their own contract', () => {
    for (const built of BUILT_IN_INTEGRATIONS) expect(validateIntegration(built)).toBeNull()
  })

  it('gives each one a distinct id, and therefore a distinct session', () => {
    const ids = BUILT_IN_INTEGRATIONS.map((i) => i.id)
    expect(new Set(ids).size).toBe(ids.length)
    const partitions = ids.map(partitionFor)
    expect(new Set(partitions).size).toBe(partitions.length)
  })
})

describe('parseUnreadBadge (#46)', () => {
  it('reads the leading (N) count chat apps put in their tab title', () => {
    expect(parseUnreadBadge('(3) Slack | #general')).toBe(3)
    expect(parseUnreadBadge('(12) Alice, Bob | Slack')).toBe(12)
    expect(parseUnreadBadge('  (7) Telegram Web')).toBe(7)
  })

  it('treats (0) as a real answer — nothing unread — that clears the badge', () => {
    expect(parseUnreadBadge('(0) Slack')).toBe(0)
  })

  it('returns null when the title carries no count, keeping the last known badge', () => {
    expect(parseUnreadBadge('Slack | #general')).toBeNull()
    expect(parseUnreadBadge('')).toBeNull()
    expect(parseUnreadBadge('(-2) Slack')).toBeNull()
    expect(parseUnreadBadge('(abc) Slack')).toBeNull()
  })

  it('ignores counts deeper in the title — only the leading position is a badge', () => {
    expect(parseUnreadBadge('Results (5 of 20)')).toBeNull()
  })
})

describe('the slack built-in (#46 acceptance)', () => {
  it('embeds the real Slack web app over https, in its own persistent session', () => {
    const slack = BUILT_IN_INTEGRATIONS.find((i) => i.id === 'slack')
    expect(slack).toBeTruthy()
    expect(slack?.url).toBe('https://app.slack.com/client')
    // persist: is what makes the login survive a restart; the per-integration slug is
    // what keeps Slack's cookies invisible to Telegram and to the mail accounts.
    expect(partitionFor(slack!.id)).toBe('persist:integration-slack')
    expect(slack?.permissions).toContain('notifications')
  })
})

describe('the productivity built-ins (#49)', () => {
  it('embeds Asana, Todoist and Trello over https, each in its own persistent session', () => {
    const ids = ['asana', 'todoist', 'trello']
    for (const id of ids) {
      const integration = BUILT_IN_INTEGRATIONS.find((i) => i.id === id)
      expect(integration, id).toBeTruthy()
      expect(integration!.url).toMatch(/^https:\/\//)
      expect(partitionFor(integration!.id)).toBe(`persist:integration-${id}`)
      expect(integration!.permissions).toContain('notifications')
    }
    // Partitions stay pairwise distinct across the whole catalog.
    const partitions = BUILT_IN_INTEGRATIONS.map((i) => partitionFor(i.id))
    expect(new Set(partitions).size).toBe(partitions.length)
  })
})

describe('built-in icons as line-icon names (#259 scope 3)', () => {
  it('names a line icon per built-in — no emoji glyphs in the catalog seed', () => {
    for (const built of BUILT_IN_INTEGRATIONS) {
      expect(built.icon).toMatch(/^[a-z][a-zA-Z]+$/)
      expect(built.icon).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
    }
  })
})
