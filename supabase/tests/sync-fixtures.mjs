// Synthetic, app-shaped fixtures and the v1 wire format, shared by the sync tests.
import { URL, headers } from './helpers.mjs'

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)   // lib/format.js

export function syntheticState() {
  const routineId = uid()
  return {
    unit: 'kg', restSec: 90, lang: 'es', week: { 2: routineId }, dayPlan: {},
    plans: [{ id: uid(), name: 'Mi plan', week: { 2: routineId } }],
    routines: [{ id: routineId, name: 'Martes - Espalda / Biceps / Abdomen', emoji: 'dumbbell',
      ex: [{ id: '0025', key: 'k-1', sets: 3, reps: 10, repsMin: 8, repsMax: 12, weight: 40, mode: 'reps', prog: 'double' }] }],
    workouts: [{ id: uid(), d: '2026-11-24', start: 1795000000000, end: 1795003600000, routineId, name: 'Martes',
      bw: 80, vol: 1200, prs: [],
      entries: [{ id: '0025', target: { sets: 3, reps: 10 }, topW: 40,
        sets: [{ w: 20, r: 12, done: true, setType: 'warmup' }, { w: 40, r: 10, done: true }, { w: 40, r: 8, done: true, result: 'failed' }] }] }],
    bodyweight: [{ d: '2026-11-24', w: 80 }],
    customEx: [{ id: 'c_' + uid(), n: 'Press péndulo', bp: 'chest', eq: 'custom', custom: true }],
    exWeights: { '0025': { w: 40, d: '2026-11-24' } },
    _ts: Date.now(),
  }
}

// Mirrors frontend/src/lib/sync.js buildPushBody (v1 wire format).
export function v1PushBody(S, clientUpdatedAt) {
  const { active, ...state_json } = S
  return {
    workouts: S.workouts.filter(w => !!w.end), routines: S.routines, bodyweight_logs: S.bodyweight,
    user_settings: { unit: S.unit, rest_sec: S.restSec, lang: S.lang, week_schedule: S.week, day_overrides: S.dayPlan,
      plans: S.plans, active_plan_id: null },
    custom_exercises: S.customEx, exercise_weights: S.exWeights,
    deleted: { workouts: [], routines: [], bodyweight_logs: [], custom_exercises: [] },
    state_json, client_updated_at: clientUpdatedAt,
  }
}

export async function invoke(fn, token, body) {
  const r = await fetch(`${URL}/functions/v1/${fn}`, { method: 'POST', headers: headers(token), body: JSON.stringify(body) })
  const text = await r.text()
  let json = null; try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: r.status, json, text }
}
