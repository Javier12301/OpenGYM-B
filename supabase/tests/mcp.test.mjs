// The MCP server (supabase/functions/mcp + migrations/006_mcp.sql) against the local stack, with
// real OAuth tokens issued by Supabase Auth's OAuth server, the way Claude gets them.
// Needs: supabase start && supabase functions serve (supabase/functions/.env sets
// PUBLIC_SUPABASE_URL=http://127.0.0.1:54321).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { URL, SERVICE, newUser, rest } from './helpers.mjs'
import { syntheticState, v1PushBody, invoke } from './sync-fixtures.mjs'
import { oauthToken, registerClient, authorize, details, decide, claims } from './oauth-flow.mjs'
import { merge3 } from '../../frontend/src/lib/sync-merge.js'

const MCP = `${URL}/functions/v1/mcp`
// The local stack's mcp_write secret (supabase/local-post/99_mcp_secret.sql and
// supabase/functions/.env). Only the function knows it in production.
const SECRET = 'local-only-mcp-write-secret-not-for-production-0001'
const rows = res => (Array.isArray(res.body) ? res.body : [])

async function rpc(token, method, params = {}) {
  const r = await fetch(MCP, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  const text = await r.text()
  if (!r.ok) return { status: r.status, headers: r.headers, body: text }
  const line = text.trim().startsWith('{') ? text : text.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5)).pop()
  return { status: r.status, headers: r.headers, body: JSON.parse(line) }
}

/** Call a tool; returns { isError, data } with the tool's JSON payload parsed. */
async function call(token, name, args = {}) {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  assert.equal(r.status, 200, `tools/call ${name}: ${r.status} ${typeof r.body === 'string' ? r.body : JSON.stringify(r.body)}`)
  assert.ok(r.body.result, `tools/call ${name}: ${JSON.stringify(r.body)}`)
  return { isError: !!r.body.result.isError, data: JSON.parse(r.body.result.content[0].text) }
}

async function setFlag(userId, on) {
  const r = await fetch(`${URL}/rest/v1/user_flags`, {
    method: 'POST',
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ user_id: userId, mcp_enabled: on })
  })
  assert.ok(r.ok, `flag: ${r.status} ${await r.text()}`)
}

const push = (token, user, state, baseRev, requestId = randomUUID()) =>
  rest(token, 'rpc/push_state', { method: 'POST', body: { p_state: state, p_base_rev: baseRev, p_request_id: requestId, p_user: user } })

const serverState = async u => rows(await rest(u.token, `user_state?user_id=eq.${u.id}&select=state_json,rev`))[0]

/** A synced account (app session) with MCP enabled, and an OAuth token for it. */
async function setup(label, { enable = true } = {}) {
  const u = await newUser(label)
  const S = syntheticState()
  assert.equal((await push(u.token, u.id, S, 0)).body.status, 'ok')
  if (enable) await setFlag(u.id, true)
  const oauth = await oauthToken(u)
  return { u, S, token: oauth.access_token, oauth }
}

const ROUTINE = {
  opengym_routine: 1, unit: 'kg',
  routines: [{
    name: 'Torso IA', days: [1],
    exercises: [
      { name: 'barbell bench press', sets: 4, repsMin: 6, repsMax: 8, weight: 70 },
      { name: 'cable seated row', sets: 3, repsMin: 10, repsMax: 12, weight: 50 }
    ]
  }]
}

test('discovery: 401 with resource metadata pointing at Supabase Auth', async () => {
  const r = await fetch(MCP, { method: 'POST' })
  assert.equal(r.status, 401)
  const www = r.headers.get('www-authenticate')
  assert.match(www, /resource_metadata="[^"]+\/functions\/v1\/mcp\/\.well-known\/oauth-protected-resource"/)
  const prm = await (await fetch(`${MCP}/.well-known/oauth-protected-resource`)).json()
  assert.equal(prm.resource, MCP)
  assert.deepEqual(prm.authorization_servers, [`${URL}/auth/v1`])
  const meta = await (await fetch(`${URL}/auth/v1/.well-known/oauth-authorization-server`)).json()
  assert.ok(meta.registration_endpoint, 'dynamic client registration must be advertised')
  assert.ok(meta.scopes_supported.includes('offline_access'), 'refresh tokens keep Claude connected')
})

