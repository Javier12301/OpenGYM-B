// Supabase sync, protocol v2 (see migrations/005_sync_v2.sql and lib/sync-engine.js).
// Reads user_state directly (RLS limits it to the signed-in user) and writes only through the
// push_state RPC, which accepts a write only if nobody else wrote since the revision we read.
import { supabase, supabaseConfigured, checkSupabaseHealth } from './supabase.js'
import { loadBase, isDirty } from './db.js'
import { runSyncCycle } from './sync-engine.js'
import { supabaseTransport } from './sync-transport.js'

export { classify } from './sync-transport.js'

/**
 * Run one sync cycle for `S` as `userId`. Resolves to the engine result
 * ({ ok, state, base, conflicts } | { authExpired | offline | paused | error }).
 * The caller serialises cycles and saves `base` once the state it describes is persisted.
 */
export async function syncWithSupabase(S, userId) {
  if (!supabase || !supabaseConfigured) return { error: 'not_configured' }
  // No session = no user in the JWT; every request would be refused (SYNC-06). Say so once.
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.user || session.user.id !== userId) return { authExpired: true }
  const health = await checkSupabaseHealth()
  if (health === 'paused') return { paused: true }
  if (health === 'offline') return { offline: true }
  return runSyncCycle({
    local: S,
    transport: supabaseTransport(supabase, userId),
    store: {
      loadBase: () => loadBase(userId),
      legacyDirty: () => isDirty(),
    },
    newRequestId: () => crypto.randomUUID(),
  })
}
