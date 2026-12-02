import { create } from 'zustand'
import { api } from '../lib/api.js'
import { localTZ } from '../lib/format.js'
import { registerCustom } from '../lib/exercises.js'
import { DEMO, DEMO_SEEDED } from '../lib/demo.js'
import { MOBILE, nativeLoad, nativeSave, syncReminder, saveSignOutBackup } from '../lib/mobile.js'
import { supabase, supabaseConfigured, getSession, supabaseSignOut } from '../lib/supabase.js'
import { syncWithSupabase } from '../lib/sync.js'
import { setDirty, resetDB, saveBase } from '../lib/db.js'
import { rebaseEdits } from '../lib/sync-engine.js'
import { recordConflicts, hasUnsynced } from '../lib/sync-merge.js'
import { useUI } from './useUI.js'
import { t } from '../lib/i18n.js'
import { migratePlans, syncLegacyWeek } from '../lib/plans.js'

const KEY = 'gym_state_v1'
export const DEF = {
  unit: 'kg', restSec: 90, sound: true, keepAwake: true, lang: 'en',
  theme: 'dark', accent: 'lime', body: 'male', targetW: null,
  bodyweight: [], routines: [], week: {}, dayPlan: {}, plans: [], activePlanId: null,
  exWeights: {}, workouts: [], active: null, customEx: [], gifSize: 'full',
  reminder: { on: false, time: '08:00', tz: null }, effort: null
}
const clone = o => JSON.parse(JSON.stringify(o))
const newSid = () => (globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2))

function loadState() {
  try {
    const raw = localStorage.getItem(KEY)
    // Every entry point into a state object goes through the plan migration, not just this
    // one: a state can also arrive from the server, from the native mirror or from a restored
    // backup, and each of those can predate plans. It is idempotent, so running it on all of
    // them costs nothing and missing one would leave a state with no schedule to resolve.
    if (raw) return migratePlans(Object.assign(clone(DEF), JSON.parse(raw)))
  } catch (e) { /* ignore */ }
  return migratePlans(clone(DEF))
}

const hasData = st => !!((st.workouts || []).length || (st.routines || []).length || (st.bodyweight || []).length)

