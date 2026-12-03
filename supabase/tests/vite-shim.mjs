// Lets plain Node load app modules that use Vite-only syntax (frontend/src/lib/i18n.js calls
// import.meta.glob for its lazy locale packs). The integration tests need no translations, so
// each glob becomes an empty map (vite-shim-hooks.mjs). Registered by `npm run test:db`.
import { register } from 'node:module'

register('./vite-shim-hooks.mjs', import.meta.url)
