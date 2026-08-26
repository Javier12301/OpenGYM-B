// Supabase client for OpenGYM serverless mode.
// Used for: Google OAuth auth, cloud sync (optional in mobile), admin panel.
import { createClient } from '@supabase/supabase-js'
import { MOBILE } from './mobile.js'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || ''

export const supabaseConfigured = !!(SUPABASE_URL && SUPABASE_ANON_KEY)

export const supabase = supabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storage: typeof window !== 'undefined' ? window.localStorage : undefined,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: !MOBILE, // mobile uses deep link; avoid conflict with hash router
        flowType: 'pkce',
      },
    })
  : null

/**
 * Probes Supabase connectivity.
 * Returns: 'ok' | 'paused' | 'offline' | 'error' | 'not_configured'
 */
export async function checkSupabaseHealth() {
  if (!supabaseConfigured || !supabase) return 'not_configured'
  if (!navigator.onLine) return 'offline'
  try {
    const { error } = await supabase.from('profiles').select('id').limit(1)
    if (!error) return 'ok'
    const msg = (error.message || '').toLowerCase()
    const code = String(error.code || '')
    if (msg.includes('pause') || code === '503' || msg.includes('service unavailable')) return 'paused'
    if (msg.includes('network') || msg.includes('fetch') || msg.includes('failed to fetch')) return 'offline'
    return 'error'
  } catch (e) {
    if (!navigator.onLine) return 'offline'
    return 'error'
  }
}

/**
 * Returns the current Supabase session, or null if not signed in.
 */
export async function getSession() {
  if (!supabase) return null
  const {
    data: { session },
  } = await supabase.auth.getSession()
  return session
}

/**
 * Initiates Google OAuth sign-in using PKCE flow.
 * - Web: redirects the browser to the OAuth provider.
 * - Mobile: skips browser redirect and returns data.url so the caller can
 *   open it with @capacitor/browser (Browser.open).
 * Returns the OAuth data object (data.url is the provider URL).
 */
export async function signInWithGoogle() {
  if (!supabase)
    throw new Error(
      'Supabase not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.'
    )

  const redirectTo = MOBILE
    ? 'opengym://auth/callback'
    : `${window.location.origin}/#/auth/callback`

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo, skipBrowserRedirect: MOBILE },
  })
  if (error) throw error
  return data // data.url -> open with Browser.open() on mobile
}

/**
 * Signs out the current user from Supabase.
 */
export async function supabaseSignOut() {
  if (!supabase) return
  await supabase.auth.signOut()
}

/**
 * Exchanges an OAuth callback URL (or deep-link URL) for a Supabase session.
 * Called after the mobile deep-link redirect (opengym://auth/callback?code=...).
 * Also handles the implicit fallback (access_token in URL hash).
 * Returns the session object, or null on failure.
 */
export async function exchangeCodeForSession(url) {
  if (!supabase) return null
  try {
    const urlObj = new URL(url)

    // PKCE: code in query params
    const code = urlObj.searchParams.get('code')
    if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code)
      if (error) throw error
      return data.session
    }

    // Implicit fallback: tokens in URL hash
    const hash = urlObj.hash.substring(1)
    const params = new URLSearchParams(hash)
    const accessToken = params.get('access_token')
    const refreshToken = params.get('refresh_token')
    if (accessToken && refreshToken) {
      const { data, error } = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      })
      if (error) throw error
      return data.session
    }

    return null
  } catch (e) {
    console.error('[supabase] exchangeCodeForSession error:', e)
    return null
  }
}
