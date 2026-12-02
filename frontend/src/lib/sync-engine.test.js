// The sync v2 cycle against an in-memory server that implements the same contract as
// migrations/005_sync_v2.sql (compare-and-set on rev). Each "loss path" from the audit
// (docs/OPENGYM_B_IMPLEMENTATION.md §1.3) has a test here.
import { describe, it, expect, vi } from 'vitest'
import { runSyncCycle, rebaseEdits, MAX_PUSH_ATTEMPTS } from './sync-engine.js'
import { hasUnsynced } from './sync-merge.js'

function fakeServer(state = {}, rev = 0) {
  const srv = {
    state, rev, pushes: 0,
    transport: {
      pull: vi.fn(async () => ({ state: structuredClone(srv.state), rev: srv.rev })),
      push: vi.fn(async (s, baseRev) => {
        srv.pushes++
        if (baseRev !== srv.rev) return { status: 'conflict', rev: srv.rev, state: structuredClone(srv.state) }
        srv.state = structuredClone(s); srv.rev++
        return { status: 'ok', rev: srv.rev }
      }),
    },
  }
  return srv
}
function device(base = null, legacyDirty = false) {
  const d = {
    base,
    store: {
      loadBase: async () => d.base && structuredClone(d.base),
      legacyDirty: async () => legacyDirty,
    },
  }
  return d
}
let n = 0
// Like the store: the base is saved once the result has been applied.
const cycle = async (local, srv, dev) => {
  const r = await runSyncCycle({ local, transport: srv.transport, store: dev.store, newRequestId: () => `req-${n++}` })
  if (r.ok) dev.base = structuredClone(r.base)
  return r
}
const S = (...ids) => ({ lang: 'es', workouts: ids.map(id => ({ id })), routines: [], bodyweight: [] })
const ids = s => s.workouts.map(w => w.id).sort()

