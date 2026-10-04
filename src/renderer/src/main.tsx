import '@renderer/assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@renderer/App'
import { applyTheme, loadThemePreference, resolveTheme } from '@renderer/inbox/theme'

// #56: stamp the resolved theme before the first paint. App applies it too, but from an effect
// that runs after mount — long enough to flash the light palette on a dark launch. Same storage
// key, same resolver, same `data-theme` attribute, so the two can only ever agree; App's
// matchMedia listener still owns live OS changes from here on.
applyTheme(
  resolveTheme(
    loadThemePreference(window.localStorage),
    window.matchMedia('(prefers-color-scheme: dark)').matches
  )
)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

// #59: renderer-side global handlers — log so a DevTools session has a trace; the app
// keeps running (graceful degradation). Main-side counterparts land in the log file.
window.addEventListener('error', (e) => {
  console.error('[renderer] uncaught error:', e.message, e.error)
})
window.addEventListener('unhandledrejection', (e) => {
  console.error('[renderer] unhandled rejection:', e.reason)
})
