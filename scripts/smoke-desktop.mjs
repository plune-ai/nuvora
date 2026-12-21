// Desktop smoke: launch the real Tauri binary twice on a disposable profile. The renderer
// drives itself (rust-host.ts) and reports PASS or the first failed step. The second launch
// proves that settings, flags and drafts survive a restart. No real profile is touched.
//
//   node scripts/smoke-desktop.mjs [path/to/binary]
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const LAUNCH_TIMEOUT_MS = 90_000
const root = fileURLToPath(new URL('..', import.meta.url))
const windows = process.platform === 'win32'

function run(command, args) {
  const { status, error } = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (error) throw error
  if (status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${status}`)
}

/** A GUI-subsystem executable opens no console window next to the app. */
function assertWindowsGui(binary) {
  const pe = readFileSync(binary)
  const header = pe.readInt32LE(0x3c)
  if (pe.readUInt16LE(header + 24 + 68) !== 2) {
    throw new Error('The executable is not marked as a Windows GUI program.')
  }
}

let binary = process.argv[2]
if (!binary) {
  run(process.execPath, [
    'node_modules/vite/bin/vite.js',
    'build',
    '--config',
    'vite.rust.config.mjs'
  ])
  const manifest = join('rust', 'Cargo.toml')
  run('cargo', ['build', '--locked', '--manifest-path', manifest, '-p', 'nuvora-desktop'])
  const target = process.env.CARGO_TARGET_DIR ?? join(root, 'rust', 'target')
  binary = join(target, 'debug', windows ? 'nuvora-desktop.exe' : 'nuvora-desktop')
}
if (windows) assertWindowsGui(binary)

const profile = mkdtempSync(join(tmpdir(), 'nuvora-smoke-'))
try {
  const report = join(profile, 'report.txt')
  const snapshot = join(profile, 'mailbox.sqlite')
  const digest = () => createHash('sha256').update(readFileSync(snapshot)).digest('hex')
  writeFileSync(join(profile, 'legacy-theme.txt'), 'nuvora-theme-v1=dark')
  let before
  for (const args of [['--smoke', '--seed-smoke-snapshot'], ['--smoke']]) {
    writeFileSync(report, '')
    const { status, signal, error } = spawnSync(binary, args, {
      env: {
        ...process.env,
        NUVORA_SMOKE_REPORT: report,
        NUVORA_SMOKE_SNAPSHOT: snapshot,
        NUVORA_SMOKE_WEBVIEW: join(profile, 'webview')
      },
      stdio: 'inherit',
      timeout: LAUNCH_TIMEOUT_MS
    })
    const result = readFileSync(report, 'utf8')
    if (status !== 0 || result !== 'PASS') {
      const reason = result || error?.message || `exit ${status ?? signal}`
      throw new Error(`Smoke failed on "${args.join(' ')}": ${reason}`)
    }
    before ??= digest()
    if (digest() !== before) throw new Error('The read-only snapshot changed on relaunch.')
  }
  console.log('PASS: desktop smoke, two launches on one profile')
} finally {
  // WebView2 helper processes may hold the profile for a moment after the window is gone.
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  } catch (error) {
    console.warn(`Left the disposable profile behind: ${error.message}`)
  }
}
