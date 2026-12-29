import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { describe, resolveTitles, Unavailable } from '../builder/commons.ts'
import { fullMedia } from '../builder/full-media.ts'
import { start } from '../builder/package.ts'

const page = {
  title: 'File:Photo.jpg',
  imageinfo: [
    {
      thumburl: 'https://thumb.wikimedia.org/example.jpg',
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Photo.jpg',
      extmetadata: {
        Artist: { value: 'Photographer' },
        LicenseShortName: { value: 'CC BY-SA 2.5 pl' },
      },
    },
  ],
}
test('Commons maps normalized redirects to their requested names and checks credits', () => {
  const q = {
    normalized: [{ from: 'File:old.jpg', to: 'File:Old.jpg' }],
    redirects: [{ from: 'File:Old.jpg', to: page.title }],
    pages: [page],
  }
  const [info, missing] = resolveTitles(q, ['old.jpg', 'Other.jpg'])
  assert.match(describe(info).credit, /Photographer · CC BY-SA 2\.5 pl/)
  assert.throws(() => describe(missing), Unavailable)
  const other = structuredClone(page)
  other.imageinfo[0].extmetadata.LicenseShortName.value = 'CC BY-NC 2.0'
  assert.throws(() => describe(other), Unavailable)
})
test('full build reuses committed WebPs, records gaps and publishes only after completion', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'offline-media-'))
  const pkg = {
    name: 'Test',
    source: 'test',
    edition: 'sample',
    kind: 'text',
    sha256: 'a'.repeat(64),
  }
  const catalog = join(root, 'catalog.json')
  writeFileSync(catalog, JSON.stringify([pkg]))
  const base = join(root, pkg.sha256)
  const { db } = start(
    root,
    pkg.source,
    pkg.edition,
    pkg.name,
    'media',
    base + '.images.sqlite',
  )
  db.exec(
    "CREATE TABLE images(name TEXT PRIMARY KEY,data BLOB NOT NULL,credit TEXT NOT NULL);CREATE TABLE skipped(name TEXT PRIMARY KEY,reason TEXT NOT NULL);INSERT INTO skipped VALUES('Photo.jpg','Unsupported license: CC BY-SA 2.5 pl')",
  )
  const bytes = await sharp({
    create: { width: 32, height: 24, channels: 3, background: 'red' },
  })
    .webp()
    .toBuffer()
  db.prepare("INSERT INTO images VALUES('Saved.png',?,'Test')").run(bytes)
  db.close()
  const input = () => {
    const text = new DatabaseSync(':memory:')
    text.exec(
      "CREATE TABLE assets(name TEXT PRIMARY KEY);INSERT INTO assets VALUES('Saved.png'),('Photo.jpg'),('Unavailable.jpg')",
    )
    return text
  }
  const original = process.env.WIKI_AGENT
  process.env.WIKI_AGENT = 'Fixture'
  t.after(() => {
    if (original) process.env.WIKI_AGENT = original
    else delete process.env.WIKI_AGENT
  })
  let stopped = true
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (stopped) return new Response(null, { status: 403 })
    if (url.hostname === 'thumb.wikimedia.org')
      return new Response(bytes, { headers: { 'content-type': 'image/webp' } })
    assert.doesNotMatch(url.searchParams.get('titles'), /Saved/)
    return Response.json({ query: { pages: [page] } })
  })
  await assert.rejects(fullMedia(input(), root, root, pkg), /Access refused/)
  assert.deepEqual(JSON.parse(readFileSync(catalog)), [pkg])
  stopped = false
  await fullMedia(input(), root, root, pkg)
  const [, entry] = JSON.parse(readFileSync(catalog))
  assert.equal(entry.count, 2)
  assert.equal(entry.missing, 1)
  assert.equal(entry.parent, pkg.sha256)
  assert.equal(
    JSON.parse(readFileSync(base + '.progress.json')).state,
    'complete',
  )
  assert.equal(
    JSON.parse(readFileSync(base + '.gaps.ndjson')).name,
    'Unavailable.jpg',
  )
})
