import { createReadStream, readFileSync } from 'node:fs'
import { SaxesParser } from 'saxes'
import { start, hash } from './package.ts'
import { render, key } from './render.ts'

const [
  xml,
  dir = 'artifacts/catalog',
  source = 'simplewiki',
  edition = 'local',
  name = 'Simple English Wikipedia',
] = process.argv.slice(2)
if (!xml)
  throw Error('Pass dump.xml [output directory] [source] [edition] [name]')
const fingerprint = await hash(xml)
const { db, publish } = start(dir, source, edition, name)
db.exec(
  readFileSync(new URL('../contracts/edition.sql', import.meta.url), 'utf8'),
)
const ids = new Map<string, number>(),
  redirects = new Map<string, string>()
const totals = {
  pages: 0,
  otherNamespaces: 0,
  empty: 0,
  redirects: 0,
  unresolved: 0,
  articles: 0,
  emptyRender: 0,
}

type Page = {
  title: string
  id: string
  revision: string
  text: string
  ns: string
  redirect: string
}
async function scan(accept: (page: Page) => void) {
  const parser = new SaxesParser({ position: false })
  let p: Page | undefined,
    field: keyof Page | undefined,
    revision = false,
    inContributor = false
  parser.on('doctype', () => {
    throw Error('Unexpected document type')
  })
  parser.on('opentag', (tag) => {
    field = undefined
    if (tag.name === 'page')
      p = { title: '', id: '', revision: '', ns: '', text: '', redirect: '' }
    if (!p) return
    switch (tag.name) {
      case 'revision':
        revision = true
        break
      case 'contributor':
        inContributor = true
        break
      case 'id':
        if (!inContributor) field = revision ? 'revision' : 'id'
        break
      case 'ns':
      case 'title':
      case 'text':
        field = tag.name
        break
      case 'redirect':
        p.redirect = String(tag.attributes.title)
        break
    }
  })
  const add = (s: string) => {
    if (p && field) p[field] += s
  }
  parser.on('text', add)
  parser.on('cdata', add)
  parser.on('closetag', (tag) => {
    field = undefined
    if (tag.name === 'revision') revision = false
    if (tag.name === 'contributor') inContributor = false
    if (tag.name === 'page' && p) {
      accept(p)
      p = undefined
    }
  })
  for await (const chunk of createReadStream(xml, {
    encoding: 'utf8',
    highWaterMark: 1024 * 1024,
  }))
    parser.write(chunk)
  parser.close()
}
console.log('Mapping article identities')
await scan((p) => {
  totals.pages++
  if (p.ns !== '0') {
    totals.otherNamespaces++
    return
  }
  if (p.redirect) {
    redirects.set(key(p.title), key(p.redirect.split('#')[0]))
    totals.redirects++
    return
  }
  if (!p.text.trim()) {
    totals.empty++
    return
  }
  if (!Number.isSafeInteger(+p.id) || +p.id < 1 || !p.title)
    throw Error('Missing identifier')
  ids.set(key(p.title), +p.id)
})
const alias = db.prepare('INSERT OR IGNORE INTO aliases VALUES (?,?)')
db.exec('BEGIN')
for (const [name, to] of redirects) {
  let t = to
  for (let hops = 0; hops < 32 && redirects.has(t); hops++)
    t = redirects.get(t)!
  const id = ids.get(t)
  if (id) {
    ids.set(name, id)
    alias.run(name, id)
  } else totals.unresolved++
}
redirects.clear()
const article = db.prepare('INSERT INTO articles VALUES (?,?,?,?,?)'),
  asset = db.prepare('INSERT OR IGNORE INTO assets VALUES (?,?)')
console.log('Rendering', ids.size, 'titles including redirects')
await scan((p) => {
  if (p.ns !== '0' || p.redirect || !p.text.trim()) return
  const { html, body, images } = render(
    p.text,
    source,
    (t) => ids.get(t),
    p.title,
  )
  if (!body) totals.emptyRender++
  article.run(+p.id, p.title, +p.revision, html, body)
  for (const [file, caption] of images) asset.run(file, caption)
  if (++totals.articles % 5000 === 0) {
    db.exec('COMMIT;BEGIN')
    if (totals.articles % 25000 === 0) console.log(totals.articles)
  }
})
db.exec('COMMIT')
if ((await hash(xml)) !== fingerprint)
  throw Error('Input changed while building')
console.log('Indexing', totals)
db.exec(
  "INSERT INTO search(search) VALUES('rebuild');INSERT INTO search(search,rank) VALUES('integrity-check',1);ANALYZE;",
)
await publish(totals.articles, { fingerprint, totals })
