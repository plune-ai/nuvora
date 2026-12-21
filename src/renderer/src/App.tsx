import { useCallback, useEffect, useState } from 'react'
import { IpcChannel, type AccountSummary } from '@shared/ipc'
import { useIpcEvent } from './hooks/useIpcEvent'
import AddAccount from './onboarding/AddAccount'
import InboxApp from './inbox/InboxApp'
import { applyTheme, loadThemePreference, resolveTheme, type ThemePreference } from './inbox/theme'
import { loadCloseBehavior, type CloseBehavior } from './inbox/close-behavior'
import SyncProgress from './components/SyncProgress'
import SyncStatus from './components/SyncStatus'
import OutboxStatus from './components/OutboxStatus'

function App(): React.JSX.Element | null {
  // Onboarding until the first account exists, then the unified inbox (#28). `null` while
  // the initial probe is in flight, so we don't flash the onboarding screen on launch.
  const [accounts, setAccounts] = useState<AccountSummary[] | null>(null)
  // #56: the theme preference lives in localStorage (a renderer preference, like the keymap);
  // `auto` follows the OS live via the matchMedia listener.
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    loadThemePreference(window.localStorage)
  )
  // #280: close behavior — localStorage is the store; InboxApp re-pushes it to main on boot.
  const [closeBehavior, setCloseBehavior] = useState<CloseBehavior>(() =>
    loadCloseBehavior(window.localStorage)
  )

  const refreshAccounts = useCallback((): void => {
    window.mailAPI
      .listAccounts()
      .then(setAccounts)
      .catch(() => setAccounts((prev) => prev ?? []))
  }, [])

  useEffect(() => refreshAccounts(), [refreshAccounts])

  // #56: apply the resolved theme whenever the preference or the OS scheme changes. `main.tsx`
  // has already stamped the same resolved value before the first paint (no light flash on a dark
  // launch); this effect reads the same preference through the same resolver, so it can only
  // ever repeat that answer — what it adds is the live listener.
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => applyTheme(resolveTheme(themePreference, media.matches))
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [themePreference])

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
      {accounts.length === 0 ? (
        <AddAccount themePreference={themePreference} onThemePreference={setThemePreference} />
      ) : (
        <InboxApp
          themePreference={themePreference}
          onThemePreference={setThemePreference}
          closeBehavior={closeBehavior}
          onCloseBehavior={setCloseBehavior}
        />
      )}
      <SyncStatus />
      <OutboxStatus />
      <SyncProgress />
    </>
  )
}

export default App
