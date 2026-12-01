// Synthetic app state for browser tests: the demo profile (lib/demoSeed.js, 12 weeks of
// fabricated training) plus the edge cases the UI has to survive. Never real user data.
import { test as base, expect } from '@playwright/test'

export const FIXED_NOW = new Date('2026-12-01T10:00:00+01:00')   // a Tuesday

/** Edge cases layered on the demo state, inside the page (so the app's own modules build it). */
async function seed(page, { edgeCases = true } = {}) {
  await page.clock.install({ time: FIXED_NOW })
  await page.goto('/')
  await page.evaluate(async ({ edgeCases }) => {
    const { buildDemoState } = await import('/src/lib/demoSeed.js')
    const S = buildDemoState()
    S.lang = 'es'
    if (edgeCases) {
      // Long routine names that repeat the weekday, as people actually name them.
      const names = ['Lunes - Pecho / Triceps / Hombro / Abdomen', 'Martes - Espalda / Biceps / Abdomen',
        'Viernes - Full Body / Abdomen con nombre muy largo para probar el recorte']
      S.routines.forEach((r, i) => { if (names[i]) r.name = names[i] })
      const ids = S.routines.map(r => r.id)
      const week = { 1: ids[0], 2: ids[1], 5: ids[2] ?? ids[0] }
      S.week = week
      if (S.plans?.[0]) S.plans[0].week = week
    }
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
    localStorage.setItem('gym_guest', '1')
  }, { edgeCases })
  await page.reload()
  await expect(page.locator('#tabbar')).toBeVisible()
}

export const test = base.extend({
  seeded: async ({ page }, use) => { await seed(page); await use(page) },
})
export { expect }

/** True when the page scrolls sideways -- never acceptable on a phone. */
export const hasHorizontalOverflow = page =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
