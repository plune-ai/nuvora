/**
 * Applying inbox rules (#38): the layer that turns a match into actions.
 *
 * There is deliberately no action logic here. Every action a rule can take already exists as a
 * service — `createMailFlags.setFlags` (#32), `createMailMoves.moveToFolder` / `moveToRole`
 * (#32.2/#32.3), `createMailLabels.setLabel` (#35) — each with its own optimistic write, renderer
 * push and queued IMAP operation. This module only decides *which* of them to call, so it unit-
 * tests against fakes with no IMAP and no outbox, and rules inherit offline replay for free.
 *
 * Two entry points, one engine: arriving mail (the sync hook) and a manual run over stored
 * messages. Both walk the same enabled, position-ordered rules.
 */
import type { Dao } from '@main/db/dao'
import type { MailMoveTarget } from '@shared/ipc'
import { matchesRule, parseRule, type ParsedRule, type RuleAction } from './rules'

export interface RuleRunnerDeps {
  dao: Dao
  /** Mark read (#32). */
  setFlags: (messageId: number, changes: { seen?: boolean; flagged?: boolean }) => void
  /** Move to a chosen folder (#32.3). */
  moveToFolder: (messageId: number, folderId: number) => void
  /** Move to a role folder — how `delete` is done: to Trash, never an expunge (#32.2). */
  moveToRole: (messageId: number, target: MailMoveTarget) => void
  /** Add a Gmail label (#35). */
  setLabel: (messageId: number, name: string, op: 'add' | 'remove') => void
}

export interface RuleRunResult {
  /** How many messages had at least one rule act on them. */
  matched: number
  /** How many actions were applied in total. */
  applied: number
}

export interface RuleRunner {
  /**
   * Apply the rules to specific messages — the sync hook's path, called with mail that just
   * arrived. Unknown ids are skipped.
   */
  applyToMessages(messageIds: number[]): RuleRunResult
  /**
   * Run the rules over stored INBOX mail on demand — "apply rules to existing messages". Scoped to
   * one account when given, else every account.
   */
  runOverInbox(accountId?: number): RuleRunResult
}

export function createRuleRunner(deps: RuleRunnerDeps): RuleRunner {
  const { dao, setFlags, moveToFolder, moveToRole, setLabel } = deps

  /** The enabled rules, in evaluation order, with their JSON parsed. Read once per run. */
  const loadRules = (): ParsedRule[] =>
    dao.rules
      .list()
      .map(parseRule)
      .filter((r): r is ParsedRule => r !== null && r.enabled)

  /** Apply one action. Returns false when it couldn't be applied, so the count stays honest. */
  const applyAction = (messageId: number, action: RuleAction): boolean => {
    switch (action.type) {
      case 'markRead':
        setFlags(messageId, { seen: true })
        return true
      case 'label':
        setLabel(messageId, action.name, 'add')
        return true
      case 'move':
        moveToFolder(messageId, action.folderId)
        return true
      case 'delete':
        // Trash, not an expunge — the same thing the user's own Delete does (#32.2), so a
        // misfiring rule is recoverable from the Trash folder rather than destroying mail.
        moveToRole(messageId, 'trash')
        return true
    }
  }

  const applyTo = (messageIds: number[], rules: ParsedRule[]): RuleRunResult => {
    if (rules.length === 0) return { matched: 0, applied: 0 }
    let matched = 0
    let applied = 0

    for (const messageId of messageIds) {
      const message = dao.messages.get(messageId)
      if (!message) continue // moved or deleted between the sweep and here

      let acted = false
      for (const rule of rules) {
        if (!matchesRule(message, rule)) continue
        acted = true
        for (const action of rule.actions) {
          if (applyAction(messageId, action)) applied += 1
        }
        // Every matching rule runs, in order — no "first match wins". A later rule acting on a
        // message an earlier one moved is fine: the actions are independent local writes, and the
        // move already dropped the row optimistically.
      }
      if (acted) matched += 1
    }
    return { matched, applied }
  }

  return {
    applyToMessages(messageIds): RuleRunResult {
      return applyTo(messageIds, loadRules())
    },

    runOverInbox(accountId): RuleRunResult {
      // The inbox feed is what rules are about — filing arriving mail — so a manual run covers the
      // same set, not every message ever stored.
      const ids = dao.messages.listInbox(accountId != null ? { accountId } : {}).map((m) => m.id)
      return applyTo(ids, loadRules())
    }
  }
}
