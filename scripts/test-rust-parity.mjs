import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
const result = spawnSync(process.execPath, [vitest, 'run', 'test/rust-mail-parity.test.ts'], {
  cwd: new URL('../', import.meta.url),
  env: { ...process.env, NUVORA_RUST_PARITY: '1' },
  stdio: 'inherit'
})
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
