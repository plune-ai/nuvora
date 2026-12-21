import { useCallback, useEffect, useState } from 'react'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import type {
  AccountSummary,
  MailRule,
  MailRuleAction,
  MailRuleField,
  MailRuleInput,
  MailRuleOperator
} from '@shared/ipc'
import { accountLabel, errorText } from './util'
import {
  actionOfType,
  conditionForField,
  describeRule,
  emptyRule,
  operatorsFor,
  reorder,
  RULE_FIELDS,
  validateRule
} from './rules'
import Icon from './icons'

/**
 * The inbox-rule builder (#38): a modal over the inbox listing the rules in evaluation order, with
 * an inline editor for one at a time.
 *
 * A modal rather than a feed scope, because rules aren't mail — the sidebar's scopes all answer
 * "which messages am I looking at". The decisions (blank rule shape, per-field operators,
 * validation, reordering, the one-line summary) live in `rules.ts` where they're unit-tested; this
 * file is form wiring.
 */

const ACTION_TYPES: { value: MailRuleAction['type']; label: string }[] = [
  { value: 'markRead', label: 'Mark as read' },
  { value: 'label', label: 'Add label' },
  { value: 'move', label: 'Move to folder' },
  { value: 'delete', label: 'Move to Trash' }
]

export interface RulesManagerProps {
  accounts: AccountSummary[]
  onClose: () => void
}

