// The page policy allows no inline script, so starting the module needs a file.
import init from './nuvora-ui.js'
await init({ module_or_path: new URL('./nuvora-ui_bg.wasm', import.meta.url) })
