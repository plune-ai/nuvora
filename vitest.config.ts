import { defineConfig } from 'vitest/config'

// `better-sqlite3` is a native addon rebuilt for Electron's ABI and cannot load
// under Vitest (plain Node), so DAO tests run against the built-in `node:sqlite`
// engine instead. On Node 22 (used by CI) that module is still behind the
// `--experimental-sqlite` flag, so pass it to the test worker processes. Harmless
// on newer Node where the flag is a no-op.
export default defineConfig({
  test: {
    pool: 'forks',
    poolOptions: {
      forks: { execArgv: ['--experimental-sqlite'] }
    }
  }
})
