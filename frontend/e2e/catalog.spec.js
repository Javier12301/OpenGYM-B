// Fase 4a/4b: favourites, your own names for an exercise, and a search that ranks them.
import { test, expect } from './fixtures.js'

const st = page => page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))

async function openFromLibrary(page, query) {
  await page.goto('/#/library')
  await page.getByTestId('exercise-search').fill(query)
  await page.locator('.list .item').nth(1).click()          // 0 is "Create your own exercise"
  await expect(page.getByTestId('fav-toggle')).toBeVisible()
}

test('starring from the exercise sheet puts it first in the library', async ({ seeded: page }) => {
  await openFromLibrary(page, 'twin handle parallel grip lat pulldown')
  await page.getByTestId('fav-toggle').click()
  await expect(page.getByTestId('fav-toggle')).toHaveAttribute('aria-pressed', 'true')
  expect((await st(page)).favEx).toEqual({ '0818': 1 })
  await page.keyboard.press('Escape')
  await page.getByTestId('exercise-search').fill('')
  await expect(page.locator('.list .item').nth(1)).toContainText(/twin handle|paralelo|agarre/i)
})

test('another name is saved and found by search', async ({ seeded: page }) => {
  await openFromLibrary(page, 'cable lat pulldown full range of motion')
  await page.getByTestId('alias-edit').click()
  await page.getByTestId('alias-input').fill('jalón gironda, polea alta')
  await page.getByTestId('alias-save').click()
  await expect(page.getByTestId('alias-edit')).toContainText('jalón gironda, polea alta')
  expect((await st(page)).exAlias).toEqual({ '2330': ['jalón gironda', 'polea alta'] })
  await page.keyboard.press('Escape')
  await page.getByTestId('exercise-search').fill('jalon gironda')
  await page.locator('.list .item').nth(1).click()
  await expect(page.getByTestId('alias-edit')).toContainText('jalón gironda')
})

test('equipment you do not have is hidden in the library until asked for', async ({ seeded: page }) => {
  await page.goto('/#/library')
  await page.getByTestId('exercise-search').fill('barbell bench press')
  await expect(page.getByText(/press de banca con barra|barbell bench press/i).first()).toBeVisible()
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.gear = ['dumbbell', 'cable']
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/library')
  await page.getByTestId('exercise-search').fill('barbell bench press')
  await expect(page.locator('.list .item').filter({ hasText: /^.*(barra|barbell).*$/i })).toHaveCount(0)
  await page.getByTestId('gear-show-all').click()
  await expect(page.getByText(/press de banca con barra|barbell bench press/i).first()).toBeVisible()
})

test('settings: equipment sheet toggles a piece and offers "I have everything"', async ({ seeded: page }) => {
  await page.goto('/#/settings')
  await page.getByText(/Tu equipamiento|Your equipment/).click()
  await page.getByTestId('gear-barbell').click()
  const gear = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).gear)
  expect(gear).not.toContain('barbell')
  await page.getByRole('button', { name: /Tengo de todo|I have everything/ }).click()
  expect(await page.evaluate(() => 'gear' in JSON.parse(localStorage.getItem('gym_state_v1')))).toBe(false)
})

test('change exercise suggests similar ones and swaps to one in a tap', async ({ seeded: page }) => {
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.active = { id: 'a-s', d: '2026-12-01', start: Date.now(), routineId: null, name: 'S', bw: null, cur: 0,
      entries: [{ id: '0025', target: { sets: 2, reps: 8 }, sets: [{ w: 60, r: 8, done: false }, { w: 60, r: 8, done: false }] }] }
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/workout')
  await page.getByTestId('swap-exercise').click()
  const items = page.getByTestId('exercise-suggested')
  await expect(items).toHaveCount(4)
  await items.first().click()
  const id = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')).active.entries[0].id)
  expect(id).not.toBe('0025')
})

test('a duplicate custom exercise is flagged and merged without losing its history', async ({ seeded: page }) => {
  await page.evaluate(() => {
    const S = JSON.parse(localStorage.getItem('gym_state_v1'))
    S.customEx = [...(S.customEx || []), { id: 'cdup', n: 'Bench Press (Barbell)', bp: 'chest', tg: '', eq: 'custom', custom: true }]
    S.workouts.push({ id: 'wdup', d: '2026-11-20', start: Date.parse('2026-11-20T10:00:00'), name: 'X', entries: [{ id: 'cdup', sets: [{ w: 80, r: 5, done: true }] }] })
    S._ts = Date.now()
    localStorage.setItem('gym_state_v1', JSON.stringify(S))
  })
  await page.reload()
  await page.goto('/#/library')
  await page.getByTestId('dup-review').click()
  await expect(page.getByTestId('dup-item')).toHaveCount(1)
  await page.getByTestId('dup-item').getByRole('button').click()
  await page.getByRole('button', { name: /^(Unir|Merge)$/ }).last().click()
  const S = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(S.workouts.find(w => w.id === 'wdup').entries[0].id).toBe('0025')
  expect(S.customEx.find(c => c.id === 'cdup').merged).toBe('0025')
  expect(S.exMerged).toEqual({ cdup: '0025' })
  await expect(page.getByTestId('dup-review')).toHaveCount(0)
  // undo puts it back
  await page.getByRole('button', { name: /Deshacer|Undo/ }).click()
  const back = await page.evaluate(() => JSON.parse(localStorage.getItem('gym_state_v1')))
  expect(back.workouts.find(w => w.id === 'wdup').entries[0].id).toBe('cdup')
  expect(back.exMerged).toBe(undefined)
})
