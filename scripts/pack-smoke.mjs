// Smoke test for the packaged app (#12).
//
// Runs after `electron-builder --dir` (see `npm run smoke:pack`). Proves the
// pack is structurally sound on the current OS: the app executable exists and
// the better-sqlite3 native binary (#11) was unpacked out of the asar so it can
// load at runtime. The full Win/macOS/Linux triad is confirmed in CI (#13);
// here we only assert the current-OS artifact.
//
// ponytail: presence check, not a launch. Spawning the packaged Electron app to
// load the addon needs a display/headless harness — deferred to CI (#13). If a
// "loads" regression slips past presence, add an electron --dir launch there.

import assert from 'node:assert'
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dist = 'dist'
assert(existsSync(dist), `no ${dist}/ — run \`npm run pack\` first`)

// electron-builder --dir emits dist/<platform>-unpacked (win/linux) or dist/mac*
const root = readdirSync(dist)
  .filter((e) => e.endsWith('-unpacked') || e.startsWith('mac'))
  .map((e) => join(dist, e))
  .find((p) => statSync(p).isDirectory())
assert(root, `no unpacked app dir under ${dist}/`)

// App executable: Mailbird.exe (win), mailbird (linux), *.app (mac)
const exeNames = ['Mailbird.exe', 'mailbird', 'Mailbird']
const hasExe =
  exeNames.some((n) => existsSync(join(root, n))) ||
  readdirSync(root).some((e) => e.endsWith('.app'))
assert(hasExe, `app executable not found in ${root}`)

// Native module must be unpacked from the asar, else require() fails at runtime.
// Iterative walk (no recursive helper — keeps this plain-JS file lint-clean).
let found = null
const stack = [root]
while (stack.length && !found) {
  const dir = stack.pop()
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) stack.push(p)
    else if (e === 'better_sqlite3.node') found = p
  }
}
assert(found, `better_sqlite3.node not unpacked under ${root} (asarUnpack broken)`)
assert(/app\.asar\.unpacked/.test(found), `native binary inside asar, not unpacked: ${found}`)

// Preload must be fully self-contained: under sandbox (#10) it may only
// `require('electron')` at runtime — any other bare require (e.g. a third-party module
// externalized by mistake) can't be resolved, so the whole preload fails to load and
// takes `window.mailAPI` with it (#127). Assert against the build output that
// electron-builder packs verbatim into the asar.
const preloadBuild = join('out', 'preload', 'index.js')
assert(existsSync(preloadBuild), `no ${preloadBuild} — run \`npm run build\` first`)
const requires = [
  ...readFileSync(preloadBuild, 'utf8').matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)
]
  .map((m) => m[1])
  .filter((id) => id !== 'electron' && !id.startsWith('node:'))
assert(
  requires.length === 0,
  `sandboxed preload must bundle its deps, but ${preloadBuild} still require()s: ${[...new Set(requires)].join(', ')}`
)

console.log(`[pack-smoke] OK — ${root}, native module at ${found}; preload self-contained`)
