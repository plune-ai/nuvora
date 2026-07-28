import { describe, expect, it } from 'vitest'

import {
  actionOfType,
  conditionForField,
  describeAction,
  describeCondition,
  describeRule,
  emptyRule,
  operatorsFor,
  reorder,
  validateRule
} from '../src/renderer/src/inbox/rules'
import type { AccountSummary, MailRule, MailRuleInput } from '../src/shared/ipc'

// The rule builder's decisions (#38). The .tsx around them is untested glue (no DOM under Vitest),
// so the per-field operator rules, the save validation, the summaries and the reorder arithmetic
// live here where they can be asserted directly.

const accounts: AccountSummary[] = [
  {
    id: 1,
    email: 'me@x.com',
    displayName: null,
    unread: 0,
    folders: [{ id: 5, name: 'Receipts', unread: 0 }],
    labels: []
  }
]

const rule = (over: Partial<MailRule> = {}): MailRule => ({
  id: 1,
  name: 'Invoices',
  accountId: null,
  enabled: true,
  position: 0,
  conditions: [{ field: 'subject', op: 'contains', value: 'invoice' }],
  actions: [{ type: 'markRead' }],
  ...over
})

/** A rule that is valid apart from whatever the test overrides — `emptyRule`'s condition is blank. */
const input = (over: Partial<MailRuleInput> = {}): MailRuleInput => ({
  ...emptyRule(),
  conditions: [{ field: 'subject', op: 'contains', value: 'invoice' }],
  ...over
})

describe('operatorsFor / conditionForField', () => {
  it('offers text operators for text fields and only `is` for the boolean one', () => {
    expect(operatorsFor('subject')).toEqual(['contains', 'equals'])
    expect(operatorsFor('hasAttachment')).toEqual(['is'])
  })

  it('builds a condition whose operator and value type suit the field', () => {
    // The trap this closes: a text operator left on a boolean field stores fine and then never
    // matches — the matcher would score it false forever with nothing visibly wrong.
    expect(conditionForField('subject')).toEqual({ field: 'subject', op: 'contains', value: '' })
    expect(conditionForField('hasAttachment')).toEqual({
      field: 'hasAttachment',
      op: 'is',
      value: true
    })
  })
})

describe('actionOfType', () => {
  it('fills the required field of each action type', () => {
    expect(actionOfType('markRead')).toEqual({ type: 'markRead' })
    expect(actionOfType('delete')).toEqual({ type: 'delete' })
    expect(actionOfType('label')).toEqual({ type: 'label', name: '' })
    expect(actionOfType('move')).toEqual({ type: 'move', folderId: 0 })
  })
})

describe('emptyRule', () => {
  it('starts with one condition and one action so the form has a shape', () => {
    const blank = emptyRule()
    expect(blank.conditions).toHaveLength(1)
    expect(blank.actions).toHaveLength(1)
    expect(blank.enabled).toBe(true)
    expect(blank.accountId).toBeNull() // every account by default
  })
})

describe('validateRule', () => {
  it('accepts a complete rule', () => {
    expect(
      validateRule(
        input({
          conditions: [{ field: 'subject', op: 'contains', value: 'invoice' }],
          actions: [{ type: 'markRead' }]
        })
      )
    ).toBeNull()
  })

  it('rejects a rule with nothing to match on — it would silently never fire', () => {
    expect(validateRule(input({ conditions: [] }))).toMatch(/condition/i)
    expect(
      validateRule(input({ conditions: [{ field: 'subject', op: 'contains', value: '  ' }] }))
    ).toMatch(/match on/i)
  })

  it('rejects a rule with nothing to do', () => {
    expect(validateRule(input({ actions: [] }))).toMatch(/action/i)
  })

  it('rejects an incomplete action', () => {
    expect(validateRule(input({ actions: [{ type: 'label', name: '  ' }] }))).toMatch(/label name/i)
    expect(validateRule(input({ actions: [{ type: 'move', folderId: 0 }] }))).toMatch(/folder/i)
  })

  it('accepts a boolean condition, whose value is never a string', () => {
    expect(
      validateRule(input({ conditions: [{ field: 'hasAttachment', op: 'is', value: false }] }))
    ).toBeNull()
  })
})

describe('describeCondition / describeAction / describeRule', () => {
  it('phrases a text condition with its field label', () => {
    expect(describeCondition({ field: 'from', op: 'contains', value: 'ada' })).toBe(
      'From contains “ada”'
    )
  })

  it('phrases the attachment condition both ways without an operator', () => {
    expect(describeCondition({ field: 'hasAttachment', op: 'is', value: true })).toBe(
      'Has attachment'
    )
    expect(describeCondition({ field: 'hasAttachment', op: 'is', value: false })).toBe(
      'No attachment'
    )
  })

  it('names the destination folder of a move, and degrades when it is gone', () => {
    expect(describeAction({ type: 'move', folderId: 5 }, accounts)).toBe('move to Receipts')
    expect(describeAction({ type: 'move', folderId: 999 }, accounts)).toBe('move to a folder')
  })

  it('joins conditions with "and" and actions with commas', () => {
    const summary = describeRule(
      rule({
        conditions: [
          { field: 'subject', op: 'contains', value: 'invoice' },
          { field: 'hasAttachment', op: 'is', value: true }
        ],
        actions: [{ type: 'markRead' }, { type: 'move', folderId: 5 }]
      }),
      accounts
    )

    expect(summary).toBe(
      'When Subject contains “invoice” and Has attachment → mark as read, move to Receipts'
    )
  })
})

describe('reorder', () => {
  const rules = [rule({ id: 1 }), rule({ id: 2 }), rule({ id: 3 })]

  it('swaps a rule with its neighbour, returning the new id order', () => {
    expect(reorder(rules, 2, -1)).toEqual([2, 1, 3])
    expect(reorder(rules, 2, 1)).toEqual([1, 3, 2])
  })

  it('refuses to move past either end', () => {
    expect(reorder(rules, 1, -1)).toBeNull()
    expect(reorder(rules, 3, 1)).toBeNull()
  })

  it('returns null for an unknown rule', () => {
    expect(reorder(rules, 99, 1)).toBeNull()
  })

  it('leaves the input array untouched', () => {
    reorder(rules, 1, 1)
    expect(rules.map((r) => r.id)).toEqual([1, 2, 3])
  })
})
