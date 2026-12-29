import { test, expect } from '@playwright/test'

test('Wikimedia entries use the offline reader and never request remote assets', async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(!process.env.WIKI_FIXTURE, 'Needs tests/fixtures/wiki.py')
  const failures: string[] = []
  page.on('pageerror', (e) => failures.push(e.message))
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin !== baseURL) {
      failures.push(r.request().url())
      return r.abort()
    }
    return r.continue()
  })
  await page.goto('/?q=earth&source=@reference:simple-archive')
  await page.locator('.result').first().click()
  await expect(page.locator('#title')).toHaveText('Earth')
  await expect(page.locator('article')).toContainText('Earth is a planet')
  await expect(page.getByText('Open offline archive ↗')).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch theme' }).click()
  await page.setViewportSize({ width: 320, height: 720 })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320)
  const doc = new URL(page.url()).searchParams.get('doc')!
  const missing = await request.get('/api/shelf/document', {
    params: { id: doc, entry: 'Missing' },
  })
  expect(missing.status()).toBe(400)
  expect((await missing.json()).error).toContain('offline edition')
  const landing = await request.get('/api/shelf/document', {
    params: { id: doc },
  })
  expect((await landing.json()).article.entry).toBe('Earth')
  await expect(
    page.locator(
      'article h1,article iframe,article script,article [style],article .card,article [srcset],article a[href^="javascript:"]',
    ),
  ).toHaveCount(0)
  await expect(page.locator('article img')).toHaveCount(1)
  await expect
    .poll(() =>
      page
        .locator('article img')
        .evaluate((i: HTMLImageElement) => i.naturalWidth),
    )
    .toBe(120)
  const src = new URL(
    (await page.locator('article img').getAttribute('src'))!,
    baseURL,
  )
  const img = await request.get(src.href)
  expect(img.headers()['content-security-policy']).toContain('sandbox')
  src.searchParams.set('entry', 'Sun')
  expect((await request.get(src.href)).status()).toBe(400)
  src.searchParams.set('digest', 'outdated')
  src.searchParams.set('entry', '_assets_/Globe%2C.svg')
  expect((await request.get(src.href)).status()).toBe(400)
  await expect(page.locator('#attribution')).toContainText('CC BY-SA')
  await page.getByText('Contents', { exact: true }).click()
  await page.locator('.wiki-contents a').first().click()
  await expect(page).toHaveURL(/#wiki-Origins$/)
  await page.locator('article a').filter({ hasText: '[1]' }).click()
  await expect(page).toHaveURL(/#wiki-ref$/)
  await page.getByRole('link', { name: 'Coffee' }).click()
  await expect(page.locator('#title')).toHaveText('Café')
  await expect(page.locator('.wiki-target')).toHaveText('Origins')
  await page.goBack()
  await page.locator('article a').filter({ hasText: 'Sun' }).click()
  await expect(page.locator('#title')).toHaveText('Sun')
  await page.getByText('Home planet').click()
  await expect(page.locator('#title')).toHaveText('Earth')
  await page.getByRole('link', { name: 'Back to results' }).click()
  await expect(page.locator('#sources')).toHaveValue(
    '@reference:simple-archive',
  )
  await expect(page.locator('#q')).toHaveValue('earth')
  await page.goto('/')
  await page.locator('#menu').click()
  await page.locator('#history summary').click()
  await expect(page.locator('#recent a').first()).toHaveText('Earth')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Random article' }).click()
  await expect(page.locator('article .wiki-body')).toBeVisible()
  await page.getByRole('link', { name: 'Browse A–Z' }).click()
  await page.locator('#letters').getByText('S', { exact: true }).click()
  await expect(page.locator('.result b')).toHaveText(['Sun'])
  expect(failures).toEqual([])
})

