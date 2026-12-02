// Fase 2.7: a sheet with a text field stays above an overlay keyboard (visualViewport shrinks,
// layout viewport does not — the Android WebView case), drops its safe-area padding meanwhile,
// and keeps the focused field on screen. Back/backdrop still close the top sheet first.
import { test, expect } from './fixtures.js'

async function fakeViewport(page) {
  await page.evaluate(() => {
    const fake = Object.assign(new EventTarget(), { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: fake })
    window.__kb = px => { fake.height = innerHeight - px; fake.dispatchEvent(new Event('resize')) }
  })
}

test('sheet rises above the keyboard and keeps the field visible', async ({ seeded: page }) => {
  await page.goto('/#/library')
  await fakeViewport(page)
  await page.locator('.list .item').first().click()
  const input = page.getByPlaceholder('Nombre del ejercicio')
  await expect(input).toBeVisible()
  await input.focus()
  await page.evaluate(() => window.__kb(320))
  await expect(page.locator('#modal-root')).toHaveClass(/\bkb\b/)
  const vh = page.viewportSize().height
  await expect.poll(async () => { const b = await page.locator('.sheet').last().boundingBox(); return b.y + b.height }).toBeLessThanOrEqual(vh - 320 + 1)
  const ib = await input.boundingBox()
  expect(ib.y).toBeGreaterThanOrEqual(0)
  expect(ib.y + ib.height).toBeLessThanOrEqual(vh - 320 + 1)
  await page.evaluate(() => window.__kb(0))
  await expect(page.locator('#modal-root')).not.toHaveClass(/\bkb\b/)
})