test('an OAuth token names its client; a garbage token is rejected', async () => {
  const { token } = await setup('claims')
  assert.ok(claims(token).client_id)
  assert.equal((await rpc('not-a-jwt', 'tools/list')).status, 401)
})

test('consent: denying issues no code', async () => {
  const u = await newUser('deny')
  const client = await registerClient()
  const { authorizationId } = await authorize(client.client_id)
  assert.equal((await details(u.token, authorizationId)).status, 200)
  const d = await decide(u.token, authorizationId, 'deny')
  const to = d.body.redirect_url || d.body.redirect_to || ''
  assert.ok(!new globalThis.URL(to).searchParams.get('code'), `deny returned a code: ${to}`)
})

test('flag off: the MCP refuses, and the database refuses the token too', async () => {
  const { u, token } = await setup('noflag', { enable: false })
  assert.equal((await rpc(token, 'tools/list')).status, 403)
  // Straight to PostgREST with the OAuth token: no state, no write.
  assert.equal(rows(await rest(token, 'user_state?select=user_id')).length, 0)
  const w = await rest(token, 'rpc/mcp_write', { method: 'POST', body: { p_secret: SECRET, p_state: {}, p_base_rev: 1, p_request_id: randomUUID(), p_tool: 'x' } })
  assert.equal(w.body.status, 'mcp_disabled')
  assert.ok((await serverState(u)).state_json.routines.length === 1)
})

test('lists the tools, read-only ones annotated', async () => {
  const { token } = await setup('list')
  const r = await rpc(token, 'tools/list')
  const tools = Object.fromEntries(r.body.result.tools.map(t => [t.name, t]))
  for (const n of ['get_overview', 'list_workouts', 'get_exercise_progress', 'list_routines', 'get_routine', 'search_exercises',
    'get_routine_format', 'list_recent_changes', 'create_routines', 'update_routine', 'undo_change']) assert.ok(tools[n], n)
  assert.equal(tools.get_overview.annotations.readOnlyHint, true)
  assert.equal(tools.create_routines.annotations.destructiveHint, false)
})

test('reads only the caller\'s own data', async () => {
  const a = await setup('reader-a'), b = await setup('reader-b')
  const ov = await call(a.token, 'get_overview')
  assert.equal(ov.data.workouts.total, 1)
  const ws = await call(a.token, 'list_workouts')
  assert.equal(ws.data.workouts[0].id, a.S.workouts[0].id)
  const routines = (await call(b.token, 'list_routines')).data.routines
  assert.deepEqual(routines.map(r => r.id), [b.S.routines[0].id])
  const other = await call(b.token, 'get_routine', { id: a.S.routines[0].id })
  assert.equal(other.isError, true)
  const prog = await call(a.token, 'get_exercise_progress', { exercise: '0025' })
  assert.equal(prog.data.sessionsLogged, 1)
})

test('create_routines: one CAS write, plan not activated, and the phone keeps it', async () => {
  const { u, S, token } = await setup('create')
  const before = await serverState(u)
  const r = await call(token, 'create_routines', { plan_name: 'IA Fuerza', routines: ROUTINE })
  assert.equal(r.isError, false, JSON.stringify(r.data))
  assert.equal(r.data.saved, true)
  assert.ok(r.data.change_id)
  const after = await serverState(u)
  assert.equal(after.rev, before.rev + 1)
  assert.equal(after.state_json.routines.length, 2)
  // migratePlans fills a missing activePlanId with the first plan, as the app does; the new plan
  // itself is never the active one.
  assert.equal(after.state_json.activePlanId, before.state_json.activePlanId ?? before.state_json.plans[0].id)
  assert.equal(after.state_json.plans.length, 2)
  assert.deepEqual(after.state_json.workouts, before.state_json.workouts)
  // The phone synced at `before` and logged a workout since: its merge keeps both.
  const phone = structuredClone(before.state_json)
  phone.workouts.push({ ...S.workouts[0], id: 'w-phone', d: '2026-12-01' })
  const { state, conflicts } = merge3(before.state_json, phone, after.state_json)
  assert.equal(conflicts.length, 0)
  assert.ok(state.routines.some(x => x.name === 'Torso IA'))
  assert.ok(state.workouts.some(w => w.id === 'w-phone'))
  const log = rows(await rest(u.token, 'mcp_changes?select=tool,rev,client_id'))
  assert.deepEqual(log.map(l => [l.tool, l.rev]), [['create_routines', after.rev]])
  assert.ok(log[0].client_id)
})