test('Directory, Wikipedia and the phone drawer keep distinct scopes', async ({
  page,
}) => {
  test.skip(!process.env.WIKI_FIXTURE, 'Needs tests/fixtures/wiki.py')
  await page.goto('/')
  await expect(page.locator('#listTitle')).toHaveText('Directory')
  await expect(page.locator('#results')).not.toContainText('Earth')
  await page.locator('#sidebar .wikipedia').click()
  await expect(page.locator('#title')).toHaveText('Earth')
  await expect(page.locator('#sidebar')).toBeHidden()
  await page.locator('#menu').click()
  await expect(page.locator('#sidebar')).toBeVisible()
  await page.locator('#directory').click()
  await page.locator('#q').fill('earth')
  await page.locator('#q').press('Enter')
  await expect(page.locator('.result b').first()).toHaveText('Earth')
  await page.setViewportSize({ width: 320, height: 680 })
  await page.locator('#menu').click()
  await expect(page.locator('#dismiss')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('#menu')).toBeFocused()
  await page.locator('#bar .wikipedia').click()
  await expect(page.locator('#title')).toHaveText('Earth')
  await page.locator('#wiki-search').click()
  await expect(page.locator('#q')).toBeFocused()
  await expect(page.locator('#sources')).toHaveValue(
    /^@reference:(wikipedia|simple-archive)$/,
  )
})

test('PDF navigation preserves the original list independently in each tab', async ({
  page,
  context,
  request,
}) => {
  const second = await context.newPage()
  await second.setContent(
    '<p>Sample manual</p><p style="break-before:page">Page two</p><p style="break-before:page">Page three</p>',
  )
  const pdf = await second.pdf()
  const result = await request.post('/api/shelf/upload', {
    params: { title: 'Desk sample manual', kind: 'pdf' },
    headers: { 'X-Knowledge': '1' },
    data: pdf,
  })
  expect(result.ok()).toBeTruthy()
  const { id } = await result.json()
  const list = '/?browse=1&source=@personal&letter=D'
  await page.goto(list)
  await page
    .locator('.result')
    .filter({ hasText: 'Desk sample manual' })
    .first()
    .click()
  await expect(page.locator('.pdfViewer canvas').first()).toBeVisible()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.getByLabel('Page number')).toHaveValue('2')
  await second.goto('/?q=Desk+sample+manual')
  await second.locator('.result').first().click()
  await second.getByRole('button', { name: 'Next page' }).click()
  await page.getByLabel('Page number').fill('3')
  await page.getByLabel('Page number').press('Tab')
  await expect(page.getByLabel('Page number')).toHaveValue('3')
  await page.goBack()
  await expect(page.getByLabel('Page number')).toHaveValue('2')
  await page.getByRole('link', { name: 'Back to Directory' }).click()
  await expect(page).toHaveURL(list)
  await expect(page.locator('#letters [aria-current]')).toHaveText('D')
  await second.getByRole('link', { name: 'Back to results' }).click()
  await expect(second.locator('#q')).toHaveValue('Desk sample manual')
  await second.goto('/?doc=' + id)
  await expect(second.locator('#back')).toHaveText('Directory')
})

