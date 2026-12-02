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
