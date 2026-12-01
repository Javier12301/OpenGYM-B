// Characterises the CURRENT (v1) sync-push/sync-pull protocol against the local stack, with a
// synthetic state shaped exactly like the app's (ids from uid(), entry.id = exercise id).
// These tests pin today's behaviour so the v2 work can prove it keeps old APKs working.
// Run: supabase start && supabase functions serve && node --test supabase/tests/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newUser, rest } from './helpers.mjs'

import { syntheticState, v1PushBody, invoke } from './sync-fixtures.mjs'

test('v1 push of a real-shaped state: user_state is saved but the response is 500', async () => {
  const u = await newUser('sync')
  const S = syntheticState()
  const res = await invoke('sync-push', u.token, v1PushBody(S, Date.now()))
  // Characterisation of the bug: the normalized upserts reject uid() ids (not UUIDs)...
  assert.equal(res.status, 500, `expected the known 500, got ${res.status} ${res.text}`)
  // ...yet the snapshot write at the end still lands, so the data itself is not lost.
  const st = await rest(u.token, `user_state?user_id=eq.${u.id}&select=state_json`)
  assert.equal(st.body[0].state_json.workouts[0].id, S.workouts[0].id)
  // And nothing reached the normalized tables.
  const w = await rest(u.token, 'workouts?select=id')
  assert.equal(w.body.length, 0)
})

test('v1 pull returns the snapshot written by push', async () => {
  const u = await newUser('pull')
  const S = syntheticState()
  await invoke('sync-push', u.token, v1PushBody(S, Date.now()))
  const res = await invoke('sync-pull', u.token, { lastPulledAt: 0 })
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.state_json.routines[0].name, S.routines[0].name)
  assert.ok(res.json.server_updated_at > 0)
})

test('v1 conflict check is clock-based: an older client_updated_at gets 409', async () => {
  const u = await newUser('clock')
  await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now()))
  const stale = await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now() - 60_000))
  assert.equal(stale.status, 409)
  // ...and a client whose clock runs ahead overwrites whatever is there: the skew problem.
  const ahead = syntheticState(); ahead.routines[0].name = 'from a phone with a fast clock'
  await invoke('sync-push', u.token, v1PushBody(ahead, Date.now() + 3_600_000))
  const pulled = await invoke('sync-pull', u.token, { lastPulledAt: 0 })
  assert.equal(pulled.json.state_json.routines[0].name, 'from a phone with a fast clock')
})
