// Live rest countdown in the Android status bar / notification shade while the app is
// minimized. The native side owns three things the WebView cannot: the ticking (Android renders
// it from `endsAt`), the 30s/10s/finish cues (AlarmManager alarms — a frozen WebView fires no
// setInterval, which is why the "rest over" beep used to be silent whenever it mattered), and
// the −15s/+15s/Skip buttons on the notification itself.
//
// Purely an enhancement: any failure here must never interrupt a workout, so every call
// swallows its own errors and no-ops off mobile.
import { MOBILE } from './mobile.js'

// startRest() stops any running timer before starting the new one, so a hide and a show are
// routinely in flight together. Both await a dynamic import, so without a queue the hide can
// land last and cancel the notification that was just posted.
let queue = Promise.resolve()
const enqueue = fn => { queue = queue.then(fn, fn).catch(() => {}); return queue }

// registerPlugin() hands back a Proxy that turns ANY property read into a native call. Returning
// it straight out of an async function makes the runtime probe it for `.then`, the Proxy
// manufactures one, and Capacitor forwards it to the device as RestTimer.then() -- which fails
// with "not implemented on android" and leaves the await hanging forever, so start() is never
// reached. Boxing the proxy keeps it out of the await. Memoised too: registering twice warns.
let box = null
const plugin = async () => {
  if (!box) {
    const { registerPlugin } = await import('@capacitor/core')
    box = { p: registerPlugin('RestTimer') }
  }
  return box
}

// The OS asks once, when a workout starts — not in the middle of a set, which is where the first
// rest used to pop the dialog. A rest only checks; without the permission the in-app timer still
// runs, there is just no notification.
export function askNotificationPermission() {
  if (!MOBILE) return
  return enqueue(async () => {
    try {
      const { LocalNotifications } = await import('@capacitor/local-notifications')
      const perm = await LocalNotifications.checkPermissions()
      if (perm.display === 'prompt' || perm.display === 'prompt-with-rationale') await LocalNotifications.requestPermissions()
    } catch (e) { /* no notifications, no harm */ }
  })
}

export function showRestTimer(endsAt, label, nextLabel, sound) {
  if (!MOBILE) return
  return enqueue(async () => {
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    const perm = await LocalNotifications.checkPermissions()
    if (perm.display !== 'granted') return
    try {
      const { p: RestTimer } = await plugin()
      await RestTimer.start({ endsAt, label: label || '', nextLabel: nextLabel || '', sound: sound !== false })
    } catch (e) { /* cosmetic only */ }
  })
}

export function hideRestTimer() {
  if (!MOBILE) return
  return enqueue(async () => {
    try {
      const { p: RestTimer } = await plugin()
      await RestTimer.stop()
    } catch (e) { /* cosmetic only */ }
  })
}

// The deadline as the native side knows it. While the WebView was frozen the user may have
// tapped +15s on the notification, so on resume this — not the store — is the source of truth.
// null means "nothing to say": no timer, no plugin, or the call failed.
export function getRestTimer() {
  if (!MOBILE) return Promise.resolve(null)
  // Through the same queue as start/stop, or a read landing between a queued hide and the show
  // after it answers with the previous rest’s deadline.
  return enqueue(async () => {
    try {
      const { p: RestTimer } = await plugin()
      const r = await RestTimer.get()
      const endsAt = Number(r && r.endsAt)
      return endsAt > 0 ? { endsAt } : null
    } catch (e) { return null }
  })
}

// Fires when the notification's own buttons change or end the rest. Best-effort: if Android
// killed the app the events never arrive at all, which is what getRestTimer() covers.
// Returns a cleanup function.
export function onRestTimerEvent({ onChanged, onSkipped } = {}) {
  if (!MOBILE) return () => {}
  const handles = []
  let cancelled = false
  ;(async () => {
    try {
      const { p: RestTimer } = await plugin()
      const add = async (name, fn) => {
        if (!fn) return
        const h = await RestTimer.addListener(name, fn)
        if (cancelled) h.remove(); else handles.push(h)
      }
      await add('restTimerChanged', onChanged)
      await add('restTimerSkipped', onSkipped)
    } catch (e) { /* no native events; resume reconciliation still covers it */ }
  })()
  return () => {
    cancelled = true
    for (const h of handles.splice(0)) { try { h.remove() } catch (e) { /* */ } }
  }
}

// "Display over other apps" for the floating rest bubble. There is no stored setting behind it:
// the OS permission IS the setting, so nothing can drift out of sync with what the system will
// actually allow. Android offers no result callback for that screen, so the caller re-reads
// overlayGranted() when the app resumes.
export async function overlayGranted() {
  if (!MOBILE) return false
  try {
    const { p: RestTimer } = await plugin()
    const r = await RestTimer.overlayStatus()
    return !!(r && r.granted)
  } catch (e) { return false }
}

export async function requestOverlay() {
  if (!MOBILE) return
  try {
    const { p: RestTimer } = await plugin()
    await RestTimer.requestOverlay()
  } catch (e) { /* no such settings screen on this ROM */ }
}