test('PDF search combines scans and text, preserves originals and stays offline', async ({
  page,
  request,
  baseURL,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== baseURL) {
      errors.push(route.request().url())
      return route.abort()
    }
    return route.continue()
  })
  const scan = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1300
    canvas.height = 640
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 1300, 640)
    ctx.fillStyle = 'black'
    ctx.font = 'bold 60px Arial'
    ctx.fillText('Reference appendix', 80, 115)
    ctx.font = '48px Arial'
    ctx.fillText('Spark plug maintenance records', 80, 255)
    ctx.fillText('Bluebell equipment log', 80, 360)
    ctx.fillText('Parts and accessories', 80, 475)
    return canvas.toDataURL()
  })
  await page.setContent(
    '<h1>Spark plug inspection</h1><p>Use the maintenance chart in the service manual to locate the correct part number for each model.</p><div style="break-before:page">Maintenance log</div><img style="break-before:page;display:block;width:100%" src="' +
      scan +
      '">',
  )
  const data = await page.pdf()
  const res = await request.post('/api/shelf/upload', {
    params: { title: 'Test maintenance book', kind: 'pdf' },
    headers: { 'X-Knowledge': '1' },
    data,
  })
  expect(res.ok()).toBeTruthy()
  const { id } = await res.json()
  const doc = await (await request.get('/api/shelf/document?id=' + id)).json()
  expect(doc.pages).toBe(3)
  const file = '/api/shelf/pdf?id=' + id + '&digest=' + doc.digest
  for (const [range, start, end] of [
    ['bytes=1-5', 1, 6],
    ['bytes=-10', data.length - 10, data.length],
    ['bytes=20-', 20, data.length],
  ] as const) {
    const part = await request.get(file, { headers: { Range: range } })
    expect(part.status()).toBe(206)
    expect(part.headers()['content-range']).toBe(
      'bytes ' + start + '-' + (end - 1) + '/' + data.length,
    )
    expect((await part.body()).equals(data.subarray(start, end))).toBeTruthy()
  }
  expect(
    (
      await request.get(file, {
        headers: { Range: 'bytes=' + data.length + '-' },
      })
    ).status(),
  ).toBe(416)
  expect((await request.get(file + 'old')).ok()).toBeFalsy()
  await page.goto('/?doc=' + id)
  await expect(page.locator('.pdfViewer canvas').first()).toBeVisible()
  await expect
    .poll(
      async () =>
        (await (await request.get('/api/shelf/search?q=bluebell')).json()).find(
          (r: { id: number }) => r.id === id,
        )?.page,
      { timeout: 30000 },
    )
    .toBe(3)
  await page.goto('/?q=bluebell')
  await page
    .locator('.result[href*="doc=' + id + '&"]')
    .first()
    .click()
  await expect(page.locator('#pdf-number')).toHaveValue('3')
  await expect(page.locator('#pdf-query')).toHaveValue('bluebell')
  await expect(page.locator('.pdf-marks .chosen').first()).toBeInViewport()
  await page.locator('#pdf-in').click()
  await expect(page.locator('.pdf-marks .chosen').first()).toBeInViewport()
  await page.locator('#pdf-fit').click()
  await page.locator('#pdf-query').fill('spark plug')
  await expect(page.locator('#pdf-count')).toHaveText('2 / 2')
  await page.getByRole('button', { name: 'Next match' }).click()
  await expect(page.locator('#pdf-number')).toHaveValue('1')
  await expect(
    page.locator('.page[data-page-number="1"] .chosen').first(),
  ).toBeInViewport()
  await page.locator('#pdf-in').click()
  await expect(
    page.locator('.page[data-page-number="1"] .chosen').first(),
  ).toBeInViewport()
  await page.locator('#pdf-close').click()
  await expect(page.locator('.pdf-marks')).toHaveCount(0)
  await page.getByRole('button', { name: 'Document details' }).click()
  await page.getByText('Extracted text', { exact: true }).click()
  await expect(page.locator('#pdf-extracted')).toContainText(
    'Spark plug inspection',
  )
  await page.keyboard.press('Escape')
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 760 })
    await expect
      .poll(() =>
        page
          .locator('.pdf-head')
          .evaluate((e) => e.scrollWidth - e.clientWidth),
      )
      .toBeLessThanOrEqual(0)
  }
  expect(
    (await (await request.get('/api/shelf/file?id=' + id)).body()).equals(data),
  ).toBeTruthy()
  expect(errors).toEqual([])
})

