import { create } from 'zustand'
import { uid } from '../lib/format.js'
import { beep, vibrate } from '../lib/sound.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { showRestTimer, hideRestTimer, getRestTimer, onRestTimerEvent } from '../lib/restTimer.js'
import { onAppResume } from '../lib/mobile.js'
import { useStore } from './useStore.js'

// Fire-and-forget: lets the server push a "rest over" alert if this tab gets suspended
// before the local timer completes. No-ops for guests / offline.
const pushRestTimer = sec => { if (useStore.getState().user) api('/api/push/rest-timer', { method: 'POST', body: JSON.stringify({ seconds: sec }) }).catch(() => {}) }
const cancelPushRestTimer = () => { if (useStore.getState().user) api('/api/push/rest-timer/cancel', { method: 'POST', body: '{}' }).catch(() => {}) }

let toastTm = null
let timerInt = null
let timerTick = null
let timerOff = []      // cleanups for the native listeners a running rest holds open
let workInt = null
let workTick = null
let workDone = null

export const useUI = create((set, get) => ({
  sheets: [],          // { id, render:(close)=>JSX, kind:'sheet'|'center', locked }
  toastMsg: '',
  toastAction: null,   // { label, onClick } shown beside the message
  timer: null,         // rest countdown between sets — { left, total, endsAt, label, nextLabel }
  work: null,          // work countdown DURING a timed set (issue #16) — { left, total, endsAt, label }
  // An import under review (see lib/draft.js). Held here, never in S: nothing reaches the real
  // routines until the review screen commits it. Lost on reload by design — it is seconds old.
  draft: null,

  setDraft(draft) { set({ draft }) },
  // Same producer style as the main store's `update`, on a copy, so a render never sees a half-edit.
  editDraft(mut) {
    const d = get().draft
    if (!d) return
    const next = structuredClone(d)
    mut(next)
    set({ draft: next })
  },

  openSheet(render, { kind = 'sheet', locked = false } = {}) {
    const id = uid()
    set(s => ({ sheets: [...s.sheets, { id, render, kind, locked }] }))
    const close = () => get().closeSheet(id)
    return { id, close, lock: v => set(s => ({ sheets: s.sheets.map(x => x.id === id ? { ...x, locked: v } : x) })) }
  },
  closeSheet(id) { set(s => ({ sheets: s.sheets.filter(x => x.id !== id) })) },
  closeAll() { set({ sheets: [] }) },
  // Dismiss the topmost sheet, the way the backdrop and the swipe-down do — `sheets` is a real
  // stack (a sheet can open another over it), and a `locked` one is refusing to close on
  // purpose. Returns whether anything was dismissed, so a caller like the Android back button
  // knows whether the gesture was consumed here or should fall through to navigation.
  closeTop() {
    const top = get().sheets[get().sheets.length - 1]
    if (!top || top.locked) return false
    get().closeSheet(top.id)
    return true
  },

  // `action` is an optional { label, onClick } — an escape hatch for things the app now does
  // on its own. Announcing the decision with one tap to revise it beats stopping to ask.
  toast(msg, action = null) {
    set({ toastMsg: msg, toastAction: action })
    clearTimeout(toastTm)
    toastTm = setTimeout(() => set({ toastMsg: '', toastAction: null }), action ? 4200 : 2200)
  },

  // `label` and `nextLabel` are what the Android notification shows — the exercise you just
  // finished and the one coming up. Both optional: without them it still reads "Rest".
  startRest(sec, label, nextLabel) {
    get().stopRest()
    const endsAt = Date.now() + sec * 1000
    const title = label || t('Rest')
    set({ timer: { left: sec, total: sec, endsAt, label: title, nextLabel: nextLabel || '' } })
    pushRestTimer(sec)
    showRestTimer(endsAt, title, nextLabel, useStore.getState().S.sound)
    timerTick = () => {
      const tm = get().timer
      if (!tm) return
      const left = Math.max(0, Math.round((tm.endsAt - Date.now()) / 1000))
      if (left === tm.left) return
      const snd = useStore.getState().S.sound
      if (left <= 0) {
        beep(snd, 880, 0.15); beep(snd, 880, 0.15, 0.25); beep(snd, 1320, 0.4, 0.5)
        vibrate([200, 100, 200]); get().toast(t('Rest over — next set!')); get().stopRest(); return
      }
      if (left <= 3) beep(snd, 660, 0.1)
      set({ timer: { ...tm, left } })
    }
    timerInt = setInterval(timerTick, 1000)
    document.addEventListener('visibilitychange', timerTick)
    // Coming back from another app, the native deadline outranks ours: the WebView was frozen,
    // so a tap on the notification's ±15s never reached this store. `visibilitychange` covers
    // the same moment on the web side and is harmless to run twice — syncRest() no-ops when
    // the two already agree.
    const onResume = () => { get().syncRest() }
    document.addEventListener('visibilitychange', onResume)
    timerOff.push(() => document.removeEventListener('visibilitychange', onResume))
    timerOff.push(onAppResume(onResume))
    timerOff.push(onRestTimerEvent({
      onChanged: ev => { const at = Number(ev && ev.endsAt) || 0; if (at > 0) get().adoptRestDeadline(at) },
      onSkipped: () => get().stopRest(),
    }))
  },

  // Adopt a deadline decided natively (notification buttons) instead of by this store.
  adoptRestDeadline(endsAt) {
    const tm = get().timer
    // A sub-second gap is just clock jitter between the two sides, not a real edit.
    if (!tm || Math.abs(endsAt - tm.endsAt) <= 1500) return
    const left = Math.max(0, Math.round((endsAt - Date.now()) / 1000))
    set({ timer: { ...tm, endsAt, left, total: Math.max(tm.total, left) } })
    if (timerTick) timerTick()
  },
  async syncRest() {
    if (!get().timer) return
    const native = await getRestTimer()
    if (!native) return          // no plugin, or nothing running natively — keep what we have
    get().adoptRestDeadline(native.endsAt)
  },

  addRest(sec) {
    const tm = get().timer
    if (!tm) return
    const left = tm.left + sec
    // taking off more than is left means "I'm ready now" — same as skipping, and it keeps a
    // negative duration out of both the progress bar and the server-side push schedule
    if (left <= 0) { get().stopRest(); return }
    const endsAt = tm.endsAt + sec * 1000
    set({ timer: { ...tm, left, total: tm.total + sec, endsAt } })
    pushRestTimer(left)
    showRestTimer(endsAt, tm.label, tm.nextLabel, useStore.getState().S.sound)
  },
  stopRest() {
    if (timerInt) clearInterval(timerInt); timerInt = null
    if (timerTick) document.removeEventListener('visibilitychange', timerTick); timerTick = null
    for (const off of timerOff.splice(0)) { try { off() } catch (e) { /* */ } }
    if (get().timer) { cancelPushRestTimer(); hideRestTimer() }
    set({ timer: null })
  },

  /* ---- work timer (issue #16) ----
     Times the set itself, not the recovery after it. Kept separate from the rest timer on
     purpose: the two mean opposite things, they must never run together, and a work set is
     something you are watching — so it gets no server push (that endpoint says "rest over",
     and a plank does not need a notification you are staring at anyway).
     `onDone(elapsedSec)` is called both when the countdown reaches zero and on an early
     finish; the elapsed time is what actually gets logged, so stopping at 0:38 of a 0:45
     hold records 0:38 rather than crediting the full target. */
  startWork(sec, label, onDone) {
    get().stopWork()
    get().stopRest()
    const total = Math.max(1, Math.round(sec) || 1)
    const endsAt = Date.now() + total * 1000
    workDone = onDone
    set({ work: { left: total, total, endsAt, label } })
    workTick = () => {
      const wk = get().work
      if (!wk) return
      const left = Math.max(0, Math.round((wk.endsAt - Date.now()) / 1000))
      if (left === wk.left) return
      const snd = useStore.getState().S.sound
      if (left <= 0) {
        beep(snd, 880, 0.15); beep(snd, 880, 0.15, 0.25); beep(snd, 1320, 0.4, 0.5)
        vibrate([200, 100, 200])
        const done = workDone
        get().stopWork()
        if (done) done(wk.total)
        return
      }
      if (left <= 3) beep(snd, 660, 0.1)
      set({ work: { ...wk, left } })
    }
    workInt = setInterval(workTick, 1000)
    document.addEventListener('visibilitychange', workTick)
  },
  // Ended the hold early — log what was actually held.
  finishWorkEarly() {
    const wk = get().work
    if (!wk) return
    const elapsed = Math.max(1, wk.total - wk.left)
    const done = workDone
    vibrate(30)
    get().stopWork()
    if (done) done(elapsed)
  },
  // Abandon without logging anything.
  stopWork() {
    if (workInt) clearInterval(workInt); workInt = null
    if (workTick) document.removeEventListener('visibilitychange', workTick); workTick = null
    workDone = null
    set({ work: null })
  }
}))
