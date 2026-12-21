import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const path = (value) => fileURLToPath(new URL(value, import.meta.url))
export default defineConfig({
  root: path('./src/renderer'),
  base: './',
  envPrefix: 'NUVORA_PUBLIC_RENDERER_',
  resolve: { alias: { '@renderer': path('./src/renderer/src'), '@shared': path('./src/shared') } },
  plugins: [
    react(),
    {
      name: 'nuvora-rust-entry',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) =>
          html
            .replace('/src/main.tsx', '/src/rust-host.ts')
            .replace('<title>Electron</title>', '<title>Nuvora</title>')
      }
    }
  ],
  build: { outDir: path('./rust/desktop/renderer-dist'), emptyOutDir: true }
})