test('PDF reader restores zoom and position only after navigation', async ({
  page,
  request,
}) => {
  await page.setContent(
    Array.from(
      { length: 32 },
      (_, i) =>
        '<section style="break-after:page">Sheet ' +
        (i + 1) +
        ' ' +
        (i === 16 ? 'Frostline' : '') +
        ' ' +
        'Workshop notes '.repeat(10) +
        '</section>',
    ).join(''),
  )
  const { id } = await (
    await request.post('/api/shelf/upload', {
      params: { title: 'Long workshop guide', kind: 'pdf' },
      headers: { 'X-Knowledge': '1' },
      data: await page.pdf(),
    })
  ).json()
  const url = '/?doc=' + id
  const list = '/?browse=1&source=@personal&letter=L'
  const directory = await page.context().newPage()
  await directory.goto(list)
  const guide = directory.locator('.result[href="' + url + '"] small')
  await expect(guide).toContainText('32 pages')
  await page.goto(url)
  await page.locator('#pdf-pages').click()
  await page.getByRole('button', { name: 'Go to page 4', exact: true }).click()
  await page.locator('#pdf-pages').click()
  await expect(page.locator('#pdf-number')).toHaveValue('4')
  await expect(guide).toContainText('Page 4 of 32')
  await page.locator('#pdf-in').click()
  const zoom = await page.locator('#pdf-fit').textContent()
  const offset = await page.locator('#pdf-scroll').evaluate((e) => {
    e.scrollBy(0, 212)
    return e.scrollTop
  })
  await page.goto(url + '&page=1')
  await expect(page.locator('#pdf-number')).toHaveValue('1')
  await page.goto('/?q=Frostline&source=@personal')
  const result = page.locator('.result[href*="doc=' + id + '&"]')
  await expect(result.locator('small')).toContainText('Opens on page 17 of 32')
  await result.click()
  await expect(page.locator('.chosen').first()).toBeInViewport()
  await page.locator('#pdf-in').click()
  await expect(guide).toContainText('Page 4 of 32')
  await page.goto(url)
  await expect(page.locator('#pdf-number')).toHaveValue('4')
  await expect(page.locator('#pdf-fit')).toHaveText(zoom!)
  await expect
    .poll(() => page.locator('#pdf-scroll').evaluate((e) => e.scrollTop))
    .toBeCloseTo(offset, 0)
  await page.goto(url + '&page=17')
  await expect(page.locator('#pdf-number')).toHaveValue('17')
  await page.keyboard.press('PageDown')
  await expect(page.locator('#pdf-number')).toHaveValue('18')
  await page.goto(url)
  await expect(page.locator('#pdf-number')).toHaveValue('18')
  await page.keyboard.press('End')
  await expect(page.locator('#pdf-number')).toHaveValue('32')
  await expect(
    page.locator('.page[data-page-number="32"] canvas').first(),
  ).toBeVisible()
  expect(await page.locator('.pdfViewer canvas').count()).toBeLessThan(16)
  await expect(guide).toContainText('Page 32 of 32')
  await page.goto(list)
  const label = page.locator('.result[href="' + url + '"] small')
  await expect(label).toContainText('Page 32 of 32')
  await page.locator('#history summary').click()
  await page.locator('#clear').click()
  await expect(label).toContainText('32 pages')
  await expect(guide).toContainText('32 pages')
  await directory.close()
  await page.evaluate((id) => {
    localStorage.setItem(
      'knowledge:pdf:' + id,
      JSON.stringify({ digest: 'previous edition', page: 6 }),
    )
  }, id)
  await page.reload()
  await expect(label).toContainText('32 pages')
  await page.goto(url)
  await expect(page.locator('#pdf-number')).toHaveValue('1')
  await page.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw Error('disabled')
      },
    }),
  )
  await page.goto(list)
  await expect(label).toContainText('32 pages')
  await page.goto(url + '&page=10')
  await expect(page.locator('#pdf-number')).toHaveValue('10')
})

test('PDF gestures and fit controls work on a narrow touch screen', async ({
  browser,
  baseURL,
  request,
}) => {
  const page = await browser.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 700 },
  })
  try {
    await page.setContent(
      '<h1>Map and index</h1><p>Reference points and places</p><p style="break-before:page">Index</p>',
    )
    const { id } = await (
      await request.post('/api/shelf/upload', {
        params: { title: 'Map reference', kind: 'pdf' },
        headers: { 'X-Knowledge': '1' },
        data: await page.pdf(),
      })
    ).json()
    await page.goto(baseURL + '/?doc=' + id)
    await expect(page.locator('.pdfViewer canvas').first()).toBeVisible()
    const zoom = page.locator('#pdf-fit')
    const initial = await zoom.innerText()
    const session = await page.context().newCDPSession(page)
    const touch = async (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      delta: number,
    ) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: delta
          ? [
              { x: 160 - delta, y: 295 },
              { x: 160 + delta, y: 295 },
            ]
          : [],
      })
    await touch('touchStart', 50)
    await touch('touchMove', 90)
    await touch('touchMove', 110)
    await touch('touchEnd', 0)
    await expect(zoom).not.toHaveText(initial)
    await expect
      .poll(() => page.locator('#pdf-scroll').evaluate((e) => e.scrollWidth))
      .toBeGreaterThan(320)
    await zoom.tap()
    await expect(zoom).toHaveText(initial)
    await page.locator('#pdf-pages').tap()
    await page.getByRole('button', { name: 'Go to page 2' }).tap()
    await expect(page.locator('#pdf-thumbs')).toBeHidden()
    await expect(page.locator('#pdf-number')).toHaveValue('2')
    await page.setViewportSize({ width: 800, height: 390 })
    await expect(
      page.locator('.page[data-page-number="2"] canvas').first(),
    ).toBeInViewport()
    await page.route('**/api/shelf/pdf?*', (r) => r.abort())
    await page.goto(baseURL + '/?doc=' + id + '&page=1')
    await expect(page.locator('.page-frame img')).toBeVisible()
    await expect(page.getByText('Download original')).toBeVisible()
  } finally {
    await page.close()
  }
})

