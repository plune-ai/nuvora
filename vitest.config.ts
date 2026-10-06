import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

// `better-sqlite3` is a native addon rebuilt for Electron's ABI and cannot load
// under Vitest (plain Node), so DAO tests run against the built-in `node:sqlite`
// engine instead. On Node 22 (used by CI) that module is still behind the
// `--experimental-sqlite` flag, so pass it to the test worker processes. Harmless
// on newer Node where the flag is a no-op.
export default defineConfig({
  // Mirror the electron-vite `@shared`/`@main` aliases so tests can import main
  // modules that reference the cross-process IPC contract (`@shared/ipc`) and the
  // main-side IPC helpers (`@main/ipc`, used by the account handlers).
  resolve: {
    alias: { '@shared': resolve('src/shared'), '@main': resolve('src/main') }
  },
  test: {
    pool: 'forks',
    poolOptions: {
      forks: { execArgv: ['--experimental-sqlite'] }
    },
    // The Playwright specs under e2e/ run in Electron via `npm run test:e2e`, not here —
    // without this exclusion Vitest picks up `*.spec.ts` and crashes on its test API.
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**']
  }
})