describe('sync v2 cycle', () => {
  it('first sync of a device with data onto an empty account uploads it', async () => {
    const srv = fakeServer(); const dev = device()
    const r = await cycle(S('a', 'b'), srv, dev)
    expect(r.ok && r.pushed).toBe(true)
    expect(ids(srv.state)).toEqual(['a', 'b'])
    expect(dev.base.rev).toBe(1)
  })

  it('a fresh (empty) device adopts the account and never pushes over it', async () => {
    const srv = fakeServer(S('a', 'b'), 4); const dev = device()
    const r = await cycle({ lang: 'en', workouts: [], routines: [], bodyweight: [] }, srv, dev)
    expect(ids(r.state)).toEqual(['a', 'b'])
    expect(srv.pushes).toBe(0)
  })

  it('two devices adding workouts concurrently: both workouts end up everywhere', async () => {
    const srv = fakeServer(S('a'), 1)
    const A = device({ rev: 1, state: S('a') }); const B = device({ rev: 1, state: S('a') })
    await cycle(S('a', 'fromA'), srv, A)
    const rb = await cycle(S('a', 'fromB'), srv, B)
    expect(ids(srv.state)).toEqual(['a', 'fromA', 'fromB'])
    expect(ids(rb.state)).toEqual(['a', 'fromA', 'fromB'])
    const ra = await cycle(S('a', 'fromA'), srv, A)          // A catches up
    expect(ids(ra.state)).toEqual(['a', 'fromA', 'fromB'])
  })

  it('a deletion on one device propagates instead of being resurrected by the other', async () => {
    const srv = fakeServer(S('a', 'b'), 1)
    const A = device({ rev: 1, state: S('a', 'b') }); const B = device({ rev: 1, state: S('a', 'b') })
    await cycle(S('b'), srv, A)                               // A deletes "a"
    const rb = await cycle(S('a', 'b'), srv, B)               // B has no local changes
    expect(ids(rb.state)).toEqual(['b'])
    expect(ids(srv.state)).toEqual(['b'])
  })

  it('LOSS PATH 2: an edit made while a sync is running is not marked as synced', async () => {
    const srv = fakeServer(); const dev = device()
    const snapshot = S('a')
    const r = await cycle(snapshot, srv, dev)
    const editedMeanwhile = S('a', 'during-sync')
    const kept = rebaseEdits(snapshot, editedMeanwhile, r.state).state
    expect(ids(kept)).toEqual(['a', 'during-sync'])
    expect(hasUnsynced(kept, dev.base.state)).toBe(true)      // the next cycle will push it
    await cycle(kept, srv, dev)
    expect(ids(srv.state)).toEqual(['a', 'during-sync'])
  })

  it('LOSS PATH 4: a phone with a fast clock cannot overwrite newer data from another device', async () => {
    const srv = fakeServer(S('a'), 1)
    const fast = device({ rev: 1, state: S('a') }); const other = device({ rev: 1, state: S('a') })
    await cycle(S('a', 'other'), srv, other)
    const local = { ...S('a', 'fast'), _ts: Date.now() + 365 * 864e5 }
    await cycle(local, srv, fast)
    expect(ids(srv.state)).toEqual(['a', 'fast', 'other'])
  })

  it('SYNC-06: an expired session stops the cycle, changes nothing and keeps the edits unsynced', async () => {
    const srv = fakeServer(S('a'), 1); const dev = device({ rev: 1, state: S('a') })
    srv.transport.pull.mockRejectedValueOnce(Object.assign(new Error('401'), { code: 'auth' }))
    const r = await cycle(S('a', 'pending'), srv, dev)
    expect(r).toEqual({ authExpired: true })
    expect(srv.pushes).toBe(0)
    expect(dev.base.rev).toBe(1)
    expect(hasUnsynced(S('a', 'pending'), dev.base.state)).toBe(true)
  })

  it('offline: nothing changes', async () => {
    const srv = fakeServer(S('a'), 1); const dev = device({ rev: 1, state: S('a') })
    srv.transport.pull.mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { code: 'offline' }))
    expect(await cycle(S('a', 'x'), srv, dev)).toEqual({ offline: true })
    expect(ids(srv.state)).toEqual(['a'])
  })

  it('a lost race retries from the server state and gives up after a bounded number of tries', async () => {
    const srv = fakeServer(S('a'), 1); const dev = device({ rev: 1, state: S('a') })
    // Another device keeps writing between our pull and our push.
    srv.transport.push.mockImplementation(async () => { srv.rev++; srv.state = S('a', 'w' + srv.rev); return { status: 'conflict', rev: srv.rev, state: srv.state } })
    const r = await cycle(S('a', 'mine'), srv, dev)
    expect(r).toEqual({ error: 'too_many_conflicts' })
    expect(srv.transport.push).toHaveBeenCalledTimes(MAX_PUSH_ATTEMPTS)
    expect(dev.base.rev).toBe(1)                               // nothing was confirmed
  })

  it('first v2 sync of a device with unsent v1 edits merges instead of discarding either side', async () => {
    const srv = fakeServer(S('a', 'server'), 3); const dev = device(null, true)
    const r = await cycle(S('a', 'device'), srv, dev)
    expect(ids(r.state)).toEqual(['a', 'device', 'server'])
    expect(ids(srv.state)).toEqual(['a', 'device', 'server'])
  })

  it('first v2 sync of a device with nothing unsent adopts the account (no stale overwrite)', async () => {
    const srv = fakeServer(S('a', 'newer'), 3); const dev = device(null, false)
    const r = await cycle(S('a'), srv, dev)
    expect(ids(r.state)).toEqual(['a', 'newer'])
    expect(srv.pushes).toBe(0)
  })

  it('a device that lost its local data does not wipe the account, even with a stale base', async () => {
    // Cleared storage = a new copy of the data (new _sid) next to the old base.
    const srv = fakeServer(S('a', 'b'), 2); const dev = device({ rev: 2, state: S('a', 'b'), sid: 'old' }, true)
    const r = await cycle({ lang: 'es', workouts: [], routines: [], bodyweight: [], _sid: 'fresh' }, srv, dev)
    expect(ids(srv.state)).toEqual(['a', 'b'])
    expect(ids(r.state)).toEqual(['a', 'b'])
    expect(srv.pushes).toBe(0)
  })

  it('device-only fields (the running workout) never leave the device', async () => {
    const srv = fakeServer(); const dev = device()
    await cycle({ ...S('a'), active: { start: 1 }, _conflicts: [{}] }, srv, dev)
    expect(srv.state.active).toBeUndefined()
    expect(srv.state._conflicts).toBeUndefined()
  })

  it('deleting the last workout on purpose is a real deletion, not mistaken for lost storage', async () => {
    const srv = fakeServer(S('only'), 1); const dev = device({ rev: 1, state: S('only'), sid: 's1' })
    await cycle({ ...S(), _sid: 's1' }, srv, dev)
    expect(ids(srv.state)).toEqual([])
  })

  it('a new copy with only custom exercises keeps them when joining an account with data', async () => {
    const srv = fakeServer({ ...S('a'), customEx: [{ id: 'c0' }] }, 3); const dev = device()
    const r = await cycle({ ...S(), customEx: [{ id: 'mine' }], _sid: 'x' }, srv, dev)
    expect(r.state.customEx.map(c => c.id)).toEqual(['c0', 'mine'])
    expect(srv.state.customEx.map(c => c.id)).toEqual(['c0', 'mine'])
    expect(ids(srv.state)).toEqual(['a'])
  })

  it("a fresh copy's empty starter plan is not added to an account that has plans", async () => {
    const plans = [{ id: 'p1', name: 'PPL', week: { mon: 'r1' } }]
    const srv = fakeServer({ ...S('a'), plans, activePlanId: 'p1' }, 2); const dev = device()
    const r = await cycle({ ...S(), plans: [{ id: 'fresh', name: 'My plan', week: {} }], activePlanId: 'fresh', _sid: 'x' }, srv, dev)
    expect(r.state.plans.map(p => p.id)).toEqual(['p1'])
    expect(r.state.activePlanId).toBe('p1')
    expect(srv.pushes).toBe(0)
  })

  it('two devices each adding a workout converge, then stay quiet (no push churn)', async () => {
    const srv = fakeServer(S('old'), 1)
    const A = device({ rev: 1, state: S('old') }); const B = device({ rev: 1, state: S('old') })
    let a = (await cycle(S('old', 'a'), srv, A)).state
    let b = (await cycle(S('old', 'b'), srv, B)).state
    a = (await cycle(a, srv, A)).state
    const before = srv.pushes
    for (let i = 0; i < 6; i++) { a = (await cycle(a, srv, A)).state; b = (await cycle(b, srv, B)).state }
    expect(srv.pushes).toBe(before)
    expect(a.workouts.map(w => w.id)).toEqual(b.workouts.map(w => w.id))
  })
})