test('partial searches keep available results and identify the missing coverage', async ({
  page,
}) => {
  await page.route('**/api/search?*', (route) =>
    route.fulfill({
      json: {
        partial: true,
        results: [
          {
            id: 1,
            source: '@personal',
            title: 'Pump manual',
            name: 'Personal',
          },
        ],
      },
    }),
  )
  await page.goto('/?q=pump')
  await expect(page.locator('#status')).toContainText(
    'Some collections are unavailable',
  )
  await expect(page.locator('.result b')).toHaveText('Pump manual')
})

test('returning to a long filtered Directory preserves the page and scroll position', async ({
  page,
}) => {
  test.skip(!process.env.WIKI_FIXTURE, 'Needs tests/fixtures/wiki.py')
  await page.setViewportSize({ width: 1024, height: 620 })
  await page.goto('/')
  const wiki = page.locator('#sidebar .wikipedia')
  await expect(wiki).toHaveAttribute('href', /[?&]doc=\d+/)
  const href = await wiki.getAttribute('href')
  const id = Number(new URL(href!, page.url()).searchParams.get('doc'))
  // Simulate a full second page without importing dozens of extra documents.
  await page.route('**/api/search?*', (route) =>
    route.fulfill({
      json: {
        results: Array.from({ length: 20 }, (_, i) => ({
          id,
          source: '@reference',
          title: 'Entry ' + (21 + i),
          name: 'Sample',
        })),
        more: false,
      },
    }),
  )
  const list = '/?browse=1&source=@reference&letter=E&offset=20'
  await page.goto(list)
  const row = page.getByText('Entry 36', { exact: true })
  await row.scrollIntoViewIfNeeded()
  const y = await page.evaluate(() => scrollY)
  expect(y).toBeGreaterThan(0)
  for (const browserBack of [true, false]) {
    await row.click()
    await expect(page.locator('#title')).toHaveText('Earth')
    if (browserBack) await page.goBack()
    else await page.locator('#back').click()
    await expect(page).toHaveURL(list)
    await expect(page.locator('#pager')).toContainText('Page 2')
    await expect(page.locator('#letters [aria-current]')).toHaveText('E')
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(y)
  }
})

test('management separates installed files, missing sources and failed updates', async ({
  page,
}) => {
  await page.route('**/api/shelf/groups*', async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    const medical = data.groups.find((g: { id: string }) => g.id === 'medical')
    medical.enabled = 1
    medical.files = [
      {
        source: 'device',
        id: 301,
        title: 'Workbook',
        kind: 'pdf',
        size: 100,
        available: true,
      },
      {
        source: 'bleeding',
        id: 302,
        title: 'Poster',
        kind: 'pdf',
        size: 100,
        available: true,
      },
      {
        source: 'bleeding',
        id: 303,
        title: 'Handout',
        kind: 'pdf',
        size: 100,
        available: false,
      },
    ]
    for (const job of medical.jobs) {
      job.enabled = 1
      job.status = 'waiting'
      job.error = job.id === 'device' ? 'Update failed' : ''
      job.success = job.id === 'cpr' ? 1234 : 0
    }
    await route.fulfill({ json: data })
  })
  await page.goto('/?library=1')
  const group = page.locator('#group-medical')
  await expect(group.locator('.group-count')).toContainText('2 documents')
  await group.locator('> summary').click()
  await expect(group.locator('#source-device .stock')).toHaveText('On server')
  await expect(group.locator('#source-bleeding .stock')).toHaveText('Partial')
  await expect(group.locator('#source-cpr .stock')).toHaveText('Missing')
  await page.getByRole('button', { name: 'On server', exact: true }).click()
  await expect(group.locator('.file-line a')).toHaveText(['Workbook', 'Poster'])
  await expect(group.getByText('Handout')).toHaveCount(0)
  await page.getByRole('button', { name: 'Missing', exact: true }).click()
  await expect(page).toHaveURL(/view=missing/)
  await page.reload()
  await expect(page.locator('#stock-filters [aria-pressed=true]')).toHaveText(
    'Missing',
  )
  await expect(group.locator('#source-device')).toHaveCount(0)
  await expect(group.locator('#source-bleeding')).toContainText(
    'File unavailable',
  )
  await expect(group.locator('#source-cpr button')).toHaveText('Download')
  await page.getByRole('button', { name: /Needs attention/ }).click()
  await expect(group.locator('#source-device')).toContainText('Update failed')
  await expect(group.locator('#source-device button')).toHaveText('Retry')
  await expect(group.locator('#source-cpr')).toHaveCount(0)
})

