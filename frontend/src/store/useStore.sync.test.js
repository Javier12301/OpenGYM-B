// Store-level sync and sign-out behaviour (audit loss paths 1 and 3, SYNC-06). The network and
// native layers are faked; the store itself is the real one.
import { describe, it, expect, beforeEach, vi } from 'vitest'

const mem = new Map()
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)),
  removeItem: k => mem.delete(k), clear: () => mem.clear(),
}
globalThis.document = { addEventListener: () => {}, visibilityState: 'visible' }

const calls = []
vi.mock('../lib/mobile.js', () => ({
  MOBILE: true,
  nativeLoad: vi.fn(async () => null),
  nativeSave: vi.fn(async () => { calls.push(['nativeSave']) }),
  syncReminder: vi.fn(),
  saveSignOutBackup: vi.fn(async S => { calls.push(['backup', S.workouts.length]); return true }),
}))
vi.mock('../lib/supabase.js', () => ({
  supabase: {}, supabaseConfigured: true, getSession: vi.fn(async () => null),
  supabaseSignOut: vi.fn(async () => { calls.push(['signout']) }),
}))
vi.mock('../lib/sync.js', () => ({ syncWithSupabase: vi.fn() }))
vi.mock('../lib/db.js', () => ({ setDirty: vi.fn(async () => {}), saveBase: vi.fn(async (_u, b) => { calls.push(['saveBase', b.rev, JSON.parse(JSON.stringify(b))]) }), resetDB: vi.fn(async () => { calls.push(['resetDB']) }) }))
vi.mock('./useUI.js', () => ({ useUI: { getState: () => ({ toast: m => calls.push(['toast', m]) }) } }))

let useStore, sync
const user = { id: 'u1', email: 'a@example.test' }
const W = (...ids) => ids.map(id => ({ id, d: '2026-11-20', entries: [] }))

beforeEach(async () => {
  vi.resetModules(); mem.clear(); calls.length = 0
  ;({ useStore } = await import('./useStore.js'))
  sync = await import('../lib/sync.js')
  useStore.getState().setUser(user)
  useStore.getState().replaceState({ ...useStore.getState().S, workouts: W('a') })
})

describe('applying sync results', () => {
  it('LOSS PATH 1: on mobile the merged result is applied to the device state', async () => {
    sync.syncWithSupabase.mockResolvedValue({ ok: true, state: { workouts: W('a', 'from-server') }, base: { rev: 2, state: { workouts: W('a', 'from-server') } }, conflicts: [] })
    await useStore.getState().pushState()
    expect(useStore.getState().S.workouts.map(w => w.id)).toEqual(['a', 'from-server'])
  })

  it('LOSS PATH 5: keys missing from the server state come back from the defaults', async () => {
    sync.syncWithSupabase.mockResolvedValue({ ok: true, state: { workouts: W('a') }, base: { rev: 1, state: { workouts: W('a') } }, conflicts: [] })
    await useStore.getState().pushState()
    const S = useStore.getState().S
    expect(S.routines).toEqual([]); expect(S.unit).toBe('kg'); expect(S.reminder).toBeTruthy()
  })

  it('an edit made while the cycle ran is kept and the next push is scheduled', async () => {
    let resolve
    sync.syncWithSupabase.mockImplementation(() => new Promise(r => { resolve = r }))
    const p = useStore.getState().pushState()
    useStore.getState().update(S => { S.workouts.push(...W('typed-meanwhile')) }, false)
    resolve({ ok: true, state: { workouts: W('a') }, base: { rev: 1, state: { workouts: W('a') } }, conflicts: [] })
    await p
    expect(useStore.getState().S.workouts.map(w => w.id)).toEqual(['a', 'typed-meanwhile'])
  })

  it('SYNC-06: an expired session leaves the data alone and tells the user once', async () => {
    sync.syncWithSupabase.mockResolvedValue({ authExpired: true })
    await useStore.getState().pushState(); await useStore.getState().pushState()
    expect(useStore.getState().S.workouts.map(w => w.id)).toEqual(['a'])
    expect(useStore.getState().syncIssue).toBe('auth')
    expect(calls.filter(c => c[0] === 'toast')).toHaveLength(1)
  })

  it('a cycle that finishes after sign-out does not write its result back', async () => {
    let resolve
    sync.syncWithSupabase.mockImplementation(() => new Promise(r => { resolve = r }))
    const p = useStore.getState().pushState()
    await useStore.getState().signOut()
    resolve({ ok: true, state: { workouts: W('a', 'late') }, base: { rev: 1, state: {} }, conflicts: [] })
    await p
    expect(useStore.getState().S.workouts).toEqual([])
  })
})

