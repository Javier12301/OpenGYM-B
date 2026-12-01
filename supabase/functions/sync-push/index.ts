// =============================================================
// OpenGYM · sync-push Edge Function
// Deno / Supabase Edge Runtime
//
// POST /functions/v1/sync-push
// Body:
// {
//   workouts:        WorkoutObject[],   // S.workouts items
//   routines:        RoutineObject[],   // S.routines items
//   bodyweight_logs: { d, w, t }[],    // S.bodyweight items
//   user_settings:   SettingsObject,   // partial settings fields
//   custom_exercises: CustomExObject[], // S.customEx items
//   exercise_weights: { [exId]: { w, d } }, // S.exWeights
//   deleted: {
//     workouts?:  string[],
//     routines?:  string[],
//   },
//   state_json?: object   // optional full S blob for backup
// }
//
// Returns: { ok: true, timestamp: number }
// =============================================================

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Convert ms epoch to ISO string accepted by Postgres TIMESTAMPTZ */
function msToIso(ms: number | undefined | null): string | null {
  if (!ms) return null
  return new Date(ms).toISOString()
}

/** Convert a "YYYY-MM-DD" or any date string to DATE string */
function toDate(d: string | undefined | null): string | null {
  if (!d) return null
  // Already a date string — return as-is (Postgres accepts ISO dates)
  return d.slice(0, 10)
}

/**
 * Generate a deterministic UUID v5-like string from two seed strings.
 * We use a simple namespace collision strategy: sha-256 → hex → format as UUID.
 * This ensures the same entry/set always maps to the same PG row id.
 */
async function stableUuid(seed: string): Promise<string> {
  const encoded = new TextEncoder().encode(seed)
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoded)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  const hex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')
  // Format as UUID (8-4-4-4-12), force version=5 bits
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '5' + hex.slice(13, 16),        // version 5
    ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0') + hex.slice(18, 20),
    hex.slice(20, 32),
  ].join('-')
}

// ---------------------------------------------------------------------------
// Decomposers
// ---------------------------------------------------------------------------

interface FrontendSet {
  w?: number
  r?: number
  done?: boolean
  rir?: number
  rpe?: number
  sec?: number
  cardio_min?: number
  cardio_speed?: number
}

interface FrontendEntry {
  id?: string
  sets: FrontendSet[]
  topW?: number
  target?: unknown
  plan?: unknown
  // exercise id is the key in S.workouts[].entries — passed separately
  exerciseId?: string
}

interface FrontendWorkout {
  id: string
  d: string
  start?: number
  end?: number
  routineId?: string
  name?: string
  bw?: number
  vol?: number
  prs?: string[]
  entries?: FrontendEntry[]
}

interface FrontendRoutineEx {
  id: string            // exerciseId
  sets?: number
  reps?: number
  weight?: number
  mode?: string
  bodyweight?: boolean
  side?: boolean
  sg?: string           // superset group
  policy?: string
  inc?: number
  sec?: number
  min?: number
  speed?: number
}

interface FrontendRoutine {
  id: string
  name: string
  emoji?: string
  ex?: FrontendRoutineEx[]
}

interface FrontendCustomEx {
  id: string
  n: string
  bp?: string
  tg?: string
  eq?: string
  desc?: string
  mode?: string
  bodyweight?: boolean
  side?: boolean
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

serve(async (req: Request) => {
  // ── CORS preflight ─────────────────────────────────────────
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // ── Auth ───────────────────────────────────────────────────
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing Authorization header' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } }
    )
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }
    const userId = user.id

    // ── Parse body ─────────────────────────────────────────────
    const body = await req.json().catch(() => ({}))

    const {
      workouts        = [] as FrontendWorkout[],
      routines        = [] as FrontendRoutine[],
      bodyweight_logs = [] as Array<{ d: string; w: number; t?: string }>,
      user_settings   = null as Record<string, unknown> | null,
      custom_exercises = [] as FrontendCustomEx[],
      exercise_weights = {} as Record<string, { w: number; d?: string }>,
      deleted         = {} as { workouts?: string[]; routines?: string[] },
      state_json      = null as unknown,
      client_updated_at = 0 as number,
    } = body

    const errors: string[] = []
    const written: Record<string, number> = {}

