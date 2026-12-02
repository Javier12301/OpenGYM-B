import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

const backend = process.env.API_TARGET || 'http://127.0.0.1:3000'
const media = process.env.MEDIA_TARGET || 'http://127.0.0.1:8888'

// Which app a build is for. The Android project refuses to package web assets whose variant
// doesn't match the one it is building (frontend/android/app/build.gradle, verifyWebVariant),
// so a test bundle can never ship under the real package id, or the real one under a test id.
//   normal  -- the production APK (--mode mobile)
//   offline -- test copy with no Supabase at all (--mode offline)
//   local   -- test copy talking to `supabase start` on the dev machine (--mode supalocal)
//   web     -- browser build (dev server, Playwright, Vercel)
const RULES = {
  // The test copies must not be able to reach a hosted project. Matches a real project URL
  // (20-char ref); supabase-js itself carries the generic text "*.supabase.co".
  offline: { forbid: [/[a-z0-9]{20}\.supabase\.co/], requireEmptySupabase: true },
  local: { forbid: [/[a-z0-9]{20}\.supabase\.co/] },
  // ...and the production APK must not point at a dev machine.
  normal: { forbid: [/10\.0\.2\.2/, /127\.0\.0\.1:54321/, /localhost:54321/] },
  web: { forbid: [] },
}

function buildVariant(variant, env) {
  const rule = RULES[variant]
  if (!rule) throw new Error(`Unknown VITE_VARIANT "${variant}"`)
  if (rule.requireEmptySupabase && (env.VITE_SUPABASE_URL || env.VITE_SUPABASE_ANON_KEY)) {
    throw new Error(`Variant "${variant}" must build without Supabase settings`)
  }
  return {
    name: 'opengym-build-variant',
    apply: 'build',
    generateBundle(_, bundle) {
      for (const file of Object.values(bundle)) {
        const text = file.type === 'chunk' ? file.code : typeof file.source === 'string' ? file.source : ''
        for (const re of rule.forbid) {
          if (re.test(text)) this.error(`Variant "${variant}": ${file.fileName} matches ${re} -- wrong env for this build`)
        }
      }
      this.emitFile({ type: 'asset', fileName: 'build-info.json', source: JSON.stringify({ variant }) + '\n' })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const variant = env.VITE_VARIANT || 'web'
  return {
    plugins: [react(), buildVariant(variant, env)],
    base: './',
    server: {
      proxy: {
        '/api': { target: backend, changeOrigin: true },
        '/img': { target: media, changeOrigin: true },
        '/gif': { target: media, changeOrigin: true }
      }
    },
    build: { chunkSizeWarningLimit: 1500 },
    // Vitest covers src/; e2e/ is Playwright's (npm run test:e2e).
    test: { include: ['src/**/*.test.{js,jsx}'] }
  }
})