describe('cycles and the base (Codex review)', () => {
  it('a sync requested while one runs waits and runs again with the newest state', async () => {
    const seen = []
    let release
    sync.syncWithSupabase.mockImplementation(S => {
      seen.push(S.workouts.map(w => w.id))
      if (seen.length === 1) return new Promise(r => { release = () => r({ ok: true, state: { workouts: W('a') }, base: { rev: 1, state: { workouts: W('a') } }, conflicts: [] }) })
      return Promise.resolve({ ok: true, state: S, base: { rev: 2, state: S }, conflicts: [] })
    })
    const first = useStore.getState().pushState()
    useStore.getState().update(S => { S.workouts.push(...W('during')) }, false)
    const second = useStore.getState().pushState()
    await new Promise(r => setTimeout(r, 0))
    expect(seen).toHaveLength(1)                              // not started while the first runs
    release(); await first; await second
    expect(seen).toEqual([['a'], ['a', 'during']])
    expect(useStore.getState().S.workouts.map(w => w.id)).toEqual(['a', 'during'])
  })

  it('the base is saved only after the state it describes is on disk', async () => {
    sync.syncWithSupabase.mockResolvedValue({ ok: true, state: { workouts: W('a', 'b') }, base: { rev: 7, state: { workouts: W('a', 'b') } }, conflicts: [] })
    await useStore.getState().pushState()
    const order = calls.map(c => c[0]).filter(k => k === 'nativeSave' || k === 'saveBase')
    expect(order).toEqual(['nativeSave', 'saveBase'])
  })

  it('importing or resetting starts a new copy of the data (new _sid); editing keeps it', () => {
    const sid = useStore.getState().S._sid
    expect(sid).toBeTruthy()
    useStore.getState().update(S => { S.unit = 'lb' }, false)
    expect(useStore.getState().S._sid).toBe(sid)
    useStore.getState().replaceState({ ...useStore.getState().S })
    expect(useStore.getState().S._sid).not.toBe(sid)
  })
})

describe('safe sign-out (LOSS PATH 3)', () => {
  it('reports pending changes when the final sync cannot run', async () => {
    sync.syncWithSupabase.mockResolvedValue({ offline: true })
    expect(await useStore.getState().checkBeforeSignOut()).toEqual({ pending: true, reason: 'offline' })
  })

  it('reports nothing pending after a successful final sync', async () => {
    const S = useStore.getState().S
    sync.syncWithSupabase.mockResolvedValue({ ok: true, state: S, base: { rev: 1, state: S }, conflicts: [] })
    expect(await useStore.getState().checkBeforeSignOut()).toEqual({ pending: false })
  })

  it('a hanging sync is reported as a timeout instead of blocking forever', async () => {
    sync.syncWithSupabase.mockImplementation(() => new Promise(() => {}))
    expect(await useStore.getState().checkBeforeSignOut(20)).toEqual({ pending: true, reason: 'timeout' })
  })

  it('signing out always saves a full copy before anything is cleared', async () => {
    await useStore.getState().signOut()
    expect(calls.map(c => c[0]).slice(0, 2)).toEqual(['backup', 'signout'])
    expect(calls[0][1]).toBe(1)                               // the workout was in the copy
    expect(calls.some(c => c[0] === 'resetDB')).toBe(true)    // sync base cleared with the session
    expect(useStore.getState().user).toBe(null)
  })
})

// Found on the owner's phone (2026-12-02): an account kept in gym_user with no cloud session
// showed "sync active" for months while nothing was pushed.
describe('boot with an account but no cloud session', () => {
  it('marks the session as expired and keeps the data and the account', async () => {
    await useStore.getState().boot()
    const st = useStore.getState()
    expect(st.syncIssue).toBe('auth')
    expect(st.user && st.user.id).toBe('u1')
    expect(st.S.workouts.map(w => w.id)).toEqual(['a'])
  })
})

// Found on the owner's phone (2026-12-02): migratePlans adds `key` to routine exercises in place,
// and the merged result shares those objects with the base. The saved base then differed from the
// server, every cycle read the server as "edited there", deleted routines came back and the
// device pushed in a loop.
describe('the saved base is exactly what the server holds', () => {
  it('normalising the applied state does not leak into the base', async () => {
    const R = [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 3, reps: 8 }] }]
    const server = { workouts: W('a'), routines: R }
    sync.syncWithSupabase.mockResolvedValue({ ok: true, state: server, base: { rev: 3, state: server }, conflicts: [] })
    await useStore.getState().pushState()
    expect(useStore.getState().S.routines[0].ex[0].key).toBeTruthy()      // the app still gets its keys
    const saved = calls.find(c => c[0] === 'saveBase')[2]
    expect(saved.state.routines[0].ex[0].key).toBeUndefined()               // the base stays the server's
  })
})
