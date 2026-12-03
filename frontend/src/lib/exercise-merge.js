// Merging a duplicate exercise into another (Fase 4d). An import from another app, or the same
// lift typed twice, leaves "Press banca" as a custom exercise beside the catalogue's barbell
// bench press, and the history belongs together.
//
// Adapted from upstream openGym lib/exercise-merge.js (AGPL-3.0), much smaller. Only your own
// (custom) exercises are ever merged away, and nothing is deleted:
//   - every logged entry and every routine slot (and saved alternative) moves to the target;
//   - the working weight keeps the better of the two; plate loading, the favourite star and
//     your other names move over, and the source's own name becomes one of the target's;
//   - the custom record stays in S.customEx marked `merged: <into>` — hidden from every list,
//     still there so an old app version or an unsynced workout can still name it;
//   - S.exMerged[src] = into records it. The sync applies that map after every merge
//     (applyExerciseMerges), so a workout another device logged against the source before it
//     heard of the merge lands on the target too.
import { wordsOf, matchExercise } from './import-csv.js'
import { EXIDX } from './exercises.js'
import { normalizeAliases } from './catalog.js'
import { exName } from './i18n.js'

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Where `id` went, following merges of merges; `id` itself when it was never merged. Two devices
 * can merge a pair in opposite directions (a→b here, b→a there) and the per-key sync keeps both:
 * a cycle then resolves to its smallest id on every device, so the result is the same everywhere
 * and stable from one sync to the next.
 */
export function mergedInto(S, id) {
  const m = isMap(S && S.exMerged) ? S.exMerged : {}
  const seen = [id]
  let cur = id
  while (typeof m[cur] === 'string') {
    cur = m[cur]
    if (seen.includes(cur)) {
      const cycle = seen.slice(seen.indexOf(cur))
      return cycle.reduce((a, b) => (b < a ? b : a))
    }
    seen.push(cur)
    if (seen.length > 64) break
  }
  return cur
}

const keyOf = name => wordsOf(name).sort().join(' ')
/** True when `name` is already what exercise `id` is called (catalogue English or your language). */
export function sameName(name, id) {
  const ex = EXIDX[id]
  if (!ex) return false
  const n = String(name || '').trim().toLowerCase()
  return n === String(ex.n || '').toLowerCase() || n === exName(ex).toLowerCase()
}

/**
 * The exercise a custom one looks like a copy of: the catalogue entry the importer would have
 * matched its name to, else another of your own (not merged) with the same words. null if none.
 */
export function duplicateOf(S, ex) {
  if (!ex || !ex.custom || ex.merged) return null
  const hit = matchExercise(ex.n)
  if (hit && hit !== ex.id && EXIDX[hit]) return hit
  const k = keyOf(ex.n)
  if (!k) return null
  const twin = ((S && S.customEx) || []).find(c => c.id !== ex.id && !c.merged && keyOf(c.n) === k)
  return twin ? twin.id : null
}
/** Every custom exercise with a likely duplicate: [{ id, into }]. */
export const duplicates = S => ((S && S.customEx) || [])
  .map(c => ({ id: c.id, into: duplicateOf(S, c) })).filter(d => d.into)

// Remap the ids in one routine / workout; `note(path)` hears of each place that changed.
function remapRoutine(r, map, note = () => {}) {
  let changed = false
  ;(r.ex || []).forEach((e, i) => {
    const to = map(e.id)
    if (to !== e.id) { note({ i, id: e.id }); e.id = to; changed = true }
    if (Array.isArray(e.alternatives)) {
      const alts = [...new Set(e.alternatives.map(a => (typeof a === 'string' ? map(a) : a)))].filter(a => a !== e.id)
      if (alts.length !== e.alternatives.length || alts.some((a, k) => a !== e.alternatives[k])) {
        note({ i, alternatives: e.alternatives }); e.alternatives = alts; changed = true
      }
    }
  })
  return changed
}
function remapWorkout(w, map, note = () => {}) {
  let changed = false
  ;(w.entries || []).forEach((e, i) => {
    const to = map(e.id)
    if (to !== e.id) { note({ i, id: e.id }); e.id = to; changed = true }
    if (e.plannedId) { const p = map(e.plannedId); if (p !== e.plannedId) { note({ i, plannedId: e.plannedId }); e.plannedId = p; changed = true } }
  })
  return changed
}

// Per-exercise maps: what the source holds moves to the target. Shared by a merge here and by
// the sync, which also has to move what another device wrote under the old id after the merge.
const MOVED_MAPS = ['exWeights', 'equipment', 'favEx', 'exAlias']
function moveSettings(s, src, into, name) {
  if (isMap(s.exWeights) && s.exWeights[src]) {
    const a = s.exWeights[src], b = s.exWeights[into]
    if (!b || (a.w || 0) > (b.w || 0)) s.exWeights[into] = a          // the better working weight
    delete s.exWeights[src]
  }
  if (isMap(s.equipment) && s.equipment[src]) {                       // the target keeps its own
    if (!s.equipment[into]) s.equipment[into] = s.equipment[src]
    delete s.equipment[src]
  }
  if (isMap(s.favEx) && s.favEx[src]) { s.favEx[into] = 1; delete s.favEx[src] }
  const own = isMap(s.exAlias) ? s.exAlias[src] : null
  if (name || own) {
    if (!isMap(s.exAlias)) s.exAlias = {}
    const names = normalizeAliases([...(s.exAlias[into] || []), ...(name ? [name] : []), ...(own || [])])
      .filter(n => !sameName(n, into))
    if (names.length) s.exAlias[into] = names
    delete s.exAlias[src]
  }
}