export const useStore = create((set, get) => {
  let pushTm = null
  let saveTm = null

  // Mobile build: mirror the state into a file in the app's data directory (survives WebView
  // storage eviction) and keep the native reminder schedule in step with the weekly plan.
  const nativePersist = () => {
    clearTimeout(saveTm)
    saveTm = setTimeout(() => { saveTm = null; nativeSave(get().S); syncReminder(get().S) }, 800)
  }

  const persist = (S, push = true) => {
    // Id of this copy of the data: a new one whenever the state is replaced wholesale (see
    // lib/sync-engine.js). Kept by update(), which clones the current state.
    if (!S._sid) S._sid = newSid()
    migratePlans(S)
    syncLegacyWeek(S)
    S._ts = Date.now()
    registerCustom(S.customEx)
    localStorage.setItem(KEY, JSON.stringify(S))
    
    // Both platforms now: sync.js decides whether to push from this flag instead of assuming
    // the web is always dirty, which is how an untouched browser tab came to overwrite the
    // account. `push === false` is a state that just arrived from the server -- not an edit.
    if (push) {
      setDirty(true).catch(() => {})
    }
    
    set({ S })
    if (MOBILE) nativePersist()

    if (push && get().user) {
      clearTimeout(pushTm)
      pushTm = setTimeout(() => get().pushState(), 1500)
    }
  }

  // Preserve state before tab/app backgrounding
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    if (MOBILE && saveTm) {
      clearTimeout(saveTm)
      saveTm = null
      nativeSave(get().S)
    }
    if (pushTm) {
      clearTimeout(pushTm)
      pushTm = null
      get().pushState()
    }
  })

  // One sync cycle, on every platform, and the result is always applied here: the mobile path
  // used to drop it (audit loss path 1). Edits made while the cycle ran are re-applied on top
  // and stay unsynced, so the next cycle sends them (loss path 2).
  // Cycles run one at a time. A call while one runs waits for it and then runs a fresh cycle
  // with the newest state (calls in between share that one): handing the running cycle's result
  // to a caller holding a newer snapshot used to drop that caller's edits.
  let running = null, waiting = null
  const runSync = () => {
    if (!running) {
      running = syncCycle().finally(() => { running = null })
      return running
    }
    if (!waiting) waiting = running.catch(() => {}).then(() => { waiting = null; return runSync() })
    return waiting
  }

  const syncCycle = async () => {
    const u = get().user
    if (!u) return null
    const snapshot = get().S
    const res = await syncWithSupabase(snapshot, u.id)
    if (!res?.ok) {
      const issue = res?.authExpired ? 'auth' : res?.offline ? 'offline' : res?.paused ? 'paused' : 'error'
      if (issue === 'auth' && get().syncIssue !== 'auth') {
        useUI.getState().toast(t('Session expired — sign in again to sync. Your data stays on this device.'))
      }
      set({ syncIssue: issue })
      return res
    }
    // Signed out (or switched account) while the cycle ran: its result belongs to nobody here.
    if (get().user?.id !== u.id) return res
    const current = get().S
    const { state, conflicts } = rebaseEdits(snapshot, current, res.state)
    let next = Object.assign(clone(DEF), state, { active: current.active, _sid: current._sid })
    if (current._conflicts) next._conflicts = current._conflicts
    next = recordConflicts(next, [...res.conflicts, ...conflicts])
    persist(next, false)
    // The base goes to disk only after the state it describes: saved first, a crash in between
    // would leave records the server sent missing here, and the next cycle would read them as
    // deleted on this device and delete them everywhere.
    if (MOBILE) { clearTimeout(saveTm); saveTm = null; await nativeSave(get().S) }
    if (get().user?.id !== u.id) return res
    await saveBase(u.id, res.base)
    const pending = hasUnsynced(get().S, res.base.state)
    await setDirty(pending).catch(() => {})
    set({ syncIssue: null })
    if (pending) { clearTimeout(pushTm); pushTm = setTimeout(() => get().pushState(), 1500) }
    return res
  }

  // Everything a sign-out leaves behind on this device
  const clearLocalSession = () => {
    resetDB().catch(() => {})
    get().setUser(null)
    localStorage.removeItem('gym_guest')
    localStorage.removeItem('gym_dirty')
    localStorage.removeItem(KEY)
    persist(clone(DEF), false)
  }

  return {
    S: (() => { const s = loadState(); registerCustom(s.customEx); return s })(),
    user: (() => { try { return JSON.parse(localStorage.getItem('gym_user')) || null } catch { return null } })(),
    ready: false,
    syncIssue: null,   // null | 'auth' | 'offline' | 'paused' | 'error' (last sync attempt)

    // Mutate a draft of S via producer fn, then persist + schedule sync.
    update(mut, push = true) {
      const S = clone(get().S)
      mut(S)
      persist(S, push)
    },
    // Replaces the data wholesale (import, reset): a new copy, so sync merges it into the
    // account instead of reading what it lacks as deletions.
    replaceState(S, push = false) { const c = clone(S); delete c._sid; persist(c, push) },

    isGuest: () => localStorage.getItem('gym_guest') === '1',
    setGuest(v) { if (v) localStorage.setItem('gym_guest', '1'); else localStorage.removeItem('gym_guest'); set({}) },

    setUser(u) {
      if (u) { localStorage.setItem('gym_user', JSON.stringify(u)); localStorage.removeItem('gym_guest') }
      else localStorage.removeItem('gym_user')
      set({ user: u })
    },

    async pushState() {
      const u = get().user
      if (!u) return
      clearTimeout(pushTm)

      if (supabaseConfigured) {
        try { return await runSync() } catch (e) { console.error('[sync]', e); return { error: e.message } }
      }

      // Legacy Node.js API fallback
      try {
        await api('/api/data', { method: 'PUT', body: JSON.stringify({ state: get().S }) })
        localStorage.removeItem('gym_dirty')
      } catch (e) {
        localStorage.setItem('gym_dirty', '1')
      }
    },

    async pullState() {
      const u = get().user
      if (!u) return

      if (supabaseConfigured) {
        try { return await runSync() } catch (e) { console.error('[sync]', e); return { error: e.message } }
      }

      // Legacy Node.js API fallback
      try {
        const { state } = await api('/api/data')
        const S = get().S
        const dirty = localStorage.getItem('gym_dirty') === '1'
        if (state && (!hasData(S) || ((state._ts || 0) >= (S._ts || 0) && !dirty))) {
          const active = S.active
          const next = Object.assign(clone(DEF), state)
          if (active) next.active = active
          persist(next, false)
        } else if (hasData(S)) {
          await get().pushState()
        }
      } catch (e) { /* offline — keep local */ }
    },

    // Sync before signing out and report whether anything would stay behind unsynced.
    // { pending:false } or { pending:true, reason:'auth'|'offline'|'paused'|'timeout'|'error' }
    async checkBeforeSignOut(timeoutMs = 8000) {
      if (!supabaseConfigured || !get().user) return { pending: false }
      const res = await Promise.race([
        get().pushState(),
        new Promise(r => setTimeout(() => r({ timeout: true }), timeoutMs)),
      ])
      if (res?.ok) return hasUnsynced(get().S, res.base.state) ? { pending: true, reason: 'edited' } : { pending: false }
      const reason = res?.authExpired ? 'auth' : res?.offline ? 'offline' : res?.paused ? 'paused' : res?.timeout ? 'timeout' : 'error'
      return { pending: true, reason }
    },

    // Clears this device. Callers check checkBeforeSignOut() first; an automatic copy of
    // everything is saved regardless, so even a forced sign-out is recoverable.
    async signOut() {
      await saveSignOutBackup(get().S)
      if (supabaseConfigured) {
        await supabaseSignOut().catch(() => {})
      } else {
        try { await api('/api/logout', { method: 'POST', body: '{}' }) } catch (e) { /* */ }
      }
      clearLocalSession()
    },

    async signOutAll() {
      await saveSignOutBackup(get().S)
      if (supabaseConfigured) {
        await supabaseSignOut().catch(() => {})
      } else {
        await api('/api/logout/all', { method: 'POST', body: '{}' })
      }
      clearLocalSession()
    },

    async resetDemo() {
      const { buildDemoState } = await import('../lib/demoSeed.js')
      localStorage.removeItem('gym_dirty')
      persist(Object.assign(clone(DEF), buildDemoState()), false)
    },

    // Boot sequence
    async boot() {
      // 1. Mobile build: restore from native file mirror
      if (MOBILE) {
        const saved = await nativeLoad()
        const S = get().S
        if (saved && (!hasData(S) || (saved._ts || 0) >= (S._ts || 0))) {
          persist(Object.assign(clone(DEF), saved), false)
        } else if (hasData(S)) {
          nativeSave(S)
        }
        get().setGuest(true)
        syncReminder(get().S)

        // Check if there is an active Supabase session in background
        if (supabaseConfigured) {
          try {
            const session = await getSession()
            if (session?.user) {
              const u = {
                id: session.user.id,
                email: session.user.email,
                name: session.user.user_metadata?.full_name || session.user.email?.split('@')[0] || 'User',
              }
              get().setUser(u)
              // Non-blocking background sync
              get().pullState()
              // Name and role come from the profile (the APK never read it, so Admin was
              // unreachable on the phone). Background: the app is usable without it.
              supabase.from('profiles').select('name, role').eq('id', u.id).single()
                .then(({ data }) => {
                  if (!data || get().user?.id !== u.id) return
                  get().setUser({ ...get().user, name: data.name || u.name, admin: data.role === 'admin' })
                }, () => {})
            }
          } catch (e) {
            console.warn('[boot] Supabase session check:', e)
          }
        }

        set({ ready: true })
        return
      }

      // 2. Demo build (GitHub Pages)
      if (DEMO) {
        if (!localStorage.getItem(DEMO_SEEDED)) {
          localStorage.setItem(DEMO_SEEDED, '1')
          await get().resetDemo()
        }
        get().setGuest(true)
        set({ ready: true })
        return
      }

      // 3. Supabase Web Mode
      if (supabaseConfigured) {
        try {
          const session = await getSession()
          if (session?.user) {
            const { data: profile } = await supabase
              .from('profiles')
              .select('id, name, email, role')
              .eq('id', session.user.id)
              .single()

            const u = {
              id: session.user.id,
              email: session.user.email,
              name: profile?.name || session.user.user_metadata?.full_name || session.user.email?.split('@')[0] || 'User',
              admin: profile?.role === 'admin'
            }
            get().setUser(u)
            await get().pullState()
          } else {
            get().setUser(null)
          }
        } catch (e) {
          console.warn('[boot] Supabase web boot:', e)
        }
        set({ ready: true })
        return
      }

      // 4. Legacy Node.js API boot
      try {
        const me = await api('/api/me')
        get().setUser(me.user)
        await get().pullState()
        const tz = localTZ()
        if (get().S.reminder?.on && get().S.reminder.tz !== tz) {
          get().update(s => { s.reminder = { ...s.reminder, tz } })
        }
      } catch (e) {
        if (e.status === 401) get().setUser(null)
      }
      set({ ready: true })
    }
  }
})

export { hasData }