test('unresolved names are refused without writing', async () => {
  const { u, token } = await setup('unresolved')
  const before = await serverState(u)
  const bad = { opengym_routine: 1, routines: [{ name: 'X', exercises: [{ name: 'quantum flux curl', sets: 3, reps: 10 }] }] }
  const r = await call(token, 'create_routines', { routines: bad })
  assert.equal(r.isError, true)
  assert.equal(r.data.error, 'unresolved')
  assert.equal((await serverState(u)).rev, before.rev)
})

test('a phone push between read and write is a CAS conflict the server retries on', async () => {
  const { u, token } = await setup('race')
  const cur = await serverState(u)
  // Simulate the phone winning the race on every attempt but the last: push twice concurrently
  // with the MCP call. Whatever the interleaving, both writes must survive.
  const phone = structuredClone(cur.state_json)
  phone.bodyweight.push({ d: '2026-12-02', w: 79.5 })
  const [mcpRes, phoneRes] = await Promise.all([
    call(token, 'create_routines', { routines: ROUTINE }),
    push(u.token, u.id, phone, cur.rev)
  ])
  const end = await serverState(u)
  const routineSaved = mcpRes.data.saved === true
  const phoneSaved = phoneRes.body.status === 'ok'
  assert.ok(routineSaved, JSON.stringify(mcpRes.data))
  if (phoneSaved) assert.ok(end.state_json.bodyweight.some(b => b.w === 79.5), 'the phone write was lost')
  assert.ok(end.state_json.routines.some(r => r.name === 'Torso IA'), 'the MCP write was lost')
})

test('update_routine edits in place; undo restores; undo refuses after a phone edit', async () => {
  const { u, S, token } = await setup('update')
  const id = S.routines[0].id
  const got = await call(token, 'get_routine', { id })
  const doc = got.data.routine
  doc.routines[0].exercises[0].sets = 5
  const up = await call(token, 'update_routine', { id, version: got.data.version, routine: doc })
  assert.equal(up.data.saved, true, JSON.stringify(up.data))
  let st = (await serverState(u)).state_json
  assert.equal(st.routines.find(r => r.id === id).ex[0].sets, 5)
  assert.equal(st.routines.length, 1)

  const undo = await call(token, 'undo_change', { change_id: up.data.change_id })
  assert.equal(undo.data.saved, true, JSON.stringify(undo.data))
  st = (await serverState(u)).state_json
  assert.equal(st.routines.find(r => r.id === id).ex[0].sets, 3)
  assert.equal((await call(token, 'undo_change', { change_id: up.data.change_id })).data.error, 'already_undone')
  assert.ok(undo.data.change_id && undo.data.change_id !== up.data.change_id, 'an undo returns its own change_id')

  // Edit again, then the phone renames the routine: undo must leave it alone.
  const again = await call(token, 'get_routine', { id })
  const up2 = await call(token, 'update_routine', { id, version: again.data.version, routine: doc })
  assert.equal(up2.data.saved, true, JSON.stringify(up2.data))
  const cur = await serverState(u)
  const phone = structuredClone(cur.state_json)
  phone.routines.find(r => r.id === id).name = 'renamed on the phone'
  assert.equal((await push(u.token, u.id, phone, cur.rev)).body.status, 'ok')
  const refused = await call(token, 'undo_change', { change_id: up2.data.change_id })
  assert.equal(refused.data.error, 'changed_since')
  assert.equal((await serverState(u)).state_json.routines.find(r => r.id === id).name, 'renamed on the phone')
  const recent = await call(token, 'list_recent_changes')
  assert.equal(recent.data.changes.length, 3)   // update, its undo (an undo is recorded too), update again
})

test('the OAuth token cannot write user_state or other tables directly', async () => {
  const { u, token } = await setup('direct')
  const cur = await serverState(u)
  const patch = await rest(token, `user_state?user_id=eq.${u.id}`, { method: 'PATCH', body: { state_json: {} }, prefer: 'return=representation' })
  assert.ok(patch.status >= 400, `direct write accepted: ${patch.status}`)
  // push_state directly would skip the audit row: only mcp_write may call it for an OAuth token.
  const viaPush = await push(token, u.id, {}, cur.rev)
  assert.ok(viaPush.status >= 400, `push_state with an OAuth token was accepted: ${JSON.stringify(viaPush.body)}`)
  const prof = await rest(token, `profiles?id=eq.${u.id}`, { method: 'PATCH', body: { display_name: 'x' }, prefer: 'return=representation' })
  assert.equal(rows(prof).length, 0)
  assert.equal(rows(await rest(token, 'profiles?select=id')).length, 0)
  const after = await serverState(u)
  assert.equal(after.rev, cur.rev)
  assert.ok(after.state_json.routines.length >= 1)
})

