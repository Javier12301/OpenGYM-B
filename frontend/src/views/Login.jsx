import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { supabaseConfigured, signInWithGoogle } from '../lib/supabase.js'
import { MOBILE } from '../lib/mobile.js'
import { hasData } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { DEMO, REPO } from '../lib/demo.js'
import { useState, useRef, useEffect } from 'react'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

export default function Login() {
  const { setUser, pullState, setGuest } = useStore()
  const [loading, setLoading] = useState(false)

  const handleGoogleLogin = async () => {
    try {
      setLoading(true)
      const data = await signInWithGoogle()
      if (MOBILE && data?.url) {
        const { Browser } = await import('@capacitor/browser')
        await Browser.open({ url: data.url, windowName: '_self' })
      }
    } catch (e) {
      useUI.getState().toast(e.message || t('Sign-in failed'))
    } finally {
      setLoading(false)
    }
  }

  const head = <>
    <div style={{ fontSize: 54, display: 'flex', justifyContent: 'center', color: 'var(--acc)' }}><Icon name="dumbbell" /></div>
    <h1 style={{ fontSize: 34, fontWeight: 700, letterSpacing: '-.028em', margin: '10px 0 4px' }}>openGym</h1>
  </>
  const wrap = { display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: '78vh', textAlign: 'center' }

  // Demo build: no backend to sign in against
  if (DEMO) return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 30 }}>{t('Live demo — everything stays in this browser.')}</div>
      <Button variant="primary" icon="sparkles" onClick={() => setGuest(true)}>{t('Start the demo')}</Button>
      <div className="card small muted" style={{ textAlign: 'left', marginTop: 16 }}>
        {t('This demo runs entirely in your browser on example data — nothing is sent anywhere.')}
      </div>
      <div className="dim small" style={{ marginTop: 22, lineHeight: 1.6 }}>
        <a href={REPO} target="_blank" rel="noopener">{t('Self-host it in a minute →')}</a>
      </div>
    </div>
  )

  return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 34 }}>{t('Your workouts. Your weights. Your profile.')}</div>

      {supabaseConfigured ? (
        <>
          <Button variant="primary" icon="person" onClick={handleGoogleLogin} disabled={loading}>
            {loading ? t('Connecting...') : t('Sign in with Google')}
          </Button>
          <div style={{ height: 12 }} />
        </>
      ) : null}

      <Button variant="ghost" className="dim" onClick={() => setGuest(true)}>{t('Continue without account')}</Button>
      {supabaseConfigured && <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>
        {t('Cloud backup and sync across devices powered by Supabase.')}
      </div>}
    </div>
  )
}
