// Sync engine for OpenGYM -- orchestrates push/pull between local state (S) and Supabase.
// Architecture: Local-first. SQLite sync_queue buffers changes; Edge Functions handle persistence.
import { MOBILE } from './mobile.js'
import { supabase, supabaseConfigured, checkSupabaseHealth } from './supabase.js'
import {
  getPendingChanges,
  markSynced,
  getLastPulledAt,
  setLastPulledAt,
  clearSyncQueue,
  queueUpsert,
  queueDelete,
} from './db.js'

// ---------------------------------------------------------------------------
// buildPushPayload
// ---------------------------------------------------------------------------

/**
 * Decomposes the monolithic S state object into normalized, server-ready entities.
 * Only finished workouts (those with an end timestamp) are included.
 *
 * @param {object} S - the full app state object
 * @returns {object} normalized payload ready for the sync-push Edge Function
 */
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
      week_schedule: S.week || {},
      day_overrides: S.dayPlan || {},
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

// ---------------------------------------------------------------------------
// mergePullIntoS
// ---------------------------------------------------------------------------

/**
 * Merges pulled records from the server back into the local S state.
 * Strategy: Last-Write-Wins (LWW) -- the record with the newer timestamp wins.
 * Returns a new S object; never mutates the original.
 *
 * @param {object} S        - current local state
 * @param {object} pullData - data received from sync-pull Edge Function
 * @returns {object} new merged S
 */
export function mergePullIntoS(S, pullData) {
  if (!pullData) return S
  const merged = { ...S }

  // -- workouts: merge by id, compare start timestamp, server wins on tie
  if (Array.isArray(pullData.workouts) && pullData.workouts.length > 0) {
    const localMap = new Map((S.workouts || []).map((w) => [w.id, w]))
    for (const serverW of pullData.workouts) {
      const local = localMap.get(serverW.id)
      if (!local || (serverW.start || 0) >= (local.start || 0)) {
        localMap.set(serverW.id, serverW)
      }
    }
    merged.workouts = Array.from(localMap.values()).sort(
      (a, b) => (b.start || 0) - (a.start || 0)
    )
  }

  // -- routines: server wins (full replace by id)
  if (Array.isArray(pullData.routines) && pullData.routines.length > 0) {
    const localMap = new Map((S.routines || []).map((r) => [r.id, r]))
    for (const serverR of pullData.routines) {
      localMap.set(serverR.id, serverR) // server always wins
    }
    merged.routines = Array.from(localMap.values())
  }

  // -- bodyweight_logs: merge by date (d), server wins on conflict
  if (Array.isArray(pullData.bodyweight_logs) && pullData.bodyweight_logs.length > 0) {
    const localMap = new Map((S.bodyweight || []).map((b) => [b.d, b]))
    for (const serverB of pullData.bodyweight_logs) {
      localMap.set(serverB.d, serverB) // server wins
    }
    merged.bodyweight = Array.from(localMap.values()).sort((a, b) =>
      a.d < b.d ? 1 : -1
    )
  }

  // -- user_settings: server wins (flat merge into S)
  if (pullData.user_settings && typeof pullData.user_settings === 'object') {
    const us = pullData.user_settings
    if (us.unit !== undefined) merged.unit = us.unit
    if (us.rest_sec !== undefined) merged.restSec = us.rest_sec
    if (us.sound !== undefined) merged.sound = us.sound
    if (us.keep_awake !== undefined) merged.keepAwake = us.keep_awake
    if (us.lang !== undefined) merged.lang = us.lang
    if (us.theme !== undefined) merged.theme = us.theme
    if (us.accent !== undefined) merged.accent = us.accent
    if (us.body !== undefined) merged.body = us.body
    if (us.target_weight !== undefined) merged.targetW = us.target_weight
    if (us.effort_scale !== undefined) merged.effort = us.effort_scale
    if (us.gif_size !== undefined) merged.gifSize = us.gif_size
    if (us.reminder_enabled !== undefined || us.reminder_time !== undefined) {
      merged.reminder = {
        ...(S.reminder || {}),
        on: us.reminder_enabled ?? S.reminder?.on ?? false,
        time: us.reminder_time ?? S.reminder?.time ?? '08:00',
        tz: us.reminder_tz ?? S.reminder?.tz ?? 'UTC',
      }
    }
    if (us.week_schedule !== undefined) merged.week = us.week_schedule
    if (us.day_overrides !== undefined) merged.dayPlan = us.day_overrides
  }

  // -- custom_exercises: merge by id, server wins
  if (Array.isArray(pullData.custom_exercises) && pullData.custom_exercises.length > 0) {
    const localMap = new Map((S.customEx || []).map((e) => [e.id, e]))
    for (const serverE of pullData.custom_exercises) {
      localMap.set(serverE.id, serverE)
    }
    merged.customEx = Array.from(localMap.values())
  }

  // -- exercise_weights: merge by exerciseId, compare d (logged date), newer wins
  if (pullData.exercise_weights && typeof pullData.exercise_weights === 'object') {
    const localEW = { ...(S.exWeights || {}) }
    for (const [exId, serverEW] of Object.entries(pullData.exercise_weights)) {
      const localEntry = localEW[exId]
      if (!localEntry || (serverEW.d || '') >= (localEntry.d || '')) {
        localEW[exId] = serverEW
      }
    }
    merged.exWeights = localEW
  }

  // -- deletions: remove records flagged as deleted by the server
  if (pullData.deleted) {
    const del = pullData.deleted
    if (Array.isArray(del.workouts) && del.workouts.length > 0) {
      const delSet = new Set(del.workouts)
      merged.workouts = (merged.workouts || []).filter((w) => !delSet.has(w.id))
    }
    if (Array.isArray(del.routines) && del.routines.length > 0) {
      const delSet = new Set(del.routines)
      merged.routines = (merged.routines || []).filter((r) => !delSet.has(r.id))
    }
    if (Array.isArray(del.bodyweight_logs) && del.bodyweight_logs.length > 0) {
      const delSet = new Set(del.bodyweight_logs)
      merged.bodyweight = (merged.bodyweight || []).filter((b) => !delSet.has(b.d))
    }
    if (Array.isArray(del.custom_exercises) && del.custom_exercises.length > 0) {
      const delSet = new Set(del.custom_exercises)
      merged.customEx = (merged.customEx || []).filter((e) => !delSet.has(e.id))
    }
  }

  merged._ts = Date.now()
  return merged
}

