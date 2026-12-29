import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
test('offline imports work before and after adding media', async ({ page }) => {
  const files = JSON.parse(
    readFileSync('artifacts/samples/catalog.json', 'utf8'),
  )
  await page.goto('/?library=1')
  await expect(page.locator('#installed')).toContainText('No collections')
  for (const kind of ['text', 'media']) {
    for (const item of files.filter((p: any) => p.kind === kind)) {
      await page
        .locator('#file')
        .setInputFiles('artifacts/samples/' + item.file)
      await expect(page.locator('#transfers')).toHaveText(
        item.name + ' installed.',
      )
      await expect(page.locator('#installed')).toContainText(
        kind === 'media' ? 'Images' : item.name,
      )
    }
    await page.goto('/read/simplewiki/219')
    await expect(page.locator('.facts')).toContainText('moons')
    await expect(page.locator('.facts img')).toHaveCount(
      kind === 'media' ? 1 : 0,
    )
    await page.goto('/?library=1')
  }
})
