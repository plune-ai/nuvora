import { describe, expect, it } from 'vitest'

import {
  matchesCondition,
  matchesRule,
  matchingRules,
  parseRule,
  type ParsedRule,
  type RuleCondition,
  type RuleTarget
} from '../src/main/mail/rules'
import type { Rule } from '../src/main/db/models'

// The rule model + matcher (#38) are pure, so this is plain objects: no database, no IMAP, no
// clock. Applying the matched actions is a separate slice (it reuses the flag/move/label services).

const message = (over: Partial<RuleTarget> = {}): RuleTarget => ({
  account_id: 1,
  from_name: 'Ada Lovelace',
  from_address: 'ada@example.com',
  to_addresses: 'me@x.com, team@x.com',
  subject: 'Invoice for April',
  has_attachments: 0,
  ...over
})

const rule = (over: Partial<ParsedRule> = {}): ParsedRule => ({
  id: 1,
  accountId: null,
  name: 'r',
  enabled: true,
  position: 0,
  conditions: [{ field: 'subject', op: 'contains', value: 'invoice' }],
  actions: [{ type: 'markRead' }],
  ...over
})

const row = (over: Partial<Rule> = {}): Rule => ({
  id: 1,
  account_id: null,
  name: 'r',
  enabled: 1,
  position: 0,
  conditions: '[{"field":"subject","op":"contains","value":"invoice"}]',
  actions: '[{"type":"markRead"}]',
  created_at: '',
  updated_at: '',
  ...over
})

describe('matchesCondition', () => {
  const check = (c: RuleCondition, over: Partial<RuleTarget> = {}): boolean =>
    matchesCondition(message(over), c)

  it('matches subject/from/to by substring, case- and whitespace-insensitively', () => {
    expect(check({ field: 'subject', op: 'contains', value: 'INVOICE' })).toBe(true)
    expect(check({ field: 'subject', op: 'contains', value: '  april ' })).toBe(true)
    expect(check({ field: 'from', op: 'contains', value: 'ada@example.com' })).toBe(true)
    expect(check({ field: 'to', op: 'contains', value: 'team@x.com' })).toBe(true)
    expect(check({ field: 'subject', op: 'contains', value: 'receipt' })).toBe(false)
  })

  it('searches both the display name and the address for `from`', () => {
    // A user typing a person's name shouldn't have to know their address, or vice versa.
    expect(check({ field: 'from', op: 'contains', value: 'Lovelace' })).toBe(true)
    expect(check({ field: 'from', op: 'contains', value: 'example.com' })).toBe(true)
  })

  it('compares the whole field for `equals`', () => {
    expect(check({ field: 'subject', op: 'equals', value: 'Invoice for April' })).toBe(true)
    expect(check({ field: 'subject', op: 'equals', value: 'Invoice' })).toBe(false)
  })

  it('tests the attachment flag both ways with `is`', () => {
    expect(check({ field: 'hasAttachment', op: 'is', value: true }, { has_attachments: 1 })).toBe(
      true
    )
    expect(check({ field: 'hasAttachment', op: 'is', value: false })).toBe(true)
    expect(check({ field: 'hasAttachment', op: 'is', value: true })).toBe(false)
  })

  it('refuses an empty needle rather than matching everything', () => {
    expect(check({ field: 'subject', op: 'contains', value: '' })).toBe(false)
    expect(check({ field: 'subject', op: 'contains', value: '   ' })).toBe(false)
  })

  it('returns false for a mismatched operator/value type instead of throwing', () => {
    // Conditions come from stored JSON, so a wrong shape is possible and must not break the pass.
    expect(check({ field: 'subject', op: 'is', value: true })).toBe(false)
    expect(check({ field: 'hasAttachment', op: 'contains', value: 'yes' })).toBe(false)
    expect(check({ field: 'subject', op: 'contains', value: true })).toBe(false)
  })

  it('treats a null field as an empty string, not a match', () => {
    expect(check({ field: 'subject', op: 'contains', value: 'invoice' }, { subject: null })).toBe(
      false
    )
    expect(
      check(
        { field: 'from', op: 'contains', value: 'ada' },
        { from_name: null, from_address: null }
      )
    ).toBe(false)
  })
})

