// The mcp Edge Function runs a committed bundle of mcp-tools.js and the app libs it imports
// (vite.mcp.config.js). If a lib changes and nobody runs `npm run build:mcp`, the server would
// quietly keep the old rules — this fails instead.
import { describe, it, expect } from 'vitest'
import { build } from 'vite'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const committed = fileURLToPath(new URL('../../../supabase/functions/mcp/lib/mcp-tools.js', import.meta.url))

describe('mcp bundle', () => {
  it('is up to date with the app libs (run `npm run build:mcp`)', async () => {
    const out = await build({ root, configFile: `${root}/vite.mcp.config.js`, logLevel: 'silent', build: { write: false } })
    const chunk = (Array.isArray(out) ? out[0] : out).output.find(o => o.type === 'chunk')
    const norm = s => s.replace(/\r\n/g, '\n')
    expect(norm(chunk.code) === norm(readFileSync(committed, 'utf8'))).toBe(true)
  }, 60000)
})