test('collection controls, local document, search, and narrow screens', async ({
  page,
  baseURL,
}) => {
  const failures: string[] = []
  page.on('pageerror', (e) => failures.push(e.message))
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin !== baseURL) {
      failures.push(r.request().url())
      return r.abort()
    }
    return r.continue()
  })
  await page.goto('/?library=1')
  await expect(page.locator('.shelf-group')).toHaveCount(14)
  const food = page.locator('#group-food')
  await food.locator('summary').first().click()
  await food.locator('select').selectOption('14')
  await expect(food.locator('select')).toHaveValue('14')
  await page.reload()
  await expect(food.locator('select')).toHaveValue('14')
  await food.locator('summary').first().click()
  await food.locator('select').selectOption('7')
  await expect(food.locator('select')).toHaveValue('7')
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width)
  }
  await page.screenshot({ path: 'artifacts/collections-qa.png' })
  await page.locator('#manual-file').setInputFiles({
    name: 'Pump A123.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Control switch xylophonelight'),
  })
  await page.getByText('Open document', { exact: true }).click()
  await expect(page.locator('article')).toContainText('xylophonelight')
  await page.locator('.personal-label summary').click()
  await page.getByLabel('Document title and model').fill('Pump A123 revision 2')
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ])
  await expect(page.locator('#title')).toHaveText('Pump A123 revision 2')
  await page.goto('/?q=xylophonelight')
  await expect(page.locator('.result')).toHaveCount(1)
  await page.goto('/?library=1')
  const personal = page.locator('#group-personal')
  await personal.locator('summary').click()
  await personal.getByText('Enabled', { exact: true }).click()
  await expect(personal.locator('.group-count')).toContainText('Disabled')
  await expect(personal.locator('.group-count')).toContainText('document')
  await page.goto('/?q=xylophonelight')
  await expect(page.locator('.result')).toHaveCount(0)
  await page.goto('/?library=1')
  await personal.locator('summary').click()
  await personal.getByText('Enabled', { exact: true }).click()
  await expect(personal.locator('.group-count')).not.toContainText('Disabled')
  await page.goto('/')
  await page.screenshot({ path: 'artifacts/shelf-home-qa.png' })
  expect(failures).toEqual([])
})

test('public outage chart page and original are available offline', async ({
  page,
}) => {
  test.skip(!process.env.REAL_SHELF, 'Needs a downloaded chart')
  await page.goto('/?q=eggs&source=@food')
  await page.locator('.result').filter({ hasText: 'Texas A&M' }).first().click()
  await expect(page.locator('.pdfViewer canvas').first()).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('.pdfViewer canvas')
        .first()
        .evaluate((img: HTMLCanvasElement) => Math.max(img.width, img.height)),
    )
    .toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Document details' }).click()
  await expect(page.locator('#attribution')).toContainText('Texas A&M')
  await page.screenshot({ path: 'artifacts/shelf-pdf-qa.png' })
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByText('Download original').click(),
  ])
  expect(await download.failure()).toBeNull()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.getByLabel('Page number')).toHaveValue('2')
})

test('restore a household backup without duplicating a manual', async ({
  page,
  request,
}) => {
  await page.goto('/?library=1')
  const personal = page.locator('#group-personal')
  await personal.locator('summary').click()
  const backup = await request.get('/api/shelf/backup')
  expect(backup.ok()).toBeTruthy()
  page.once('dialog', (d) => d.accept())
  await page.getByLabel('Household backup').setInputFiles({
    name: 'test.zip',
    mimeType: 'application/zip',
    buffer: await backup.body(),
  })
  await expect(page.locator('#shelf-note')).toHaveText('Documents restored · 0')
})

