// Mobile build (VITE_MOBILE=1) — the standalone app-store version (Capacitor native shell).
//
// There is no backend: nothing to sign in to, everything lives on the phone. Unlike guest
// mode in a browser, this is the user's only copy of their training log, so it can't depend
// on WebView localStorage alone (iOS evicts that under storage pressure). Every persist()
// therefore also lands in a JSON file in the app's private data directory, and boot()
// restores from it. The workout reminder uses native local notifications scheduled per
// planned weekday — no server involved, unlike Web Push in the self-hosted version.
//
// Like the demo build, MOBILE is replaced at build time, so all of this folds away in
// web bundles; the Capacitor plugins are only ever imported behind it.
import { t } from './i18n.js'

export const MOBILE = import.meta.env.VITE_MOBILE === '1'

const FILE = 'opengym-state.json'

export async function nativeLoad() {
  try {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
    const r = await Filesystem.readFile({ path: FILE, directory: Directory.Data, encoding: Encoding.UTF8 })
    return JSON.parse(r.data)
  } catch (e) { return null }   // first launch, or unreadable — localStorage copy takes over
}

export async function nativeSave(state) {
  try {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
    await Filesystem.writeFile({ path: FILE, directory: Directory.Data, data: JSON.stringify(state), encoding: Encoding.UTF8 })
  } catch (e) { /* keep the localStorage copy */ }
}

// (Re)schedule the workout-day reminder: one repeating notification per weekday that has a
// routine in the weekly plan. Cheap enough to run after any state change — the plan or the
// reminder time may just have been edited. `interactive` gates the OS permission prompt to
// the Settings toggle; a background resync never pops a dialog.
export async function syncReminder(S, interactive = false) {
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    await LocalNotifications.cancel({ notifications: [0, 1, 2, 3, 4, 5, 6].map(d => ({ id: 100 + d })) }).catch(() => {})
    const r = S.reminder
    if (!r?.on) return true
    let perm = await LocalNotifications.checkPermissions()
    if (perm.display !== 'granted' && interactive) perm = await LocalNotifications.requestPermissions()
    if (perm.display !== 'granted') return false
    const [hour, minute] = (r.time || '08:00').split(':').map(Number)
    const notifications = Object.entries(S.week || {})
      .filter(([, rid]) => rid && (S.routines || []).some(x => x.id === rid))
      .map(([day, rid]) => ({
        id: 100 + Number(day),
        title: t('Workout day'),
        body: t('{0} is on the plan today — let’s go!', S.routines.find(x => x.id === rid).name),
        // Capacitor weekdays are 1 (Sunday) … 7 (Saturday); S.week uses getDay() 0…6.
        schedule: { on: { weekday: Number(day) + 1, hour, minute }, allowWhileIdle: true },
      }))
    if (notifications.length) await LocalNotifications.schedule({ notifications })
    return true
  } catch (e) { return false }
}

// WKWebView can't do blob-URL downloads, so the backup goes out through the OS share sheet
// (Files, AirDrop, mail, …) from a temp file instead.
export async function shareExport(json, filename) {
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
  const { Share } = await import('@capacitor/share')
  const w = await Filesystem.writeFile({ path: filename, directory: Directory.Cache, data: json, encoding: Encoding.UTF8 })
  await Share.share({ title: filename, url: w.uri })
}

// Automatic copy of the whole state taken right before a sign-out clears the device. Private app
// storage on mobile (backups/, newest 3 kept), localStorage on the web (newest 3). Never throws:
// a failed backup must not block signing out, and the caller already warned about unsynced data.
export const SIGNOUT_BACKUPS_KEEP = 3
export async function saveSignOutBackup(state) {
  const json = JSON.stringify(state)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  try {
    if (!MOBILE) {
      const list = JSON.parse(localStorage.getItem('gym_signout_backups') || '[]')
      list.push({ at: stamp, state: json })
      localStorage.setItem('gym_signout_backups', JSON.stringify(list.slice(-SIGNOUT_BACKUPS_KEEP)))
      return true
    }
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
    await Filesystem.writeFile({ path: `backups/opengym-signout-backup-${stamp}.json`, directory: Directory.Data,
      data: json, encoding: Encoding.UTF8, recursive: true })
    const { files } = await Filesystem.readdir({ path: 'backups', directory: Directory.Data })
    const old = files.map(f => f.name || f).filter(n => n.startsWith('opengym-signout-backup-')).sort()
      .slice(0, -SIGNOUT_BACKUPS_KEEP)
    for (const n of old) await Filesystem.deleteFile({ path: `backups/${n}`, directory: Directory.Data }).catch(() => {})
    return true
  } catch (e) {
    console.warn('[signout] backup failed', e)
    return false
  }
}

// Capacitor's app-resume event. More dependable than `visibilitychange` for "the user just came
// back from WhatsApp", which is the moment anything that ran natively while frozen has to be
// reconciled. Returns a cleanup function; a no-op off mobile.
export function onAppResume(fn) {
  if (!MOBILE) return () => {}
  let handle = null, cancelled = false
  import('@capacitor/app')
    .then(({ App }) => App.addListener('resume', fn))
    .then(h => { if (cancelled) h.remove(); else handle = h })
    .catch(() => {})
  return () => { cancelled = true; try { handle && handle.remove() } catch (e) { /* */ } }
}

// Copy text to the clipboard. `navigator.clipboard` needs a secure context and is missing or
// blocked in enough places (an http:// LAN build, an older WebView, a denied permission) that a
// silent failure here would look like the button did nothing — so there is a fallback, and the
// caller is told whether it worked.
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch (e) { /* fall through */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    // Off-screen rather than hidden: a display:none element cannot be selected.
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0;'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch (e) { return false }
}
