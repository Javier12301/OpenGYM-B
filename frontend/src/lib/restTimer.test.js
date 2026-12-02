import { describe, it, expect, beforeEach, vi } from 'vitest'

// restTimer.js is a wrapper around the native "RestTimer" Capacitor plugin (Android). It is
// purely cosmetic — a rest countdown shown in the status bar / notification shade — so every
// call must swallow plugin errors and never throw into a workout. Outside MOBILE it must be a
// complete no-op / null, since the plugin does not exist on web/guest builds.
//
// Same pattern as wakelock.test.js: MOBILE is a build-time constant read once at module load,
// so each test that needs a different value resets the module registry and re-imports.

// registerPlugin() does not hand back a plain object: it is a Proxy that turns EVERY property
// read into a native call. A plain-object mock silently forgives `await registerPlugin(...)`,
// which on a real device fires RestTimer.then() -> "not implemented on android" and hangs the
// await so the plugin is never called at all. The proxy below reproduces that, so the wrapper
// has to keep the plugin object out of any await.
let RestTimerMock
function makeRestTimerMock() {
  const methods = {
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    get: vi.fn(async () => ({ endsAt: 0 })),
    addListener: vi.fn(() => ({ remove: vi.fn() })),
  }
  RestTimerMock = new Proxy(methods, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (typeof prop === 'string') {
        throw new Error(`"RestTimer.${prop}()" is not implemented on android`)
      }
      return undefined
    },
  })
  return RestTimerMock
}

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(() => RestTimerMock),
}))

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: vi.fn(async () => ({ display: 'granted' })),
    requestPermissions: vi.fn(async () => ({ display: 'granted' })),
  },
}))

const settle = () => new Promise(r => setTimeout(r, 0))

async function load(mobile) {
  vi.resetModules()
  makeRestTimerMock()
  vi.doMock('./mobile.js', () => ({ MOBILE: mobile }))
  return import('./restTimer.js')
}

beforeEach(() => { vi.clearAllMocks() })

describe('outside MOBILE — every call is a no-op / null and never throws', () => {
  let showRestTimer, hideRestTimer, getRestTimer, onRestTimerEvent

  beforeEach(async () => {
    ;({ showRestTimer, hideRestTimer, getRestTimer, onRestTimerEvent } = await load(false))
  })

  it('showRestTimer does not touch the plugin', async () => {
    await showRestTimer(Date.now() + 1000, 'Rest', 'Next', true)
    await settle()
    expect(RestTimerMock.start).not.toHaveBeenCalled()
  })

  it('hideRestTimer does not touch the plugin', async () => {
    await hideRestTimer()
    await settle()
    expect(RestTimerMock.stop).not.toHaveBeenCalled()
  })

  it('getRestTimer resolves to null without calling the plugin', async () => {
    await expect(getRestTimer()).resolves.toBeNull()
    expect(RestTimerMock.get).not.toHaveBeenCalled()
  })

  it('onRestTimerEvent registers nothing and returns a working no-op cleanup', () => {
    const cleanup = onRestTimerEvent({ onChanged: vi.fn(), onSkipped: vi.fn() })
    expect(RestTimerMock.addListener).not.toHaveBeenCalled()
    expect(() => cleanup()).not.toThrow()
  })
})

describe('MOBILE — getRestTimer()', () => {
  let getRestTimer

  beforeEach(async () => { ;({ getRestTimer } = await load(true)) })

  it('calls RestTimer.get() and returns { endsAt }', async () => {
    RestTimerMock.get.mockResolvedValue({ endsAt: 123456 })
    await expect(getRestTimer()).resolves.toEqual({ endsAt: 123456 })
    expect(RestTimerMock.get).toHaveBeenCalledTimes(1)
  })

  it('returns null when the native side reports endsAt <= 0 (no timer running)', async () => {
    RestTimerMock.get.mockResolvedValue({ endsAt: 0 })
    await expect(getRestTimer()).resolves.toBeNull()
  })

  it('returns null when the native side reports a negative endsAt', async () => {
    RestTimerMock.get.mockResolvedValue({ endsAt: -1 })
    await expect(getRestTimer()).resolves.toBeNull()
  })

  it('returns null instead of throwing when the plugin call rejects', async () => {
    RestTimerMock.get.mockRejectedValue(new Error('plugin unavailable'))
    await expect(getRestTimer()).resolves.toBeNull()
  })
})

