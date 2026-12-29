import DOMPurify from 'dompurify'
import { positionKey, savedPosition } from './pdf-position.ts'
import { shelf, loadShelf, controls, readDocument } from './shelf.ts'
import {
  artwork,
  navigation,
  readerLinks,
  rememberRoute,
  restoreList,
} from './navigation.ts'
type Edition = {
  source: string
  name: string
  edition: string
  kind: string
  count: number
  size: number
  sha256: string
  file: string
  parent: string
}
type Hit = {
  kind?: string
  page?: number
  pages?: number
  digest?: string
  entry?: string
  id: number
  title: string
  name: string
  source: string
  snippet: string
}
type Library = {
  shelf?: boolean
  items: Edition[]
  free: number
  catalog: boolean
  received: number
  total: number
}

const el = (id: string) => document.getElementById(id)!
const show = (id: string) => {
  el(id).hidden = false
}
const template = (id: string) =>
  (el(id) as HTMLTemplateElement).content.firstElementChild!.cloneNode(
    true,
  ) as HTMLElement
const node = (tag: string, text: string) => {
  const n = document.createElement(tag)
  n.textContent = text
  return n
}
const link = (text: string, href: string) => {
  const n = document.createElement('a')
  n.textContent = text
  n.href = href
  return n
}
const bytes = (n: number) =>
  n > 1e9
    ? (n / 1e9).toFixed(2) + ' GB'
    : n > 1e6
      ? (n / 1e6).toFixed(1) + ' MB'
      : Math.ceil(n / 1000) + ' KB'
const number = (n: number) => n.toLocaleString('en-US')
const q = el('q') as HTMLInputElement,
  sources = el('sources') as HTMLSelectElement
const params = new URLSearchParams(location.search)
const url = (p: Record<string, string>) => '/?' + new URLSearchParams(p)
const path = (r: Hit) =>
  r.source.startsWith('@')
    ? url({
        doc: String(r.id),
        page: String(r.page || 1),
        ...(r.entry ? { entry: r.entry } : {}),
      })
    : '/read/' + r.source + '/' + r.id
const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Unable to load this page.'
async function api<T>(route: string, post = false, body?: File): Promise<T> {
  const response = await fetch('/api/' + route, {
    method: post ? 'POST' : 'GET',
    headers: { 'X-Knowledge': '1' },
    body,
  })
  const obj = await response.json()
  if (!response.ok) throw Error(obj.error)
  return obj
}
const theme = document.documentElement.classList
let storage: Storage | undefined
try {
  storage = localStorage
} catch {
  /* Reading works without persistence. */
}
theme.toggle(
  'dark',
  storage?.theme === 'dark' ||
    (!storage?.theme && matchMedia('(prefers-color-scheme: dark)').matches),
)
const recent: Hit[] = JSON.parse(storage?.getItem('recent') || '[]')
function remember(hit: Hit) {
  storage?.setItem(
    'recent',
    JSON.stringify(
      [hit, ...recent.filter((r) => path(r) !== path(hit))].slice(0, 6),
    ),
  )
}
const report = (e: unknown) => {
  el('status').textContent = typeof e === 'string' ? e : message(e)
}

function openHit(hit: Hit) {
  const href = path(hit)
  rememberRoute(href)
  location.assign(href)
}

function setupRandom(texts: Edition[]) {
  const wikiBooks =
    shelf?.groups
      .find((g) => g.id === 'reference' && g.enabled)
      ?.books?.filter((book) =>
        ['simple-archive', 'wikipedia', 'wiktionary'].includes(book.source),
      ) || []
  const wikiSelected = () =>
    wikiBooks.some(
      (book) =>
        !sources.value ||
        sources.value === '@reference' ||
        sources.value === '@reference:' + book.source,
    )
  el('random').hidden =
    !wikiSelected() &&
    (sources.value.startsWith('@') ||
      !texts.some((x) => !x.source.startsWith('@')))
  el('random').onclick = async () => {
    try {
      if (wikiSelected()) {
        const hit = await api<Hit>(
          'shelf/wiki-random?group=' +
            encodeURIComponent(sources.value.slice(1) || 'reference'),
        )
        openHit({ ...hit, source: '@reference' })
        return
      }
      openHit(
        await api<Hit>('random?source=' + encodeURIComponent(sources.value)),
      )
    } catch (e) {
      report(e)
    }
  }
}