/**
 * Merge custom exercise `src` into `into`, in a state draft. Returns false when refused, else a
 * record of exactly what moved, for undoMerge.
 */
export function mergeExercise(s, src, into) {
  const c = (s.customEx || []).find(x => x.id === src)
  if (!c || c.merged || !into || into === src || mergedInto(s, into) === src) return false
  const map = id => (id === src ? into : id)
  const rec = { src, into, workouts: [], routines: [], active: [], maps: {} }
  for (const k of MOVED_MAPS) {
    const m = isMap(s[k]) ? s[k] : {}
    rec.maps[k] = { had: isMap(s[k]), src: m[src], into: m[into] }
  }
  ;(s.workouts || []).forEach(w => remapWorkout(w, map, p => rec.workouts.push({ w: w.id, ...p })))
  ;(s.routines || []).forEach(r => remapRoutine(r, map, p => rec.routines.push({ r: r.id, ...p })))
  if (s.active) remapWorkout(s.active, map, p => rec.active.push(p))
  moveSettings(s, src, into, c.n)
  c.merged = into
  if (!isMap(s.exMerged)) s.exMerged = {}
  s.exMerged[src] = into
  return JSON.parse(JSON.stringify(rec))
}

/**
 * Take a merge back, touching only what it moved: a workout or routine change that arrived in
 * between (another device, the sync) stays. A place edited since the merge is left as it is.
 */
export function undoMerge(s, rec) {
  if (!rec) return
  const { src, into } = rec
  const back = (e, p, key) => {
    if (!e) return
    if ('id' in p && e.id === into) e.id = p.id
    if ('plannedId' in p && e.plannedId === into) e.plannedId = p.plannedId
    if (key && 'alternatives' in p) e.alternatives = p.alternatives
  }
  for (const p of rec.workouts) back(((s.workouts || []).find(w => w.id === p.w)?.entries || [])[p.i], p)
  for (const p of rec.routines) back(((s.routines || []).find(r => r.id === p.r)?.ex || [])[p.i], p, true)
  if (s.active) for (const p of rec.active) back((s.active.entries || [])[p.i], p)
  for (const k of MOVED_MAPS) {
    const was = rec.maps[k]
    if (!was.had && !isMap(s[k])) continue
    if (!isMap(s[k])) s[k] = {}
    for (const [id, v] of [[src, was.src], [into, was.into]]) {
      if (v === undefined) delete s[k][id]; else s[k][id] = v
    }
    if (!was.had && !Object.keys(s[k]).length) delete s[k]
  }
  const c = (s.customEx || []).find(x => x.id === src)
  if (c) delete c.merged
  if (isMap(s.exMerged)) {
    delete s.exMerged[src]
    if (!Object.keys(s.exMerged).length) delete s.exMerged
  }
}

/**
 * The merges a state records, applied to the whole state: workout and routine references, the
 * per-exercise maps (a weight or star another device wrote under the old id after the merge), and
 * the `merged` flag on each custom record (a rename from a device that had not heard of the merge
 * can win its record without the flag). Idempotent. Returns the same object when nothing needed
 * changing; otherwise a copy where only the touched parts are new.
 */
export function applyExerciseMerges(state) {
  if (!state || !isMap(state.exMerged) || !Object.keys(state.exMerged).length) return state
  const map = id => mergedInto(state, id)
  const touch = (list, fn) => {
    let any = false
    const out = (list || []).map(x => {
      const copy = JSON.parse(JSON.stringify(x))
      if (fn(copy, map)) { any = true; return copy }
      return x
    })
    return any ? out : list
  }
  const patch = {}
  const workouts = touch(state.workouts, remapWorkout)
  if (workouts !== state.workouts) patch.workouts = workouts
  const routines = touch(state.routines, remapRoutine)
  if (routines !== state.routines) patch.routines = routines

  const sources = Object.keys(state.exMerged).filter(src => map(src) !== src)
  if (MOVED_MAPS.some(k => isMap(state[k]) && sources.some(src => src in state[k]))) {
    const draft = {}
    for (const k of MOVED_MAPS) if (isMap(state[k])) draft[k] = JSON.parse(JSON.stringify(state[k]))
    for (const src of sources) moveSettings(draft, src, map(src), null)
    Object.assign(patch, draft)
  }
  if (Array.isArray(state.customEx)) {
    let any = false
    const customEx = state.customEx.map(c => {
      const to = c && map(c.id)
      const want = to && to !== c.id ? to : undefined
      if (!c || c.merged === want) return c
      any = true
      const copy = { ...c }
      if (want) copy.merged = want; else delete copy.merged
      return copy
    })
    if (any) patch.customEx = customEx
  }
  return Object.keys(patch).length ? { ...state, ...patch } : state
}
