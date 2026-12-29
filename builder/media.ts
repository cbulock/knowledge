import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  appendFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { commonsClient, Unavailable } from './commons.ts'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'

import { hash, start } from './package.ts'
import { key } from './render.ts'
import { fullMedia } from './full-media.ts'

// A local credit list is enough for air-gapped builds. Commons access is opt-in.
const [dir, source, input, ...only] = process.argv.slice(2)
if (!input)
  throw Error(
    'Pass catalog directory, source, and a local credit list or --commons [file names]',
  )
const pkg = JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8')).find(
  (p: any) => p.source === source && p.kind === 'text',
)
if (!pkg) throw Error('Publish the text edition first')
const cache = join(dir, '..', '.media-cache')
mkdirSync(cache, { recursive: true })
const base = join(cache, pkg.sha256 + '.sqlite')
if (!existsSync(base) || (await hash(base)) !== pkg.sha256) {
  const file = join(dir, pkg.file)
  const first = await createReadStream(file, { end: 8191 })
    [Symbol.asyncIterator]()
    .next()
  const offset = first.value.indexOf(10) + 1
  await pipeline(
    createReadStream(file, { start: offset }),
    createWriteStream(base),
  )
  if ((await hash(base)) !== pkg.sha256) throw Error('Invalid text package')
}
const text = new DatabaseSync(base, { readOnly: true })
if (input === '--commons' && only.length === 0) {
  await fullMedia(text, dir, cache, pkg)
  process.exit(0)
}
const { db, publish } = start(dir, source, pkg.edition, pkg.name, 'media')
db.exec(
  'CREATE TABLE images(name TEXT PRIMARY KEY,data BLOB NOT NULL,credit TEXT NOT NULL); BEGIN',
)
const store = db.prepare('INSERT INTO images VALUES(?,?,?)')
const local =
  input === '--commons' ? null : JSON.parse(readFileSync(input, 'utf8'))
const gap = join(cache, pkg.sha256 + '.gaps.ndjson')
writeFileSync(gap, '')
const client = local
  ? null
  : commonsClient(process.env.WIKI_AGENT || '', console.warn)
let count = 0,
  missing = 0
const requested = new Set(only.map(key))
for (const row of text.prepare('SELECT name FROM assets').iterate()) {
  const name = String(row.name)
  if (requested.size && !requested.has(name)) continue
  const path = join(cache, createHash('sha256').update(name).digest('hex'))
  try {
    let webp: Buffer, credit: string
    if (local) {
      const entry = local[name]
      if (!entry?.credit) throw Error('No local credit')
      credit = entry.credit
      webp = await sharp(readFileSync(resolve(dirname(input), entry.path)), {
        limitInputPixels: 40000000,
      })
        .resize({ width: 960, withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer()
    } else if (existsSync(path + '.webp') && existsSync(path + '.txt')) {
      webp = readFileSync(path + '.webp')
      credit = readFileSync(path + '.txt', 'utf8')
    } else {
      const [page] = await client!.metadata([name])
      const img = await client!.download(page)
      webp = img.webp
      credit = img.credit
    }
    if (!local && !existsSync(path + '.webp')) {
      writeFileSync(path + '.webp', webp)
      writeFileSync(path + '.txt', credit)
    }
    store.run(name, webp, credit)
    if (++count % 500 === 0) db.exec('COMMIT; BEGIN')
  } catch (e) {
    const reason = String(e)
    appendFileSync(gap, JSON.stringify({ name, reason }) + '\n')
    if (++missing <= 5) console.warn(name, reason)
    if (!local && !(e instanceof Unavailable)) throw e
  }
}
text.close()
db.exec('COMMIT')
console.log({ count, missing, gap })
await publish(count, { parent: pkg.sha256, missing })