describe('matchesRule', () => {
  it('requires every condition to hold (AND, not OR)', () => {
    const both = rule({
      conditions: [
        { field: 'subject', op: 'contains', value: 'invoice' },
        { field: 'from', op: 'contains', value: 'ada' }
      ]
    })
    expect(matchesRule(message(), both)).toBe(true)
    expect(matchesRule(message({ from_address: 'bob@x.com', from_name: 'Bob' }), both)).toBe(false)
  })

  it('never matches while disabled', () => {
    expect(matchesRule(message(), rule({ enabled: false }))).toBe(false)
  })

  it('honours account scope, and a null scope means every account', () => {
    expect(matchesRule(message(), rule({ accountId: 1 }))).toBe(true)
    expect(matchesRule(message(), rule({ accountId: 2 }))).toBe(false)
    expect(matchesRule(message({ account_id: 9 }), rule({ accountId: null }))).toBe(true)
  })

  it('never matches with no conditions — an unfinished rule must not act on everything', () => {
    expect(matchesRule(message(), rule({ conditions: [] }))).toBe(false)
  })
})

describe('matchingRules', () => {
  it('keeps evaluation order and drops the rules that do not apply', () => {
    const first = rule({ id: 1, position: 0 })
    const skipped = rule({
      id: 2,
      position: 1,
      conditions: [{ field: 'subject', op: 'contains', value: 'receipt' }]
    })
    const last = rule({ id: 3, position: 2 })

    expect(matchingRules(message(), [first, skipped, last]).map((r) => r.id)).toEqual([1, 3])
  })
})

describe('parseRule', () => {
  it('parses a stored row into conditions, actions and flags', () => {
    const parsed = parseRule(
      row({
        account_id: 2,
        enabled: 0,
        actions: '[{"type":"move","folderId":7},{"type":"label","name":" Work "}]'
      })
    )

    expect(parsed).toMatchObject({
      accountId: 2,
      enabled: false,
      conditions: [{ field: 'subject', op: 'contains', value: 'invoice' }],
      actions: [
        { type: 'move', folderId: 7 },
        { type: 'label', name: 'Work' } // trimmed on the way in
      ]
    })
  })

  it('drops malformed conditions and actions instead of failing the whole rule', () => {
    const parsed = parseRule(
      row({
        conditions:
          '[{"field":"nope","op":"contains","value":"x"},{"field":"subject","op":"contains","value":"ok"}]',
        actions: '[{"type":"move"},{"type":"launchMissiles"},{"type":"delete"}]'
      })
    )

    expect(parsed?.conditions).toEqual([{ field: 'subject', op: 'contains', value: 'ok' }])
    expect(parsed?.actions).toEqual([{ type: 'delete' }]) // move without folderId is dropped
  })

  it('leaves a rule inert when every condition is malformed', () => {
    // The safe failure direction: no conditions → matchesRule is false → the actions never run.
    const parsed = parseRule(row({ conditions: '[{"field":"nope"}]' }))
    expect(parsed?.conditions).toEqual([])
    expect(matchesRule(message(), parsed as ParsedRule)).toBe(false)
  })

  it('returns null when the JSON is unusable on both sides', () => {
    expect(parseRule(row({ conditions: 'not json', actions: 'not json' }))).toBeNull()
    expect(parseRule(row({ conditions: '{"not":"an array"}', actions: '3' }))).toBeNull()
  })

  it('rejects a label action with a blank name', () => {
    const parsed = parseRule(row({ actions: '[{"type":"label","name":"   "}]' }))
    expect(parsed?.actions).toEqual([])
  })
})
