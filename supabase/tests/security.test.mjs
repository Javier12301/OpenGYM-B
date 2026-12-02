// Row-level security and privilege checks against the local stack.
// Run: supabase start && node --test supabase/tests/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newUser, rest, promoteToAdmin } from './helpers.mjs'

const rows = res => (Array.isArray(res.body) ? res.body : [])

test('a user only ever sees their own user_state and profile', async () => {
  const a = await newUser('a'), b = await newUser('b')
  const states = rows(await rest(b.token, 'user_state?select=user_id'))
  assert.deepEqual(states.map(s => s.user_id), [b.id])
  const profiles = rows(await rest(b.token, 'profiles?select=id'))
  assert.deepEqual(profiles.map(p => p.id), [b.id])
  const other = await rest(b.token, `user_state?user_id=eq.${a.id}`, { method: 'PATCH', body: { state_json: { x: 1 } }, prefer: 'return=representation' })
  assert.equal(rows(other).length, 0, 'must not be able to overwrite another user state')
})

test('a user cannot make themselves admin (privilege escalation, fixed by 004)', async () => {
  const victim = await newUser('victim'), attacker = await newUser('attacker')
  const res = await rest(attacker.token, `profiles?id=eq.${attacker.id}`, { method: 'PATCH', body: { role: 'admin' }, prefer: 'return=representation' })
  assert.ok(res.status >= 400 || rows(res).length === 0, `escalation was accepted: ${res.status} ${JSON.stringify(res.body)}`)
  const me = rows(await rest(attacker.token, `profiles?id=eq.${attacker.id}&select=role`))
  assert.equal(me[0]?.role, 'user')
  const states = rows(await rest(attacker.token, 'user_state?select=user_id'))
  assert.ok(!states.some(s => s.user_id === victim.id), 'attacker can read the victim state')
})

test('a user cannot re-enable or alter privileged fields of their own profile', async () => {
  const u = await newUser('flags')
  for (const body of [{ is_disabled: true }, { email: 'other@example.test' }, { deleted_at: new Date().toISOString() }]) {
    const res = await rest(u.token, `profiles?id=eq.${u.id}`, { method: 'PATCH', body, prefer: 'return=representation' })
    assert.ok(res.status >= 400 || rows(res).length === 0, `accepted ${JSON.stringify(body)}`)
  }
})

test('an admin can still read users and disable an account (Admin screen)', async () => {
  const admin = await newUser('admin'), target = await newUser('target')
  await promoteToAdmin(admin.id)
  const all = rows(await rest(admin.token, 'profiles?select=id'))
  assert.ok(all.some(p => p.id === target.id))
  const res = await rest(admin.token, `profiles?id=eq.${target.id}`, { method: 'PATCH', body: { is_disabled: true }, prefer: 'return=representation' })
  assert.equal(res.status, 200)
  assert.equal(rows(res)[0]?.is_disabled, true)
})

test('Admin screen data: an admin reads another account\'s user_state; a normal user cannot', async () => {
  const admin = await newUser('admin2'), target = await newUser('target2'), other = await newUser('other2')
  await promoteToAdmin(admin.id)
  const byAdmin = rows(await rest(admin.token, `user_state?user_id=eq.${target.id}&select=user_id,updated_at,state_json`))
  assert.equal(byAdmin.length, 1)
  const byOther = rows(await rest(other.token, `user_state?user_id=eq.${target.id}&select=user_id`))
  assert.equal(byOther.length, 0)
})