test('filter a community archive and open a result on the separate local origin', async ({
  page,
}) => {
  test.skip(!process.env.REAL_SHELF, 'Needs the Cooking archive')
  await page.goto('/?q=soup&source=@archives:cooking')
  await expect(page.locator('#sources')).toHaveValue('@archives:cooking')
  const result = page
    .locator('.result')
    .filter({ hasText: 'Supplemental' })
    .first()
  await result.click()
  const link = page.getByText('Open offline archive ↗')
  const destination = new URL((await link.getAttribute('href'))!)
  expect(destination.hostname).toEqual(new URL(page.url()).hostname)
  expect(destination.port).not.toEqual(new URL(page.url()).port)
  expect((await page.request.get(destination.href)).ok()).toBeTruthy()
})

test('one installed reference in every collection and both sides of a map boundary', async ({
  request,
  page,
  baseURL,
}) => {
  test.skip(!process.env.FIELD_TEST, 'Needs a seeded household library')
  const cases = [
    ['emergency', 'winter'],
    ['medical', 'power outage'],
    ['water', 'septic'],
    ['food', 'frost dates Marquette'],
    ['energy', 'battery'],
    ['repair', 'EAMT 2184048'],
    ['transport', 'Superior Region'],
    ['navigation', 'Marquette'],
    ['nature', 'ticks'],
    ['radio', 'Kent Michigan'],
    ['household', 'apples'],
    ['reference', 'astronomy'],
    ['archives', 'soup'],
    ['personal', 'xylophonelight'],
  ]
  for (const [source, q] of cases) {
    const response = await request.get('/api/search', {
      params: { q, source: '@' + source },
    })
    const [hit] = (await response.json()).results
    expect(hit, source).toBeDefined()
    const doc = await request.get('/api/shelf/document', {
      params: { id: hit.id, page: hit.page },
    })
    expect(doc.ok(), source).toBeTruthy()
    expect((await doc.json()).grp).toEqual(source)
  }
  const external: string[] = []
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin !== baseURL) {
      external.push(r.request().url())
      return r.abort()
    }
    return r.continue()
  })
  await page.goto('/?q=42.96%2C%20-85.67&source=@navigation')
  await page
    .locator('.result')
    .filter({ hasText: 'Grand Rapids West' })
    .first()
    .click()
  await page.getByRole('button', { name: 'Document details' }).click()
  await page.getByText('Neighboring sheets').click()
  await page
    .locator('#pdf-meta a')
    .filter({ hasText: 'Grand Rapids East' })
    .click()
  await expect(page.locator('#title')).toContainText('Grand Rapids East')
  await expect(page.locator('.pdfViewer canvas').first()).toBeVisible({
    timeout: 20000,
  })
  expect(external).toEqual([])
})

test('open the U.S. street atlas on four local map views', async ({
  page,
  baseURL,
}) => {
  test.skip(!process.env.ATLAS_TEST, 'Needs the U.S. atlas')
  test.setTimeout(100000)
  const external: string[] = []
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).hostname !== new URL(baseURL!).hostname) {
      external.push(r.request().url())
      return r.abort()
    }
    return r.continue()
  })
  await page.goto('/?q=United+States+street+atlas&source=@navigation')
  await page
    .locator('.result')
    .filter({ hasText: 'United States street atlas' })
    .first()
    .click()
  const atlas = new URL(
    (await page.getByText('Open offline archive ↗').getAttribute('href'))!,
  )
  atlas.pathname += 'index.html'
  await page.setViewportSize({ width: 850, height: 540 })
  for (const [name, lat, lon] of [
    ['grand-rapids', '42.962', '-85.67'],
    ['marquette', '46.544', '-87.394'],
    ['anchorage', '61.217', '-149.9'],
    ['honolulu', '21.307', '-157.858'],
  ]) {
    atlas.hash = new URLSearchParams({ lat, lon, zoom: '14' }).toString()
    await page.goto('about:blank')
    await page.goto(atlas.href, { waitUntil: 'networkidle' })
    await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible()
    await expect(page.locator('.maplibregl-ctrl-scale')).toHaveText(/^\d+\s*m$/)
    await page.screenshot({ path: 'artifacts/atlas-' + name + '.png' })
  }
  expect(external).toEqual([])
})
