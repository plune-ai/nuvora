import { useEffect } from 'react'
import AddAccount from './onboarding/AddAccount'
import SyncProgress from './components/SyncProgress'
import SyncStatus from './components/SyncStatus'

function App(): React.JSX.Element {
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

  return (
    <>
      <AddAccount />
      <SyncStatus />
      <SyncProgress />
    </>
  )
}

export default App
