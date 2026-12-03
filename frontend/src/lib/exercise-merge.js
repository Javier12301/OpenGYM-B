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

const isMap = v => !!v && typeof v === 'object' && !Array.isArray(v)

/** Where `id` went, following merges of merges; `id` itself when it was never merged. */
export function mergedInto(S, id) {
  const m = isMap(S && S.exMerged) ? S.exMerged : {}
  let cur = id
  for (let i = 0; i < 16 && typeof m[cur] === 'string' && m[cur] !== id; i++) cur = m[cur]
  return cur
}

const keyOf = name => wordsOf(name).sort().join(' ')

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

// Ids in one routine slot list, remapped; a saved alternative equal to its own slot drops out.
function remapRoutine(r, map) {
  let changed = false
  for (const e of r.ex || []) {
    const to = map(e.id)
    if (to !== e.id) { e.id = to; changed = true }
    if (Array.isArray(e.alternatives)) {
      const alts = [...new Set(e.alternatives.map(a => (typeof a === 'string' ? map(a) : a)))].filter(a => a !== e.id)
      if (alts.length !== e.alternatives.length || alts.some((a, i) => a !== e.alternatives[i])) { e.alternatives = alts; changed = true }
    }
  }
  return changed
}
function remapWorkout(w, map) {
  let changed = false
  for (const e of w.entries || []) {
    const to = map(e.id)
    if (to !== e.id) { e.id = to; changed = true }
    if (e.plannedId) { const p = map(e.plannedId); if (p !== e.plannedId) { e.plannedId = p; changed = true } }
  }
  return changed
}

/** Merge custom exercise `src` into `into`, in a state draft. Returns false when refused. */
export function mergeExercise(s, src, into) {
  const c = (s.customEx || []).find(x => x.id === src)
  if (!c || c.merged || !into || into === src || mergedInto(s, into) === src) return false
  const map = id => (id === src ? into : id)
  ;(s.workouts || []).forEach(w => remapWorkout(w, map))
  ;(s.routines || []).forEach(r => remapRoutine(r, map))
  if (s.active) remapWorkout(s.active, map)
  // Working weight: the better of the two.
  if (isMap(s.exWeights) && s.exWeights[src]) {
    const a = s.exWeights[src], b = s.exWeights[into]
    if (!b || (a.w || 0) > (b.w || 0)) s.exWeights[into] = a
    delete s.exWeights[src]
  }
  // Per-exercise settings: the target keeps its own; the source's moves only where it has none.
  for (const k of ['equipment']) {
    if (isMap(s[k]) && s[k][src]) { if (!s[k][into]) s[k][into] = s[k][src]; delete s[k][src] }
  }
  if (isMap(s.favEx) && s.favEx[src]) { s.favEx[into] = 1; delete s.favEx[src] }
  // Your names for both, plus the source's own name, so searching it still finds the target.
  const own = isMap(s.exAlias) ? s.exAlias : (s.exAlias = {})
  const target = EXIDX[into]
  const names = normalizeAliases([...(own[into] || []), c.n, ...(own[src] || [])])
    .filter(n => !target || n.toLowerCase() !== String(target.n).toLowerCase())
  if (names.length) own[into] = names
  delete own[src]
  c.merged = into
  if (!isMap(s.exMerged)) s.exMerged = {}
  s.exMerged[src] = into
  return true
}

/**
 * The merges a state records, applied to its workouts and routines. Returns the same object when
 * nothing needed moving; otherwise a copy with only the touched records replaced, so the rest of
 * the state keeps sharing structure with what the sync compared.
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
  const workouts = touch(state.workouts, remapWorkout)
  const routines = touch(state.routines, remapRoutine)
  if (workouts === state.workouts && routines === state.routines) return state
  return { ...state, ...(state.workouts ? { workouts } : {}), ...(state.routines ? { routines } : {}) }
}
