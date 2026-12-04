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

test('tapping plates builds the load and "Use" writes it into this set and the next ones planned with it', async ({ seeded: page }) => {
  await startWith(page, BARBELL, 60)
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.equipment = { '0023': { kind: 'bar', bar: 10 } }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await expect(page.getByTestId('plates-line')).toHaveText(/^25 (por lado|per side)$/)
  await page.getByTestId('plates-line').click()
  await expect(page.getByTestId('plates-total')).toContainText('60')
  await page.getByRole('button', { name: /Clear|Borrar/ }).click()
  const add = page.getByTestId('plates-add')
  await add.getByRole('button', { name: '10', exact: true }).click()
  await add.getByRole('button', { name: '10', exact: true }).click()
  await add.getByRole('button', { name: '5', exact: true }).click()
  await expect(page.getByTestId('plates-total')).toContainText('60')   // 10 + 2 × 25
  await page.getByTestId('plates-stack').getByRole('button').first().click()   // take one 10 off
  await expect(page.getByTestId('plates-total')).toContainText('40')
  await add.getByRole('button', { name: '20', exact: true }).click()
  await expect(page.getByTestId('plates-total')).toContainText('80')
  await page.getByTestId('plates-use').click()
  const w = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].sets.map(s => s.w))
  expect(w).toEqual([80, 80])
  await expect(page.getByTestId('plates-line')).toHaveText(/^25 \+ 10 (por lado|per side)$/)   // the line suggests the fewest plates
})

test('a cable is a weight stack: the line counts plates and the sheet steps them', async ({ seeded: page }) => {
  const CABLE = '0007'   // alternate lateral pulldown (cable)
  await startWith(page, CABLE, 35)
  await expect(page.getByTestId('plates-line')).toHaveText(/^7 (placas|plates)$/)
  await page.getByTestId('plates-line').click()
  await page.getByTestId('stack-count').locator('button').last().click()
  await expect(page.getByTestId('plates-total')).toContainText('40')
  await page.getByTestId('plates-use').click()
  await expect(page.getByTestId('plates-line')).toHaveText(/^8 (placas|plates)$/)
})

test('the header clock opens a free timer that leaves the sets alone', async ({ seeded: page }) => {
  await startWith(page, BARBELL, 60)
  const before = await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('gym_state_v1')).active.entries))
  await page.getByTestId('timer-open').click()
  await page.getByTestId('timer-5').click()
  await expect(page.locator('#timer.rest .t')).toHaveText(/^(5:00|4:5\d)$/)
  const after = await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('gym_state_v1')).active.entries))
  expect(after).toBe(before)
})

test('quick taps on plates are all counted', async ({ seeded: page }) => {
  await startWith(page, BARBELL, 60)
  await page.getByTestId('plates-line').click()
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.sheet button.link')].find(b => /Clear|Borrar/.test(b.textContent)).click()
    const add = [...document.querySelectorAll('[data-testid=plates-add] button')]
    const by = n => add.find(x => x.textContent === n)
    by('10').click(); by('10').click(); by('5').click()
  })
  await expect(page.getByTestId('plates-total')).toContainText('70')   // bar 20 + 2 × 25
  await page.getByTestId('plates-use').click()
  const w = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].sets.map(s => s.w))
  expect(w).toEqual([70, 70])
})
