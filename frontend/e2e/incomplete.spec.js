// Fase 3c: a set short of its rep floor is marked Incompleta when checked, with one quiet
// suggestion under it that is never applied on its own.
import { test, expect, hasHorizontalOverflow } from './fixtures.js'

async function start(page, sets) {
  await page.evaluate(sets => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.unit = 'kg'
    S.active = { id: 'a-i', d: '2026-12-01', start: Date.now(), routineId: null, name: 'I', bw: null, cur: 0,
      entries: [{ id: '0023', target: { sets: sets.length, reps: 10, repsMin: 8 }, sets }] }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  }, sets)
  await page.reload()
  await page.goto('/#/workout')
  await expect(page.locator('.setrow').first()).toBeVisible()
}
const state = page => page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].sets)
const row = (s = {}) => ({ w: 62.5, r: 8, done: false, ...s })

test('a made set says nothing', async ({ seeded: page }) => {
  await start(page, [row(), row()])
  await page.locator('.setrow').first().locator('.chk').click()
  await expect(page.getByTestId('set-advice')).toHaveCount(0)
  await expect(page.getByTestId('set-class').first()).toHaveText('1')
})

test('three short: marked, one line, lowering is one tap and only for the sets ahead', async ({ seeded: page }) => {
  await start(page, [row({ r: 5 }), row(), row()])
  await page.locator('.setrow').first().locator('.chk').click()
  await expect(page.getByTestId('set-class').first()).toHaveText('✗')
  const line = page.getByTestId('set-advice')
  await expect(line).toHaveCount(1)
  await expect(line).toContainText('−3 reps')
  expect(await hasHorizontalOverflow(page)).toBe(false)
  await page.getByTestId('advice-lower').click()
  await expect.poll(async () => (await state(page)).map(s => s.w)).toEqual([62.5, 57.5, 57.5])
  expect((await state(page))[0].result).toBe('failed')
  // checking the next set clears the line
  await page.locator('.setrow').nth(1).locator('.chk').click()
  await expect(page.getByTestId('set-advice')).toHaveCount(0)
})

test('one or two short: keep the weight, no button', async ({ seeded: page }) => {
  await start(page, [row({ r: 7 }), row()])
  await page.locator('.setrow').first().locator('.chk').click()
  await expect(page.getByTestId('set-advice')).toContainText(/mantén el peso|keep the weight/)
  await expect(page.getByTestId('advice-lower')).toHaveCount(0)
})

test('unchecking a short set drops the mark', async ({ seeded: page }) => {
  await start(page, [row({ r: 5 }), row()])
  const chk = page.locator('.setrow').first().locator('.chk')
  await chk.click()
  await expect(page.getByTestId('set-class').first()).toHaveText('✗')
  await chk.click()
  await expect(page.getByTestId('set-class').first()).toHaveText('1')
  expect((await state(page))[0].result).toBe(undefined)
})

test('more: finish with a drop of the missing reps, or end the exercise', async ({ seeded: page }) => {
  await start(page, [row({ r: 4 }), row(), row()])
  await page.locator('.setrow').first().locator('.chk').click()
  await page.getByTestId('advice-more').click()
  await page.getByTestId('advice-drop').click()
  await expect.poll(async () => (await state(page))[0].drops).toEqual([{ w: 50, r: 4 }])
  await page.getByTestId('advice-more').click()
  await page.getByTestId('advice-end').click()
  await expect.poll(async () => (await state(page)).length).toBe(1)
})

// Codex review of Fase 3.
test('a corrected rep count loses the automatic mark on uncheck/recheck', async ({ seeded: page }) => {
  await start(page, [row({ r: 5 }), row()])
  const first = page.locator('.setrow').first()
  await first.locator('.chk').click()
  await expect(page.getByTestId('set-class').first()).toHaveText('✗')
  await first.locator('.chk').click()                         // uncheck
  await first.locator('.stp.r button').last().click()          // 5 → 6
  await first.locator('.stp.r button').last().click()          // 6 → 7
  await first.locator('.stp.r button').last().click()          // 7 → 8
  await first.locator('.chk').click()
  await expect(page.getByTestId('set-class').first()).toHaveText('1')
  const s0 = (await state(page))[0]
  expect([s0.result, s0.autoFail]).toEqual([undefined, undefined])
})

test('a mark chosen by hand survives uncheck', async ({ seeded: page }) => {
  await start(page, [row({ r: 5 }), row()])
  await page.getByTestId('set-class').first().click()
  await page.getByTestId('set-result-failed').click()
  const chk = page.locator('.setrow').first().locator('.chk')
  await chk.click(); await chk.click()
  expect((await state(page))[0].result).toBe('failed')
})

test('lowering never raises a lighter back-off', async ({ seeded: page }) => {
  await start(page, [row({ w: 100, r: 2 }), row({ w: 60, r: 12 }), row({ w: 100 })])
  await page.locator('.setrow').first().locator('.chk').click()
  await page.getByTestId('advice-lower').click()
  const ws = (await state(page)).map(s => s.w)
  expect(ws[1]).toBe(60)
  expect(ws[2]).toBeLessThan(100)
})

test('a short set checked after a later one still gets its line', async ({ seeded: page }) => {
  await start(page, [row({ r: 5 }), row(), row()])
  await page.locator('.setrow').nth(2).locator('.chk').click()
  await page.locator('.setrow').first().locator('.chk').click()
  await expect(page.getByTestId('set-advice')).toHaveCount(1)
})