test('a legacy v1 app keeps working on an account that never used v2', async () => {
  const u = await newUser('legacy')
  const r = await invoke('sync-push', u.token, v1PushBody(syntheticState(), Date.now() + 1000))
  assert.equal(r.status, 200, JSON.stringify(r.json))
})

test('turning the flag off cuts an already-issued token', async () => {
  const { u, token } = await setup('cut')
  assert.equal((await call(token, 'get_overview')).isError, false)
  await setFlag(u.id, false)
  assert.equal((await rpc(token, 'tools/list')).status, 403)
})

test('mcp_write against a stale rev is a conflict: nothing saved, nothing logged', async () => {
  const { u, token } = await setup('stale')
  const cur = await serverState(u)
  assert.equal((await push(u.token, u.id, { ...cur.state_json, unit: 'lb' }, cur.rev)).body.status, 'ok')
  const w = await rest(token, 'rpc/mcp_write', {
    method: 'POST', body: { p_secret: SECRET, p_state: cur.state_json, p_base_rev: cur.rev, p_request_id: randomUUID(), p_tool: 'create_routines', p_change: { after: {} } }
  })
  assert.equal(w.body.status, 'conflict')
  const end = await serverState(u)
  assert.equal(end.rev, cur.rev + 1)
  assert.equal(end.state_json.unit, 'lb')
  assert.equal(rows(await rest(u.token, 'mcp_changes?select=id')).length, 0)
})

// ── Codex review, 2026-12-02: each of these was a way past the tools ──────────

test('the token alone cannot call mcp_write: no secret, no write, no audit gap', async () => {
  const { u, token } = await setup('nosecret')
  const cur = await serverState(u)
  for (const p_secret of [undefined, '', 'guess']) {
    const w = await rest(token, 'rpc/mcp_write', {
      method: 'POST', body: { p_secret, p_state: {}, p_base_rev: cur.rev, p_request_id: randomUUID(), p_tool: 'x' }
    })
    assert.ok(w.status >= 400, `mcp_write without the secret: ${w.status} ${JSON.stringify(w.body)}`)
  }
  const end = await serverState(u)
  assert.equal(end.rev, cur.rev)
  assert.ok(end.state_json.routines.length >= 1)
})

test('an MCP write may not drop workouts, even with the secret', async () => {
  const { u, token } = await setup('noworkoutloss')
  const cur = await serverState(u)
  assert.ok(cur.state_json.workouts.length >= 1)
  const w = await rest(token, 'rpc/mcp_write', {
    method: 'POST', body: { p_secret: SECRET, p_state: { ...cur.state_json, workouts: [] }, p_base_rev: cur.rev, p_request_id: randomUUID(), p_tool: 'x' }
  })
  assert.ok(w.status >= 400, JSON.stringify(w.body))
  assert.equal((await serverState(u)).rev, cur.rev)
})

test('an admin\'s OAuth token reads only its own state and cannot touch flags', async () => {
  const other = await setup('victim')
  const { u, token } = await setup('admin')
  const mk = await fetch(`${URL}/rest/v1/profiles?id=eq.${u.id}`, {
    method: 'PATCH', headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'admin' })
  })
  assert.ok(mk.ok, `make admin: ${mk.status}`)
  assert.ok(rows(await rest(u.token, 'user_state?select=user_id')).length >= 2, 'the app session of an admin should see others (test premise)')
  const seen = rows(await rest(token, 'user_state?select=user_id'))
  assert.deepEqual(seen.map(r => r.user_id), [u.id])
  const flip = await rest(token, 'user_flags', {
    method: 'POST', body: { user_id: other.u.id, mcp_enabled: false }, prefer: 'resolution=merge-duplicates,return=representation'
  })
  assert.ok(flip.status >= 400 || rows(flip).length === 0, `flag write: ${flip.status}`)
  const self = await rest(token, `user_flags?user_id=eq.${u.id}`, { method: 'PATCH', body: { mcp_enabled: true }, prefer: 'return=representation' })
  assert.equal(rows(self).length, 0)
  assert.equal((await call(other.token, 'get_overview')).isError, false, 'the other user lost access')
})