describe('MOBILE — showRestTimer(endsAt, label, nextLabel, sound)', () => {
  let showRestTimer

  beforeEach(async () => { ;({ showRestTimer } = await load(true)) })

  it('starts the native timer with endsAt, label, nextLabel and sound', async () => {
    const endsAt = Date.now() + 90000
    await showRestTimer(endsAt, 'Rest', 'Next: Squat', true)
    await settle()
    expect(RestTimerMock.start).toHaveBeenCalledTimes(1)
    const arg = RestTimerMock.start.mock.calls[0][0]
    expect(arg.endsAt).toBe(endsAt)
    expect(arg.label).toBe('Rest')
    expect(arg.nextLabel).toBe('Next: Squat')
    expect(arg.sound).toBe(true)
  })

  it('never propagates a rejection from the plugin — cosmetic only', async () => {
    RestTimerMock.start.mockRejectedValue(new Error('native boom'))
    await expect(showRestTimer(Date.now() + 1000, 'Rest', '', false)).resolves.toBeUndefined()
  })
})

describe('MOBILE — hideRestTimer()', () => {
  it('stops the native timer', async () => {
    const { hideRestTimer } = await load(true)
    await hideRestTimer()
    await settle()
    expect(RestTimerMock.stop).toHaveBeenCalledTimes(1)
  })

  it('never propagates a rejection from the plugin', async () => {
    const { hideRestTimer } = await load(true)
    RestTimerMock.stop.mockRejectedValue(new Error('native boom'))
    await expect(hideRestTimer()).resolves.toBeUndefined()
  })
})

describe('MOBILE — onRestTimerEvent({ onChanged, onSkipped })', () => {
  let onRestTimerEvent

  beforeEach(async () => { ;({ onRestTimerEvent } = await load(true)) })

  it('registers restTimerChanged and carries the native endsAt through to onChanged', async () => {
    const onChanged = vi.fn()
    onRestTimerEvent({ onChanged, onSkipped: vi.fn() })
    await settle()
    expect(RestTimerMock.addListener).toHaveBeenCalledWith('restTimerChanged', expect.any(Function))
    const handler = RestTimerMock.addListener.mock.calls.find(c => c[0] === 'restTimerChanged')[1]
    handler({ endsAt: 555 })
    expect(onChanged).toHaveBeenCalledTimes(1)
    // The exact argument shape (raw payload vs. extracted number) is an implementation choice —
    // what the contract fixes is that the native endsAt reaches onChanged.
    const arg = onChanged.mock.calls[0][0]
    expect(arg === 555 || arg?.endsAt === 555).toBe(true)
  })

  it('registers restTimerSkipped and calls onSkipped', async () => {
    const onSkipped = vi.fn()
    onRestTimerEvent({ onChanged: vi.fn(), onSkipped })
    await settle()
    expect(RestTimerMock.addListener).toHaveBeenCalledWith('restTimerSkipped', expect.any(Function))
    const handler = RestTimerMock.addListener.mock.calls.find(c => c[0] === 'restTimerSkipped')[1]
    handler({})
    expect(onSkipped).toHaveBeenCalledTimes(1)
  })

  it('returns a cleanup function that removes both listeners', async () => {
    const removeChanged = vi.fn()
    const removeSkipped = vi.fn()
    RestTimerMock.addListener
      .mockReturnValueOnce({ remove: removeChanged })
      .mockReturnValueOnce({ remove: removeSkipped })
    const cleanup = onRestTimerEvent({ onChanged: vi.fn(), onSkipped: vi.fn() })
    await settle()
    cleanup()
    expect(removeChanged).toHaveBeenCalled()
    expect(removeSkipped).toHaveBeenCalled()
  })
})

// Fase 2.7: the permission dialog belongs to the start of a workout, never to a rest mid-set.
describe('MOBILE — notification permission', () => {
  it('a rest never asks; without permission it simply shows no notification', async () => {
    const { showRestTimer } = await load(true)
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    LocalNotifications.checkPermissions.mockResolvedValueOnce({ display: 'prompt' })
    await showRestTimer(Date.now() + 60000, 'Rest', '', true)
    await settle()
    expect(LocalNotifications.requestPermissions).not.toHaveBeenCalled()
    expect(RestTimerMock.start).not.toHaveBeenCalled()
  })

  it('askNotificationPermission prompts only while the answer is still open', async () => {
    const { askNotificationPermission } = await load(true)
    const { LocalNotifications } = await import('@capacitor/local-notifications')
    LocalNotifications.checkPermissions.mockResolvedValueOnce({ display: 'prompt' })
    await askNotificationPermission()
    expect(LocalNotifications.requestPermissions).toHaveBeenCalledTimes(1)
    LocalNotifications.checkPermissions.mockResolvedValueOnce({ display: 'denied' })
    await askNotificationPermission()
    expect(LocalNotifications.requestPermissions).toHaveBeenCalledTimes(1)
  })
})
