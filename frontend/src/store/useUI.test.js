import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// useUI.js drives the native rest-timer notification (restTimer.js) and reconciles with it
// when the app comes back from the background — the WebView can freeze while minimized, and
// the user may have tapped +15s/-15s on the notification itself in the meantime, so the store's
// own clock can be stale relative to what the native side is actually counting down.
//
// Mirrors wakelock.test.js's fake-browser pattern: a minimal globalThis.document that supports
// visibilitychange, since that's the same event startRest()/timerTick already use for the
// existing "recompute from Date.now() while backgrounded" behavior.

vi.mock('../lib/restTimer.js', () => ({
  showRestTimer: vi.fn(),
  hideRestTimer: vi.fn(),
  getRestTimer: vi.fn(async () => null),
  onRestTimerEvent: vi.fn(() => () => {}),
}))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))
vi.mock('../lib/sound.js', () => ({ beep: vi.fn(), vibrate: vi.fn() }))

let storeState
vi.mock('./useStore.js', () => ({
  useStore: { getState: () => storeState },
}))

let listeners
function fakeDom() {
  listeners = new Set()
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.add(fn) },
    removeEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.delete(fn) },
  }
}
const fire = () => listeners.forEach(fn => fn())
const settle = () => new Promise(r => setTimeout(r, 0))
const background = async () => { globalThis.document.visibilityState = 'hidden'; fire(); await settle() }
const foreground = async () => { globalThis.document.visibilityState = 'visible'; fire(); await settle() }

let useUI, restTimerMod

beforeEach(async () => {
  vi.resetModules()
  fakeDom()
  storeState = { user: null, S: { sound: true } }
  ;({ useUI } = await import('./useUI.js'))
  restTimerMod = await import('../lib/restTimer.js')
  vi.clearAllMocks()
})
afterEach(() => { useUI.getState().stopRest(); delete globalThis.document })

describe('startRest(sec, label, nextLabel)', () => {
  it('shows the native timer with the default label and the sound setting from useStore', () => {
    storeState.S.sound = true
    useUI.getState().startRest(60)
    expect(restTimerMod.showRestTimer).toHaveBeenCalledTimes(1)
    const [endsAt, label, , sound] = restTimerMod.showRestTimer.mock.calls[0]
    expect(label).toBe('Rest')
    expect(sound).toBe(true)
    expect(endsAt).toBeGreaterThan(Date.now())
  })

  it('passes an explicit label and nextLabel through untouched', () => {
    useUI.getState().startRest(60, 'Descanso', 'Next: Squat')
    const [, label, nextLabel] = restTimerMod.showRestTimer.mock.calls[0]
    expect(label).toBe('Descanso')
    expect(nextLabel).toBe('Next: Squat')
  })

  it('reads sound = false from useStore.getState().S.sound', () => {
    storeState.S.sound = false
    useUI.getState().startRest(60)
    const [, , , sound] = restTimerMod.showRestTimer.mock.calls[0]
    expect(sound).toBe(false)
  })
})

describe('addRest(sec)', () => {
  it('re-shows the native timer keeping the label and nextLabel the rest started with', () => {
    useUI.getState().startRest(60, 'Descanso', 'Next: Squat')
    restTimerMod.showRestTimer.mockClear()
    useUI.getState().addRest(15)
    expect(restTimerMod.showRestTimer).toHaveBeenCalledTimes(1)
    const [, label, nextLabel] = restTimerMod.showRestTimer.mock.calls[0]
    expect(label).toBe('Descanso')
    expect(nextLabel).toBe('Next: Squat')
  })
})

describe('BR: background reconciliation adopts the native endsAt on a real drift', () => {
  it('adopts endsAt (and recomputes left) when the native timer differs by more than 1500ms', async () => {
    useUI.getState().startRest(90)
    const before = useUI.getState().timer
    const nativeEndsAt = before.endsAt + 5000 // e.g. user tapped +15s on the notification twice
    restTimerMod.getRestTimer.mockResolvedValue({ endsAt: nativeEndsAt })

    await background()
    await foreground()

    const after = useUI.getState().timer
    expect(after.endsAt).toBe(nativeEndsAt)
    expect(after.left).toBe(Math.max(0, Math.round((nativeEndsAt - Date.now()) / 1000)))
  })

  it('leaves the store endsAt alone when the native drift is within 1500ms (contraejemplo)', async () => {
    useUI.getState().startRest(90)
    const before = useUI.getState().timer
    restTimerMod.getRestTimer.mockResolvedValue({ endsAt: before.endsAt + 500 })

    await background()
    await foreground()

    expect(useUI.getState().timer.endsAt).toBe(before.endsAt)
  })

  it('leaves the store untouched when getRestTimer() resolves null', async () => {
    useUI.getState().startRest(90)
    const before = useUI.getState().timer
    restTimerMod.getRestTimer.mockResolvedValue(null)

    await background()
    await foreground()

    expect(useUI.getState().timer).toEqual(before)
  })
})

describe('BR: the native "skipped" event stops the rest timer', () => {
  it('calls stopRest() when the plugin reports the notification action was tapped', () => {
    useUI.getState().startRest(60)
    expect(restTimerMod.onRestTimerEvent).toHaveBeenCalled()
    const { onSkipped } = restTimerMod.onRestTimerEvent.mock.calls[restTimerMod.onRestTimerEvent.mock.calls.length - 1][0]
    onSkipped()
    expect(useUI.getState().timer).toBeNull()
  })
})
