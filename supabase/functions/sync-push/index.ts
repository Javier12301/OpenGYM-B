// =============================================================
// OpenGYM · sync-push Edge Function — protocol v1 (old APKs)
// Deno / Supabase Edge Runtime
//
// POST /functions/v1/sync-push
// Body (the old app sends more fields; only these are used):
//   { state_json: object, client_updated_at: number }
//
// Saves the whole app state in user_state.state_json, the only copy anything reads.
//   200 { ok: true }                         saved
//   409 { conflict: true, server_updated_at } the server changed after the client's copy
//   409 { error: 'upgrade_required' }         a v2 app owns this account (migrations/005)
//
// Until 2026-12 this also copied workouts, routines, etc. into separate tables. Those writes
// failed on every push (ids that are not UUIDs, mismatched columns), so old apps got a 500,
// stayed "unsynced" and retried on every change, although user_state had been saved. Nothing
// reads those tables any more (Admin reads user_state); the tables are left in place.
// New apps write through the push_state RPC instead (migrations/005_sync_v2.sql).
// =============================================================

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing Authorization header' }, 401)

    // The caller's own JWT: row-level security decides what this can touch.
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } }
    )
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return json({ error: 'Unauthorized' }, 401)
    const userId = user.id

    const body = await req.json().catch(() => ({}))
    const state_json = body?.state_json
    const client_updated_at = Number(body?.client_updated_at) || 0

    // '*' rather than naming `protocol`: this function must work before and after migration 005.
    const { data: currentState, error: stateReadError } = await supabase
      .from('user_state')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
    if (stateReadError) throw new Error(`user_state: ${stateReadError.message}`)

    // Once a v2 app has synced the account, v1 writes are refused (the database enforces it too).
    // A distinct 409 lets the old app keep its local data and stop, instead of retrying a 500.
    if ((currentState?.protocol ?? 1) >= 2) {
      console.warn('[sync-push] legacy client refused on a protocol 2 account', userId)
      return json({ ok: false, error: 'upgrade_required' }, 409)
    }
    const serverUpdatedAt = currentState?.updated_at ? Date.parse(currentState.updated_at) : 0
    if (serverUpdatedAt > client_updated_at) {
      return json({ ok: false, conflict: true, server_updated_at: serverUpdatedAt }, 409)
    }

    if (state_json === null || typeof state_json !== 'object' || Array.isArray(state_json)) {
      return json({ ok: false, error: 'state_json required' }, 400)
    }
    const { error: usErr } = await supabase
      .from('user_state')
      .upsert({ user_id: userId, state_json, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
    if (usErr) {
      console.error('[sync-push] user_state:', usErr.message)
      if (usErr.code === 'OG409') return json({ ok: false, error: 'upgrade_required' }, 409)
      return json({ ok: false, error: 'sync_failed' }, 500)
    }
    return json({ ok: true }, 200)
  } catch (err) {
    console.error('[sync-push]', err)
    return json({ error: 'internal_error' }, 500)
  }
})
