import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Path aliases — scoped per process so the boundaries stay honest:
// the renderer build cannot resolve `@main`/`@preload`, only `@renderer`/`@shared`.
// Keep these in sync with `compilerOptions.paths` in tsconfig.node.json / tsconfig.web.json.
const shared = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: {
    resolve: {
      alias: { ...shared, '@main': resolve('src/main') }
    }
  },
  preload: {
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
