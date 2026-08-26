// SupabaseBanner -- shows non-blocking alerts for Supabase connectivity issues.
// Displayed in the main app shell when sync status is not 'ok'.
// Only rendered in MOBILE builds (VITE_MOBILE=1); the web panel handles cloud
// status differently inside its own views.
import { useEffect, useState, useCallback } from 'react'
import { checkSupabaseHealth, supabaseConfigured } from '../lib/supabase.js'
import { MOBILE } from '../lib/mobile.js'

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const INITIAL_DELAY_MS = 2000   // defer first check to avoid blocking initial render
const RECHECK_INTERVAL_MS = 30000 // re-check every 30 s while status !== 'ok'

const MESSAGES = {
  paused: {
    title: 'Sync en pausa',
    icon: 'cloud',
    body: 'Supabase esta inactiva - tus datos estan seguros en el telefono. Se sincronizara automaticamente cuando se reactive.',
    color: 'var(--orange, #f59e0b)',
  },
  offline: {
    title: 'Sin conexion',
    icon: 'signal_wifi_off',
    body: 'Trabajando offline - la sincronizacion se reanudara al recuperar internet.',
    color: 'var(--blue, #3b82f6)',
  },
  error: {
    title: 'Error de sincronizacion',
    icon: 'warning',
    body: 'No se pudo conectar con la nube. Los datos locales estan seguros.',
    color: 'var(--red, #ef4444)',
  },
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SupabaseBanner() {
  const [status, setStatus] = useState('ok')       // 'ok' | 'paused' | 'offline' | 'error' | 'not_configured'
  const [visible, setVisible] = useState(false)    // banner visibility (for animation)
  const [dismissed, setDismissed] = useState(false)

  // Do not render at all outside mobile builds
  if (!MOBILE) return null
  // Do not render if Supabase isn't configured
  if (!supabaseConfigured) return null

  const runCheck = useCallback(async () => {
    const s = await checkSupabaseHealth()
    setStatus(s)
    if (s !== 'ok' && s !== 'not_configured') {
      setDismissed(false)
      setVisible(true)
    } else {
      setVisible(false)
    }
  }, [])

  // Initial check with delay so it doesn't slow down first render
  useEffect(() => {
    const t = setTimeout(runCheck, INITIAL_DELAY_MS)
    return () => clearTimeout(t)
  }, [runCheck])

  // Re-check when device comes back online
  useEffect(() => {
    window.addEventListener('online', runCheck)
    return () => window.removeEventListener('online', runCheck)
  }, [runCheck])

  // Periodic re-check while degraded
  useEffect(() => {
    if (status === 'ok' || status === 'not_configured') return
    const id = setInterval(runCheck, RECHECK_INTERVAL_MS)
    return () => clearInterval(id)
  }, [status, runCheck])

  // Auto-dismiss after 5 s for less critical statuses
  useEffect(() => {
    if (!visible) return
    const t = setTimeout(() => setDismissed(true), 5000)
    return () => clearTimeout(t)
  }, [visible])

  const msg = MESSAGES[status]
  if (!visible || dismissed || !msg) return null

  return (
    <div
      role="alert"
      aria-live="polite"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 100,
        background: msg.color,
        color: '#fff',
        padding: '10px 14px',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        boxShadow: '0 2px 8px rgba(0,0,0,.25)',
        // Simple fade-in via CSS
        animation: 'opengym-banner-in 0.25s ease',
        // Safe area for notched phones
        paddingTop: 'max(10px, env(safe-area-inset-top))',
      }}
    >
      {/* Icon */}
      <span
        className="material-symbols-rounded"
        style={{ fontSize: 20, flexShrink: 0, marginTop: 1 }}
      >
        {msg.icon}
      </span>

      {/* Message */}
      <div style={{ flex: 1, fontSize: 13, lineHeight: 1.4 }}>
        <strong style={{ display: 'block', marginBottom: 2 }}>{msg.title}</strong>
        <span>{msg.body}</span>
      </div>

      {/* Dismiss button */}
      <button
        onClick={() => setDismissed(true)}
        aria-label="Cerrar aviso"
        style={{
          background: 'none',
          border: 'none',
          color: '#fff',
          cursor: 'pointer',
          padding: '2px 4px',
          flexShrink: 0,
          opacity: 0.85,
          fontSize: 18,
          lineHeight: 1,
        }}
      >
        x
      </button>

      {/* Keyframe injected once via a <style> tag */}
      <style>{`
        @keyframes opengym-banner-in {
          from { opacity: 0; transform: translateY(-100%); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  )
}
