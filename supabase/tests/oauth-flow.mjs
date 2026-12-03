// The OAuth 2.1 authorization-code flow an MCP client (Claude) runs against Supabase Auth, driven
// end to end against the local stack: dynamic registration, /authorize, the consent decision the
// consent page would send for the signed-in user, and the PKCE code exchange.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { URL, ANON } from './helpers.mjs'

const AUTH = `${URL}/auth/v1`
const REDIRECT = 'http://127.0.0.1:9/callback'
const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export async function registerClient(name = 'test-mcp-client', redirect = REDIRECT) {
  const r = await fetch(`${AUTH}/oauth/clients/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code']
    })
  })
  const j = await r.json()
  assert.ok(j.client_id, `registration failed: ${r.status} ${JSON.stringify(j)}`)
  return j
}

/** Returns the authorization_id the consent page receives, plus the PKCE verifier. */
export async function authorize(clientId, redirect = REDIRECT) {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const q = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, state: 'st',
    code_challenge: challenge, code_challenge_method: 'S256', scope: 'openid offline_access'
  })
  const r = await fetch(`${AUTH}/oauth/authorize?${q}`, { redirect: 'manual', headers: { apikey: ANON } })
  const loc = r.headers.get('location')
  assert.ok(loc, `authorize did not redirect: ${r.status} ${await r.text()}`)
  const id = new globalThis.URL(loc).searchParams.get('authorization_id')
  assert.ok(id, `no authorization_id in ${loc}`)
  return { authorizationId: id, verifier, consentUrl: loc }
}

export async function details(userToken, authorizationId) {
  const r = await fetch(`${AUTH}/oauth/authorizations/${authorizationId}`, {
    headers: { apikey: ANON, Authorization: `Bearer ${userToken}` }
  })
  return { status: r.status, body: await r.json() }
}

export async function decide(userToken, authorizationId, action = 'approve') {
  const r = await fetch(`${AUTH}/oauth/authorizations/${authorizationId}/consent`, {
    method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action })
  })
  return { status: r.status, body: await r.json() }
}

export async function exchange(clientId, code, verifier, redirect = REDIRECT) {
  const r = await fetch(`${AUTH}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', apikey: ANON },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect })
  })
  return { status: r.status, body: await r.json() }
}

/** The whole flow for a signed-in user: an access token issued to a fresh OAuth client. */
export async function oauthToken(user) {
  const client = await registerClient()
  const { authorizationId, verifier } = await authorize(client.client_id)
  // The consent page reads the request first; that is also what ties it to the signed-in user.
  const info = await details(user.token, authorizationId)
  assert.equal(info.status, 200, `authorization details: ${JSON.stringify(info.body)}`)
  const d = await decide(user.token, authorizationId)
  const redirect = d.body.redirect_url || d.body.redirect_to
  assert.ok(redirect, `consent failed: ${d.status} ${JSON.stringify(d.body)}`)
  const code = new globalThis.URL(redirect).searchParams.get('code')
  const t = await exchange(client.client_id, code, verifier)
  assert.ok(t.body.access_token, `token exchange failed: ${t.status} ${JSON.stringify(t.body)}`)
  return { ...t.body, clientId: client.client_id }
}

export const claims = jwt => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())
