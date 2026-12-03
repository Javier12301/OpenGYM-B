// The weekday picker groups routines by collection; the folder with the current choice is open.
import { test, expect } from './fixtures.js'

test('day picker: routines in collapsible folders, current one open', async ({ seeded: page }) => {
  const ids = await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.routines.forEach((r, i) => { r.group = i < 2 ? 'Plan A' : 'Plan B' })
    S.week = { ...(S.week || {}), 1: S.routines[0].id }
    ;(S.plans || []).forEach(p => { if (p.id === S.activePlanId) p.week = S.week })
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
    return { first: S.routines[0].id, lastName: S.routines[S.routines.length - 1].name, n: S.routines.length }
  })
  await page.reload()
  await page.goto('/#/plan')
  await page.locator('.item:has(.wkday)').first().click()          // Lunes
  const folders = page.getByTestId('pick-collection')
  await expect(folders).toHaveCount(2)
  await expect(folders.nth(0)).toHaveAttribute('aria-expanded', 'true')
  await expect(folders.nth(1)).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('pick-routine')).toHaveCount(2)
  await folders.nth(1).click()
  await expect(page.getByTestId('pick-routine')).toHaveCount(ids.n)
  await page.getByTestId('pick-routine').filter({ hasText: ids.lastName }).click()
  const now = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).week[1])
  expect(now).not.toBe(ids.first)
})

test('start screen on a rest day: other routines in plan folders, the active plan open', async ({ seeded: page }) => {
  const n = await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.routines.forEach((r, i) => { r.group = i < 2 ? 'Plan A' : 'Plan B' })
    const other = (new Date().getDay() + 3) % 7
    S.week = { [other]: S.routines[2].id }
    ;(S.plans || []).forEach(p => { if (p.id === S.activePlanId) p.week = S.week })
    S.dayPlan = {}
    S.active = null
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
    return S.routines.length
  })
  await page.reload()
  await page.goto('/#/workout')
  const folders = page.getByTestId('pick-collection')
  await expect(folders).toHaveCount(2)
  await expect(folders.filter({ hasText: 'Plan B' })).toHaveAttribute('aria-expanded', 'true')
  await expect(folders.filter({ hasText: 'Plan A' })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('pick-routine')).toHaveCount(n - 2)
  await folders.filter({ hasText: 'Plan A' }).click()
  await expect(page.getByTestId('pick-routine')).toHaveCount(n)
})
