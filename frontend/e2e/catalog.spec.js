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
