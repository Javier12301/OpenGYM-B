// The real client sync code (frontend/src/lib/sync-engine.js + sync-transport.js) driving two
// simulated devices of one synthetic account against the local stack.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { URL, ANON, newUser, rest } from './helpers.mjs'
import { syntheticState, v1PushBody, invoke } from './sync-fixtures.mjs'
import { runSyncCycle, rebaseEdits } from '../../frontend/src/lib/sync-engine.js'
import { supabaseTransport } from '../../frontend/src/lib/sync-transport.js'
import { hasUnsynced } from '../../frontend/src/lib/sync-merge.js'

const req = createRequire(new globalThis.URL('../../frontend/package.json', import.meta.url))
const { createClient } = await import(pathToFileURL(req.resolve('@supabase/supabase-js')).href)

function device(user, { legacyDirty = false } = {}) {
  const client = createClient(URL, ANON, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${user.token}` } },
  })
  const d = {
    S: null, base: null,
    async sync() {
      const snapshot = structuredClone(d.S)
      const r = await runSyncCycle({
        local: snapshot,
        transport: supabaseTransport(client, user.id),
        store: { loadBase: async () => d.base, legacyDirty: async () => legacyDirty },
        newRequestId: randomUUID,
      })
      // As the app does: apply the result, then keep the base it belongs to.
      if (r.ok) { d.S = { ...rebaseEdits(snapshot, d.S, r.state).state, active: d.S.active }; d.base = structuredClone(r.base) }
      return r
    },
  }
  return d
}
const wids = S => S.workouts.map(w => w.id).sort()
const order = S => S.workouts.map(w => w.id)
const server = async u => (await rest(u.token, `user_state?user_id=eq.${u.id}&select=state_json,rev,protocol`)).body[0]

test('two devices, offline edits on both, a deletion: everything converges with nothing lost', async () => {
  const u = await newUser('2dev')
  const phone = device(u); const tablet = device(u)
  phone.S = syntheticState()
  assert.ok((await phone.sync()).ok)
  tablet.S = { lang: 'es', workouts: [], routines: [], bodyweight: [] }
  await tablet.sync()                                            // fresh device adopts the account
  assert.deepEqual(wids(tablet.S), wids(phone.S))

  const original = phone.S.workouts[0].id
  phone.S.workouts.push({ id: 'phone-new', d: '2026-11-30', entries: [] })
  tablet.S.workouts.push({ id: 'tablet-new', d: '2026-11-30', entries: [] })
  tablet.S.workouts = tablet.S.workouts.filter(w => w.id !== original)   // tablet deletes one
  await phone.sync(); await tablet.sync(); await phone.sync()

  assert.deepEqual(wids(phone.S), ['phone-new', 'tablet-new'])
  assert.deepEqual(wids(tablet.S), ['phone-new', 'tablet-new'])
  const st = await server(u)
  assert.deepEqual(wids(st.state_json), ['phone-new', 'tablet-new'])
  assert.equal(st.protocol, 2)
  assert.equal(hasUnsynced(phone.S, phone.base.state), false)
})

test('an edit made during a sync survives and goes up on the next cycle', async () => {
  const u = await newUser('during')
  const phone = device(u)
  phone.S = syntheticState()
  const p = phone.sync()
  phone.S = { ...phone.S, workouts: [...phone.S.workouts, { id: 'mid-sync', entries: [] }] }
  await p
  assert.ok(phone.S.workouts.some(w => w.id === 'mid-sync'))
  assert.equal(hasUnsynced(phone.S, phone.base.state), true)
  await phone.sync()
  assert.ok((await server(u)).state_json.workouts.some(w => w.id === 'mid-sync'))
})

test('an old APK writing in between is merged by the new app, then locked out', async () => {
  const u = await newUser('mixed')
  const phone = device(u)
  phone.S = syntheticState()
  // The friend's old APK writes first (protocol 1 account): its workout must survive.
  const legacy = syntheticState(); legacy.workouts[0].id = 'from-old-apk'
  await invoke('sync-push', u.token, v1PushBody(legacy, Date.now()))
  phone.base = null
  const fresh = device(u, { legacyDirty: true }); fresh.S = phone.S
  await fresh.sync()
  assert.ok(fresh.S.workouts.some(w => w.id === 'from-old-apk'))
  assert.equal((await server(u)).protocol, 2)
  // From now on the old APK is refused instead of overwriting.
  const again = await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now() + 9e6))
  assert.equal(again.status, 409)
  assert.ok((await server(u)).state_json.workouts.some(w => w.id === 'from-old-apk'))
})

test('an expired token stops the cycle without touching anything', async () => {
  const u = await newUser('expired')
  const d = device({ ...u, token: ANON })                          // anon key: no user in the JWT
  d.S = syntheticState()
  const r = await d.sync()
  assert.ok(r.authExpired || r.error, JSON.stringify(r))
  assert.equal(d.base, null)
})

test('two devices that each added a workout end with the same order and stop pushing', async () => {
  const u = await newUser('order')
  const phone = device(u); const tablet = device(u)
  phone.S = syntheticState(); await phone.sync()
  tablet.S = { lang: 'es', workouts: [], routines: [], bodyweight: [] }; await tablet.sync()
  phone.S.workouts.push({ id: 'p', entries: [] }); tablet.S.workouts.push({ id: 't', entries: [] })
  await phone.sync(); await tablet.sync(); await phone.sync()
  const rev = (await server(u)).rev
  for (let i = 0; i < 4; i++) { await phone.sync(); await tablet.sync() }
  assert.equal((await server(u)).rev, rev)
  assert.deepEqual(order(phone.S), order(tablet.S))
})
