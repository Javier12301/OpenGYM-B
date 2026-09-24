import { MOBILE } from './mobile.js'
import { supabase, supabaseConfigured, checkSupabaseHealth } from './supabase.js'
import { getLastPulledAt, setLastPulledAt, setDirty, isDirty } from './db.js'

export function buildPushPayload(S) {
  return {
    workouts: (S.workouts || []).filter((w) => !!w.end),
    routines: S.routines || [],
    bodyweight_logs: S.bodyweight || [],
    user_settings: {
      unit: S.unit,
      rest_sec: S.restSec,
      sound: S.sound,
      keep_awake: S.keepAwake,
      lang: S.lang,
      theme: S.theme,
      accent: S.accent,
      body: S.body,
      target_weight: S.targetW,
      effort_scale: S.effort || 'none',
      gif_size: S.gifSize || 'full',
      reminder_enabled: S.reminder?.on || false,
      reminder_time: S.reminder?.time || '08:00',
      reminder_tz: S.reminder?.tz || 'UTC',
      // Mirrors the ACTIVE plan's week. Kept because everything already reading it — the admin
      // views, an older client, a restored backup — still expects a single flat schedule.
      week_schedule: S.week || {},
      day_overrides: S.dayPlan || {},
      plans: S.plans || [],
      active_plan_id: S.activePlanId || null,
    },
    custom_exercises: S.customEx || [],
    exercise_weights: S.exWeights || {},
    deleted: {
      workouts: [],
      routines: [],
      bodyweight_logs: [],
      custom_exercises: [],
    },
  }
}

export function buildPushBody(S, clientUpdatedAt) {
  const payload = buildPushPayload(S)
  const { active, ...state_json } = S
  return {
    ...payload,
    workouts: [...payload.workouts],
    routines: [...payload.routines],
    bodyweight_logs: [...payload.bodyweight_logs],
    custom_exercises: [...payload.custom_exercises],
    exercise_weights: { ...payload.exercise_weights },
    deleted: { ...payload.deleted },
    state_json,
    client_updated_at: clientUpdatedAt,
  }
}

export function mergePullIntoS(S, pullData) {
  if (pullData?.state_json == null) return S
  const { active: _serverActive, ...state } = pullData.state_json
  return { ...state, active: S.active }
}

let _syncTimer = null
let _syncPromise = null

export function scheduleSync(S, userId) {
  if (!MOBILE || !supabaseConfigured || !userId) return
  if (_syncTimer) clearTimeout(_syncTimer)
  _syncTimer = setTimeout(() => {
    _syncTimer = null
    syncWithSupabase(S, userId).catch((e) =>
      console.error('[sync] scheduled sync error:', e)
    )
  }, 500)
}

function errorStatus(error) {
  return error?.context?.status || error?.status
}

/** Anything worth not losing. A device holding none of it has no business overwriting one
 *  that does, whatever its clock or its dirty flag say. */
const hasData = (S) =>
  !!((S.workouts || []).length || (S.routines || []).length || (S.bodyweight || []).length)

async function runSync(S) {
  const health = await checkSupabaseHealth()
  if (health === 'paused') return { paused: true }
  if (health === 'offline') return { offline: true }
  if (health === 'error') return { error: 'health_check_failed' }

  const netError = (e, fallback) => {
    const msg = (e.message || '').toLowerCase()
    if (msg.includes('pause') || msg.includes('503')) return { paused: true }
    if (msg.includes('network') || msg.includes('fetch')) return { offline: true }
    return { error: e.message || fallback }
  }

  try {
    // Pull first, always. Pushing first let a device that had never been written to win the
    // server's conflict check on the strength of its clock alone and blank the whole account:
    // the push carried Date.now(), which is newer than anything, so the 409 never fired.
    const lastPulledAt = await getLastPulledAt()
    const { data: pullData, error: pullError } = await supabase.functions.invoke(
      'sync-pull', { body: { lastPulledAt } }
    )
    if (pullError) return netError(pullError, 'pull_failed')

    const serverUpdatedAt = pullData?.server_updated_at || 0
    let dirty = await isDirty()
    let merged = S

    // The server has something newer than our cursor. It wins, unless we are holding a local
    // edit that is genuinely more recent -- which is what `S._ts` records on every persist().
    if (pullData?.state_json != null && !(dirty && (S._ts || 0) > serverUpdatedAt)) {
      merged = mergePullIntoS(S, pullData)
      dirty = false
    }

    // Last line of defence, independent of every clock in the system.
    if (dirty && !hasData(merged) && serverUpdatedAt > 0) dirty = false

    if (dirty) {
      const { error: pushError } = await supabase.functions.invoke(
        'sync-push', { body: buildPushBody(merged, merged._ts || Date.now()) }
      )
      if (pushError && errorStatus(pushError) !== 409) {
        await setDirty(true)
        return netError(pushError, 'push_failed')
      }
      // A 409 means the server moved on while we were talking. The flag deliberately stays
      // set: the next cycle pulls that newer state and resolves it, which is not the same as
      // dropping the local edit here and calling it done.
      if (!pushError) await setDirty(false)
    }

    await setLastPulledAt(pullData?.timestamp || Date.now())
    return { ok: true, merged_S: merged }
  } catch (e) {
    console.error('[sync] syncWithSupabase unexpected error:', e)
    if (!navigator.onLine) return { offline: true }
    return { error: e.message || 'unknown_error' }
  }
}

export function syncWithSupabase(S, userId) {
  if (!supabase || !supabaseConfigured) return Promise.resolve({ error: 'not_configured' })
  if (_syncPromise) return _syncPromise
  _syncPromise = runSync(S).finally(() => { _syncPromise = null })
  return _syncPromise
}