function RulesManager({ accounts, onClose }: RulesManagerProps): React.JSX.Element {
  useEscapeToClose(onClose)
  const [rules, setRules] = useState<MailRule[]>([])
  const [draft, setDraft] = useState<MailRuleInput | null>(null)
  /** The rule being edited, or null when the draft is a new one. */
  const [editingId, setEditingId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const load = useCallback((): void => {
    window.mailAPI
      .listRules()
      .then(setRules)
      .catch((e) => setError(errorText(e)))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  /** Run a mutation, refresh, and surface the reason on failure. */
  const run = useCallback(
    (op: Promise<unknown>): void => {
      setError(null)
      op.then(() => load()).catch((e) => setError(errorText(e)))
    },
    [load]
  )

  const save = useCallback((): void => {
    if (!draft) return
    const problem = validateRule(draft)
    if (problem) {
      setError(problem)
      return
    }
    const op =
      editingId == null
        ? window.mailAPI.createRule(draft)
        : window.mailAPI.updateRule(editingId, draft)
    setDraft(null)
    setEditingId(null)
    run(op)
  }, [draft, editingId, run])

  const edit = useCallback((rule: MailRule): void => {
    setEditingId(rule.id)
    setDraft({
      name: rule.name,
      accountId: rule.accountId,
      enabled: rule.enabled,
      conditions: rule.conditions,
      actions: rule.actions
    })
  }, [])

  // Reordering rewrites every position from the new array index, so they stay dense — simpler than
  // swapping two values and reasoning about ties.
  const move = useCallback(
    (id: number, direction: -1 | 1): void => {
      const ids = reorder(rules, id, direction)
      if (!ids) return
      run(Promise.all(ids.map((rid, index) => window.mailAPI.updateRule(rid, { position: index }))))
    },
    [rules, run]
  )

  const runNow = useCallback((): void => {
    setError(null)
    setStatus('Running…')
    window.mailAPI
      .runRules()
      .then((result) =>
        setStatus(
          result.matched === 0
            ? 'No messages matched.'
            : `Applied ${result.applied} action${result.applied === 1 ? '' : 's'} to ${result.matched} message${result.matched === 1 ? '' : 's'}.`
        )
      )
      .catch((e) => {
        setStatus(null)
        setError(errorText(e))
      })
  }, [])

  const patchDraft = useCallback((patch: Partial<MailRuleInput>): void => {
    setDraft((d) => (d ? { ...d, ...patch } : d))
  }, [])

  return (
    <div className="compose-overlay" role="presentation">
      <section className="compose rules" role="dialog" aria-modal="true" aria-label="Inbox rules">
        <header className="compose__header">
          <span className="compose__title">Inbox rules</span>
          <button type="button" className="compose__close" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>

        {error ? (
          <p className="compose__error" role="alert">
            {error}
          </p>
        ) : null}

        {draft ? (
          <div className="rules__editor">
            <label className="compose__field">
              <span className="compose__label">Name</span>
              <input
                className="compose__input"
                value={draft.name}
                placeholder="Untitled rule"
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
            </label>

            <label className="compose__field">
              <span className="compose__label">Account</span>
              <select
                className="compose__input"
                value={draft.accountId ?? ''}
                onChange={(e) =>
                  patchDraft({ accountId: e.target.value ? Number(e.target.value) : null })
                }
              >
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            </label>

            <fieldset className="rules__group">
              <legend>When all of these match</legend>
              {draft.conditions.map((condition, i) => (
                <div className="rules__row" key={i}>
                  <select
                    aria-label="Condition field"
                    value={condition.field}
                    onChange={(e) => {
                      // Switching field resets the operator/value: a text operator on a boolean
                      // field would be stored happily and then never match.
                      const next = [...draft.conditions]
                      next[i] = conditionForField(e.target.value as MailRuleField)
                      patchDraft({ conditions: next })
                    }}
                  >
                    {RULE_FIELDS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Condition operator"
                    value={condition.op}
                    onChange={(e) => {
                      const next = [...draft.conditions]
                      next[i] = { ...condition, op: e.target.value as MailRuleOperator }
                      patchDraft({ conditions: next })
                    }}
                  >
                    {operatorsFor(condition.field).map((op) => (
                      <option key={op} value={op}>
                        {op}
                      </option>
                    ))}
                  </select>
                  {condition.field === 'hasAttachment' ? (
                    <select
                      aria-label="Condition value"
                      value={String(condition.value)}
                      onChange={(e) => {
                        const next = [...draft.conditions]
                        next[i] = { ...condition, value: e.target.value === 'true' }
                        patchDraft({ conditions: next })
                      }}
                    >
                      <option value="true">yes</option>
                      <option value="false">no</option>
                    </select>
                  ) : (
                    <input
                      aria-label="Condition value"
                      value={String(condition.value)}
                      onChange={(e) => {
                        const next = [...draft.conditions]
                        next[i] = { ...condition, value: e.target.value }
                        patchDraft({ conditions: next })
                      }}
                    />
                  )}
                  <button
                    type="button"
                    aria-label="Remove condition"
                    onClick={() =>
                      patchDraft({ conditions: draft.conditions.filter((_, j) => j !== i) })
                    }
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="rules__add"
                onClick={() =>
                  patchDraft({ conditions: [...draft.conditions, conditionForField('from')] })
                }
              >
                + Add condition
              </button>
            </fieldset>

            <fieldset className="rules__group">
              <legend>Then</legend>
              {draft.actions.map((action, i) => (
                <div className="rules__row" key={i}>
                  <select
                    aria-label="Action"
                    value={action.type}
                    onChange={(e) => {
                      const next = [...draft.actions]
                      next[i] = actionOfType(e.target.value as MailRuleAction['type'])
                      patchDraft({ actions: next })
                    }}
                  >
                    {ACTION_TYPES.map((a) => (
                      <option key={a.value} value={a.value}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  {action.type === 'label' ? (
                    <input
                      aria-label="Label name"
                      value={action.name}
                      onChange={(e) => {
                        const next = [...draft.actions]
                        next[i] = { type: 'label', name: e.target.value }
                        patchDraft({ actions: next })
                      }}
                    />
                  ) : null}
                  {action.type === 'move' ? (
                    <select
                      aria-label="Destination folder"
                      value={action.folderId || ''}
                      onChange={(e) => {
                        const next = [...draft.actions]
                        next[i] = { type: 'move', folderId: Number(e.target.value) }
                        patchDraft({ actions: next })
                      }}
                    >
                      <option value="">Choose a folder…</option>
                      {accounts.map((a) => (
                        <optgroup key={a.id} label={a.email}>
                          {a.folders.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  ) : null}
                  <button
                    type="button"
                    aria-label="Remove action"
                    onClick={() => patchDraft({ actions: draft.actions.filter((_, j) => j !== i) })}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="rules__add"
                onClick={() =>
                  patchDraft({ actions: [...draft.actions, actionOfType('markRead')] })
                }
              >
                + Add action
              </button>
            </fieldset>

            <footer className="compose__footer">
              <span className="compose__spacer" />
              <button
                type="button"
                className="compose__cancel"
                onClick={() => {
                  setDraft(null)
                  setEditingId(null)
                  setError(null)
                }}
              >
                Cancel
              </button>
              <button type="button" className="compose__send" onClick={save}>
                Save rule
              </button>
            </footer>
          </div>
        ) : (
          <div className="rules__list-wrap">
            <ul className="rules__list">
              {rules.map((rule, i) => (
                <li key={rule.id} className="rules__item">
                  <label className="rules__toggle">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      aria-label={rule.enabled ? 'Disable rule' : 'Enable rule'}
                      onChange={() =>
                        run(window.mailAPI.updateRule(rule.id, { enabled: !rule.enabled }))
                      }
                    />
                  </label>
                  <span className="rules__item-body">
                    <span className="rules__item-name">{rule.name}</span>
                    <span className="rules__item-summary">{describeRule(rule, accounts)}</span>
                  </span>
                  <span className="rules__item-actions">
                    <button
                      type="button"
                      aria-label="Move up"
                      disabled={i === 0}
                      onClick={() => move(rule.id, -1)}
                    >
                      {/* One chevron, turned: icons.tsx ships no `chevronUp`. */}
                      <Icon name="chevronDown" size={14} className="rules__arrow--up" />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      disabled={i === rules.length - 1}
                      onClick={() => move(rule.id, 1)}
                    >
                      <Icon name="chevronDown" size={14} />
                    </button>
                    <button type="button" onClick={() => edit(rule)}>
                      Edit
                    </button>
                    <button type="button" onClick={() => run(window.mailAPI.deleteRule(rule.id))}>
                      Delete
                    </button>
                  </span>
                </li>
              ))}
              {rules.length === 0 ? <li className="msg-list__empty">No rules yet.</li> : null}
            </ul>

            <footer className="compose__footer">
              <button
                type="button"
                className="compose__attach"
                onClick={() => {
                  setEditingId(null)
                  setDraft(emptyRule())
                  setError(null)
                }}
              >
                + New rule
              </button>
              {/* #38: rules normally run on arriving mail; this applies them to what's already
                  in the inbox — the "run on existing messages" half of the feature. */}
              <button type="button" className="compose__attach" onClick={runNow}>
                Run on existing mail
              </button>
              {status ? (
                <span className="rules__status" role="status">
                  {status}
                </span>
              ) : null}
              <span className="compose__spacer" />
              <button type="button" className="compose__cancel" onClick={onClose}>
                Close
              </button>
            </footer>
          </div>
        )}
      </section>
    </div>
  )
}

export default RulesManager
