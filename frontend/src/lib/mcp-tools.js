// The OpenGYM MCP server's tools, as pure functions over one app state (Fase 5).
//
// The Edge Function in supabase/functions/mcp only does I/O: it reads `user_state`, calls one of
// these, and writes the result back through push_state (CAS on `rev`). Everything that decides
// what a tool returns or how a state changes lives here, so it runs under Vitest with synthetic
// states and shares its rules with the app itself:
//   · routines arrive in the `opengym_routine` format the app's "plan with AI" already reads, and
//     go through the same draft -> commit path (lib/draft.js) as a pasted AI reply;
//   · progression is lib/progression.js and lib/onerm.js, exactly what the app shows.
//
// Two properties every write keeps, because the phone merges whatever lands on the server:
//   · it only ADDS routines/plans or changes the fields of ONE routine — nothing is deleted except
//     by `undoChange`, and only when what it would remove is untouched since it was written;
//   · it returns the before/after of what it touched, so the change can be audited and undone.
//
// Text the user wrote (routine and plan names, custom exercise names) is returned as data inside
// JSON; the server's instructions tell the model it is never an instruction.
//
// Every function is synchronous on purpose: `EXIDX` is module state (custom exercises are
// registered into it), so a tool must register the user's customs, compute and clear them without
// yielding — no other request can interleave with a synchronous block.

import { EXIDX, registerCustom, allExercises } from './exercises.js'
import { matchesExerciseQuery } from './search.js'
import { matchExercise, wordsOf } from './import-csv.js'
import { LLM_CATALOG } from './llm-catalog.js'
import { draftFromImport, draftFromEdit, commitDraft, pendingCount, routineToLlm } from './draft.js'
import { migratePlans, activePlan } from './plans.js'
import { readSession, nextPrescription } from './progression.js'
import { e1rmSeries } from './onerm.js'
import { modeOf, countsForProgress } from './history.js'
import { canon } from './sync-merge.js'
import { llmPrompt } from './llm-prompt.js'
import { WEEK_ORDER } from './format.js'

export const LIMITS = {
  routinesPerCall: 10,
  exercisesPerRoutine: 20,
  nameLen: 80,
  inputBytes: 32 * 1024,
  workoutsPerPage: 50,
  progressSessions: 30,
  searchResults: 20
}

const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A tool failure the model can act on: `code` is stable, `detail` says what to do next. */
export class ToolError extends Error {
  constructor(code, message, detail) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

/** Run `fn(S)` on a migrated copy of `state` with the user's custom exercises resolvable. */
export function withState(state, fn) {
  const S = structuredClone(state && typeof state === 'object' ? state : {})
  migratePlans(S)
  registerCustom(S.customEx || [])
  try {
    return fn(S)
  } finally {
    registerCustom([])
  }
}

const exName = id => (EXIDX[id] && EXIDX[id].n) || id
const clip = (s, n = LIMITS.nameLen) => String(s == null ? '' : s).slice(0, n)
const routineName = (S, id) => {
  const r = (S.routines || []).find(x => x.id === id)
  return r ? r.name : null
}
const weekIds = week => Object.fromEntries(WEEK_ORDER.filter(d => week && week[d]).map(d => [DAY[d], week[d]]))
const weekNames = (S, week) =>
  Object.fromEntries(WEEK_ORDER.filter(d => week && week[d]).map(d => [DAY[d], routineName(S, week[d]) || week[d]]))

/* --------------------------------- reads --------------------------------- */

export function overview(S) {
  const ws = (S.workouts || []).slice().sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))
  const now = Date.now()
  const since = days => ws.filter(w => now - Date.parse(w.d) <= days * 86400000).length
  const freq = {}
  ws.slice(-40).forEach(w => (w.entries || []).forEach(e => { freq[e.id] = (freq[e.id] || 0) + 1 }))
  const plan = activePlan(S)
  const bw = (S.bodyweight || []).length ? S.bodyweight[S.bodyweight.length - 1] : null
  return {
    unit: S.unit || 'kg',
    effortScale: S.effort || null,
    workouts: { total: ws.length, first: ws[0]?.d || null, last: ws[ws.length - 1]?.d || null, last7days: since(7), last28days: since(28) },
    activePlan: plan ? { id: plan.id, name: plan.name, week: weekNames(S, plan.week), weekIds: weekIds(plan.week) } : null,
    plans: (S.plans || []).map(p => ({ id: p.id, name: p.name, active: p.id === plan?.id })),
    routines: (S.routines || []).length,
    equipment: Array.isArray(S.gear) ? S.gear : 'all',
    bodyweight: bw ? { kg: bw.w, date: bw.d } : null,
    frequentExercises: Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 12)
      .map(([id, n]) => ({ id, name: exName(id), sessionsInLast40Workouts: n }))
  }
}