test('flag off: push_state with any rev leaks nothing, and the change log is closed too', async () => {
  const { u, S, token } = await setup('leak')
  const id = S.routines[0].id
  const got = await call(token, 'get_routine', { id })
  got.data.routine.routines[0].exercises[0].sets = 4
  assert.equal((await call(token, 'update_routine', { id, version: got.data.version, routine: got.data.routine })).data.saved, true)
  await setFlag(u.id, false)
  for (const rev of [-1, 0, 999]) {
    const r = await push(token, u.id, {}, rev)
    assert.ok(r.status >= 400, `push_state(${rev}) answered ${JSON.stringify(r.body).slice(0, 120)}`)
    assert.ok(!JSON.stringify(r.body).includes(id), 'state leaked')
  }
  assert.equal(rows(await rest(token, 'mcp_changes?select=id')).length, 0)
  assert.equal(rows(await rest(u.token, 'mcp_changes?select=id')).length, 1, 'the app still sees its log')
})

test('the token cannot forge change-log rows (undo trusts them)', async () => {
  const { u, S, token } = await setup('forge')
  const ins = await rest(token, 'mcp_changes', {
    method: 'POST', prefer: 'return=representation',
    body: { user_id: u.id, request_id: randomUUID(), tool: 'update_routine', rev: 1, change: { routineIds: [S.routines[0].id], before: { routines: [] }, after: { routines: [] } } }
  })
  assert.ok(ins.status >= 400, `insert accepted: ${ins.status}`)
  const upd = await rest(token, 'mcp_changes?id=gt.0', { method: 'PATCH', body: { undone_at: null }, prefer: 'return=representation' })
  assert.ok(upd.status >= 400 || rows(upd).length === 0)
})

test('update_routine on a stale read is refused and the phone edit survives', async () => {
  const { u, S, token } = await setup('staleread')
  const id = S.routines[0].id
  const got = await call(token, 'get_routine', { id })
  const cur = await serverState(u)
  const phone = structuredClone(cur.state_json)
  phone.routines.find(r => r.id === id).ex[0].sets = 9
  assert.equal((await push(u.token, u.id, phone, cur.rev)).body.status, 'ok')
  got.data.routine.routines[0].exercises[0].reps = 15
  const up = await call(token, 'update_routine', { id, version: got.data.version, routine: got.data.routine })
  assert.equal(up.data.error, 'stale', JSON.stringify(up.data))
  assert.equal((await serverState(u)).state_json.routines.find(r => r.id === id).ex[0].sets, 9)
})

// ── Codex review 2 ────────────────────────────────────────────────────────────

test('a workout logged between the MCP read and its write is a conflict to retry, not an error', async () => {
  const { u, token } = await setup('racewk')
  const before = await serverState(u)
  const phone = structuredClone(before.state_json)
  phone.workouts.push({ id: 'w-phone-' + Date.now(), d: '2099-03-03', entries: [] })
  assert.equal((await push(u.token, u.id, phone, before.rev)).body.status, 'ok')
  const w = await rest(token, 'rpc/mcp_write', {
    method: 'POST', body: { p_secret: SECRET, p_state: before.state_json, p_base_rev: before.rev, p_request_id: randomUUID(), p_tool: 'x' }
  })
  assert.equal(w.status, 200, JSON.stringify(w.body))
  assert.equal(w.body.status, 'conflict')
})

test('replaying an applied MCP write after a new workout still answers ok', async () => {
  const { u, token } = await setup('replay')
  const cur = await serverState(u)
  const requestId = randomUUID()
  const body = { p_secret: SECRET, p_state: { ...cur.state_json, unit: 'lb' }, p_base_rev: cur.rev, p_request_id: requestId, p_tool: 'x' }
  assert.equal((await rest(token, 'rpc/mcp_write', { method: 'POST', body })).body.status, 'ok')
  const now = await serverState(u)
  const phone = structuredClone(now.state_json)
  phone.workouts.push({ id: 'w-later-' + Date.now(), d: '2099-04-04', entries: [] })
  assert.equal((await push(u.token, u.id, phone, now.rev)).body.status, 'ok')
  const again = await rest(token, 'rpc/mcp_write', { method: 'POST', body })
  assert.equal(again.body.status, 'ok', JSON.stringify(again.body))
  assert.equal(again.body.replayed, true)
})

