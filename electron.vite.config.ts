import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Path aliases — scoped per process so the boundaries stay honest:
// the renderer build cannot resolve `@main`/`@preload`, only `@renderer`/`@shared`.
// Keep these in sync with `compilerOptions.paths` in tsconfig.node.json / tsconfig.web.json.
const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    // Keep native/CJS deps (better-sqlite3, #11) out of the bundle — they are
    // resolved from node_modules at runtime, not Rollup-bundled.
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { ...shared, '@main': resolve('src/main') }
    }
  },
  preload: {
    // Sandbox (#10) forbids a preload from `require()`-ing third-party modules at
    // runtime, so bundle `@electron-toolkit/preload` into the preload output instead
    // of externalizing it — otherwise the sandboxed preload fails to load and the
    // `window.mailAPI` bridge never appears in the renderer (#127).
    plugins: [externalizeDepsPlugin({ exclude: ['@electron-toolkit/preload'] })],
    resolve: {
      alias: { ...shared, '@preload': resolve('src/preload') }
    }
  },
  renderer: {
    resolve: {
      alias: { ...shared, '@renderer': resolve('src/renderer/src') }
    },
    plugins: [react()]
  }
})
