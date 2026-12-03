// Fase 3a: plates for the next set, as one quiet line, and the sheet behind it.
import { test, expect } from './fixtures.js'

const BARBELL = '0023', DUMBBELL = '1274'

async function startWith(page, id, w) {
  await page.evaluate(([id, w]) => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.unit = 'kg'
    S.active = { id: 'a-p', d: '2026-12-01', start: Date.now(), routineId: null, name: 'P', bw: null, cur: 0,
      entries: [{ id, target: { sets: 2, reps: 8 }, sets: [{ w, r: 8, done: false }, { w, r: 8, done: false }] }] }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  }, [id, w])
  await page.reload()
  await page.goto('/#/workout')
  await expect(page.locator('.setrow').first()).toBeVisible()
}

test('a barbell set shows its plates per side under the next set only', async ({ seeded: page }) => {
  await startWith(page, BARBELL, 72.5)
  const line = page.getByTestId('plates-line')
  await expect(line).toHaveCount(1)
  await expect(line).toHaveText(/25 \+ 1[.,]25 (por lado|per side)/)
})

test('dumbbells get no plates line', async ({ seeded: page }) => {
  await startWith(page, DUMBBELL, 20)
  await expect(page.getByTestId('plates-line')).toHaveCount(0)
})

test('the sheet changes the bar for this exercise and the line follows', async ({ seeded: page }) => {
  await startWith(page, BARBELL, 60)
  await expect(page.getByTestId('plates-line')).toHaveText(/^20 (por lado|per side)$/)
  await page.getByTestId('plates-line').click()
  await expect(page.getByTestId('plates-stack')).toBeVisible()
  await page.locator('.sheet .stp button').last().click()   // bar 20 → 22.5
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plates-line')).toHaveText(/^15 \+ 2[.,]5 \+ 1[.,]25 (por lado|per side)$/)
  const eq = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).equipment)
  expect(eq['0023']).toEqual({ kind: 'bar', bar: 22.5 })
})

test('turning plates off for the exercise removes the line', async ({ seeded: page }) => {
  await startWith(page, BARBELL, 60)
  await page.getByTestId('plates-line').click()
  await page.locator('.sheet .seg button').last().click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plates-line')).toHaveCount(0)
})
