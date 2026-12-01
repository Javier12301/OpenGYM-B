// Characterises the CURRENT (v1) sync-push/sync-pull protocol against the local stack, with a
// synthetic state shaped exactly like the app's (ids from uid(), entry.id = exercise id).
// These tests pin today's behaviour so the v2 work can prove it keeps old APKs working.
// Run: supabase start && supabase functions serve && node --test supabase/tests/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { URL, newUser, headers, rest } from './helpers.mjs'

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

test('v1 push of a real-shaped state: user_state is saved but the response is 500', async () => {
  const u = await newUser('sync')
  const S = syntheticState()
  const res = await invoke('sync-push', u.token, v1PushBody(S, Date.now()))
  // Characterisation of the bug: the normalized upserts reject uid() ids (not UUIDs)...
  assert.equal(res.status, 500, `expected the known 500, got ${res.status} ${res.text}`)
  // ...yet the snapshot write at the end still lands, so the data itself is not lost.
  const st = await rest(u.token, `user_state?user_id=eq.${u.id}&select=state_json`)
  assert.equal(st.body[0].state_json.workouts[0].id, S.workouts[0].id)
  // And nothing reached the normalized tables.
  const w = await rest(u.token, 'workouts?select=id')
  assert.equal(w.body.length, 0)
})

test('v1 pull returns the snapshot written by push', async () => {
  const u = await newUser('pull')
  const S = syntheticState()
  await invoke('sync-push', u.token, v1PushBody(S, Date.now()))
  const res = await invoke('sync-pull', u.token, { lastPulledAt: 0 })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.state_json.routines[0].name, S.routines[0].name)
  assert.ok(res.json.server_updated_at > 0)
})

test('v1 conflict check is clock-based: an older client_updated_at gets 409', async () => {
  const u = await newUser('clock')
  await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now()))
  const stale = await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now() - 60_000))
  assert.equal(stale.status, 409)
  // ...and a client whose clock runs ahead overwrites whatever is there: the skew problem.
  const ahead = syntheticState(); ahead.routines[0].name = 'from a phone with a fast clock'
  await invoke('sync-push', u.token, v1PushBody(ahead, Date.now() + 3_600_000))
  const pulled = await invoke('sync-pull', u.token, { lastPulledAt: 0 })
  assert.equal(pulled.json.state_json.routines[0].name, 'from a phone with a fast clock')
})