function setOut(s) {
  const o = {}
  if (s.w != null) o.w = s.w
  if (s.r != null) o.r = s.r
  if (s.sec != null) o.sec = s.sec
  if (s.min != null) o.min = s.min
  if (s.rir != null) o.rir = s.rir
  if (s.rpe != null) o.rpe = s.rpe
  if (s.setType === 'warmup') o.warmup = true
  if (s.result && s.result !== 'completed') o.result = s.result
  if (Array.isArray(s.drops) && s.drops.length) o.drops = s.drops.map(d => ({ w: d.w, r: d.r }))
  return o
}

const TARGET_KEYS = ['sets', 'reps', 'repsMin', 'repsMax', 'weight', 'sec', 'min']
const targetOut = t => {
  if (!t || typeof t !== 'object') return null
  const o = {}
  TARGET_KEYS.forEach(k => { if (t[k] != null && t[k] !== '') o[k] = t[k] })
  return Object.keys(o).length ? o : null
}

export function listWorkouts(S, { from, to, limit = 20, offset = 0, routineId, exercise, fields } = {}) {
  if (from && to && from > to) throw new ToolError('bad_range', `"from" (${clip(from, 10)}) is after "to" (${clip(to, 10)}).`)
  const n = Math.min(Math.max(1, limit | 0), LIMITS.workoutsPerPage)
  const exId = exercise ? resolveExercise(S, exercise) : null
  if (exercise && !exId) throw new ToolError('unknown_exercise', `No exercise matches "${clip(exercise)}".`, { suggestions: searchExercises(S, { query: exercise, limit: 5 }).results })
  const all = (S.workouts || [])
    .filter(w => (!from || w.d >= from) && (!to || w.d <= to))
    .filter(w => !routineId || w.routineId === routineId)
    .filter(w => !exId || (w.entries || []).some(e => e.id === exId))
    .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : (b.start || 0) - (a.start || 0)))
  const page = all.slice(Math.max(0, offset | 0), Math.max(0, offset | 0) + n)
  return {
    unit: S.unit || 'kg',
    total: all.length,
    offset: Math.max(0, offset | 0),
    workouts: page.map(w => fields === 'summary' ? {
      id: w.id, date: w.d, routine: w.name || routineName(S, w.routineId) || null, routineId: w.routineId || null,
      minutes: w.start && w.end ? Math.round((w.end - w.start) / 60000) : null,
      volume: w.vol != null ? Math.round(w.vol) : null,
      exercises: (w.entries || []).length
    } : ({
      id: w.id,
      date: w.d,
      routine: w.name || routineName(S, w.routineId) || null,
      routineId: w.routineId || null,
      minutes: w.start && w.end ? Math.round((w.end - w.start) / 60000) : null,
      volume: w.vol != null ? Math.round(w.vol) : null,
      exercises: (w.entries || []).filter(e => !exId || e.id === exId).map(e => ({
        id: e.id,
        name: exName(e.id),
        sets: (e.sets || []).filter(s => s.done).map(setOut),
        ...(targetOut(e.target) ? { target: targetOut(e.target) } : {}),
        ...(e.substituted ? { substitutedFor: exName(e.plannedId) } : {})
      }))
    }))
  }
}

/** An exercise id from an id or a name: the user's own history first, then the catalogue. */
export function resolveExercise(S, ref) {
  const q = String(ref || '').trim()
  if (!q) return null
  if (EXIDX[q]) return q
  const low = q.toLowerCase()
  const own = allExercises(S).find(e => (e.n || '').toLowerCase() === low)
  if (own) return own.id
  return matchExercise(q)
}

const byDate = (a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : (a.start || 0) - (b.start || 0))
const inActivePlan = S => new Set(Object.values((activePlan(S) || {}).week || {}))

/**
 * One exercise's sessions as the user did them, each judged only against a target it really had:
 * its own recorded target, else the plan of the routine that workout was. A substitute, or a
 * session with no known target, is not judged (hitTarget null) and never counts as a miss.
 */
function sessionsOf(S, id) {
  return (S.workouts || []).slice().sort(byDate).flatMap(w => {
    const e = (w.entries || []).find(x => x.id === id)
    if (!e || !(e.sets || []).some(s => s.done)) return []
    const r = (S.routines || []).find(x => x.id === w.routineId)
    const cfg = e.target || (r && (r.ex || []).find(x => x.id === id)) || null
    const s = readSession(e, cfg || {})
    const judged = !e.substituted && !!cfg && s.goal > 0
    const sets = (e.sets || []).filter(x => x.done && countsForProgress(x))
      .map(x => (s.mode === 'time' ? { w: x.w || 0, sec: x.sec || 0 } : { w: x.w || 0, r: x.r || 0 }))
    return [{
      date: w.d, routine: w.name || routineName(S, w.routineId) || null, routineId: w.routineId || null,
      sets, goal: judged ? s.goal : null, hitTarget: judged ? !!s.ok : null, weight: s.weight,
      ...(e.substituted ? { substitutedFor: exName(e.plannedId) } : {})
    }]
  })
}

