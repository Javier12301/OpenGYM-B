// Visual baseline for the Fase 2 screens (synthetic demo data, fixed clock). Run with
// `npm run test:visual`; update only on purpose with `-- --update-snapshots` after looking at
// the diff — never to make a regression go away.
import { test, expect } from './fixtures.js'

const mask = page => [page.locator('.exmedia img'), page.locator('.hdr .sub, .wk-sub')]

test('plan', async ({ seeded: page }) => {
  await page.goto('/#/plan')
  await expect(page.locator('.wkday').first()).toBeVisible()
  await expect(page).toHaveScreenshot('plan.png')
})

test('active workout', async ({ seeded: page }) => {
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    const ids = S.routines[0].ex.slice(0, 3).map(e => e.id)
    S.active = { id: 'v-w', d: '2026-12-01', start: Date.now(), routineId: null, name: 'Empuje', bw: null, cur: 0,
      entries: ids.map(id => ({ id, target: { sets: 3, reps: 8 }, sets: [{ w: 40, r: 8, done: true, setType: 'warmup' }, { w: 60, r: 8, done: true }, { w: 60, r: 8, done: false }] })) }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/workout')
  await expect(page.locator('.setrow').first()).toBeVisible()
  await expect(page).toHaveScreenshot('workout.png', { mask: [...mask(page), page.getByText(/^\d+:\d\d/)] })
})
