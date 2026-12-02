// Fase 1.7 (port of upstream e47a5418d / 1d0f33219): a timed hold must not outlive the workout
// (or the exercise) it belongs to. Before the fix the hold kept counting after Discard and, when
// it ran out, wrote into a workout that no longer existed.
import { test, expect } from './fixtures.js'

async function startHold(page) {
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    const id = S.routines[0].ex[0].id
    S.active = { id: 'a-hold', d: '2026-12-01', start: Date.now(), routineId: null, name: 'Hold', bw: null, cur: 0,
      entries: [{ id, target: { mode: 'time', sec: 300, sets: 2 }, sets: [{ sec: 300, w: 0, done: false }, { sec: 300, w: 0, done: false }] }] }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/workout')
  await page.locator('.setgo').first().click()
  await expect(page.locator('#timer')).toBeVisible()
}

test('discarding the workout stops a running timed hold', async ({ seeded: page }) => {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await startHold(page)
  await page.getByRole('button', { name: /Descartar|Discard/ }).first().click()
  await page.getByRole('button', { name: /^(Descartar|Discard)$/ }).last().click()
  await expect(page.locator('#timer')).toBeHidden()
  await page.clock.runFor(400_000)
  expect(errors).toEqual([])
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).active)).toBeNull()
})

test('finishing the workout stops a running timed hold', async ({ seeded: page }) => {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await startHold(page)
  await page.getByRole('button', { name: /^(Terminar|Finish)$/ }).first().click()
  await page.getByRole('button', { name: /Terminar entrenamiento|Terminar igualmente|Finish workout|Finish anyway/ }).last().click()
  await expect(page.locator('#timer')).toBeHidden()
  await page.clock.runFor(400_000)
  expect(errors).toEqual([])
})

// Fase 2.2: the rest bar is one opaque row (−15 · time · +15 · Skip) that never covers the tab
// bar, keeps the toast above it, and gets out of the way of the on-screen keyboard.
async function startRest(page) {
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    const id = S.routines[0].ex[0].id
    S.active = { id: 'a-rest', d: '2026-12-01', start: Date.now(), routineId: null, name: 'Rest', bw: null, cur: 0,
      entries: [{ id, target: { sets: 3, reps: 8 }, sets: [{ w: 40, r: 8, done: false }, { w: 40, r: 8, done: false }, { w: 40, r: 8, done: false }] }] }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/workout')
  await page.locator('.setrow .chk').first().click()
  await expect(page.locator('#timer')).toBeVisible()
}

test('rest bar: one row, opaque, above the tab bar', async ({ seeded: page }) => {
  await startRest(page)
  const box = await page.evaluate(() => {
    const t = document.getElementById('timer').getBoundingClientRect()
    const tab = document.getElementById('tabbar').getBoundingClientRect()
    const clock = document.querySelector('#timer .t').getBoundingClientRect()
    const btns = [...document.querySelectorAll('#timer button')].map(b => { const r = b.getBoundingClientRect(); return r.top + r.height / 2 })
    btns.push(clock.top + clock.height / 2)
    const bg = getComputedStyle(document.getElementById('timer')).backgroundColor
    return { bottom: t.bottom, tabTop: tab.top, h: t.height, spread: Math.max(...btns) - Math.min(...btns), n: btns.length - 1, bg }
  })
  expect(box.n).toBe(3)
  expect(box.spread, 'clock and controls on one row').toBeLessThan(8)
  expect(box.h).toBeLessThan(80)
  expect(box.bottom).toBeLessThanOrEqual(box.tabTop + 1)
  expect(box.bg, 'opaque background').not.toMatch(/rgba\(.*, 0(\.\d+)?\)|\/ 0?\.\d|transparent/)
  expect(await page.locator('#timer').getByText(/^\d+:\d\d$/).count()).toBe(1)
})

test('rest bar: a toast shows above it, not on top of it', async ({ seeded: page }) => {
  await startRest(page)
  await page.evaluate(async () => { const { useUI } = await import('/src/store/useUI.js'); useUI.getState().toast('hola') })
  await expect(page.locator('#toast.show')).toBeVisible()
  const r = await page.evaluate(() => ({ toast: document.getElementById('toast').getBoundingClientRect().bottom, timer: document.getElementById('timer').getBoundingClientRect().top }))
  expect(r.toast).toBeLessThanOrEqual(r.timer)
})

test('rest bar and tab bar step aside while typing', async ({ seeded: page }) => {
  await startRest(page)
  await page.evaluate(() => { document.body.classList.add('kbd') })
  await expect(page.locator('#timer')).toBeHidden()
  await expect(page.locator('#tabbar')).toBeHidden()
})

test('a docked keyboard (viewport shrinks while a field has focus) sets body.kbd, and closing it clears it', async ({ seeded: page }) => {
  await startRest(page)
  const vp = page.viewportSize()
  await page.locator('.setrow input').nth(2).focus()
  await page.setViewportSize({ width: vp.width, height: vp.height - 300 })
  await expect(page.locator('body')).toHaveClass(/kbd/)
  await expect(page.locator('#timer')).toBeHidden()
  await page.setViewportSize(vp)
  await page.locator('.setrow input').nth(2).blur()
  await expect(page.locator('body')).not.toHaveClass(/kbd/)
  await expect(page.locator('#timer')).toBeVisible()
})