function setupSidebar(texts: Edition[]) {
  el('collections').replaceChildren()
  el('collection-label').hidden = true
  el('history').hidden = true
  el('recent').replaceChildren()
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.wikipedia')) {
    a.hidden = true
    a.removeAttribute('href')
  }
  const group = shelf?.groups.find((g) => g.id === 'reference' && g.enabled)
  const books = group?.books || []
  const wiki =
    books.find((b) => b.source === 'wikipedia') ??
    books.find((b) => b.source === 'simple-archive')
  const legacy =
    texts.find((t) => t.source === 'enwiki') ??
    texts.find((t) => t.source === 'simplewiki' || /wikipedia/i.test(t.name))
  const wikiPath = wiki
    ? url({ doc: String(wiki.id) })
    : legacy && url({ browse: '1', source: legacy.source })
  const selected = params.get('source') || ''
  const wikiSelected = wiki
    ? String(wiki.id) === params.get('doc') ||
      selected === '@reference:' + wiki.source
    : legacy &&
      (selected === legacy.source ||
        location.pathname.startsWith('/read/' + legacy.source + '/'))
  if (wikiPath)
    for (const a of document.querySelectorAll<HTMLAnchorElement>(
      '.wikipedia',
    )) {
      a.hidden = false
      a.href = wikiPath
      if (wikiSelected) a.setAttribute('aria-current', 'page')
    }
  if (params.has('library')) el('library').setAttribute('aria-current', 'page')
  else if (!selected && !params.has('doc') && location.pathname === '/')
    el('directory').setAttribute('aria-current', 'page')
  const collection = (
    name: string,
    source: string,
    href: string,
    active: boolean,
  ) => {
    const a = link(name, href)
    a.prepend(artwork(source))
    if (active) a.setAttribute('aria-current', 'page')
    el('collections').append(a)
    show('collection-label')
  }
  for (const item of texts) {
    if (!wiki && item === legacy) continue
    const id = item.source.startsWith('@') ? item.source.slice(1) : 'other'
    collection(
      item.name,
      id,
      url({ browse: '1', source: item.source }),
      !wikiSelected && selected.split(':')[0] === item.source,
    )
  }
  for (const b of books) {
    if (b === wiki || !['simple-archive', 'wikipedia'].includes(b.source))
      continue
    collection(
      b.title.replace(/ with images$/, ''),
      'reference',
      url({ doc: String(b.id) }),
      String(b.id) === params.get('doc'),
    )
  }
  for (const hit of recent.filter((r) =>
    texts.some((x) => x.source === r.source),
  )) {
    show('history')
    el('recent').append(link(hit.title, path(hit)))
  }
  if (
    storage &&
    Object.keys(storage).some((k) => k.startsWith('knowledge:pdf:'))
  )
    show('history')
  el('clear').onclick = () => {
    recent.length = 0
    storage?.removeItem('recent')
    if (storage)
      for (const k of Object.keys(storage))
        if (k.startsWith('knowledge:pdf:')) storage.removeItem(k)
    refreshPositions()
    el('history').hidden = true
  }
}

function wikiSearch(source: string, name: string) {
  const search = el('wiki-search') as HTMLAnchorElement
  search.hidden = false
  search.href = url({ browse: '1', source, focus: 'search' })
  search.lastChild!.textContent = /wikipedia/i.test(name)
    ? 'Search Wikipedia'
    : 'Search this edition'
}

// A Directory can return from the browser cache or stay open in another tab.
const positions = new Map<string, () => void>()
function refreshPositions() {
  for (const refresh of positions.values()) refresh()
}
window.addEventListener('pageshow', (e) => {
  if (e.persisted) refreshPositions()
})
window.addEventListener('storage', (e) => {
  if (e.key === null) refreshPositions()
  else positions.get(e.key)?.()
})