export function exerciseProgress(S, { exercise, limit = 12 } = {}) {
  const id = resolveExercise(S, exercise)
  if (!id) throw new ToolError('unknown_exercise', `No exercise matches "${clip(exercise)}".`, { suggestions: searchExercises(S, { query: exercise, limit: 5 }).results })
  const n = Math.min(Math.max(1, limit | 0), LIMITS.progressSessions)
  const active = inActivePlan(S)
  // Every routine that has this exercise, the active plan's first: each has its own prescription.
  const routines = (S.routines || []).filter(r => (r.ex || []).some(e => e.id === id))
    .sort((a, b) => Number(active.has(b.id)) - Number(active.has(a.id)))
  const sessions = sessionsOf(S, id)
  // Misses in a row among judged sessions, at the last judged weight (as the progression counts them).
  const judged = sessions.filter(x => x.hitTarget !== null)
  let missed = 0
  for (let i = judged.length - 1; i >= 0 && !judged[i].hitTarget && judged[i].weight === judged[judged.length - 1].weight; i--) missed++
  const prescriptions = routines.map(r => {
    const cfg = r.ex.find(e => e.id === id)
    const p = nextPrescription(S, cfg, r)
    return {
      routineId: r.id, routine: r.name, inActivePlan: active.has(r.id), kind: p.kind,
      ...(p.kind !== 'off' ? { weight: p.weight, reps: p.reps, sets: p.sets, seconds: p.sec } : {}), policy: p.policy
    }
  })
  const e1rm = e1rmSeries(S, id)
  return {
    id, name: exName(id), unit: S.unit || 'kg', mode: modeOf((routines[0] && routines[0].ex.find(e => e.id === id)) || { id }),
    sessionsLogged: sessions.length,
    missedInARow: missed,
    recentSessions: sessions.slice(-n).map(({ weight, ...x }) => x),
    estimated1RM: e1rm.slice(-n).map(p => ({ date: p.d, e1rm: p.y, fromSet: `${p.w} x ${p.r}` })),
    nextPrescription: prescriptions.find(p => p.kind !== 'off') || null,
    prescriptions
  }
}

export function listRoutines(S) {
  const plans = S.plans || []
  return {
    routines: (S.routines || []).map(r => ({
      id: r.id,
      name: r.name,
      folder: r.group || null,
      exercises: (r.ex || []).length,
      scheduled: plans.flatMap(p => WEEK_ORDER.filter(d => p.week && p.week[d] === r.id).map(d => `${p.name}: ${DAY[d]}`))
    }))
  }
}

/** Short fingerprint of a routine as stored: get_routine hands it out, update_routine checks it. */
export function routineVersion(S, r) {
  // The routine as stored, plus what its exercise names depend on: the unit, and the user's own
  // exercises it points at (renaming one changes what a name in the document resolves to).
  const ids = new Set((r.ex || []).flatMap(e => [e.id, ...(e.alternatives || [])]))
  const own = (S.customEx || []).filter(c => c && ids.has(c.id))
  const str = canon({ r, unit: S.unit || 'kg', own })
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36) + '.' + str.length.toString(36)
}

export function getRoutine(S, { id } = {}) {
  const r = (S.routines || []).find(x => x.id === id)
  if (!r) throw new ToolError('unknown_routine', `No routine with id "${clip(id)}". Call list_routines for the ids.`)
  // The template holds the routine's planned (starting) numbers; what the user lifts now comes from
  // the history, and the app prescribes from it when a workout starts. Both, so neither is mistaken
  // for the other. Not part of the document update_routine takes back.
  const current = (r.ex || []).map(e => {
    // The last time this exercise was lifted, even as a stand-in for another: the weight is real.
    const last = sessionsOf(S, e.id).filter(x => x.sets.length).pop()
    const p = nextPrescription(S, e, r)
    return {
      exercise: exName(e.id), templateWeight: e.weight ?? null,
      lastWorkingWeight: last ? Math.max(0, ...last.sets.map(x => x.w || 0)) : null, lastDate: last ? last.date : null,
      next: p.kind === 'off' ? null : { kind: p.kind, weight: p.weight, reps: p.reps }
    }
  })
  return { id: r.id, version: routineVersion(S, r), folder: r.group || null, routine: routineToLlm(r, S.unit || 'kg'), current }
}

// Spanish names of the curated catalogue (the one the app's AI prompt uses), by English name.
const fold = x => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const ES = new Map(LLM_CATALOG.map(c => [c.n, c.es]))

/**
 * Exercises matching a query, best first: ones the user trains, then the whole phrase in the name
 * (English, or the Spanish name of a common exercise), then common ones, then shorter names.
 */
