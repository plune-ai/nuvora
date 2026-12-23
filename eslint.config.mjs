import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'

export default defineConfig(
  // docs/Nuvora-design is a design drop, not source: vendored canvases and the design
  // system's own bundle. Linting or reformatting it would rewrite someone else's artifact.
  { ignores: ['**/node_modules', '**/dist', '**/out', 'docs/Nuvora-design/**', 'rust/**'] },
  tseslint.configs.recommended,
  {
    // Plain JavaScript cannot carry the type annotations these rules ask for.
    files: ['**/*.mjs'],
    rules: { '@typescript-eslint/explicit-function-return-type': 'off' }
  },
  eslintConfigPrettier
)
