import { test, expect } from '@playwright/test'
const full = !!process.env.FULL
test('offline reader', async ({ page, baseURL }) => {
  const external: string[] = []
  page.on('pageerror', (e) => {
    throw e
  })
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== baseURL) {
      external.push(route.request().url())
      return route.abort()
    }
    return route.continue()
  })
  await page.goto('/')
  await expect(page.locator('#listTitle')).toHaveText('Directory')
  await expect(page.locator('.result').first()).toBeVisible()
  await page.screenshot({ path: 'artifacts/home.png' })
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 820 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width)
    if (width === 390) await page.screenshot({ path: 'artifacts/phone.png' })
  }
  const search = async (q: string) => {
    await page.locator('#q').fill(q)
    await page.locator('#q').press('Enter')
    await expect(page.locator('.result').first()).toBeVisible()
  }
  await search('effective temperature and luminosity')
  const stellar = page
    .locator('.result')
    .filter({ hasText: 'Stellar birthline' })
    .first()
  await expect(stellar).toContainText(/effective temperature and luminosity/i)
  await stellar.click()
  await expect(page.locator('#title')).toHaveText('Stellar birthline')
  await expect(page.locator('article img').first()).toBeVisible()
  await page
    .locator('article a')
    .filter({ hasText: 'Hertzsprung–Russell diagram' })
    .first()
    .click()
  await expect(page.locator('#title')).toHaveText('Hertzsprung–Russell diagram')
  await page.goBack()
  await page.goBack()
  await expect(page.locator('#q')).toHaveValue(
    'effective temperature and luminosity',
  )
  for (const [q, title] of [
    ['Leap day', 'February 29'],
    ['SEAT', 'SEAT'],
    ['Seat', 'Seat'],
    ['C++', 'C++'],
    ['Earth', 'Earth'],
  ]) {
    await search(q)
    await expect(page.locator('.result b').first()).toHaveText(title)
  }
  if (!full) {
    await expect(
      page.locator('.result b').getByText('Earth', { exact: true }),
    ).toHaveCount(2)
    await page.locator('#sources').selectOption('simplewiki')
    await expect(
      page.locator('.result b').getByText('Earth', { exact: true }),
    ).toHaveCount(1)
  }
  await page.locator('.result[href="/read/simplewiki/219"]').click()
  await expect(page.locator('.facts')).toBeVisible()
  await expect(page.locator('.facts img').first()).toBeVisible()
  await page.screenshot({ path: 'artifacts/earth.png' })
  if (!full) {
    await expect(page.locator('math')).toHaveCount(1)
    await expect(page.locator('table')).toContainText('6371')
  }
  await page.setViewportSize({ width: 360, height: 800 })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360)
  await expect(page.locator('#sidebar')).toBeHidden()
  await page.locator('#bar .wikipedia').click()
  await expect(page.locator('.result').first()).toBeVisible()
  await page.locator('#letters a').filter({ hasText: /^E$/ }).click()
  await expect(page.locator('.result b').first()).toHaveText(/^E/i)
  await page.locator('#bar .logo').click()
  await page.locator('#random').click()
  await expect(page.locator('#title')).toBeVisible()
  await page.locator('#menu').click()
  await page.getByRole('link', { name: 'Manage library' }).click()
  await expect(page.locator('#installed')).toContainText(
    'Simple English Wikipedia',
  )
  expect(external).toEqual([])
})