export function searchExercises(S, { query, limit = 10 } = {}) {
  const n = Math.min(Math.max(1, limit | 0), LIMITS.searchResults)
  const gear = Array.isArray(S.gear) ? new Set(S.gear) : null
  const used = {}
  ;(S.workouts || []).forEach(w => (w.entries || []).forEach(e => { used[e.id] = (used[e.id] || 0) + 1 }))
  ;(S.routines || []).forEach(r => (r.ex || []).forEach(e => { used[e.id] = (used[e.id] || 0) + 1 }))
  const q = fold(query).trim()
  const qWords = q.split(/\s+/).filter(Boolean)
  const phrase = wordsOf(query).join(' ')
  const esHit = e => { const es = fold(ES.get(e.n)); return !!es && qWords.length > 0 && qWords.every(w => es.includes(w)) }
  const score = e => {
    const name = fold(e.n)
    const es = fold(ES.get(e.n))
    let v = 0
    if (used[e.id]) v += 1000 + Math.min(used[e.id], 100)
    if (name.includes(q) || (phrase && wordsOf(e.n).join(' ').includes(phrase))) v += 300
    if (es && (es === q || es.startsWith(q))) v += 300
    else if (es && es.includes(q)) v += 200
    if (ES.has(e.n)) v += 100
    if (phrase && phrase.split(' ').every(w => wordsOf(e.n).includes(w))) v += 50
    return v - name.length / 100
  }
  const results = allExercises(S)
    .filter(e => matchesExerciseQuery(e, query) || esHit(e))
    .map(e => ({ e, v: score(e) }))
    .sort((a, b) => b.v - a.v)
    .slice(0, n)
    .map(({ e }) => ({
      id: e.id, name: e.n, ...(ES.has(e.n) ? { nameEs: ES.get(e.n) } : {}),
      bodyPart: e.bp || null, target: e.tg || null, equipment: e.eq || null,
      ...(e.custom ? { custom: true } : {}),
      ...(used[e.id] ? { usedByYou: true } : {}),
      ...(gear && e.eq && e.eq !== 'body weight' && !e.custom ? { available: gear.has(e.eq) } : {})
    }))
  return { results }
}

/** The format the write tools take, with the curated catalogue - the app's own AI prompt. */
export function routineFormat(S, { catalogue = true } = {}) {
  const full = llmPrompt(S.unit || 'kg')
  if (catalogue) return full
  const cut = full.indexOf('CATALOGUE (english')
  return (cut > 0 ? full.slice(0, cut) : full).trimEnd() +
    '\n\nEXERCISE NAMES\nUse search_exercises to find exact names; get_routine_format with catalogue=true lists ~150 common ones.\n'
}

/* --------------------------------- writes -------------------------------- */

function checkInput(input) {
  const data = typeof input === 'string' ? JSON.parse(input) : input
  if (!data || typeof data !== 'object' || !data.opengym_routine || !Array.isArray(data.routines)) {
    throw new ToolError('bad_format', 'Expected an object { "opengym_routine": 1, "unit", "routines": [...] }. Call get_routine_format.')
  }
  if (JSON.stringify(data).length > LIMITS.inputBytes) throw new ToolError('too_large', 'The routine data is too large.')
  if (data.routines.length > LIMITS.routinesPerCall) throw new ToolError('too_many', `At most ${LIMITS.routinesPerCall} routines per call.`)
  data.routines.forEach(r => {
    if (r && Array.isArray(r.exercises) && r.exercises.length > LIMITS.exercisesPerRoutine) {
      throw new ToolError('too_many', `At most ${LIMITS.exercisesPerRoutine} exercises per routine.`)
    }
  })
  return data
}

// Names the importer could not resolve stop the write: the app asks the user about them on its
// review screen, the MCP has no such screen, so the model is told and searches instead.
function refuseUnresolved(S, draft) {
  if (!pendingCount(draft)) return
  const names = []
  draft.routines.forEach(r => (r.ex || []).forEach(e => {
    if (e.pending) names.push(e.pending.name)
    ;(e.alternatives || []).forEach(a => { if (a && typeof a === 'object') names.push(a.name) })
  }))
  const uniq = [...new Set(names)]
  throw new ToolError('unresolved', `These exercise names did not resolve: ${uniq.map(n => `"${clip(n)}"`).join(', ')}. Use search_exercises and send the exact name.`, {
    unresolved: uniq.map(name => ({ name, suggestions: searchExercises(S, { query: name, limit: 5 }).results.map(x => x.name) }))
  })
}

const snapshot = r => structuredClone(r)

/**
 * Add routines (and a plan that schedules them) from an `opengym_routine` object. The new plan is
 * never made active: switching to it is the user's call, in the app.
 * Returns { state, change, summary }.
 */
