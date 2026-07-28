/**
 * Pure helpers for the rule builder (#38): the blank rule a new form starts from, a readable
 * summary of a stored rule, and the reorder arithmetic. The `.tsx` around them is thin glue
 * (Vitest has no DOM here), so anything with a decision in it lives where it can be tested.
 */
import type {
  AccountSummary,
  MailRule,
  MailRuleAction,
  MailRuleCondition,
  MailRuleField,
  MailRuleInput,
  MailRuleOperator
} from '@shared/ipc'

/** Field labels for the builder's dropdown, in the order they're offered. */
export const RULE_FIELDS: { value: MailRuleField; label: string }[] = [
  { value: 'from', label: 'From' },
  { value: 'to', label: 'To' },
  { value: 'subject', label: 'Subject' },
  { value: 'hasAttachment', label: 'Has attachment' }
]

/** The operators a field accepts — `hasAttachment` is a boolean, the rest are text. */
export function operatorsFor(field: MailRuleField): MailRuleOperator[] {
  return field === 'hasAttachment' ? ['is'] : ['contains', 'equals']
}

/**
 * A condition for a freshly picked field, with an operator and value type that match it. Switching
 * the field of an existing condition goes through here too, so a text operator can never be left
 * on a boolean field (which the matcher would silently score as never-matching).
 */
export function conditionForField(field: MailRuleField): MailRuleCondition {
  return field === 'hasAttachment'
    ? { field, op: 'is', value: true }
    : { field, op: 'contains', value: '' }
}

/** A blank rule for the builder: one empty condition and one action, so the form has a shape. */
export function emptyRule(): MailRuleInput {
  return {
    name: '',
    accountId: null,
    enabled: true,
    conditions: [conditionForField('from')],
    actions: [{ type: 'markRead' }]
  }
}

/** A fresh action of the chosen type, with its own required fields filled to something valid. */
export function actionOfType(type: MailRuleAction['type']): MailRuleAction {
  if (type === 'move') return { type, folderId: 0 }
  if (type === 'label') return { type, name: '' }
  return { type }
}

/**
 * Is this rule safe to save? Mirrors the main-side guards rather than trusting them: a rule with
 * no conditions never matches (so it would silently do nothing), and one with no actions has
 * nothing to do. Both are states a half-filled form reaches, and a user is better told than left
 * with a rule that looks saved and isn't working.
 */
export function validateRule(rule: MailRuleInput): string | null {
  if (rule.conditions.length === 0) return 'Add at least one condition'
  if (rule.actions.length === 0) return 'Add at least one action'
  for (const c of rule.conditions) {
    if (typeof c.value === 'string' && c.value.trim() === '') {
      return 'Every condition needs something to match on'
    }
  }
  for (const a of rule.actions) {
    if (a.type === 'label' && a.name.trim() === '') return 'A label action needs a label name'
    if (a.type === 'move' && !(a.folderId > 0)) return 'A move action needs a destination folder'
  }
  return null
}

/** One condition, phrased for the rule list: `Subject contains "invoice"`. */
export function describeCondition(condition: MailRuleCondition): string {
  const label = RULE_FIELDS.find((f) => f.value === condition.field)?.label ?? condition.field
  if (condition.field === 'hasAttachment') return condition.value ? label : `No attachment`
  return `${label} ${condition.op} “${String(condition.value)}”`
}

/** One action, phrased for the rule list. Folder names come from the accounts the sidebar has. */
export function describeAction(action: MailRuleAction, accounts: AccountSummary[]): string {
  switch (action.type) {
    case 'markRead':
      return 'mark as read'
    case 'delete':
      return 'move to Trash'
    case 'label':
      return `label “${action.name}”`
    case 'move': {
      const folder = accounts.flatMap((a) => a.folders).find((f) => f.id === action.folderId)
      return `move to ${folder?.name ?? 'a folder'}`
    }
  }
}

/** A whole rule in one line, for the list: `When Subject contains "x" → mark as read`. */
export function describeRule(rule: MailRule, accounts: AccountSummary[]): string {
  const when = rule.conditions.map(describeCondition).join(' and ')
  const then = rule.actions.map((a) => describeAction(a, accounts)).join(', ')
  return `When ${when || '(nothing)'} → ${then || '(nothing)'}`
}

/**
 * The rule ids in their new order after moving one up or down, or null when it can't move (it's
 * already at that end). Positions are then rewritten from the array index, which keeps them dense
 * and gap-free — simpler than swapping two positions and reasoning about ties.
 */
export function reorder(rules: MailRule[], id: number, direction: -1 | 1): number[] | null {
  const from = rules.findIndex((r) => r.id === id)
  if (from === -1) return null
  const to = from + direction
  if (to < 0 || to >= rules.length) return null
  const ids = rules.map((r) => r.id)
  ;[ids[from], ids[to]] = [ids[to], ids[from]]
  return ids
}
