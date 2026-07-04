import { describe, it, expect } from 'vitest'
import { PROVIDERS, actionFor } from '../src/renderer/src/onboarding/provider-actions'

describe('actionFor', () => {
  it('routes Google and Microsoft to their OAuth flows', () => {
    expect(actionFor('google')).toEqual({ kind: 'oauth', start: 'google' })
    expect(actionFor('microsoft')).toEqual({ kind: 'oauth', start: 'microsoft' })
  })
  it('routes Other to the manual form', () => {
    expect(actionFor('other')).toEqual({ kind: 'manual' })
  })
  it('routes not-yet-built providers to a disabled action carrying their issue', () => {
    expect(actionFor('yahoo')).toEqual({ kind: 'disabled', issue: 23 })
    expect(actionFor('exchange')).toEqual({ kind: 'disabled', issue: 92 })
  })
})

describe('PROVIDERS', () => {
  it('lists all five rows in display order', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual([
      'google',
      'microsoft',
      'yahoo',
      'exchange',
      'other'
    ])
  })
  it('disables exactly the not-yet-built providers', () => {
    expect(PROVIDERS.filter((p) => !p.enabled).map((p) => p.id)).toEqual(['yahoo', 'exchange'])
  })
})