export function createRoutines(S, { routines: input, planName } = {}) {
  const data = checkInput(input)
  const draft = draftFromImport(data, S.unit || 'kg')
  refuseUnresolved(S, draft)
  const name = clip(planName || data.name || 'AI plan').trim() || 'AI plan'
  draft.group = name
  draft.routines.forEach(r => { r.name = clip(r.name) })
  const before = new Set((S.plans || []).map(p => p.id))
  const scheduled = draft.routines.some(r => (r.days || []).length)
  const res = commitDraft(S, draft, scheduled ? { kind: 'newPlan', planName: name, activate: false } : { kind: 'library' })
  migratePlans(S)
  const created = res.routineIds.map(id => S.routines.find(r => r.id === id))
  const plan = res.planId && !before.has(res.planId) ? S.plans.find(p => p.id === res.planId) : null
  return {
    state: S,
    change: {
      tool: 'create_routines',
      routineIds: res.routineIds,
      planId: plan ? plan.id : null,
      before: null,
      after: { routines: created.map(snapshot), plan: plan ? snapshot(plan) : null }
    },
    summary: {
      created: created.map(r => ({ id: r.id, name: r.name, exercises: r.ex.length })),
      folder: name,
      plan: plan ? { id: plan.id, name: plan.name, week: weekNames(S, plan.week), active: false } : null
    }
  }
}

/**
 * Change one routine from an `opengym_routine` object holding that routine (see get_routine):
 * fields left out keep their value, null clears one, an exercise left out is removed.
 * Its id stays, so its history and every plan that schedules it keep pointing at it.
 */
export function updateRoutine(S, { id, routine: input, version } = {}) {
  const target = (S.routines || []).find(r => r.id === id)
  if (!target) throw new ToolError('unknown_routine', `No routine with id "${clip(id)}". Call list_routines for the ids.`)
  // The document sent back is a whole routine: built on an older read, it would silently undo
  // whatever changed since (a phone edit, a workout's progression). Checked again on every retry.
  if (version !== routineVersion(S, target)) {
    throw new ToolError('stale', 'This routine changed since get_routine (or no version was sent). Call get_routine again, reapply your edit to what it returns, and send its version.')
  }
  const data = checkInput(input)
  if (data.routines.length !== 1) throw new ToolError('bad_format', 'Send exactly one routine in "routines".')
  const before = snapshot(target)
  const draft = draftFromEdit(data, target, S.unit || 'kg')
  refuseUnresolved(S, draft)
  draft.routines[0].name = clip(draft.routines[0].name)
  commitDraft(S, draft)
  migratePlans(S)
  const after = snapshot(S.routines.find(r => r.id === id))
  const unchanged = canon(before) === canon(after)
  return {
    state: S,
    change: unchanged ? null : { tool: 'update_routine', routineIds: [id], planId: null, before: { routines: [before] }, after: { routines: [after] } },
    summary: { id, name: after.name, changed: !unchanged, exercises: after.ex.map(e => exName(e.id)) }
  }
}

/**
 * Revert one recorded change, only if what it wrote is still exactly as it was written. Anything
 * edited since (on the phone, or by a later change) is left alone and the undo is refused.
 */
export function undoChange(S, change) {
  if (!change || !change.after) throw new ToolError('unknown_change', 'No such change.')
  if (change.tool === 'set_routines') return undoSet(S, change)
  const routines = S.routines || []
  // Re-adding what an undo removed: only if none of it exists again (ids are never reused).
  if (change.tool === 'remove_routines') {
    const back = change.before.routines || []
    const plan = change.before.plan || null
    if (back.some(r => routines.some(x => x.id === r.id)) || (plan && (S.plans || []).some(p => p.id === plan.id))) {
      throw new ToolError('changed_since', 'Those routines exist again, so they are not re-added.')
    }
    S.routines = [...routines, ...back.map(r => structuredClone(r))]
    if (plan) S.plans = [...(S.plans || []), structuredClone(plan)]
    return {
      state: S,
      change: { tool: 'create_routines', routineIds: back.map(r => r.id), planId: plan ? plan.id : null, before: { routines: [] }, after: { routines: back, plan } },
      summary: { restored: back.map(r => r.name), plan: plan ? plan.name : null }
    }
  }
  const touched = (change.after.routines || []).map(a => ({ a, cur: routines.find(r => r.id === a.id) }))
  const drifted = touched.filter(({ a, cur }) => !cur || canon(cur) !== canon(a))
  if (drifted.length) {
    throw new ToolError('changed_since', 'The routine was changed after this edit, so it is not undone automatically.', { routines: drifted.map(({ a }) => a.name) })
  }
  if (change.tool === 'update_routine') {
    const prev = change.before.routines[0]
    const now = snapshot(touched[0].cur)
    S.routines = routines.map(r => (r.id === prev.id ? structuredClone(prev) : r))
    // Recorded like an edit back to `prev`, so undoing the undo puts `now` back.
    return {
      state: S,
      change: { tool: 'update_routine', routineIds: [prev.id], planId: null, before: { routines: [now] }, after: { routines: [snapshot(prev)] } },
      summary: { restored: prev.name }
    }
  }
  if (change.tool === 'create_routines') {
    const ids = new Set(touched.map(t => t.a.id))
    const used = (S.workouts || []).some(w => ids.has(w.routineId)) ||
      Object.values(S.dayPlan || {}).some(v => ids.has(v)) ||
      (S.plans || []).some(p => p.id !== change.planId && Object.values(p.week || {}).some(v => ids.has(v)))
    if (used) throw new ToolError('changed_since', 'These routines are already trained or scheduled elsewhere, so they are kept.')
    const plan = change.planId ? (S.plans || []).find(p => p.id === change.planId) : null
    if (plan && (S.activePlanId === plan.id || canon(plan) !== canon(change.after.plan))) {
      throw new ToolError('changed_since', 'The plan was activated or edited after it was created, so it is kept.')
    }
    const removed = touched.map(t => snapshot(t.cur))
    S.routines = routines.filter(r => !ids.has(r.id))
    if (plan) S.plans = S.plans.filter(p => p.id !== plan.id)
    return {
      state: S,
      change: { tool: 'remove_routines', routineIds: [...ids], planId: plan ? plan.id : null, before: { routines: removed, plan: plan ? structuredClone(plan) : null }, after: { routines: [], plan: null } },
      summary: { removed: touched.map(t => t.a.name), plan: plan ? plan.name : null }
    }
  }
  throw new ToolError('unknown_change', 'This change cannot be undone.')
}

