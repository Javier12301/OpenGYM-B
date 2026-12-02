// Supabase transport for the v2 sync engine. No app/Vite imports, so integration tests can run
// the exact client code against the local stack with a plain supabase-js client.
const fail = (code, message) => Object.assign(new Error(message || code), { code })

/** Map a supabase-js / PostgREST error to the engine's error codes. */
export function classify(error) {
  const status = Number(error?.status || error?.context?.status || 0)
  const msg = String(error?.message || '').toLowerCase()
  const code = String(error?.code || '')
  if (status === 401 || status === 403 || code === 'PGRST301' || code === '42501' || msg.includes('jwt')) return fail('auth', msg)
  if (status === 503 || msg.includes('pause')) return fail('paused', msg)
  if (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('fetch')) return fail('offline', msg)
  return fail('error', error?.message || 'sync_failed')
}

export function supabaseTransport(supabase, userId) {
  return {
    async pull() {
      const { data, error } = await supabase
        .from('user_state').select('state_json, rev').eq('user_id', userId).maybeSingle()
      if (error) throw classify(error)
      return { state: data?.state_json || {}, rev: Number(data?.rev || 0) }
    },
    async push(state, baseRev, requestId) {
      const { data, error } = await supabase.rpc('push_state', {
        p_state: state, p_base_rev: baseRev, p_request_id: requestId, p_user: userId,
      })
      if (error) throw classify(error)
      // The session now belongs to another account than the one this cycle started for.
      if (data?.status === 'wrong_user') throw fail('auth', 'wrong_user')
      return data
    },
  }
}