function addRow(hit: Hit, href: string, snippets: boolean) {
  const a = template('result') as HTMLAnchorElement
  a.href = href
  const group = hit.source.startsWith('@') ? hit.source.slice(1) : 'reference'
  const icon = el('icon-' + group) ? group : 'other'
  const symbol = a.querySelector('.symbol')!
  symbol.classList.add(icon)
  symbol.append(template('icon-' + icon))
  a.querySelector('b')!.textContent = hit.title
  const meta = a.querySelector('small')!
  meta.textContent = hit.name
  const { pages, digest } = hit
  if (hit.kind === 'pdf' && pages && digest) {
    const refresh = () => {
      const page = snippets
        ? hit.page
        : savedPosition(hit.id, digest, pages)?.page
      const label =
        pages === 1
          ? '1 page'
          : page
            ? (snippets ? 'Opens on page ' : 'Page ') + page + ' of ' + pages
            : pages + ' pages'
      meta.textContent = [hit.name, label].filter(Boolean).join(' · ')
    }
    refresh()
    if (!snippets && pages > 1) positions.set(positionKey(hit.id), refresh)
  }
  const type = hit.entry
    ? 'Article'
    : ({ json: 'Web', txt: 'Text', zim: 'Archive' } as Record<string, string>)[
        hit.kind || ''
      ] ||
      hit.kind ||
      'Article'
  a.querySelector('.format')!.textContent = type
  if (snippets && hit.snippet)
    a.querySelector('.copy')!.append(
      node('p', hit.snippet.replace(/\s+/g, ' ').slice(0, 320)),
    )
  el('results').append(a)
}

async function listing(texts: Edition[]) {
  show('listing')
  const browse = !q.value,
    source = sources.value,
    letter = browse ? params.get('letter') || '' : '',
    offset = Number(params.get('offset') || 0)
  const selected =
    sources.selectedOptions[0]?.textContent?.replace(/^↳ /, '') || ''
  el('listTitle').textContent = browse
    ? source
      ? selected
      : 'Directory'
    : 'Results for “' + q.value + '”' + (source ? ' in ' + selected : '')
  document.title = el('listTitle').textContent + ' · Knowledge'
  setupRandom(texts)
  sources.onchange = () =>
    location.assign(
      url({
        source: sources.value,
        ...(browse ? { browse: '1', letter } : { q: q.value }),
      }),
    )
  if (browse) {
    for (const ch of ['All', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']) {
      const a = link(
        ch,
        url({ browse: '1', source, letter: ch === 'All' ? '' : ch }),
      )
      if (ch === (letter || 'All')) a.setAttribute('aria-current', 'page')
      el('letters').append(a)
    }
  }
  const query = { q: q.value, source, letter }
  const standalone = browse && !source && !shelf
  const data = standalone
    ? { results: [], more: false, partial: false }
    : await api<{ results: Hit[]; more: boolean; partial?: boolean }>(
        'search?' + new URLSearchParams({ ...query, offset: String(offset) }),
      )
  if (data.partial)
    report('Some collections are unavailable. Showing available results.')
  for (const hit of data.results) {
    const href =
      hit.kind !== 'pdf'
        ? path(hit)
        : browse
          ? url({ doc: String(hit.id) })
          : path(hit) + '#' + new URLSearchParams({ find: query.q })
    addRow(hit, href, !browse)
  }
  if (!data.results.length) {
    if (browse && !source && !letter && !offset) {
      el('letters').hidden = true
      for (const t of texts.filter((t) => t.kind === 'text')) {
        addRow(
          {
            id: 0,
            title: t.name,
            source: t.source,
            name: number(t.count) + (t.count === 1 ? ' article' : ' articles'),
            kind: 'Edition',
            snippet: '',
          },
          url({ browse: '1', source: t.source }),
          false,
        )
      }
      if (!el('results').children.length) {
        const wiki =
          document.querySelector<HTMLAnchorElement>('.wikipedia[href]')
        if (wiki) el('results').append(link('Open Wikipedia', wiki.href))
        else el('results').append(link('Manage library', '/?library=1'))
      }
    } else
      el('results').append(
        node(
          'p',
          browse
            ? 'No titles under this letter.'
            : 'No matches. Try another search.',
        ),
      )
  }
  const page = (offset: number) =>
    url({
      ...query,
      offset: String(offset),
      ...(browse ? { browse: '1' } : {}),
    })
  if (offset > 0)
    el('pager').append(link('← Previous', page(Math.max(0, offset - 20))))
  if (offset || data.more)
    el('pager').append(node('span', 'Page ' + (Math.floor(offset / 20) + 1)))
  if (data.more) el('pager').append(link('Next →', page(offset + 20)))
  restoreList()
}

async function read(source: string, id: string, lib: Library) {
  const data = await api<{
    title: string
    html: string
    revision: number
    source: Edition
    files: Record<string, boolean>
  }>('article/' + source + '/' + id)
  const hit = {
    source,
    id: Number(id),
    title: data.title,
    name: data.source.name,
    snippet: '',
  }
  document.title = data.title + ' · Knowledge'
  remember(hit)
  show('reading')
  wikiSearch(source, data.source.name)
  el('origin').textContent = data.source.name
  el('title').textContent = data.title
  const article = document.querySelector('article')!
  const content = DOMPurify.sanitize(data.html, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: [
      'style',
      'img',
      'source',
      'audio',
      'video',
      'form',
      'input',
      'button',
      'iframe',
      'object',
      'link',
      'meta',
      'script',
      'embed',
    ],
    FORBID_ATTR: ['id', 'name', 'style', 'src', 'srcset', 'target', 'ping'],
  })
  for (const a of content.querySelectorAll('a')) {
    if (!/^\/read\/[a-z0-9_-]+\/[0-9]+$/.test(a.getAttribute('href') || ''))
      a.replaceWith(...a.childNodes)
  }
  const hasMedia = lib.items.some(
    (x) => x.kind === 'media' && x.parent === data.source.sha256,
  )
  for (const fig of content.querySelectorAll('figure')) {
    const file = fig.dataset.file
    if (!file) continue
    if (!fig.textContent && fig.dataset.alt !== file)
      fig.append(node('figcaption', fig.dataset.alt || file))
    if (!hasMedia || !data.files[file]) {
      if (!fig.textContent) fig.remove()
      continue
    }
    const img = new Image()
    img.alt = fig.dataset.alt || file
    img.loading = 'lazy'
    const query = '?file=' + encodeURIComponent(file)
    img.src = '/api/image/' + source + '/' + data.source.sha256 + query
    img.onerror = () => img.remove()
    img.onload = () => {
      const credits = node('button', 'Image credit')
      credits.onclick = async () => {
        try {
          credits.replaceWith(
            node('p', await api<string>('credits/' + source + query)),
          )
        } catch (e) {
          report(e)
        }
      }
      fig.append(credits)
    }
    fig.prepend(img)
  }
  article.replaceChildren(content)
  el('attribution').textContent =
    data.source.name +
    ' · ' +
    data.source.edition +
    (data.revision ? ' · Revision ' + data.revision : '')
  if (source === 'simplewiki')
    el('attribution').append(
      document.createTextNode(
        ' · Simple English Wikipedia contributors · CC BY-SA · ',
      ),
      link(
        'Source history',
        'https://simple.wikipedia.org/w/index.php?curid=' +
          id +
          '&action=history',
      ),
    )
}

