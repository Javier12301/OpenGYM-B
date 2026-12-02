// Fase 2.3: the active workout shows one progress indicator and one way to finish.
import { test, expect } from './fixtures.js'

async function startWorkout(page, sets = 2) {
  await page.evaluate(n => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    const ids = S.routines[0].ex.slice(0, 2).map(e => e.id)
    S.active = { id: 'a-w', d: '2026-12-01', start: Date.now(), routineId: null, name: 'W', bw: null, cur: 0,
      entries: ids.map(id => ({ id, target: { sets: n, reps: 8 }, sets: Array.from({ length: n }, () => ({ w: 40, r: 8, done: false })) })) }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  }, sets)
  await page.reload()
  await page.goto('/#/workout')
  await expect(page.locator('.setrow').first()).toBeVisible()
}

test('one progress indicator and a single finish button', async ({ seeded: page }) => {
  await startWorkout(page)
  await expect(page.locator('.wprog')).toHaveCount(0)
  await expect(page.getByText(/^(Ejercicio|Exercise) \d+ \/ \d+$/)).toHaveCount(0)
  await expect(page.getByTestId('workout-exercise-nav')).toBeVisible()
  await expect(page.getByRole('button', { name: /Terminar|Finish/ })).toHaveCount(1)
})

test('the finish button fills in once every set is done', async ({ seeded: page }) => {
  await startWorkout(page, 1)
  const fin = page.getByRole('button', { name: /^(Terminar|Finish)$/ })
  await expect(fin).not.toHaveClass(/primary/)
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.active.entries.forEach(e => e.sets.forEach(s => { s.done = true }))
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await expect(page.getByRole('button', { name: /^(Terminar|Finish)$/ })).toHaveClass(/primary/)
})

test('set classification: radio rows with short labels, one tap marks the set', async ({ seeded: page }) => {
  await startWorkout(page)
  await page.getByTestId('set-class').first().click()
  await expect(page.getByRole('switch')).toHaveCount(0)
  const radios = page.getByRole('radio')
  await expect(radios).toHaveCount(5)
  await expect(page.getByTestId('set-type-working')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('set-result-completed')).toHaveAttribute('aria-checked', 'true')
  // short: no per-option explanations
  for (const r of await radios.all()) expect((await r.innerText()).length).toBeLessThan(20)
  await page.getByTestId('set-type-warmup').click()
  await expect(page.getByTestId('set-class').first()).toHaveText('W')
})
