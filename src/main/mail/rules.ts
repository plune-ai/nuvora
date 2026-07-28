/**
 * Inbox rules (#38): "when a message matches these conditions, do these things to it".
 *
 * This module owns the *model* and the *matcher* — both pure, so the whole decision layer unit-
 * tests with plain objects: no database, no IMAP, no clock. Applying the actions is a separate
 * slice, and deliberately so: every action a rule can take already exists as a service
 * (`createMailFlags`, `createMailMoves`, `createMailLabels`), so the application layer is wiring,
 * not new behaviour.
 *
 * Conditions are **AND-only**: all of them must match. No OR, no grouping, no nesting — that's a
 * rule *language*, and nothing has asked for one. A user who needs "A or B" writes two rules.
 */
import type { Message } from '@main/db/models'
import type { Rule } from '@main/db/models'

/** What a condition looks at. */
export type RuleField = 'from' | 'to' | 'subject' | 'hasAttachment'

/** How it compares. `is` is the boolean test (`hasAttachment`); the rest are text tests. */
export type RuleOperator = 'contains' | 'equals' | 'is'

export interface RuleCondition {
  field: RuleField
  op: RuleOperator
  /** Text to match, or `true`/`false` for a boolean field. */
  value: string | boolean
}

/**
 * What a matching message gets done to it. Each maps 1:1 onto an existing service call, which is
 * why the action set is exactly this and not a scripting hook.
 */
export type RuleAction =
  | { type: 'move'; folderId: number }
  | { type: 'label'; name: string }
  | { type: 'markRead' }
  | { type: 'delete' }

/** A rule with its JSON columns parsed — what the matcher and the (later) applier work with. */
export interface ParsedRule {
  id: number
  accountId: number | null
  name: string
  enabled: boolean
  position: number
  conditions: RuleCondition[]
  actions: RuleAction[]
}

/** The message fields a rule can see. A subset of {@link Message}, so a DB row satisfies it. */
export type RuleTarget = Pick<
  Message,
  'account_id' | 'from_name' | 'from_address' | 'to_addresses' | 'subject' | 'has_attachments'
>

const TEXT_FIELDS: readonly RuleField[] = ['from', 'to', 'subject']

/** The haystack for a text field: `from` covers both the display name and the address. */
function textOf(message: RuleTarget, field: RuleField): string {
  if (field === 'from') return `${message.from_name ?? ''} ${message.from_address ?? ''}`
  if (field === 'to') return message.to_addresses ?? ''
  return message.subject ?? ''
}

/**
 * Does one condition hold for a message? Text comparison is case-insensitive and trimmed — a user
 * typing "Invoice" means to catch "invoice", and a rule that hinged on case would read as broken.
 * A malformed condition (wrong value type for the operator) returns false rather than throwing:
 * conditions come from stored JSON, and one bad rule must not break the pass over the others.
 */
export function matchesCondition(message: RuleTarget, condition: RuleCondition): boolean {
  const { field, op, value } = condition

  if (field === 'hasAttachment') {
    return op === 'is' && typeof value === 'boolean' && (message.has_attachments === 1) === value
  }
  if (!TEXT_FIELDS.includes(field) || typeof value !== 'string') return false

  const needle = value.trim().toLowerCase()
  if (needle === '') return false // an empty needle would match everything — refuse it
  const haystack = textOf(message, field).trim().toLowerCase()

  if (op === 'contains') return haystack.includes(needle)
  if (op === 'equals') return haystack === needle
  return false // `is` is boolean-only
}

/**
 * Does a rule apply to a message? A rule matches when it's enabled, scoped to this message's
 * account (or to all accounts), and **every** condition holds.
 *
 * A rule with no conditions never matches. That's the safe reading of an empty list: the other one
 * — "matches everything" — turns a half-finished rule into one that deletes the whole inbox.
 */
export function matchesRule(message: RuleTarget, rule: ParsedRule): boolean {
  if (!rule.enabled) return false
  if (rule.accountId != null && rule.accountId !== message.account_id) return false
  if (rule.conditions.length === 0) return false
  return rule.conditions.every((c) => matchesCondition(message, c))
}

/** The rules that apply to a message, in evaluation order. */
export function matchingRules(message: RuleTarget, rules: ParsedRule[]): ParsedRule[] {
  return rules.filter((rule) => matchesRule(message, rule))
}

const FIELDS: readonly string[] = ['from', 'to', 'subject', 'hasAttachment']
const OPERATORS: readonly string[] = ['contains', 'equals', 'is']

/** Narrow one parsed-JSON element to a condition, or null when it isn't one. */
function toCondition(raw: unknown): RuleCondition | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { field, op, value } = raw as Record<string, unknown>
  if (typeof field !== 'string' || !FIELDS.includes(field)) return null
  if (typeof op !== 'string' || !OPERATORS.includes(op)) return null
  if (typeof value !== 'string' && typeof value !== 'boolean') return null
  return { field: field as RuleField, op: op as RuleOperator, value }
}

/** Narrow one parsed-JSON element to an action, or null when it isn't one. */
function toAction(raw: unknown): RuleAction | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { type, folderId, name } = raw as Record<string, unknown>
  if (type === 'markRead' || type === 'delete') return { type }
  if (type === 'move' && typeof folderId === 'number') return { type, folderId }
  if (type === 'label' && typeof name === 'string' && name.trim() !== '') {
    return { type, name: name.trim() }
  }
  return null
}

/**
 * Parse a stored row into a {@link ParsedRule}, dropping any condition or action that doesn't
 * typecheck. Returns null when the JSON itself is unusable.
 *
 * Storage is JSON, so the rows are only as well-formed as whatever last wrote them — a shipped
 * schema change, a hand-edited database, a bug. Dropping the bad parts keeps one broken rule from
 * taking down the whole pass; dropping every condition makes the rule inert (see
 * {@link matchesRule}), which is the failure direction that can't destroy mail.
 */
export function parseRule(row: Rule): ParsedRule | null {
  const conditions = parseArray(row.conditions).map(toCondition).filter(isPresent)
  const actions = parseArray(row.actions).map(toAction).filter(isPresent)
  if (conditions.length === 0 && actions.length === 0) return null
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    enabled: row.enabled === 1,
    position: row.position,
    conditions,
    actions
  }
}

function isPresent<T>(value: T | null): value is T {
  return value !== null
}

function parseArray(raw: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}
