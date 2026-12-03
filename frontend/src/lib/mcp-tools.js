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
import { matchExercise } from './import-csv.js'
import { draftFromImport, draftFromEdit, commitDraft, pendingCount, routineToLlm } from './draft.js'
import { migratePlans, activePlan } from './plans.js'
import { sessionsFor, stallCount, nextPrescription } from './progression.js'
import { e1rmSeries } from './onerm.js'
import { modeOf } from './history.js'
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
    activePlan: plan ? { id: plan.id, name: plan.name, week: weekNames(S, plan.week) } : null,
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

export function listWorkouts(S, { from, to, limit = 20, offset = 0 } = {}) {
  const n = Math.min(Math.max(1, limit | 0), LIMITS.workoutsPerPage)
  const all = (S.workouts || [])
    .filter(w => (!from || w.d >= from) && (!to || w.d <= to))
    .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : (b.start || 0) - (a.start || 0)))
  const page = all.slice(Math.max(0, offset | 0), Math.max(0, offset | 0) + n)
  return {
    unit: S.unit || 'kg',
    total: all.length,
    offset: Math.max(0, offset | 0),
    workouts: page.map(w => ({
      id: w.id,
      date: w.d,
      routine: w.name || routineName(S, w.routineId) || null,
      minutes: w.start && w.end ? Math.round((w.end - w.start) / 60000) : null,
      volume: w.vol != null ? Math.round(w.vol) : null,
      exercises: (w.entries || []).map(e => ({
        id: e.id,
        name: exName(e.id),
        sets: (e.sets || []).filter(s => s.done).map(setOut),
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

export function exerciseProgress(S, { exercise, limit = 12 } = {}) {
  const id = resolveExercise(S, exercise)
  if (!id) throw new ToolError('unknown_exercise', `No exercise matches "${clip(exercise)}".`, { suggestions: searchExercises(S, { query: exercise, limit: 5 }).results })
  const n = Math.min(Math.max(1, limit | 0), LIMITS.progressSessions)
  const routine = (S.routines || []).find(r => (r.ex || []).some(e => e.id === id))
  const cfg = routine ? routine.ex.find(e => e.id === id) : null
  const sessions = sessionsFor(S, id, cfg)
  const e1rm = e1rmSeries(S, id)
  const next = cfg ? nextPrescription(S, cfg, routine) : null
  return {
    id, name: exName(id), unit: S.unit || 'kg', mode: modeOf(cfg || { id }),
    sessionsLogged: sessions.length,
    missedInARow: stallCount(sessions),
    recentSessions: sessions.slice(-n).map(s => ({ date: s.d, weight: s.weight, reps: s.reps, held: s.held, goal: s.goal, hitTarget: s.ok })),
    estimated1RM: e1rm.slice(-n).map(p => ({ date: p.d, e1rm: p.y, fromSet: `${p.w} x ${p.r}` })),
    nextPrescription: next && next.kind !== 'off'
      ? { routine: routine.name, kind: next.kind, weight: next.weight, reps: next.reps, sets: next.sets, seconds: next.sec, policy: next.policy }
      : null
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
  return { id: r.id, version: routineVersion(S, r), folder: r.group || null, routine: routineToLlm(r, S.unit || 'kg') }
}

export function searchExercises(S, { query, limit = 10 } = {}) {
  const n = Math.min(Math.max(1, limit | 0), LIMITS.searchResults)
  const gear = Array.isArray(S.gear) ? new Set(S.gear) : null
  const results = allExercises(S)
    .filter(e => matchesExerciseQuery(e, query))
    .slice(0, n)
    .map(e => ({
      id: e.id, name: e.n, bodyPart: e.bp || null, target: e.tg || null, equipment: e.eq || null,
      ...(e.custom ? { custom: true } : {}),
      ...(gear && e.eq && e.eq !== 'body weight' && !e.custom ? { available: gear.has(e.eq) } : {})
    }))
  return { results }
}

/** The format the write tools take, with the curated catalogue - the app's own AI prompt. */
export const routineFormat = S => llmPrompt(S.unit || 'kg')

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
  const routines = S.routines || []
  const touched = (change.after.routines || []).map(a => ({ a, cur: routines.find(r => r.id === a.id) }))
  const drifted = touched.filter(({ a, cur }) => !cur || canon(cur) !== canon(a))
  if (drifted.length) {
    throw new ToolError('changed_since', 'The routine was changed after this edit, so it is not undone automatically.', { routines: drifted.map(({ a }) => a.name) })
  }
  if (change.tool === 'update_routine') {
    const prev = change.before.routines[0]
    S.routines = routines.map(r => (r.id === prev.id ? structuredClone(prev) : r))
    return { state: S, summary: { restored: prev.name } }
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
    S.routines = routines.filter(r => !ids.has(r.id))
    if (plan) S.plans = S.plans.filter(p => p.id !== plan.id)
    return { state: S, summary: { removed: touched.map(t => t.a.name), plan: plan ? plan.name : null } }
  }
  throw new ToolError('unknown_change', 'This change cannot be undone.')
}
