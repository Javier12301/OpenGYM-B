import { describe, it, expect, beforeEach, vi } from 'vitest'
import { buildPushPayload, buildPushBody, mergePullIntoS } from './sync.js'

// A realistic local state: two finished workouts, one unfinished (must be excluded
// from buildPushPayload/buildPushBody), routines, bodyweight entries, settings fields
// and a device-local in-progress session.
function makeS() {
  return {
    workouts: [
      { id: 'w1', start: 100, end: 200, entries: [] },
      { id: 'w2', start: 300, end: 400, entries: [] },
      { id: 'w3', start: 500, end: null, entries: [] }, // unfinished, must be excluded
    ],
    routines: [{ id: 'r1', name: 'Push day' }],
    bodyweight: [{ d: '2026-08-20', w: 80 }],
    unit: 'kg',
    restSec: 90,
    week: { mon: 'r1' },
    active: { id: 'w3', start: 500, entries: [] },
  }
}

describe('buildPushBody', () => {
  it('wraps buildPushPayload plus a state_json snapshot and client_updated_at, with no wrapper key', () => {
    const S = makeS()
    const body = buildPushBody(S, 123456)
    const payload = buildPushPayload(S)

    // regression test naming the actual bug: flat top-level keys, no `changes` wrapper
    expect(body).toHaveProperty('workouts')
    expect(body).not.toHaveProperty('changes')

    expect(Object.keys(body).sort()).toEqual(
      [...Object.keys(payload), 'state_json', 'client_updated_at'].sort()
    )
    expect(body.workouts).toEqual(payload.workouts)
    expect(body.routines).toEqual(payload.routines)
    expect(body.bodyweight_logs).toEqual(payload.bodyweight_logs)
    expect(body.user_settings).toEqual(payload.user_settings)
    expect(body.custom_exercises).toEqual(payload.custom_exercises)
    expect(body.exercise_weights).toEqual(payload.exercise_weights)
    expect(body.deleted).toEqual(payload.deleted)
    expect(body.client_updated_at).toBe(123456)
  })

  it('excludes `active` from state_json even though S.active is set', () => {
    const S = makeS()
    const body = buildPushBody(S, 1)
    expect(body.state_json).not.toHaveProperty('active')
    // everything else from S should still be present in the snapshot
    expect(body.state_json.unit).toBe('kg')
    expect(body.state_json.workouts).toEqual(S.workouts)
  })

  it('does not share object references with S and does not mutate S when the body is mutated', () => {
    const S = makeS()
    const body = buildPushBody(S, 1)

    expect(body.state_json).not.toBe(S)
    expect(S.active).toEqual({ id: 'w3', start: 500, entries: [] })

    body.state_json.unit = 'lb'
    body.workouts.push({ id: 'intruder' })
    expect(S.unit).toBe('kg')
    expect(S.workouts.some((w) => w.id === 'intruder')).toBe(false)
  })
})

describe('mergePullIntoS', () => {
  it('returns S unchanged when pullData is null or undefined', () => {
    const S = makeS()
    expect(mergePullIntoS(S, null)).toBe(S)
    expect(mergePullIntoS(S, undefined)).toBe(S)
  })

  it('returns S unchanged when pullData.state_json is null or undefined', () => {
    const S = makeS()
    expect(mergePullIntoS(S, {})).toBe(S)
    expect(mergePullIntoS(S, { state_json: null, server_updated_at: 1 })).toBe(S)
  })

  it('adopts the server state_json snapshot while preserving the local active session', () => {
    const S = makeS()
    const pullData = {
      state_json: {
        workouts: [{ id: 'server-w1', start: 999, end: 1000, entries: [] }],
        routines: [{ id: 'server-r1', name: 'Pull day' }],
        bodyweight: [{ d: '2026-08-25', w: 79 }],
        unit: 'lb',
        restSec: 60,
        week: { tue: 'server-r1' },
      },
      server_updated_at: 999999,
      timestamp: 111,
    }

    const merged = mergePullIntoS(S, pullData)

    expect(merged.workouts).toEqual(pullData.state_json.workouts)
    expect(merged.routines).toEqual(pullData.state_json.routines)
    expect(merged.unit).toBe('lb')
    expect(merged.restSec).toBe(60)
    // the local in-progress session is preserved, never overwritten by the server
    expect(merged.active).toEqual(S.active)
  })

  it('never adopts an active session from the server, even when the server snapshot carries one', () => {
    const S = makeS()
    delete S.active // S.active is undefined
    const pullData = {
      state_json: {
        workouts: [],
        active: { id: 'server-should-not-leak', start: 1 },
      },
    }

    const merged = mergePullIntoS(S, pullData)
    expect(merged.active).toBeUndefined()
  })

  it('does not mutate S or pullData', () => {
    const S = makeS()
    const pullData = {
      state_json: { workouts: [], routines: [] },
      server_updated_at: 1,
    }
    const sBefore = JSON.stringify(S)
    const pullBefore = JSON.stringify(pullData)

    mergePullIntoS(S, pullData)

    expect(JSON.stringify(S)).toBe(sBefore)
    expect(JSON.stringify(pullData)).toBe(pullBefore)
  })
})

