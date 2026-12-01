// Sync v2 server contract (migrations/005_sync_v2.sql) against the local stack, plus the
// transition rules that keep old APKs from overwriting a v2 account. Synthetic data only.
// Run: supabase start && supabase functions serve && npm run test:db (from frontend/)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { newUser, rest } from './helpers.mjs'
import { syntheticState, v1PushBody, invoke } from './sync-fixtures.mjs'

const push = (u, state, baseRev, requestId = randomUUID()) =>
  rest(u.token, 'rpc/push_state', { method: 'POST', body: { p_state: state, p_base_rev: baseRev, p_request_id: requestId } })
const row = async u => (await rest(u.token, `user_state?user_id=eq.${u.id}&select=state_json,rev,protocol`)).body[0]

test('first v2 push from rev 0 is accepted and marks the account as protocol 2', async () => {
  const u = await newUser('v2first')
  const S = syntheticState()
  const r = await push(u, S, 0)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { status: 'ok', rev: 1 })
  const st = await row(u)
  assert.equal(st.rev, 1); assert.equal(st.protocol, 2)
  assert.equal(st.state_json.workouts[0].id, S.workouts[0].id)
})

test('first v2 push also works when the account has no user_state row (production sign-up)', async () => {
  const u = await newUser('v2norow')
  // Production's handle_new_user does not create the row; emulate that.
  const del = await rest(u.token, `user_state?user_id=eq.${u.id}`, { method: 'DELETE' })
  assert.ok(del.status < 300, JSON.stringify(del.body))
  assert.equal(await row(u), undefined)
  const r = await push(u, syntheticState(), 0)
  assert.deepEqual(r.body, { status: 'ok', rev: 1 })
})

test('a push from a stale rev is a conflict carrying the current state, and writes nothing', async () => {
  const u = await newUser('v2stale')
  const A = syntheticState(); A.routines[0].name = 'device A'
  const B = syntheticState(); B.routines[0].name = 'device B'
  await push(u, A, 0)
  const r = await push(u, B, 0)
  assert.equal(r.body.status, 'conflict')
  assert.equal(r.body.rev, 1)
  assert.equal(r.body.state.routines[0].name, 'device A')
  assert.equal((await row(u)).state_json.routines[0].name, 'device A')
})

test('concurrent pushes from the same rev: exactly one wins', async () => {
  const u = await newUser('v2race')
  await push(u, syntheticState(), 0)
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => {
    const S = syntheticState(); S.routines[0].name = `racer ${i}`
    return push(u, S, 1)
  }))
  const ok = results.filter(r => r.body.status === 'ok')
  assert.equal(ok.length, 1, JSON.stringify(results.map(r => r.body.status)))
  assert.equal(ok[0].body.rev, 2)
  assert.equal(results.filter(r => r.body.status === 'conflict').length, 7)
  assert.equal((await row(u)).rev, 2)
})

test('retrying the same request id is not applied twice', async () => {
  const u = await newUser('v2retry')
  const id = randomUUID()
  const S = syntheticState()
  const first = await push(u, S, 0, id)
  // The response was "lost"; the client retries the very same request.
  const again = await push(u, S, 0, id)
  assert.equal(first.body.rev, 1)
  assert.deepEqual(again.body, { status: 'ok', rev: 1, replayed: true })
  assert.equal((await row(u)).rev, 1)
})

test('a user cannot push into, or read, another user\'s state', async () => {
  const a = await newUser('v2a'); const b = await newUser('v2b')
  await push(a, syntheticState(), 0)
  await push(b, { lang: 'b-only' }, 0)
  assert.equal((await row(a)).state_json.lang, 'es')
  const peek = await rest(b.token, `user_state?user_id=eq.${a.id}&select=rev`)
  assert.deepEqual(peek.body, [])
})

test('anonymous callers cannot use push_state', async () => {
  const r = await rest(null, 'rpc/push_state', { method: 'POST', body: { p_state: {}, p_base_rev: 0, p_request_id: randomUUID() } })
  assert.ok(r.status === 401 || r.status === 403 || r.status === 404, `${r.status} ${JSON.stringify(r.body)}`)
})

// ── Transition: old APKs (v1 Edge Function) ──────────────────────

test('protocol 1 account: a legacy push still saves, and bumps rev so v2 notices it', async () => {
  const u = await newUser('v1bump')
  const S = syntheticState()
  await invoke('sync-push', u.token, v1PushBody(S, Date.now()))   // known 500, state saved anyway
  const st = await row(u)
  assert.equal(st.protocol, 1)
  assert.equal(st.state_json.workouts[0].id, S.workouts[0].id)
  assert.ok(st.rev >= 1, `legacy write left rev at ${st.rev}`)
  // A v2 client that read the account before that legacy write cannot erase it.
  const r = await push(u, syntheticState(), 0)
  assert.equal(r.body.status, 'conflict')
  assert.equal(r.body.state.workouts[0].id, S.workouts[0].id)
})

test('protocol 2 account: a legacy push is refused and overwrites nothing', async () => {
  const u = await newUser('v1refused')
  const V2 = syntheticState(); V2.routines[0].name = 'written by v2'
  await push(u, V2, 0)
  const legacy = syntheticState(); legacy.routines[0].name = 'old APK'
  const res = await invoke('sync-push', u.token, v1PushBody(legacy, Date.now() + 3_600_000))
  assert.ok(res.status >= 400, `legacy push accepted: ${res.status}`)
  const st = await row(u)
  assert.equal(st.state_json.routines[0].name, 'written by v2')
  assert.equal(st.rev, 1)
})

test('protocol 2 account: the legacy function answers 409 upgrade_required (no retry storm)', async () => {
  const u = await newUser('v1upgrade')
  await push(u, syntheticState(), 0)
  const res = await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now()))
  assert.equal(res.status, 409, res.text)
  assert.equal(res.json?.error, 'upgrade_required')
})

test('direct table writes cannot bypass the revision on a v2 account', async () => {
  const u = await newUser('v2direct')
  await push(u, syntheticState(), 0)
  const r = await rest(u.token, `user_state?user_id=eq.${u.id}`, { method: 'PATCH', body: { state_json: { lang: 'x' } } })
  assert.ok(r.status >= 400, `${r.status}`)
  const back = await rest(u.token, `user_state?user_id=eq.${u.id}`, { method: 'PATCH', body: { rev: 0 } })
  assert.ok(back.status >= 400, `rev rewound: ${back.status}`)
  assert.equal((await row(u)).rev, 1)
})