/* ------------------------- connector v2: summaries ------------------------- */

const MAX_SUMMARY_DAYS = 26 * 7
const mondayOf = d => {
  const t = new Date(d + 'T12:00:00Z')
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7))
  return t.toISOString().slice(0, 10)
}

/**
 * Working sets and volume per target muscle, per week (Monday-based), over at most 26 weeks.
 * Working = completed and not a warm-up (the app's own rule). Volume = weight x reps as logged;
 * dumbbell weights are per dumbbell. Timed and cardio sets count as sets, with no volume.
 */
export function trainingSummary(S, { from, to } = {}) {
  if (!from || !to) throw new ToolError('bad_range', 'Give both "from" and "to" (YYYY-MM-DD).')
  if (from > to) throw new ToolError('bad_range', `"from" (${clip(from, 10)}) is after "to" (${clip(to, 10)}).`)
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > MAX_SUMMARY_DAYS) throw new ToolError('bad_range', 'At most 26 weeks per call.')
  const weeks = {}
  ;(S.workouts || []).filter(w => w.d >= from && w.d <= to).forEach(w => {
    const k = mondayOf(w.d)
    const wk = weeks[k] ??= { week: k, workouts: 0, muscles: {} }
    wk.workouts++
    ;(w.entries || []).forEach(e => {
      const ex = EXIDX[e.id] || {}
      const m = ex.tg || ex.bp || 'other'
      const sets = (e.sets || []).filter(x => x.done && countsForProgress(x))
      if (!sets.length) return
      const mm = wk.muscles[m] ??= { sets: 0, volume: 0 }
      mm.sets += sets.length
      if (ex.bp !== 'cardio') mm.volume += sets.reduce((a, x) => a + (x.w || 0) * (x.r || 0), 0)
    })
  })
  const list = Object.values(weeks).sort((a, b) => (a.week < b.week ? -1 : 1))
  list.forEach(wk => Object.values(wk.muscles).forEach(m => { m.volume = Math.round(m.volume * 10) / 10 }))
  return { unit: S.unit || 'kg', from, to, weeks: list }
}

/* ------------------------- connector v2: patch_routine ------------------------- */

const PATCH_OPS = ['update_exercise', 'replace_exercise', 'add_exercise', 'remove_exercise', 'move_exercise', 'rename']
export const MAX_PATCH_OPS = 20

/**
 * Small edits to one routine without resending it: the ops are applied, in order, to the
 * document get_routine would return, and the result goes through updateRoutine — same version
 * check, name resolution, limits and change record as a full update.
 */
