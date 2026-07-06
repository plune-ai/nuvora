import { useCallback, useEffect, useState } from 'react'
import { IpcChannel, type AccountSummary } from '@shared/ipc'
import { useIpcEvent } from './hooks/useIpcEvent'
import AddAccount from './onboarding/AddAccount'
import InboxApp from './inbox/InboxApp'
import SyncProgress from './components/SyncProgress'
import SyncStatus from './components/SyncStatus'
import OutboxStatus from './components/OutboxStatus'

function App(): React.JSX.Element | null {
  // Onboarding until the first account exists, then the unified inbox (#28). `null` while
  // the initial probe is in flight, so we don't flash the onboarding screen on launch.
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null)

  const refreshAccounts = useCallback((): void => {
    window.mailAPI
      .listAccounts()
      .then(setAccounts)
      .catch(() => setAccounts((prev) => prev ?? []))
  }, [])

  useEffect(() => refreshAccounts(), [refreshAccounts])

  // #86: forward the browser's network transitions to main, which re-arms the IMAP-IDLE
  // push watchers on restore (a wifi drop/reconnect leaves the IDLE socket stale otherwise).
  useEffect(() => {
    const notify = (): void => void window.mailAPI.notifyNetworkChanged(navigator.onLine)
    window.addEventListener('online', notify)
    window.addEventListener('offline', notify)
    return () => {
      window.removeEventListener('online', notify)
      window.removeEventListener('offline', notify)
    }
  }, [])

  // A freshly added account starts syncing → sync:connection fires; re-check accounts so the
  // app flips from onboarding to the inbox without a manual reload.
  useIpcEvent(IpcChannel.SyncConnection, refreshAccounts)

  if (accounts === null) return null

  return (
    <>
      {accounts.length === 0 ? <AddAccount /> : <InboxApp />}
      <SyncStatus />
      <OutboxStatus />
      <SyncProgress />
    </>
  )
}

export default App
