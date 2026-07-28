import type { IpcMain } from 'electron'
import { IpcChannel, type MailRule } from '@shared/ipc'
import { handleIpc } from '@main/ipc'
import type { Dao } from '@main/db/dao'
import type { Rule } from '@main/db/models'
import { parseRule } from './rules'

/**
 * Rule CRUD handlers (#38): the builder's read/write surface over the `rules` table.
 *
 * The JSON⇄object boundary lives here, so the renderer only ever sees structured
 * {@link MailRule}s and the DAO only ever sees the stored text columns. Every read goes through
 * `parseRule`, which drops malformed conditions/actions — so a row corrupted by a hand-edit or an
 * older shipped shape degrades to an inert rule instead of breaking the list.
 */

/** Shape a stored row for the wire, or null when its JSON is unusable. */
function toMailRule(row: Rule): MailRule | null {
  const parsed = parseRule(row)
  if (!parsed) return null
  return {
    id: parsed.id,
    name: parsed.name,
    accountId: parsed.accountId,
    enabled: parsed.enabled,
    position: parsed.position,
    conditions: parsed.conditions,
    actions: parsed.actions
  }
}

export function registerRuleHandlers(ipcMain: IpcMain, deps: { dao: Dao }): void {
  const { dao } = deps

  const readRule = (id: number): MailRule | null => {
    const row = dao.rules.get(id)
    return row ? toMailRule(row) : null
  }

  handleIpc(ipcMain, IpcChannel.RulesList, (): MailRule[] =>
    dao.rules
      .list()
      .map(toMailRule)
      .filter((r): r is MailRule => r !== null)
  )

  // A new rule appends to the end of the evaluation order unless the caller places it.
  handleIpc(ipcMain, IpcChannel.RulesCreate, (req): MailRule => {
    const { rule } = req
    const id = dao.rules.create({
      name: rule.name.trim() || 'Untitled rule',
      account_id: rule.accountId,
      enabled: rule.enabled ? 1 : 0,
      position: rule.position ?? dao.rules.nextPosition(),
      conditions: JSON.stringify(rule.conditions),
      actions: JSON.stringify(rule.actions)
    })
    // Read back rather than echoing the input: the row is the truth (defaults applied, JSON
    // round-tripped through the same parse the engine will use).
    return readRule(id) ?? { ...rule, id, position: rule.position ?? 0 }
  })

  // Patch semantics: only the fields present are touched, so the builder can flip `enabled` or
  // move a rule without resending its conditions.
  handleIpc(ipcMain, IpcChannel.RulesUpdate, (req): MailRule | null => {
    const { id, patch } = req
    if (!dao.rules.get(id)) return null
    const columns: Partial<Rule> = {}
    if (patch.name !== undefined) columns.name = patch.name.trim() || 'Untitled rule'
    if (patch.accountId !== undefined) columns.account_id = patch.accountId
    if (patch.enabled !== undefined) columns.enabled = patch.enabled ? 1 : 0
    if (patch.position !== undefined) columns.position = patch.position
    if (patch.conditions !== undefined) columns.conditions = JSON.stringify(patch.conditions)
    if (patch.actions !== undefined) columns.actions = JSON.stringify(patch.actions)
    if (Object.keys(columns).length > 0) dao.rules.update(id, columns)
    return readRule(id)
  })

  handleIpc(ipcMain, IpcChannel.RulesDelete, (req): void => {
    dao.rules.remove(req.id)
  })
}