export function patchRoutine(S, { id, version, ops } = {}) {
  const target = (S.routines || []).find(r => r.id === id)
  if (!target) throw new ToolError('unknown_routine', `No routine with id "${clip(id)}". Call list_routines for the ids.`)
  if (version !== routineVersion(S, target)) {
    throw new ToolError('stale', 'This routine changed since get_routine (or no version was sent). Call get_routine again and rebuild the ops on what it returns.')
  }
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_PATCH_OPS) throw new ToolError('bad_op', `Send 1 to ${MAX_PATCH_OPS} ops.`)
  const doc = routineToLlm(target, S.unit || 'kg')
  const r = doc.routines[0]
  const list = r.exercises
  const where = (op, i) => {
    let at = -1
    if (Number.isInteger(op.index)) at = op.index
    else if (op.exercise != null && typeof op.exercise !== 'object') {
      const q = String(op.exercise).toLowerCase()
      at = list.findIndex(e => String(e.name).toLowerCase() === q)
      if (at < 0) {
        const want = resolveExercise(S, op.exercise)
        at = want ? list.findIndex(e => resolveExercise(S, e.name) === want) : -1
      }
    }
    if (at < 0 || at >= list.length) throw new ToolError('bad_op', `Op ${i + 1} (${op.op}): no exercise at that index/name. The routine has ${list.length} exercises, index 0 to ${list.length - 1}, as get_routine lists them.`)
    return at
  }
  ops.forEach((op, i) => {
    if (!op || !PATCH_OPS.includes(op.op)) throw new ToolError('bad_op', `Op ${i + 1}: "op" must be one of ${PATCH_OPS.join(', ')}.`)
    if (op.op === 'rename') {
      if (!op.name || typeof op.name !== 'string') throw new ToolError('bad_op', `Op ${i + 1}: rename needs "name".`)
      r.name = clip(op.name)
    } else if (op.op === 'update_exercise') {
      const at = where(op, i)
      if (!op.set || typeof op.set !== 'object') throw new ToolError('bad_op', `Op ${i + 1}: update_exercise needs "set": { field: value }.`)
      const { name, ...fields } = op.set
      list[at] = { ...list[at], ...fields }
    } else if (op.op === 'replace_exercise') {
      const at = where(op, i)
      if (!op.with || typeof op.with !== 'string') throw new ToolError('bad_op', `Op ${i + 1}: replace_exercise needs "with": an exercise name.`)
      const { name, alternatives, ...keep } = list[at]
      list[at] = { name: clip(op.with), ...keep, ...(op.set && typeof op.set === 'object' ? op.set : {}) }
    } else if (op.op === 'add_exercise') {
      if (!op.exercise || typeof op.exercise !== 'object' || !op.exercise.name) throw new ToolError('bad_op', `Op ${i + 1}: add_exercise needs "exercise": { name, sets, ... }.`)
      const pos = Number.isInteger(op.position) ? Math.min(Math.max(0, op.position), list.length) : list.length
      list.splice(pos, 0, { ...op.exercise })
    } else if (op.op === 'remove_exercise') {
      list.splice(where(op, i), 1)
    } else if (op.op === 'move_exercise') {
      const at = where(op, i)
      if (!Number.isInteger(op.to)) throw new ToolError('bad_op', `Op ${i + 1}: move_exercise needs "to": the new index.`)
      const [x] = list.splice(at, 1)
      list.splice(Math.min(Math.max(0, op.to), list.length), 0, x)
    }
  })
  if (list.length > LIMITS.exercisesPerRoutine) throw new ToolError('too_large', `At most ${LIMITS.exercisesPerRoutine} exercises per routine.`)
  // An explicit list: draftFromEdit reads a missing "exercises" as "keep them all".
  r.exercises = list
  const out = updateRoutine(S, { id, routine: doc, version })
  return { ...out, change: out.change ? { ...out.change, tool: 'update_routine', via: 'patch_routine' } : null }
}

/* ------------------- connector v2: whole-set changes (revert, delete) ------------------- */

const pickById = (arr, id) => { const x = (arr || []).find(r => r.id === id); return x ? structuredClone(x) : null }
const posOf = (arr, ids) => Object.fromEntries(ids.map(id => [id, (arr || []).findIndex(x => x.id === id)]).filter(([, i]) => i >= 0))
const stateOf = (S, routineIds, planIds) => ({
  routines: Object.fromEntries(routineIds.map(id => [id, pickById(S.routines, id)])),
  plans: Object.fromEntries(planIds.map(id => [id, pickById(S.plans, id)])),
  // Where each one sat, so something removed and put back returns to its place in the list.
  at: { routines: posOf(S.routines, routineIds), plans: posOf(S.plans, planIds) }
})
// Put each listed routine/plan in the state as `snap` has it: in place, re-added at the end, or removed.
function applySnap(S, snap) {
  const put = (arr, map, pos = {}) => {
    let out = (arr || []).slice()
    Object.entries(map).filter(([, obj]) => !obj).forEach(([id]) => { out = out.filter(x => x.id !== id) })
    Object.entries(map).filter(([, obj]) => obj)
      .sort(([a], [b]) => (pos[a] ?? 1e9) - (pos[b] ?? 1e9))
      .forEach(([id, obj]) => {
        const at = out.findIndex(x => x.id === id)
        if (at >= 0) out[at] = structuredClone(obj)
        else out.splice(Math.min(pos[id] ?? out.length, out.length), 0, structuredClone(obj))
      })
    return out
  }
  const at = snap.at || {}
  S.routines = put(S.routines, snap.routines, at.routines)
  S.plans = put(S.plans, snap.plans, at.plans)
}
const sameAs = (S, snap) =>
  Object.entries(snap.routines).every(([id, o]) => canon(pickById(S.routines, id)) === canon(o)) &&
  Object.entries(snap.plans).every(([id, o]) => canon(pickById(S.plans, id)) === canon(o))