// The bug: sync.js used to PUSH before PULL and stamp client_updated_at with Date.now(),
// so a freshly-opened, empty device always looked "newer" than the server and clobbered it.
// These tests exercise syncWithSupabase(S, userId) -- the real entrypoint useStore.js calls --
// end to end, mocking only the network boundary (./supabase.js) and the sync cursor/dirty
// flag storage (./db.js). The module keeps a dedup promise across calls (_syncPromise), so
// each test resets the module registry and re-imports fresh mocks, same pattern as
// wakelock.test.js.
vi.mock('./supabase.js', () => ({
  supabase: { functions: { invoke: vi.fn() } },
  supabaseConfigured: true,
  checkSupabaseHealth: vi.fn(),
}))

vi.mock('./db.js', () => ({
  getLastPulledAt: vi.fn(),
  setLastPulledAt: vi.fn(),
  setDirty: vi.fn(),
  isDirty: vi.fn(),
}))

describe('syncWithSupabase — pull-before-push cycle (data-loss bug guard)', () => {
  let supabaseMod, dbMod, syncWithSupabase

  beforeEach(async () => {
    // resetModules re-imports sync.js (it memoises an in-flight _syncPromise) but does NOT
    // rebuild the hoisted vi.mock factories, so the same invoke() spy is shared by every test
    // here. Without this, one test's calls are still on the record during the next one.
    vi.clearAllMocks()
    vi.resetModules()
    supabaseMod = await import('./supabase.js')
    dbMod = await import('./db.js')
    ;({ syncWithSupabase } = await import('./sync.js'))

    supabaseMod.checkSupabaseHealth.mockResolvedValue('ok')
    dbMod.getLastPulledAt.mockResolvedValue(1000)
    dbMod.setLastPulledAt.mockResolvedValue(undefined)
    dbMod.setDirty.mockResolvedValue(undefined)
    dbMod.isDirty.mockResolvedValue(false)
  })

  const emptyS = (overrides = {}) => ({
    workouts: [], routines: [], bodyweight: [], _ts: 500, ...overrides,
  })
  const localS = (overrides = {}) => ({
    workouts: [{ id: 'w1', start: 1, end: 2, entries: [] }],
    routines: [{ id: 'r1', name: 'A' }],
    bodyweight: [],
    _ts: 777777,
    ...overrides,
  })
  const invokeCallNames = () => supabaseMod.supabase.functions.invoke.mock.calls.map((c) => c[0])
  const invokeCall = (name) =>
    supabaseMod.supabase.functions.invoke.mock.calls.find((c) => c[0] === name)

  it('THE BUG (case 1): an empty device pulls 26 server workouts and never pushes its empty state', async () => {
    const S = emptyS()
    const serverWorkouts = Array.from({ length: 26 }, (_, i) => ({
      id: `sw${i}`, start: i, end: i + 1, entries: [],
    }))
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') {
        return {
          data: { state_json: { workouts: serverWorkouts, routines: [], bodyweight: [] }, server_updated_at: 5000, timestamp: 6000 },
          error: null,
        }
      }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.ok).toBe(true)
    expect(result.merged_S.workouts).toHaveLength(26)
    expect(supabaseMod.supabase.functions.invoke).not.toHaveBeenCalledWith('sync-push', expect.anything())
  })

  it('guard (case 2): an empty device marked dirty still never pushes over server data', async () => {
    dbMod.isDirty.mockResolvedValue(true)
    const S = emptyS()
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') {
        return {
          data: { state_json: { workouts: [{ id: 'x' }], routines: [], bodyweight: [] }, server_updated_at: 999, timestamp: 1000 },
          error: null,
        }
      }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.ok).toBe(true)
    expect(supabaseMod.supabase.functions.invoke).not.toHaveBeenCalledWith('sync-push', expect.anything())
  })

  it('case 3: local data + dirty pushes AFTER the pull, stamped with S._ts, not Date.now()', async () => {
    dbMod.isDirty.mockResolvedValue(true)
    const S = localS({ _ts: 12345 })
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') return { data: { state_json: null, server_updated_at: 1, timestamp: 8888 }, error: null }
      if (name === 'sync-push') return { data: { ok: true, written: 1 }, error: null }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.ok).toBe(true)
    const pushCall = invokeCall('sync-push')
    expect(pushCall).toBeTruthy()
    expect(pushCall[1].body.client_updated_at).toBe(12345)
    const order = invokeCallNames()
    expect(order.indexOf('sync-pull')).toBeLessThan(order.indexOf('sync-push'))
    // case 8: the cursor advances to the pull's own timestamp after a successful cycle
    expect(dbMod.setLastPulledAt).toHaveBeenCalledWith(8888)
  })

  it('case 3b: a dirty, newer-than-server local state wins over a stale pull and still pushes', async () => {
    dbMod.isDirty.mockResolvedValue(true)
    const S = localS({ _ts: 100000 })
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') {
        return {
          data: { state_json: { workouts: [{ id: 'stale-server' }], routines: [], bodyweight: [] }, server_updated_at: 500, timestamp: 999 },
          error: null,
        }
      }
      if (name === 'sync-push') return { data: { ok: true, written: 1 }, error: null }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.ok).toBe(true)
    expect(result.merged_S.workouts).toEqual(S.workouts)
    expect(invokeCall('sync-push')).toBeTruthy()
  })

  it('case 4: local data, not dirty, no news from the server -> no push happens', async () => {
    dbMod.isDirty.mockResolvedValue(false)
    const S = localS()
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') return { data: { state_json: null, server_updated_at: 1, timestamp: 42 }, error: null }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.ok).toBe(true)
    expect(supabaseMod.supabase.functions.invoke).not.toHaveBeenCalledWith('sync-push', expect.anything())
  })

  it('case 5: a 409 on push means the server wins, without silently clearing the dirty flag', async () => {
    dbMod.isDirty.mockResolvedValue(true)
    const S = localS()
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') return { data: { state_json: null, server_updated_at: 1, timestamp: 55 }, error: null }
      if (name === 'sync-push') return { data: null, error: { context: { status: 409 }, message: 'conflict' } }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.error).toBeUndefined()
    const order = invokeCallNames()
    expect(order[0]).toBe('sync-pull')
    expect(order[1]).toBe('sync-push')
    expect(dbMod.setDirty).not.toHaveBeenCalledWith(false)
  })

  it('case 6: a non-409 push failure re-marks dirty so the next cycle retries', async () => {
    dbMod.isDirty.mockResolvedValue(true)
    const S = localS()
    supabaseMod.supabase.functions.invoke.mockImplementation(async (name) => {
      if (name === 'sync-pull') return { data: { state_json: null, server_updated_at: 1, timestamp: 55 }, error: null }
      if (name === 'sync-push') return { data: null, error: { context: { status: 500 }, message: 'boom' } }
      throw new Error(`unexpected invoke: ${name}`)
    })

    const result = await syncWithSupabase(S, 'user1')

    expect(result.error).toBeTruthy()
    const dirtyCalls = dbMod.setDirty.mock.calls.map((c) => c[0])
    expect(dirtyCalls[dirtyCalls.length - 1]).toBe(true)
  })
})