    // '*' rather than naming `protocol`: this function must keep working before and after
    // migration 005 adds that column.
    const { data: currentState, error: stateReadError } = await supabase
      .from('user_state')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
    if (stateReadError) throw new Error(`user_state: ${stateReadError.message}`)
    // This is the v1 protocol. Once a v2 app has synced the account, v1 writes are refused
    // (the database enforces it too, see migrations/005_sync_v2.sql). A distinct 409 lets the
    // old app keep its local data and stop, instead of retrying a generic 500.
    if ((currentState?.protocol ?? 1) >= 2) {
      console.warn('[sync-push] legacy client refused on a protocol 2 account', userId)
      return new Response(
        JSON.stringify({ ok: false, error: 'upgrade_required' }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const serverUpdatedAt = currentState?.updated_at ? Date.parse(currentState.updated_at) : 0
    if (serverUpdatedAt > client_updated_at) {
      return new Response(
        JSON.stringify({ ok: false, conflict: true, server_updated_at: serverUpdatedAt }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // ── 1. WORKOUTS ────────────────────────────────────────────
    if (workouts.length > 0) {
      const workoutRows = workouts.map((w: FrontendWorkout) => ({
        id:           w.id,
        user_id:      userId,
        routine_id:   w.routineId ?? null,
        name:         w.name ?? null,
        workout_date: toDate(w.d),
        started_at:   msToIso(w.start),
        ended_at:     msToIso(w.end),
        bodyweight:   w.bw ?? null,
        volume:       w.vol ?? 0,
        prs:          w.prs ?? [],
      }))

      const { error: wErr } = await supabase.from('workouts').upsert(workoutRows, { onConflict: 'id' })
      if (wErr) errors.push(`workouts: ${wErr.message}`)
      else written.workouts = workoutRows.length

      // Entries + Sets
      const entryRows: Record<string, unknown>[] = []
      const setRows:   Record<string, unknown>[] = []

      for (const w of workouts) {
        if (!w.entries?.length) continue
        for (let eIdx = 0; eIdx < w.entries.length; eIdx++) {
          const entry = w.entries[eIdx]
          // Generate stable entry id if not provided.
          const entryId = entry.id ?? await stableUuid(`entry:${w.id}:${eIdx}`)

          entryRows.push({
            id:          entryId,
            workout_id:  w.id,
            user_id:     userId,
            exercise_id: entry.exerciseId ?? `unknown-${eIdx}`,
            order_idx:   eIdx,
            top_weight:  entry.topW ?? null,
            target:      entry.target ?? null,
            plan:        entry.plan ?? null,
          })

          for (let sIdx = 0; sIdx < entry.sets.length; sIdx++) {
            const s = entry.sets[sIdx]
            const setId = await stableUuid(`set:${entryId}:${sIdx}`)

            setRows.push({
              id:           setId,
              entry_id:     entryId,
              user_id:      userId,
              set_idx:      sIdx,
              weight:       s.w ?? 0,
              reps:         s.r ?? 0,
              sec:          s.sec ?? null,
              cardio_min:   s.cardio_min ?? null,
              cardio_speed: s.cardio_speed ?? null,
              is_done:      s.done ?? true,
              rir:          s.rir ?? null,
              rpe:          s.rpe ?? null,
            })
          }
        }
      }

      if (entryRows.length > 0) {
        const { error: eErr } = await supabase.from('workout_entries').upsert(entryRows, { onConflict: 'id' })
        if (eErr) errors.push(`workout_entries: ${eErr.message}`)
        else written.workout_entries = entryRows.length
      }
      if (setRows.length > 0) {
        const { error: sErr } = await supabase.from('workout_sets').upsert(setRows, { onConflict: 'id' })
        if (sErr) errors.push(`workout_sets: ${sErr.message}`)
        else written.workout_sets = setRows.length
      }
    }

    // ── 2. ROUTINES ────────────────────────────────────────────
    if (routines.length > 0) {
      const routineRows = routines.map((r: FrontendRoutine, idx: number) => ({
        id:        r.id,
        user_id:   userId,
        name:      r.name,
        emoji:     r.emoji ?? '🏋️',
        order_idx: idx,
      }))

      const { error: rErr } = await supabase.from('routines').upsert(routineRows, { onConflict: 'id' })
      if (rErr) errors.push(`routines: ${rErr.message}`)
      else written.routines = routineRows.length

      const rxRows: Record<string, unknown>[] = []
      for (const r of routines) {
        if (!r.ex?.length) continue
        for (let i = 0; i < r.ex.length; i++) {
          const ex = r.ex[i]
          // Stable id: routineId + exerciseId + orderIdx
          const rxId = await stableUuid(`rx:${r.id}:${ex.id}:${i}`)
          rxRows.push({
            id:                    rxId,
            routine_id:            r.id,
            user_id:               userId,
            exercise_id:           ex.id,
            order_idx:             i,
            mode:                  ex.mode ?? 'reps',
            default_sets:          ex.sets ?? 3,
            default_reps:          ex.reps ?? 10,
            default_weight:        ex.weight ?? 0,
            default_sec:           ex.sec ?? 45,
            default_min:           ex.min ?? 20,
            default_speed:         ex.speed ?? 8,
            is_bodyweight:         ex.bodyweight ?? false,
            is_per_side:           ex.side ?? false,
            superset_group:        ex.sg ?? null,
            progression_policy:    ex.policy ?? 'off',
            progression_increment: ex.inc ?? 2.5,
          })
        }
      }

      if (rxRows.length > 0) {
        const { error: rxErr } = await supabase.from('routine_exercises').upsert(rxRows, { onConflict: 'id' })
        if (rxErr) errors.push(`routine_exercises: ${rxErr.message}`)
        else written.routine_exercises = rxRows.length
      }
    }

    // ── 3. BODYWEIGHT LOGS ─────────────────────────────────────
    if (bodyweight_logs.length > 0) {
      const bwRows = await Promise.all(
        bodyweight_logs.map(async (entry: { d: string; w: number; t?: string }) => ({
          id:       await stableUuid(`bw:${userId}:${entry.d}`),
          user_id:  userId,
          log_date: toDate(entry.d),
          weight:   entry.w ?? 0,
          logged_at: entry.t ? new Date(entry.t).toISOString() : new Date().toISOString(),
        }))
      )
      const { error: bwErr } = await supabase
        .from('bodyweight_logs')
        .upsert(bwRows, { onConflict: 'id' })
      if (bwErr) errors.push(`bodyweight_logs: ${bwErr.message}`)
      else written.bodyweight_logs = bwRows.length
    }

    // ── 4. CUSTOM EXERCISES ────────────────────────────────────
    if (custom_exercises.length > 0) {
      const cxRows = custom_exercises.map((ex: FrontendCustomEx) => ({
        id:            ex.id,
        user_id:       userId,
        name:          ex.n,
        body_part:     ex.bp ?? null,
        target_muscle: ex.tg ?? null,
        equipment:     ex.eq ?? 'custom',
        description:   ex.desc ?? null,
        mode:          ex.mode ?? 'reps',
        is_bodyweight: ex.bodyweight ?? false,
        is_per_side:   ex.side ?? false,
      }))
      const { error: cxErr } = await supabase.from('custom_exercises').upsert(cxRows, { onConflict: 'id' })
      if (cxErr) errors.push(`custom_exercises: ${cxErr.message}`)
      else written.custom_exercises = cxRows.length
    }

    // ── 5. EXERCISE WEIGHTS ────────────────────────────────────
    const exWeightEntries = Object.entries(exercise_weights)
    if (exWeightEntries.length > 0) {
      const ewRows = exWeightEntries.map(([exId, val]) => ({
        user_id:     userId,
        exercise_id: exId,
        weight:      (val as { w: number; d?: string }).w ?? 0,
        logged_date: toDate((val as { w: number; d?: string }).d ?? null),
      }))
      const { error: ewErr } = await supabase
        .from('exercise_weights')
        .upsert(ewRows, { onConflict: 'user_id,exercise_id' })
      if (ewErr) errors.push(`exercise_weights: ${ewErr.message}`)
      else written.exercise_weights = ewRows.length
    }

    // ── 6. USER SETTINGS ───────────────────────────────────────
    if (user_settings && typeof user_settings === 'object') {
      const settingsRow: Record<string, unknown> = { user_id: userId }
      const allowed = [
        'unit','rest_sec','sound','keep_awake','lang','theme','accent','body',
        'target_weight','effort_scale','gif_size','reminder_enabled',
        'reminder_time','reminder_tz','week_schedule','day_overrides',
      ]
      for (const key of allowed) {
        if (key in (user_settings as object)) settingsRow[key] = (user_settings as Record<string, unknown>)[key]
      }
      const { error: stErr } = await supabase
        .from('user_settings')
        .upsert(settingsRow, { onConflict: 'user_id' })
      if (stErr) errors.push(`user_settings: ${stErr.message}`)
      else written.user_settings = 1
    }

    // ── 7. SOFT DELETES ────────────────────────────────────────
    const deletedAt = new Date().toISOString()

    if (deleted.workouts?.length) {
      const { error: dWErr } = await supabase
        .from('workouts')
        .update({ deleted_at: deletedAt })
        .in('id', deleted.workouts)
      if (dWErr) errors.push(`delete workouts: ${dWErr.message}`)
    }
    if (deleted.routines?.length) {
      const { error: dRErr } = await supabase
        .from('routines')
        .update({ deleted_at: deletedAt })
        .in('id', deleted.routines)
      if (dRErr) errors.push(`delete routines: ${dRErr.message}`)
    }

    // ── 8. USER_STATE BLOB BACKUP ──────────────────────────────
    if (state_json !== null && state_json !== undefined) {
      const { error: usErr } = await supabase
        .from('user_state')
        .upsert({ user_id: userId, state_json, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      if (usErr) errors.push(`user_state: ${usErr.message}`)
      else written.user_state = 1
    }

    // ── Response ───────────────────────────────────────────────
    if (errors.length > 0) {
      console.error('[sync-push] errors:', errors)
      return new Response(
        JSON.stringify({ ok: false, error: 'sync_failed' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    return new Response(
      JSON.stringify({ ok: true, written }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (err) {
    console.error('[sync-push]', err)
    return new Response(
      JSON.stringify({ error: 'internal_error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
})
