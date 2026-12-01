// Wiring of the v2 sync to Supabase: what is read, what is written, and that a missing session
// stops everything before any request (SYNC-06). The merge rules themselves are covered in
// sync-merge.test.js and the cycle in sync-engine.test.js.
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('./supabase.js', () => ({
  supabase: { auth: { getSession: vi.fn() }, from: vi.fn(), rpc: vi.fn() },
  supabaseConfigured: true,
  checkSupabaseHealth: vi.fn(),
}))
vi.mock('./db.js', () => ({ loadBase: vi.fn(), saveBase: vi.fn(), isDirty: vi.fn() }))

let sb, db, sync
const pullResult = (data, error = null) => {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data, error }) }
  sb.supabase.from.mockReturnValue(chain)
}
const session = id => sb.supabase.auth.getSession.mockResolvedValue({ data: { session: id ? { user: { id } } : null } })
const S = (...ids) => ({ lang: 'es', workouts: ids.map(id => ({ id })), routines: [], bodyweight: [] })

beforeEach(async () => {
  vi.clearAllMocks(); vi.resetModules()
  sb = await import('./supabase.js'); db = await import('./db.js'); sync = await import('./sync.js')
  sb.checkSupabaseHealth.mockResolvedValue('ok')
  db.loadBase.mockResolvedValue(null); db.saveBase.mockResolvedValue(); db.isDirty.mockResolvedValue(false)
})

describe('syncWithSupabase (v2 wiring)', () => {
  it('SYNC-06: without a session it makes no request at all and reports authExpired', async () => {
    session(null)
    expect(await sync.syncWithSupabase(S('a'), 'u1')).toEqual({ authExpired: true })
    expect(sb.supabase.from).not.toHaveBeenCalled()
    expect(sb.supabase.rpc).not.toHaveBeenCalled()
  })

  it('a session for another account is treated as expired too', async () => {
    session('someone-else')
    expect(await sync.syncWithSupabase(S('a'), 'u1')).toEqual({ authExpired: true })
  })

  it('pushes through push_state with the rev it read, and stores the agreed base', async () => {
    session('u1'); pullResult({ state_json: {}, rev: 0 })
    sb.supabase.rpc.mockResolvedValue({ data: { status: 'ok', rev: 1 }, error: null })
    const r = await sync.syncWithSupabase({ ...S('a'), active: { x: 1 }, _ts: 5 }, 'u1')
    expect(r.ok).toBe(true)
    const [fn, args] = sb.supabase.rpc.mock.calls[0]
    expect(fn).toBe('push_state')
    expect(args.p_base_rev).toBe(0)
    expect(args.p_state.active).toBeUndefined()
    expect(args.p_state._ts).toBeUndefined()
    expect(args.p_request_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(db.saveBase).toHaveBeenCalledWith('u1', { rev: 1, state: args.p_state })
  })

  it('a 401 from the database is an expired session, not a generic error', async () => {
    session('u1'); pullResult(null, { status: 401, message: 'JWT expired' })
    expect(await sync.syncWithSupabase(S('a'), 'u1')).toEqual({ authExpired: true })
    expect(sb.supabase.rpc).not.toHaveBeenCalled()
  })

  it('concurrent calls share one cycle', async () => {
    session('u1'); pullResult({ state_json: S('a'), rev: 3 })
    db.loadBase.mockResolvedValue({ rev: 3, state: S('a') })
    const [a, b] = await Promise.all([sync.syncWithSupabase(S('a'), 'u1'), sync.syncWithSupabase(S('a'), 'u1')])
    expect(a).toBe(b)
    expect(sb.supabase.from).toHaveBeenCalledTimes(1)
  })
})

describe('classify', () => {
  it.each([
    [{ status: 401 }, 'auth'], [{ code: 'PGRST301' }, 'auth'], [{ message: 'JWT expired' }, 'auth'],
    [{ status: 503 }, 'paused'], [{ message: 'TypeError: Failed to fetch' }, 'offline'], [{ message: 'boom' }, 'error'],
  ])('%j -> %s', async (err, code) => {
    expect(sync.classify(err).code).toBe(code)
  })
})
