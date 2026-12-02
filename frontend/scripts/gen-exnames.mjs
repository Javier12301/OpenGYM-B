import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const up = readFileSync(process.argv[2], 'utf8')
const json = up.slice(up.indexOf("JSON.parse('") + 12, up.lastIndexOf("')"))
const all = JSON.parse(json.replace(/\'/g, "'"))
const data = readFileSync('src/lib/exercises-data.js', 'utf8')
const ids = [...data.matchAll(/"id":"(\d+)"/g)].map(m => m[1])
const out = {}; let miss = 0
for (const id of ids) { if (all[id]) out[id] = all[id]; else miss++ }
mkdirSync('src/exnames', { recursive: true })
writeFileSync('src/exnames/es.js', '// Spanish exercise names by catalogue id. Subset of openGym upstream v1.4.5\n// frontend/src/exercise-names/es.js (AGPL-3.0), filtered to this fork\'s catalogue.\n// Regenerate: node scripts/gen-exnames.mjs ../../openGym/frontend/src/exercise-names/es.js\nexport default ' + JSON.stringify(out) + '\n')
console.log('ids', ids.length, 'translated', Object.keys(out).length, 'missing', miss)
