import { useEffect } from 'react'
import { HashRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { bindUI } from './components/ui.jsx'
import { ACCENTS } from './lib/format.js'
import { setLang, useLang } from './lib/i18n.js'
import { nav, setNav } from './lib/nav.js'
import { useWakeLock } from './lib/wakelock.js'
import { startFlow } from './sheets.jsx'
import { MOBILE } from './lib/mobile.js'
import { exchangeCodeForSession } from './lib/supabase.js'
import Icon from './components/Icon.jsx'
import TabBar from './components/TabBar.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import Modals from './components/Modals.jsx'
import Toast from './components/Toast.jsx'
import RestTimer from './components/RestTimer.jsx'
import SupabaseBanner from './components/SupabaseBanner.jsx'
import Login from './views/Login.jsx'
import Home from './views/Home.jsx'
import Plan from './views/Plan.jsx'
import RoutineEdit from './views/RoutineEdit.jsx'
import ImportReview, { DraftRoutineEdit } from './views/ImportReview.jsx'
import Workout from './views/Workout.jsx'
import Stats from './views/Stats.jsx'
import History from './views/History.jsx'
import Library from './views/Library.jsx'
import Settings from './views/Settings.jsx'
import Admin from './views/Admin.jsx'

bindUI(useUI)

function applyPrefs(theme, accent) {
  const de = document.documentElement
  de.dataset.theme = theme === 'light' ? 'light' : 'dark'
  de.dataset.accent = ACCENTS[accent] ? accent : 'lime'
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = de.dataset.theme === 'light' ? '#f2f2f7' : '#000000'
}

function Shell() {
  const navigate = useNavigate()
  const loc = useLocation()
  const { S, user, ready, boot } = useStore()
  const isGuest = useStore(s => s.isGuest())
  const langV = useLang()

  useEffect(() => { setNav(navigate) }, [navigate])
  useEffect(() => { applyPrefs(S.theme, S.accent) }, [S.theme, S.accent])
  useEffect(() => { setLang(S.lang || 'en') }, [S.lang])
  useEffect(() => { document.documentElement.lang = S.lang || 'en' }, [langV, S.lang])
  useEffect(() => { window.scrollTo(0, 0) }, [loc.pathname])
  // Keyboard up? The WebView may shrink the layout viewport (adjustResize) or only the visual
  // one; either way a text field has focus and the visible height dropped well below the
  // tallest seen. body.kbd hides the bottom bars so they never sit on the field being typed in.
  useEffect(() => {
    const vv = window.visualViewport
    let tallest = Math.max(window.innerHeight, vv ? vv.height : 0)
    const typing = () => { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit)$/.test(a.type))) }
    const apply = () => {
      const h = vv ? vv.height : window.innerHeight
      if (!typing()) tallest = Math.max(tallest, h, window.innerHeight)
      document.body.classList.toggle('kbd', typing() && h < tallest - 120)
    }
    vv?.addEventListener('resize', apply)
    window.addEventListener('resize', apply)
    document.addEventListener('focusin', apply)
    document.addEventListener('focusout', () => setTimeout(apply, 50))
    return () => { vv?.removeEventListener('resize', apply); window.removeEventListener('resize', apply); document.removeEventListener('focusin', apply) }
  }, [])
  // An import under review belongs to whoever opened it: signing out or switching account drops
  // it, so it cannot be confirmed into someone else's state.
  useEffect(() => { useUI.getState().setDraft(null) }, [user?.id])
  useWakeLock(!!S.active && S.keepAwake !== false)

  // Mobile Deep Link handler for Google OAuth redirect
  useEffect(() => {
    if (!MOBILE) return
    let handle = null
    import('@capacitor/app').then(({ App: CapApp }) => {
      CapApp.addListener('appUrlOpen', async ({ url }) => {
        if (url && (url.includes('auth/callback') || url.includes('code=') || url.includes('access_token'))) {
          try {
            const { Browser } = await import('@capacitor/browser')
            await Browser.close().catch(() => {})
          } catch (e) { /* ignore */ }

          const session = await exchangeCodeForSession(url)
          if (session) {
            boot()
          }
        }
      }).then(h => { handle = h })
    }).catch(() => {})

    return () => {
      if (handle && typeof handle.remove === 'function') handle.remove()
    }
  }, [boot])

  // Android hardware back. Without a listener Capacitor falls back to the WebView's own
  // history, which has nothing to do with a tab bar that navigates by absolute route — so
  // back landed on Home from everywhere, including from on top of an open sheet.
  useEffect(() => {
    if (!MOBILE) return
    let handle = null
    import('@capacitor/app').then(({ App: CapApp }) => {
      CapApp.addListener('backButton', () => {
        // A sheet is the topmost thing on screen, so it takes the gesture first — the top one
        // only, since sheets stack. A `locked` sheet still swallows back rather than letting it
        // navigate away: it refuses the backdrop and the swipe for the same reason.
        if (useUI.getState().sheets.length) { useUI.getState().closeTop(); return }
        // Every tab navigates by absolute route, so there is no meaningful previous screen to
        // pop. Back means "up to Home", and from Home it means "leave", as Android expects.
        if (!window.location.hash.startsWith('#/home')) { nav('/home'); return }
        CapApp.exitApp()
      }).then(h => { handle = h })
    }).catch(() => {})

    return () => {
      if (handle && typeof handle.remove === 'function') handle.remove()
    }
  }, [])

  const authed = user || isGuest
  if (!ready && !authed) return (
    <div id="app">
      <div style={{ paddingTop: '44vh', display: 'flex', justifyContent: 'center', fontSize: 34, color: 'var(--label-3)' }}>
        <Icon name="dumbbell" />
      </div>
    </div>
  )

  return (
    <>
      <SupabaseBanner />
      <div id="app" className="vfade" key={loc.pathname}>
        <ErrorBoundary>
          {!authed ? <Login /> : (
            <Routes>
              <Route path="/home" element={<Home />} />
              <Route path="/plan" element={<Plan />} />
              <Route path="/plan/r/:id" element={<RoutineEdit />} />
              <Route path="/import" element={<ImportReview />} />
              <Route path="/import/r/:key" element={<DraftRoutineEdit />} />
              <Route path="/workout" element={<Workout />} />
              <Route path="/stats" element={<Stats />} />
              <Route path="/history" element={<History />} />
              <Route path="/library" element={<Library />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/admin" element={user?.admin ? <Admin /> : <Navigate to="/home" replace />} />
              <Route path="*" element={<Navigate to="/home" replace />} />
            </Routes>
          )}
        </ErrorBoundary>
      </div>
      <TabBar onStart={startFlow} />
      <RestTimer />
      <Modals />
      <Toast />
    </>
  )
}

export default function App() {
  const boot = useStore(s => s.boot)
  useEffect(() => { boot() }, [boot])
  return <HashRouter><Shell /></HashRouter>
}