// ---------------------------------------------------------------------------
// queueStateChanges
// ---------------------------------------------------------------------------

/** Extracts the user_settings subset from S for comparison. */
function settingsSnapshot(S) {
  return JSON.stringify({
    unit: S.unit, restSec: S.restSec, sound: S.sound, keepAwake: S.keepAwake,
    lang: S.lang, theme: S.theme, accent: S.accent, body: S.body,
    targetW: S.targetW, effort: S.effort, gifSize: S.gifSize,
    reminder: S.reminder, week: S.week, dayPlan: S.dayPlan,
  })
}

/**
 * Diffs prevS and nextS, then queues any changed entities into SQLite.
 * Called from the Zustand store subscriber after every state change.
 * No-op when not in MOBILE mode.
 *
 * @param {object} prevS - previous state snapshot
 * @param {object} nextS - next (new) state snapshot
 */
export async function queueStateChanges(prevS, nextS) {
  if (!MOBILE) return

  try {
    // -- workouts: detect new or updated finished workouts
    const prevWorkouts = new Map((prevS.workouts || []).map((w) => [w.id, w]))
    for (const w of (nextS.workouts || [])) {
      if (!w.end) continue // skip in-progress workouts
      const prev = prevWorkouts.get(w.id)
      if (!prev || prev.end !== w.end) {
        await queueUpsert('workouts', w.id, w)
      }
    }

    // -- routines: detect new or changed routines (any field change queues whole routine)
    const prevRoutines = new Map((prevS.routines || []).map((r) => [r.id, r]))
    for (const r of (nextS.routines || [])) {
      const prev = prevRoutines.get(r.id)
      if (!prev || JSON.stringify(prev) !== JSON.stringify(r)) {
        await queueUpsert('routines', r.id, r)
      }
    }
    // detect deleted routines
    for (const pr of (prevS.routines || [])) {
      if (!(nextS.routines || []).find((r) => r.id === pr.id)) {
        await queueDelete('routines', pr.id)
      }
    }

    // -- bodyweight_logs: compare by date
    const prevBW = new Map((prevS.bodyweight || []).map((b) => [b.d, b]))
    for (const b of (nextS.bodyweight || [])) {
      const prev = prevBW.get(b.d)
      if (!prev || prev.w !== b.w || prev.t !== b.t) {
        await queueUpsert('bodyweight_logs', b.d, b)
      }
    }

    // -- user_settings: queue as single record keyed by 'settings'
    if (settingsSnapshot(prevS) !== settingsSnapshot(nextS)) {
      const us = buildPushPayload(nextS).user_settings
      await queueUpsert('user_settings', 'settings', us)
    }

    // -- custom_exercises
    const prevCE = new Map((prevS.customEx || []).map((e) => [e.id, e]))
    for (const e of (nextS.customEx || [])) {
      const prev = prevCE.get(e.id)
      if (!prev || JSON.stringify(prev) !== JSON.stringify(e)) {
        await queueUpsert('custom_exercises', e.id, e)
      }
    }
    for (const pe of (prevS.customEx || [])) {
      if (!(nextS.customEx || []).find((e) => e.id === pe.id)) {
        await queueDelete('custom_exercises', pe.id)
      }
    }

    // -- exercise_weights
    const prevEW = prevS.exWeights || {}
    const nextEW = nextS.exWeights || {}
    for (const [exId, ew] of Object.entries(nextEW)) {
      const prev = prevEW[exId]
      if (!prev || prev.w !== ew.w || prev.d !== ew.d) {
        await queueUpsert('exercise_weights', exId, ew)
      }
    }
  } catch (e) {
    console.error('[sync] queueStateChanges error:', e)
  }
}

