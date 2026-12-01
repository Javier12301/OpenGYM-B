// Helpers for integration tests against the LOCAL Supabase stack (`supabase start`).
// They refuse to run against anything but 127.0.0.1 so a mistyped env can never point the
// suite at a hosted project. Every user is a fresh synthetic account.
import assert from 'node:assert/strict'

export const URL = process.env.SUPABASE_TEST_URL || 'http://127.0.0.1:54321'
// Well-known demo keys printed by every `supabase start`; not secrets.
export const ANON = process.env.SUPABASE_TEST_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
export const SERVICE = process.env.SUPABASE_TEST_SERVICE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'

assert.match(URL, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, 'integration tests only run against a local stack')

export const headers = (token, extra = {}) => ({
  apikey: ANON,
  Authorization: `Bearer ${token || ANON}`,
  'Content-Type': 'application/json',
  ...extra,
})

let n = 0
export async function newUser(label = 'user') {
  const email = `${label}-${Date.now()}-${n++}@example.test`
  const r = await fetch(`${URL}/auth/v1/signup`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ email, password: 'test-password-123' }),
  })
  const j = await r.json()
  assert.ok(j.access_token, `sign-up failed: ${JSON.stringify(j)}`)
  return { id: j.user.id, token: j.access_token, email }
}

/** PostgREST call as a user. Returns { status, body }. */
export async function rest(token, path, { method = 'GET', body, prefer } = {}) {
  const r = await fetch(`${URL}/rest/v1/${path}`, {
    method,
    headers: headers(token, prefer ? { Prefer: prefer } : {}),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let parsed = text
  try { parsed = text ? JSON.parse(text) : null } catch { /* keep text */ }
  return { status: r.status, body: parsed }
}

/** Make a user admin the way an operator would: service role, outside any user session. */
export async function promoteToAdmin(userId) {
  const r = await fetch(`${URL}/rest/v1/profiles?id=eq.${userId}`, {
    method: 'PATCH',
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'admin' }),
  })
  assert.ok(r.ok, `promote failed: ${r.status} ${await r.text()}`)
}
