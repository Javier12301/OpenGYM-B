// Fase 2.5 / 2.6: Spanish exercise names, sentence case, quieter chrome.
import { test, expect } from './fixtures.js'

test('exercise names are Spanish and in sentence case', async ({ seeded: page }) => {
  await page.goto('/#/library')
  const name = page.locator('.list .item .tt').nth(1)
  await expect(name).toBeVisible()
  const txt = (await name.textContent()).trim()
  expect(txt.charAt(0)).toBe(txt.charAt(0).toUpperCase())
  // CSS must not title-case it again
  expect(await name.evaluate(el => getComputedStyle(el).textTransform)).not.toBe('capitalize')
  await page.locator('input[type=search], .search input').first().fill('press de banca')
  await expect(page.locator('.list .item .tt', { hasText: /^Press de banca con barra$/ })).toBeVisible()
})

test('welcome card only without any data; shown again once everything is gone', async ({ seeded: page }) => {
  await page.goto('/#/home')
  await expect(page.getByText('¡Bienvenido!')).toHaveCount(0)
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.routines = []; S.plans = []; S.workouts = []; S.active = null; S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/home')
  await expect(page.getByText('¡Bienvenido!')).toBeVisible()
})

test('animation controls are icon-only', async ({ seeded: page }) => {
  await page.goto('/#/library')
  await page.locator('.list .item').nth(1).click()
  const media = page.locator('.exmedia').first()
  if (await media.count()) {
    expect((await media.innerText()).trim()).toBe('')
  }
})
