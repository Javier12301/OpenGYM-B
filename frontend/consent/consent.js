// OAuth consent page for the OpenGYM MCP server (Fase 5).
//
// Supabase Auth's OAuth 2.1 server sends the browser here as
// <site_url>/oauth/consent?authorization_id=… when an MCP client (Claude) asks to connect. The page
// signs the user in to OpenGYM (Google, the same account as the app), shows which client is asking
// and where it will send the user back, and records the decision. Nothing else: no data is read here.
//
// Every value shown comes from the authorization request, which any client can register, so it is
// written with textContent and the redirect is checked before the user is sent there.
import { createClient } from '@supabase/supabase-js'

const $ = id => document.getElementById(id)
const show = (id, on = true) => { $(id).hidden = !on }
const status = text => { $('status').textContent = text }

// Where a legitimate Claude connector returns to after sign-in (claude.com/docs/connectors).
const KNOWN_REDIRECTS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback']

const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true }
})

const authorizationId = new URLSearchParams(location.search).get('authorization_id')

function go(url) {
  // Only ever an absolute http(s) URL: a javascript: or data: "redirect" would run here.
  const u = new URL(url)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) {
    throw new Error('redirect inválido')
  }
  location.assign(u.href)
}

async function signIn() {
  // Back to this same page (authorization_id included) once Google is done.
  const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.href } })
  if (error) status(error.message)
}

async function main() {
  if (!authorizationId) return status('Falta la solicitud de autorización. Volvé a conectar desde Claude.')

  const { data: { session } } = await supabase.auth.getSession()
  if (!session) {
    status('Iniciá sesión con la misma cuenta que usás en la app.')
    show('login')
    // Synthetic test users on the local stack have a password; production sign-in is Google only.
    if (import.meta.env.MODE === 'supalocal') show('dev')
    return
  }

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId)
  if (error || !data) return status(`No se pudo leer la solicitud: ${error ? error.message : 'vacía'}`)
  // Already approved earlier: Auth only hands back where to continue.
  if (!data.authorization_id && data.redirect_url) return go(data.redirect_url)

  const redirect = data.redirect_uri || ''
  $('client').textContent = (data.client && data.client.name) || 'Una aplicación'
  $('who').textContent = (data.user && data.user.email) || session.user.email || ''
  if (!KNOWN_REDIRECTS.includes(redirect)) {
    $('redirect').textContent = `Atención: después te enviará a ${redirect}, que no es Claude. Permití solo si lo reconocés.`
    show('redirect')
  }
  status('Revisá el pedido de acceso.')
  show('consent')
}

async function decide(approve) {
  $('approve').disabled = $('deny').disabled = true
  const fn = approve ? supabase.auth.oauth.approveAuthorization : supabase.auth.oauth.denyAuthorization
  const { data, error } = await fn.call(supabase.auth.oauth, authorizationId, { skipBrowserRedirect: true })
  if (error || !data || !data.redirect_url) {
    $('approve').disabled = $('deny').disabled = false
    return status(`No se pudo guardar: ${error ? error.message : 'sin respuesta'}`)
  }
  status(approve ? 'Listo. Volviendo a Claude…' : 'Cancelado. Volviendo…')
  show('consent', false)
  go(data.redirect_url)
}

$('google').addEventListener('click', signIn)
$('approve').addEventListener('click', () => decide(true))
$('deny').addEventListener('click', () => decide(false))
$('dev').addEventListener('submit', async e => {
  e.preventDefault()
  const { error } = await supabase.auth.signInWithPassword({ email: $('email').value, password: $('password').value })
  if (error) return status(error.message)
  show('login', false)
  main()
})

main().catch(e => status(e.message))