// ---------------------------------------------------------------------------
// scheduleSync (debounced)
// ---------------------------------------------------------------------------

let _syncTimer = null

/**
 * Schedules a debounced sync (500 ms). Multiple rapid state changes collapse
 * into a single sync call, preventing hammering the Edge Functions.
 *
 * @param {object} S      - current app state
 * @param {string} userId - Supabase user ID
 */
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

// ---------------------------------------------------------------------------
// syncWithSupabase -- main sync function
// ---------------------------------------------------------------------------

/**
 * Full sync cycle: push pending local changes, then pull remote changes.
 *
 * @param {object} S      - current app state
 * @param {string} userId - Supabase user ID (from session)
 * @returns {Promise<{ok?: boolean, merged_S?: object, paused?: boolean, offline?: boolean, error?: string}>}
 */
export async function syncWithSupabase(S, userId) {
  if (!supabase || !supabaseConfigured) {
    return { error: 'not_configured' }
  }

  // 1. Health check
  const health = await checkSupabaseHealth()
  if (health === 'paused') return { paused: true }
  if (health === 'offline') return { offline: true }
  if (health === 'error') return { error: 'health_check_failed' }

  try {
    // 2. Collect pending changes from SQLite
    const pending = await getPendingChanges()

    // 3. Push if there are pending changes
    if (pending.length > 0) {
      // Group pending rows by entity for the Edge Function
      const grouped = {}
      for (const row of pending) {
        if (!grouped[row.entity]) grouped[row.entity] = []
        grouped[row.entity].push({
          record_id: row.record_id,
          operation: row.operation,
          payload: row.payload,
        })
      }

      const { error: pushError } = await supabase.functions.invoke('sync-push', {
        body: { changes: grouped, userId },
      })

      if (pushError) {
        const msg = (pushError.message || '').toLowerCase()
        if (msg.includes('pause') || msg.includes('503')) return { paused: true }
        if (msg.includes('network') || msg.includes('fetch')) return { offline: true }
        console.error('[sync] push error:', pushError)
        return { error: pushError.message }
      }

      // 4. Mark pushed items as synced in SQLite
      await markSynced(pending.map((r) => r.id))
    }

    // 5. Get last pull timestamp
    const lastPulledAt = await getLastPulledAt()

    // 6. Pull remote changes since last pull
    const { data: pullData, error: pullError } = await supabase.functions.invoke(
      'sync-pull',
      { body: { lastPulledAt, userId } }
    )

    if (pullError) {
      const msg = (pullError.message || '').toLowerCase()
      if (msg.includes('pause') || msg.includes('503')) return { paused: true }
      if (msg.includes('network') || msg.includes('fetch')) return { offline: true }
      console.error('[sync] pull error:', pullError)
      return { error: pullError.message }
    }

    // 7. Merge pulled data into S
    const merged_S = mergePullIntoS(S, pullData)

    // 8. Update lastPulledAt
    await setLastPulledAt(Date.now())

    // 9. Housekeeping: remove old synced rows
    await clearSyncQueue()

    return { ok: true, merged_S }
  } catch (e) {
    console.error('[sync] syncWithSupabase unexpected error:', e)
    if (!navigator.onLine) return { offline: true }
    return { error: e.message || 'unknown_error' }
  }
}