function row(item: Edition, installed: Edition[]) {
  const row = node('div', ''),
    info = node('div', '')
  row.className = 'row'
  info.append(
    node('b', item.name + (item.kind === 'media' ? ' · Images' : '')),
    node(
      'p',
      item.edition +
        ' · ' +
        number(item.count) +
        (item.kind === 'text' ? ' articles' : ' images') +
        ' · ' +
        bytes(item.size),
    ),
  )
  row.append(info)
  if (item.file) {
    const existing = installed.find(
      (p) => p.source === item.source && p.kind === item.kind,
    )
    if (existing?.sha256 === item.sha256) row.append(node('span', 'Installed'))
    else if (
      item.kind === 'media' &&
      !installed.some((x) => x.sha256 === item.parent)
    )
      row.append(node('span', 'Install text first'))
    else {
      const btn = node('button', existing ? 'Update' : 'Download')
      btn.className = 'primary'
      btn.onclick = () => install('install/' + item.file)
      row.append(btn)
    }
  } else if (item.kind === 'text')
    row.append(link('Browse →', url({ browse: '1', source: item.source })))
  return row
}
let busy = false
async function install(route: string, file?: File) {
  if (busy) return
  busy = true
  const status = el('transfers')
  status.textContent = 'Preparing installation…'
  const progress = setInterval(async () => {
    try {
      const l = await api<Library>('library')
      if (l.total && busy)
        status.textContent =
          'Installing · ' + Math.floor((100 * l.received) / l.total) + '%'
    } catch {}
  }, 750)
  try {
    const item = await api<Edition>(route, true, file)
    status.textContent = item.name + ' installed.'
    await manage(await api<Library>('library'))
  } catch (e) {
    status.textContent = message(e)
  } finally {
    clearInterval(progress)
    busy = false
  }
}
async function manage(lib: Library) {
  show('manage')
  const refreshSidebar = () => setupSidebar(availableSources(lib))
  if (shelf) controls(refreshSidebar)
  else refreshSidebar()
  const file = el('file') as HTMLInputElement
  el('import').onclick = () => file.click()
  file.onchange = () => {
    if (file.files?.[0]) install('import', file.files[0])
    file.value = ''
  }
  el('space').textContent = bytes(lib.free) + ' free on server'
  el('installed').replaceChildren(...lib.items.map((p) => row(p, lib.items)))
  if (!lib.items.length)
    el('installed').textContent = shelf
      ? 'No .okp packages installed.'
      : 'No collections installed. Choose a trusted .okp file to get started.'
  const catalog = el('catalog')
  el('refresh').onclick = () => manage(lib)
  el('refresh').hidden = !lib.catalog
  if (!lib.catalog) {
    catalog.textContent =
      'No catalog configured. You can still import local packages.'
    return
  }
  catalog.textContent = 'Checking for packages…'
  try {
    const items = await api<Edition[]>('catalog')
    catalog.replaceChildren(...items.map((p) => row(p, lib.items)))
    if (!items.length) catalog.textContent = 'No published packages.'
  } catch {
    catalog.textContent =
      'Catalog unavailable. Installed collections are still accessible.'
  }
}

