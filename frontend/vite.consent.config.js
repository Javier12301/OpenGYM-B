// The OAuth consent page for the MCP server (consent/), a separate static site hosted on Netlify.
//   npm run build:consent          -> consent/dist for production (.env: the real project)
//   npm run dev:consent            -> http://127.0.0.1:3000 against the local stack (.env.supalocal),
//                                     the site_url supabase/config.toml points Auth at
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => ({
  root: 'consent',
  envDir: '..',
  server: { host: '127.0.0.1', port: 3000, strictPort: true },
  preview: { host: '127.0.0.1', port: 3000, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true },
  plugins: [{
    name: 'consent-target-guard',
    apply: 'build',
    generateBundle(_, bundle) {
      const code = Object.values(bundle).map(f => (f.type === 'chunk' ? f.code : '')).join('\n')
      const local = /127\.0\.0\.1:54321|localhost:54321/.test(code)
      if (mode === 'production' && local) this.error('production consent build points at the local stack')
      if (mode === 'supalocal' && /[a-z0-9]{20}\.supabase\.co/.test(code)) this.error('local consent build points at a hosted project')
    }
  }]
}))
