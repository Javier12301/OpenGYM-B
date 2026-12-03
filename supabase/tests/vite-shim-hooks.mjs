// Load hook for vite-shim.mjs. In app modules only:
//   import.meta.glob(...)  -> an empty map (no lazy locale packs)
//   import.meta.env        -> an empty object (every VITE_* setting falls back to its default)
const GLOB = /import\.meta\.glob\([^)]*\)/g
const ENV = /import\.meta\.env\b/g

export async function load(url, context, next) {
  const out = await next(url, context)
  if (!url.includes('/frontend/src/') || !out.source) return out
  const src = String(out.source)
  if (!src.includes('import.meta.glob(') && !src.includes('import.meta.env')) return out
  return { ...out, source: src.replace(GLOB, '({})').replace(ENV, '({})') }
}
