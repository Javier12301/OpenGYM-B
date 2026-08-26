// =============================================================
// OpenGYM · sync-pull Edge Function
// Deno / Supabase Edge Runtime
//
// POST /functions/v1/sync-pull
// Body: { lastPulledAt: number }   (ms epoch, 0 = first sync)
//
// Returns:
// {
//   changes: {
//     workouts:          { created: [], updated: [], deleted: [] },
//     workout_entries:   { ... },
//     workout_sets:      { ... },
//     routines:          { ... },
//     routine_exercises: { ... },
//     bodyweight_logs:   { ... },
//     custom_exercises:  { ... },
//     exercise_weights:  { ... },
//   },
//   timestamp: number   (ms epoch — store as new lastPulledAt)
// }
// =============================================================

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'

// Tables that participate in incremental sync.
// Each entry: [tableName, idColumn]
const SYNC_TABLES = [
  ['workouts',          'id'],
  ['workout_entries',   'id'],
  ['workout_sets',      'id'],
  ['routines',          'id'],
  ['routine_exercises', 'id'],
  ['bodyweight_logs',   'id'],
  ['custom_exercises',  'id'],
  ['exercise_weights',  null],   // composite PK — no single 'id' col; deleted_at not supported
] as const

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

    // Use anon key + user JWT so RLS applies automatically.
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } }
    )

    // Validate JWT and get user.
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // ── Parse body ─────────────────────────────────────────────
    const body = await req.json().catch(() => ({}))
    const lastPulledAt: number = typeof body.lastPulledAt === 'number' ? body.lastPulledAt : 0

    // ── Pull each table ────────────────────────────────────────
    const changes: Record<string, { created: unknown[]; updated: unknown[]; deleted: string[] }> = {}
    const now = Date.now()

    for (const [table, idCol] of SYNC_TABLES) {
      // exercise_weights has a composite PK and no deleted_at — handle separately.
      if (table === 'exercise_weights') {
        const { data, error } = await supabase
          .from(table)
          .select('*')
          .eq('user_id', user.id)
          .gt('updated_at', new Date(lastPulledAt).toISOString())

        if (error) throw new Error(`${table}: ${error.message}`)

        // Split into created vs updated based on created_at threshold.
        const threshold = new Date(lastPulledAt).toISOString()
        const created = (data ?? []).filter((r: Record<string, unknown>) => (r.created_at as string) > threshold)
        const updated = (data ?? []).filter((r: Record<string, unknown>) => (r.created_at as string) <= threshold)

        changes[table] = { created, updated, deleted: [] }
        continue
      }

      // Standard tables with id + deleted_at.
      const { data, error } = await supabase
        .from(table)
        .select('*')
        .eq('user_id', user.id)
        .gt('updated_at', new Date(lastPulledAt).toISOString())

      if (error) throw new Error(`${table}: ${error.message}`)

      const threshold = new Date(lastPulledAt).toISOString()
      const rows = data ?? []

      const created = rows.filter(
        (r: Record<string, unknown>) => (r.created_at as string) > threshold && !r.deleted_at
      )
      const updated = rows.filter(
        (r: Record<string, unknown>) => (r.created_at as string) <= threshold && !r.deleted_at
      )
      const deleted = rows
        .filter((r: Record<string, unknown>) => !!r.deleted_at)
        .map((r: Record<string, unknown>) => r[idCol!] as string)

      changes[table] = { created, updated, deleted }
    }

    // ── Response ───────────────────────────────────────────────
    return new Response(
      JSON.stringify({ changes, timestamp: now }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  } catch (err) {
    console.error('[sync-pull]', err)
    return new Response(
      JSON.stringify({ error: (err as Error).message ?? 'Internal server error' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
})