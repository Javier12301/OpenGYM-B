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
  test.fail(true, 'known bug UI-01, fixed in Fase 2')
  await page.locator('#tabbar').getByText('Plan', { exact: true }).click()
  const rows = page.locator('.item', { has: page.locator('.tag') }).filter({ hasText: /Lunes|Martes|Viernes/ })
  await expect(rows.first()).toBeVisible()
  for (const row of await rows.all()) {
    const box = await row.evaluate(el => {
      const day = el.querySelector('.grow .tt').getBoundingClientRect()
      const tag = el.querySelector('.tag').getBoundingClientRect()
      const dayText = el.querySelector('.grow .tt')
      return { dayWidth: day.width, needed: dayText.scrollWidth, tagLeft: tag.left, dayRight: day.left + dayText.scrollWidth }
    })
    expect(box.dayWidth, 'weekday column squeezed').toBeGreaterThanOrEqual(box.needed - 1)
    expect(box.tagLeft, 'routine chip overlaps the weekday').toBeGreaterThanOrEqual(box.dayRight)
  }
})