test('v2: patch_routine, delete_routine, revert_changes (dry run first) and the summary, end to end', async () => {
  const { u, S, token } = await setup('v2')
  const id = S.routines[0].id
  const original = (await serverState(u)).state_json

  // patch: one field of one exercise
  const g = await call(token, 'get_routine', { id })
  const p = await call(token, 'patch_routine', { id, version: g.data.version, ops: [{ op: 'update_exercise', index: 0, set: { sets: 6 } }] })
  assert.equal(p.data.saved, true, JSON.stringify(p.data))
  assert.equal((await serverState(u)).state_json.routines.find(r => r.id === id).ex[0].sets, 6)
  const stale = await call(token, 'patch_routine', { id, version: g.data.version, ops: [{ op: 'rename', name: 'x' }] })
  assert.equal(stale.data.error, 'stale')

  // create, then delete one of them; a user-made routine cannot be deleted here
  const c = await call(token, 'create_routines', { plan_name: 'IA', routines: { opengym_routine: 1, unit: 'kg', routines: [
    { name: 'Torso IA', days: [1], exercises: [{ name: 'barbell bench press', sets: 3, reps: 8, weight: 60 }] },
    { name: 'Pierna IA', days: [3], exercises: [{ name: 'barbell full squat', sets: 3, reps: 8, weight: 80 }] }] } })
  assert.equal(c.data.saved, true, JSON.stringify(c.data))
  assert.equal((await call(token, 'delete_routine', { id })).data.error, 'not_created_here')
  const torso = (await serverState(u)).state_json.routines.find(r => r.name === 'Torso IA')
  const d = await call(token, 'delete_routine', { id: torso.id })
  assert.equal(d.data.saved, true, JSON.stringify(d.data))
  assert.ok(!(await serverState(u)).state_json.routines.some(r => r.id === torso.id))

  // revert everything since the patch: dry run changes nothing, then the real one restores it all
  const dry = await call(token, 'revert_changes', { since_change_id: p.data.change_id })
  assert.equal(dry.data.dry_run, true)
  assert.equal(dry.data.reverted.length, 3, JSON.stringify(dry.data))
  assert.ok(!(await serverState(u)).state_json.routines.some(r => r.id === torso.id))
  const rv = await call(token, 'revert_changes', { since_change_id: p.data.change_id, dry_run: false })
  assert.equal(rv.data.saved, true, JSON.stringify(rv.data))
  const after = (await serverState(u)).state_json
  assert.equal(JSON.stringify(after.routines), JSON.stringify(original.routines))
  assert.equal(JSON.stringify(after.plans), JSON.stringify(original.plans))
  assert.equal(after.workouts.length, original.workouts.length)
  const recent = (await call(token, 'list_recent_changes')).data.changes
  assert.ok(recent.filter(x => x.change_id !== rv.data.change_id).every(x => x.undone), JSON.stringify(recent))
  assert.equal((await call(token, 'undo_change', { change_id: p.data.change_id })).data.error, 'already_undone')

  // and the revert itself can be undone
  const un = await call(token, 'undo_change', { change_id: rv.data.change_id })
  assert.equal(un.data.saved, true, JSON.stringify(un.data))
  assert.equal((await serverState(u)).state_json.routines.find(r => r.id === id).ex[0].sets, 6)

  // reads: filters, summary
  const w = S.workouts[0]
  const f = await call(token, 'list_workouts', { routineId: w.routineId, fields: 'summary', limit: 50 })
  assert.ok(f.data.workouts.length > 0 && f.data.workouts.every(x => x.routineId === w.routineId && typeof x.exercises === 'number'))
  const dates = S.workouts.map(x => x.d).sort()
  const sum = await call(token, 'get_training_summary', { from: dates[0], to: dates[0] })
  assert.ok(sum.data.weeks.length === 1 && sum.data.weeks[0].workouts >= 1, JSON.stringify(sum.data))
  const fmt = await call(token, 'get_routine_format', { catalogue: false })
  assert.ok(!fmt.data.format.includes('CATALOGUE (english'))
})
