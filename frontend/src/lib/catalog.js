// The catalogue as a person uses it (Fase 4): favourites, what you did lately, your own names
// for things, and a search that puts the closest match first.
//
// Adapted from upstream openGym (favourites.js, exercise-aliases.js; AGPL-3.0). Storage is ours:
// favourites and aliases are maps keyed by exercise id (S.favEx, S.exAlias), so the sync merges
// them one exercise at a time (sync-merge.js MAPS) instead of one device's whole list winning.
import { wordsOf } from './import-csv.js'
import { matchesExerciseQuery } from './search.js'
import { exName } from './i18n.js'
import { EXDB, equipmentOf, allExercises, isCardio } from './exercises.js'

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

/* ---------- favourites ---------- */
export const isFav = (S, id) => !!(isMap(S && S.favEx) && S.favEx[id])
/** Flip one exercise in a state draft; true when it is a favourite afterwards. */
export function toggleFav(s, id) {
  if (!isMap(s.favEx)) s.favEx = {}
  if (s.favEx[id]) { delete s.favEx[id]; return false }
  s.favEx[id] = 1
  return true
}

/* ---------- aliases ---------- */
const MAX_ALIASES = 10
const MAX_LENGTH = 60
/** A typed list ("jalón, polea al pecho") or an array → clean, unique, bounded names. */
export function normalizeAliases(value) {
  const values = typeof value === 'string' ? value.split(/[,\n]/) : Array.isArray(value) ? value : []
  const seen = new Set()
  return values.filter(v => typeof v === 'string')
    .map(v => v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LENGTH))
    .filter(v => { const k = v.toLowerCase(); if (!v || seen.has(k)) return false; seen.add(k); return true })
    .slice(0, MAX_ALIASES)
}
export const aliasesOf = (S, id) => normalizeAliases(isMap(S && S.exAlias) ? S.exAlias[id] : null)
/** Write an exercise's aliases into a state draft; an empty list removes the key. */
export function setAliases(s, id, value) {
  const list = normalizeAliases(value)
  if (!isMap(s.exAlias)) s.exAlias = {}
  if (list.length) s.exAlias[id] = list
  else delete s.exAlias[id]
}

/* ---------- usage ---------- */
/** id → { n: times in routines and workouts, last: ms of the latest workout it was in }. */
export function usageOf(S) {
  const u = {}
  const at = id => (u[id] = u[id] || { n: 0, last: 0 })
  for (const r of (S && S.routines) || []) for (const e of r.ex || []) at(e.id).n++
  for (const w of (S && S.workouts) || []) {
    const ts = w.start || Date.parse((w.d || '') + 'T12:00:00') || 0
    for (const e of w.entries || []) { const x = at(e.id); x.n++; if (ts > x.last) x.last = ts }
  }
  return u
}

/* ---------- ranking ---------- */
// Normalising a name (accents, plurals, ES/EN) is the costly part of a search, and the same ~2,600
// names come back on every keystroke: remember each one.
const normCache = new Map()
const norm = s => {
  const k = String(s || '')
  let v = normCache.get(k)
  if (v === undefined) { v = wordsOf(k).join(' '); if (normCache.size > 20000) normCache.clear(); normCache.set(k, v) }
  return v
}
// How well `ex` answers the query, lower is better: 0 the name (or one of your names for it) is
// what you typed, 1 it starts with it, 2 every word is in a name, 3 only elsewhere (muscle,
// equipment, description).
function tierOf(ex, q, aliases) {
  const names = [ex.n, exName(ex), ...aliases].map(norm)
  if (names.includes(q)) return 0
  if (names.some(n => n.startsWith(q))) return 1
  const words = q.split(' ')
  if (names.some(n => { const set = new Set(n.split(' ')); return words.every(w => set.has(w) || n.includes(w)) })) return 2
  return 3
}

/**
 * Filter `list` by `query` (all words, aliases included) and order it the way a person scans:
 * favourites, then what you used (latest first), then the rest; within each group the closest
 * match first. Stable otherwise, so the incoming order (customs first, catalogue order) holds.
 */
export function rankExercises(list, S, query, usage = usageOf(S)) {
  const q = norm(query)
  const out = []
  list.forEach((ex, i) => {
    const aliases = aliasesOf(S, ex.id)
    // Every word must be found in the exercise or in one of your names for it — "gironda cable"
    // finds the cable pulldown you call "gironda".
    const hit = matchesExerciseQuery(ex, query) ||
      (q && aliases.length > 0 && q.split(' ').every(w => aliases.some(a => norm(a).includes(w)) || matchesExerciseQuery(ex, w)))
    if (!hit) return
    const u = usage[ex.id]
    out.push({ ex, i, g: isFav(S, ex.id) ? 0 : u ? 1 : 2, tier: q ? tierOf(ex, q, aliases) : 0, last: u ? u.last : 0, n: u ? u.n : 0 })
  })
  out.sort((a, b) => a.g - b.g || a.tier - b.tier || b.last - a.last || b.n - a.n || a.i - b.i)
  return out.map(x => x.ex)
}

/* ---------- equipment profile ---------- */
// S.gear: the equipment values this gym has. Absent means "everything" — every profile written
// before it existed, and anyone who never says. Body weight and your own exercises are never
// gated: no gym takes your body away, and a custom exercise has no catalogue equipment to check.
const ALWAYS = 'body weight'
/** The checklist, most common in the catalogue first. */
export const GEAR = equipmentOf(EXDB).filter(e => e !== ALWAYS)
export const hasGearProfile = S => Array.isArray(S && S.gear)
export function gearOK(S, ex) {
  if (!hasGearProfile(S) || !ex || ex.custom || !ex.eq || ex.eq === ALWAYS) return true
  return S.gear.includes(ex.eq)
}
/** Flip one piece of equipment in a state draft. The first change starts from "everything". */
export function toggleGear(s, eq) {
  const cur = hasGearProfile(s) ? s.gear : GEAR.slice()
  s.gear = cur.includes(eq) ? cur.filter(x => x !== eq) : [...cur, eq]
}

/* ---------- alternatives ---------- */
// What could stand in for `ex` when its machine is taken: same target muscle first, then a
// related one, never equipment you do not have. Among those, the ones you already know (starred
// or used), then the movement that shares most of its name — "dumbbell bench press" for
// "barbell bench press" before a push-up, though both train the chest.
const EQ_WORDS = new Set(EXDB.flatMap(e => wordsOf(e.eq || '')))
const moveWords = ex => new Set(wordsOf(ex.n).filter(w => !EQ_WORDS.has(w)))
export function suggestAlternatives(S, ex, exclude = [], n = 4, usage = usageOf(S)) {
  if (!ex || !ex.tg) return []
  const skip = new Set([ex.id, ...exclude])
  const cardio = isCardio(ex)
  const pool = allExercises(S).filter(c => !skip.has(c.id) && !c.merged && isCardio(c) === cardio && gearOK(S, c))
  const related = new Set([ex.mg, ...(ex.sm || [])].filter(Boolean))
  const same = pool.filter(c => c.tg === ex.tg)
  const near = same.length ? same : pool.filter(c => c.bp === ex.bp && (related.has(c.tg) || (c.sm || []).includes(ex.tg)))
  const mine = moveWords(ex)
  const overlap = c => { let k = 0; for (const w of moveWords(c)) if (mine.has(w)) k++; return k }
  return near
    .map((c, i) => ({ c, i, known: isFav(S, c.id) || usage[c.id] ? 0 : 1, o: overlap(c) }))
    .sort((a, b) => a.known - b.known || b.o - a.o || a.i - b.i)
    .slice(0, n).map(x => x.c)
}