const setChange = (label, before, after, extra = {}) => ({
  tool: 'set_routines', label, routineIds: Object.keys(before.routines), planIds: Object.keys(before.plans), before, after, ...extra
})

/** Routine names a recorded change is about, whatever its kind (for list_recent_changes). */
export function changeNames(change) {
  if (!change) return []
  const names = new Set()
  const add = x => { if (x && x.name) names.add(x.name) }
  ;['after', 'before'].forEach(k => {
    const side = change[k] || {}
    if (Array.isArray(side.routines)) side.routines.forEach(add)
    else if (side.routines) Object.values(side.routines).forEach(add)
  })
  return [...names]
}

// Undo of a whole-set change: only if every routine/plan it touched is still exactly as it left it.
function undoSet(S, change) {
  if (!sameAs(S, change.after)) {
    throw new ToolError('changed_since', 'Something this change touched was edited afterwards, so it is not undone automatically.', { routines: changeNames(change) })
  }
  applySnap(S, change.before)
  return {
    state: S,
    change: setChange('undo', change.after, change.before),
    summary: { restored: changeNames(change) }
  }
}

/**
 * Revert every connector change since a point, newest first, as ONE new change (itself undoable).
 * `changes` = [{ id, change }] newest first, as the log has them (undos and reverts included: in
 * order, an undo is redone and its original undone, which nets out). A change whose routine was
 * edited outside the connector since is skipped and reported, never forced.
 */
export function revertChanges(S, { changes } = {}) {
  if (!Array.isArray(changes) || !changes.length) throw new ToolError('nothing_to_revert', 'No connector changes since that point.')
  const routineIds = new Set()
  const planIds = new Set()
  changes.forEach(({ change }) => {
    ;(change.routineIds || []).forEach(id => routineIds.add(id))
    if (change.planId) planIds.add(change.planId)
    ;(change.planIds || []).forEach(id => planIds.add(id))
    ;['before', 'after'].forEach(k => {
      const side = change[k] || {}
      if (Array.isArray(side.routines)) side.routines.forEach(r => r && routineIds.add(r.id))
      if (side.plan && side.plan.id) planIds.add(side.plan.id)
    })
  })
  const before = stateOf(S, [...routineIds], [...planIds])
  const reverted = []
  const skipped = []
  for (const { id, change } of changes) {
    const trial = structuredClone(S)
    try {
      const out = undoChange(trial, change)
      S.routines = out.state.routines
      S.plans = out.state.plans
      reverted.push(id)
    } catch (e) {
      if (!(e instanceof ToolError)) throw e
      skipped.push({ change_id: id, reason: e.code, routines: changeNames(change) })
    }
  }
  const after = stateOf(S, [...routineIds], [...planIds])
  return {
    state: S,
    change: reverted.length ? setChange('revert', before, after, { reverts: reverted }) : null,
    summary: { reverted, skipped, routines: changeNames({ before, after }) }
  }
}

/**
 * Delete one routine the connector created, never trained, not in the active plan and not
 * scheduled by the user anywhere else. Its days in the connector's (inactive) plan are cleared.
 */
export function deleteRoutine(S, { id, createdIds = [] } = {}) {
  const r = (S.routines || []).find(x => x.id === id)
  if (!r) throw new ToolError('unknown_routine', `No routine with id "${clip(id)}". Call list_routines for the ids.`)
  if (!createdIds.includes(id)) throw new ToolError('not_created_here', 'Only routines this connector created can be deleted here. The user can delete others in the app.')
  const active = activePlan(S)
  const plans = (S.plans || []).filter(p => Object.values(p.week || {}).includes(id))
  if ((S.workouts || []).some(w => w.routineId === id) || (S.active && S.active.routineId === id) ||
      Object.values(S.dayPlan || {}).includes(id) || plans.some(p => active && p.id === active.id)) {
    throw new ToolError('in_use', 'This routine has workouts logged or is in the active plan, so it is kept.')
  }
  const before = stateOf(S, [id], plans.map(p => p.id))
  S.routines = S.routines.filter(x => x.id !== id)
  plans.forEach(p => { p.week = Object.fromEntries(Object.entries(p.week).filter(([, v]) => v !== id)) })
  const after = stateOf(S, [id], plans.map(p => p.id))
  return { state: S, change: setChange('delete_routine', before, after), summary: { deleted: r.name } }
}