function availableSources(lib: Library) {
  const texts = lib.items.filter(
    (i) =>
      i.kind === 'text' &&
      (!shelf || shelf.groups.find((g) => g.id === 'reference')?.enabled),
  )
  for (const g of shelf?.groups || [])
    if (g.enabled && g.count)
      texts.push({
        source: '@' + g.id,
        name: g.name,
        count: g.count,
        size: g.size,
        kind: 'documents',
        file: '',
        edition: '',
        sha256: '',
        parent: '',
      })

  return texts
}

async function init() {
  const article = location.pathname.match(/^\/read\/([a-z0-9_-]+)\/(\d+)$/)
  const reading = params.has('doc') || !!article
  navigation(reading)
  readerLinks(reading)
  const lib = await api<Library>('library')
  if (lib.shelf) await loadShelf().catch(report)
  if (params.has('library')) {
    document.title = 'Manage library · Knowledge'
    return manage(lib)
  }
  const texts = availableSources(lib)
  setupSidebar(texts)
  if (params.has('doc')) {
    const hit = await readDocument(params)
    if (hit) {
      remember(hit)
      const book = shelf?.groups
        .flatMap((g) => g.books || [])
        .find((b) => b.id === hit.id)
      if (book) wikiSearch('@reference:' + book.source, book.title)
    }
    return
  }
  if (article) return read(article[1], article[2], lib)
  if (!texts.length) {
    if (!lib.shelf || shelf) el('main').append(template('empty'))
    return
  }
  show('search')
  sources.add(new Option('All collections', ''))
  for (const item of texts) {
    sources.add(new Option(item.name, item.source))
    const books =
      shelf?.groups.find((g) => '@' + g.id === item.source)?.books || []
    for (const book of books) {
      if (book.source !== 'maps')
        sources.add(
          new Option('↳ ' + book.title, item.source + ':' + book.source),
        )
    }
  }
  sources.value = params.get('source') || ''
  if (sources.selectedIndex < 0) sources.selectedIndex = 0
  q.placeholder =
    sources.value === '@navigation'
      ? 'Place or latitude, longitude'
      : sources.value
        ? 'Search this collection'
        : 'Search your library'
  q.value = params.get('q') || ''
  el('search').onsubmit = (e) => {
    e.preventDefault()
    if (q.value.trim())
      location.assign(url({ q: q.value.trim(), source: sources.value }))
  }
  if (params.get('focus') === 'search') q.focus()
  await listing(texts)
}
init().catch(report)
