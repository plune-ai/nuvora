// Desktop smoke: launch the real app on disposable profiles, driven by
// rust/desktop/smoke/drive.js. For each interface, React and Leptos, the first launch works
// against mail servers inside the process: it adds accounts, reads, archives, saves a draft and
// sends. The second launch has no servers and proves that everything is on disk. No real profile
// or account is touched.
//
//   node scripts/smoke-desktop.mjs [path/to/binary built with --features smoke]
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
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
  run('cargo', ['run', '--locked', '--manifest-path', manifest, '-p', 'xtask', '--', 'ui'])
  run('cargo', [
    'build',
    '--locked',
    '--manifest-path',
    manifest,
    '-p',
    'nuvora-desktop',
    '--features',
    'smoke'
  ])
  const target = process.env.CARGO_TARGET_DIR ?? join(root, 'rust', 'target')
  binary = join(target, 'debug', windows ? 'nuvora-desktop.exe' : 'nuvora-desktop')
}
if (windows) assertWindowsGui(binary)

for (const [ui, args] of [
  ['React', []],
  ['Leptos', ['--new-ui']]
]) {
  const profile = mkdtempSync(join(tmpdir(), 'nuvora-smoke-'))
  try {
    const report = join(profile, 'report.txt')
    writeFileSync(join(profile, 'legacy-theme.txt'), 'nuvora-theme-v1=dark')
    for (const launch of ['first launch', 'second launch, no servers']) {
      writeFileSync(report, '')
      const { status, signal, error } = spawnSync(binary, args, {
        env: { ...process.env, NUVORA_SMOKE_REPORT: report, NUVORA_SMOKE_PROFILE: profile },
        stdio: 'inherit',
        timeout: LAUNCH_TIMEOUT_MS
      })
      const result = readFileSync(report, 'utf8')
      if (status !== 0 || result !== 'PASS') {
        const reason = result || error?.message || `exit ${status ?? signal}`
        throw new Error(`Smoke failed (${ui}, ${launch}): ${reason}`)
      }
    }
  } finally {
    // WebView2 helper processes may hold the profile for a moment after the window is gone.
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
    } catch (error) {
      console.warn(`Left the disposable profile behind: ${error.message}`)
    }
  }
}
console.log('PASS: desktop smoke, two launches of each interface')
