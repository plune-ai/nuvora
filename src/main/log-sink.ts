import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'

import { createLogger } from './logger'

/**
 * The production sink for the shared logger (#59): synchronous fs so entries that
 * precede a crash actually reach the disk — an async append would drop the very
 * lines a crash report needs. Sync writes at desktop log rates are immaterial.
 */
export const fileLogger = createLogger({
  dir: '',
  append: (file, line) => appendFileSync(file, line, 'utf8'),
  shift: (from, to) => renameSync(from, to),
  size: (file) => statSync(file).size,
  exists: (file) => existsSync(file)
})
