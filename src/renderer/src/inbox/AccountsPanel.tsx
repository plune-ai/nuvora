import type { AccountSummary } from '@shared/ipc'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import Icon from './icons'
import { initial } from './util'
import {
  accountRows,
  attentionLine,
  canReconnect,
  describeAccount,
  expiredSentence,
  providerName,
  type AccountRow
} from './reconnect'
import './reconnect.css'

/**
 * The accounts panel (#214): every connected account, how it signs in, and what it has synced —
 * plus the one state that needs a hand, an expired OAuth grant, with the button that fixes it.
 *
 * Reconnect is not a second flow: re-running the provider's sign-in for the same email replaces
 * the stored credential in place (`accounts/ipc.ts`), so the row's button opens the very same
 * wizard "Add account…" does. Nothing is re-entered and no mail is lost.
 *
 * An expired grant is a chore, not an emergency, so the flagged row is amber rather than red —
 * red is reserved for alerts with no one-press fix — and the chip carries a glyph and the words
 * "Needs reconnect" so the state never rests on colour alone.
 */
export interface AccountsPanelProps {
  accounts: AccountSummary[]
  /** Accounts seen failing to authenticate this session — see `reconnect.ts` on why it's observed. */
  needsReconnect: readonly number[]
  /** Open the provider sign-in flow: an account id to reconnect it, null to add a new one. */
  onReconnect: (accountId: number | null) => void
  onClose: () => void
}

/** The provider mark: a monogram for the OAuth providers, the mail glyph for plain IMAP. */
function ProviderMark({ provider }: { provider: string }): React.JSX.Element {
  return (
    <span className="acct-row__mark" aria-hidden="true">
      {canReconnect(provider) ? initial(providerName(provider)) : <Icon name="mail" size={18} />}
    </span>
  )
}

function Row({
  row,
  onReconnect
}: {
  row: AccountRow
  onReconnect: (accountId: number) => void
}): React.JSX.Element {
  const { account, needsReconnect } = row
  const hintId = `acct-hint-${account.id}`
  return (
    <li className={`acct-row${needsReconnect ? ' acct-row--attention' : ''}`}>
      <div className="acct-row__top">
        <ProviderMark provider={account.provider} />
        <span className="acct-row__body">
          <span className="acct-row__head">
            <span className="acct-row__email">{account.email}</span>
            {needsReconnect ? (
              <span className="acct-chip acct-chip--attention">
                <Icon name="alert" size={12} />
                Needs reconnect
              </span>
            ) : (
              <span className="acct-chip acct-chip--ok">
                <Icon name="check" size={12} />
                Syncing
              </span>
            )}
          </span>
          <span className="acct-row__meta">{describeAccount(account)}</span>
        </span>
        {canReconnect(account.provider) ? (
          <button
            type="button"
            className={needsReconnect ? 'acct-btn acct-btn--primary' : 'acct-btn'}
            aria-label={`Reconnect ${account.email}`}
            aria-describedby={needsReconnect ? hintId : undefined}
            onClick={() => onReconnect(account.id)}
          >
            Reconnect
          </button>
        ) : null}
      </div>
      {needsReconnect ? (
        <p className="acct-row__hint" id={hintId}>
          {expiredSentence(account.provider)} Nothing is lost; syncing resumes as soon as you sign
          in again.
        </p>
      ) : null}
    </li>
  )
}

function AccountsPanel({
  accounts,
  needsReconnect,
  onReconnect,
  onClose
}: AccountsPanelProps): React.JSX.Element {
  useEscapeToClose(onClose)
  const rows = accountRows(accounts, needsReconnect)
  const needing = rows.filter((r) => r.needsReconnect).length

  return (
    <div className="compose-overlay" role="dialog" aria-modal="true" aria-label="Accounts">
      <div className="compose accounts-panel">
        <header className="compose__header">
          <span className="compose__title">Accounts</span>
          <button
            type="button"
            className="acct-btn acct-btn--primary"
            onClick={() => onReconnect(null)}
          >
            Add account
          </button>
          <button
            type="button"
            className="compose__close acct-close"
            aria-label="Close"
            onClick={onClose}
          >
            <Icon name="close" size={15} />
          </button>
        </header>

        <div className="compose__form accounts-panel__body">
          {rows.length === 0 ? (
            <div className="acct-empty">
              <span className="acct-empty__text">
                <span className="acct-empty__title">No accounts connected.</span>
                <span className="acct-empty__sub">
                  Add one and Nuvora starts syncing it to this device.
                </span>
              </span>
              <button
                type="button"
                className="acct-btn acct-btn--primary"
                onClick={() => onReconnect(null)}
              >
                Add account
              </button>
            </div>
          ) : (
            <>
              {needing === 0 ? (
                <div className="acct-healthy">
                  <span className="acct-healthy__mark" aria-hidden="true">
                    <Icon name="check" size={16} />
                  </span>
                  <span className="acct-healthy__text">
                    <span className="acct-healthy__title">{attentionLine(0)}</span>
                    <span className="acct-healthy__sub">
                      Nuvora keeps syncing them to this device.
                    </span>
                  </span>
                </div>
              ) : (
                <p className="acct-lead">{attentionLine(needing)}</p>
              )}

              <ul className="acct-list">
                {rows.map((row) => (
                  <Row key={row.account.id} row={row} onReconnect={onReconnect} />
                ))}
              </ul>

              <p className="acct-note">
                Password accounts have no sign-in to expire; they fail with a wrong password
                instead, which is why their row offers no reconnect.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default AccountsPanel
