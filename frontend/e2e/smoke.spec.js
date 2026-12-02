// Smoke tests for the screens every session goes through. Synthetic data only (fixtures.js).
import { test, expect, hasHorizontalOverflow } from './fixtures.js'

test('home, plan, stats and exercises render without sideways scroll', async ({ seeded: page }) => {
  for (const label of ['Inicio', 'Plan', 'Progreso', 'Ejercicios']) {
    await page.locator('#tabbar').getByText(label, { exact: true }).click()
    await expect(page.locator('#app h1').first()).toBeVisible()
    expect(await hasHorizontalOverflow(page), `${label} scrolls sideways`).toBe(false)
  }
})

test('the demo history is loaded', async ({ seeded: page }) => {
  await expect(page.getByText(/entrenamientos en total/)).toBeVisible()
})

// UI-01 — long routine names squeeze the weekday out of the week schedule row.
// Known bug (docs/OPENGYM_B_IMPLEMENTATION.md, Fase 2 · Plan). Remove `test.fail` when fixed.
test('UI-01 week schedule keeps the weekday readable next to a long routine name', async ({ seeded: page }) => {
  await page.locator('#tabbar').getByText('Plan', { exact: true }).click()
  const rows = page.locator('.item', { has: page.locator('.tag') }).filter({ hasText: /Lunes|Martes|Viernes/ })
  await expect(rows.first()).toBeVisible()
  for (const row of await rows.all()) {
    const box = await row.evaluate(el => {
      const day = el.querySelector('.wkday').getBoundingClientRect()
      const tag = el.querySelector('.tag').getBoundingClientRect()
      const dayText = el.querySelector('.wkday')
      return { dayWidth: day.width, needed: dayText.scrollWidth, tagLeft: tag.left, dayRight: day.left + dayText.scrollWidth }
    })
    expect(box.dayWidth, 'weekday column squeezed').toBeGreaterThanOrEqual(box.needed - 1)
    expect(box.tagLeft, 'routine chip overlaps the weekday').toBeGreaterThanOrEqual(box.dayRight)
  }
})

test('Plan: one plan shows a small "New plan" link instead of the plan card, and it opens the picker', async ({ seeded: page }) => {
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.plans = (S.plans || []).slice(0, 1)
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.locator('#tabbar').getByText('Plan', { exact: true }).click()
  const entry = page.getByTestId('active-plan')
  await expect(entry).toHaveCount(1)
  await expect(entry).toHaveClass(/link/)
  await entry.click()
  await expect(page.getByRole('heading').filter({ hasText: /plan/i }).last()).toBeVisible()
  expect(await hasHorizontalOverflow(page)).toBe(false)
})
