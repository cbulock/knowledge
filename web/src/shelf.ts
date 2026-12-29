import { renderWiki, type WikiArticle } from './wiki.ts'
import { artwork, rememberRoute } from './navigation.ts'

type Job = {
  installed: number
  id: string
  title: string
  publisher: string
  status: string
  progress: string
  error: string
  enabled: number
  success: number
  checked: number
  url: string
}
type ServerFile = {
  id: number
  title: string
  source: string
  size: number
  kind: string
  available: boolean
}
type Group = {
  files?: ServerFile[]
  id: string
  name: string
  days: number
  enabled: number
  states: string
  count: number
  size: number
  jobs: Job[]
  books?: { id: number; source: string; title: string; version: string }[]
}
type Data = {
  ocr?: {
    total: number
    done: number
    checking: number
    paused: number
    failed: { title: string; page: number }[]
  }
  groups: Group[]
  states: string[]
  archivePort: number
  auto: boolean
}
export type Doc = {
  article?: WikiArticle
  atlas?: { digest: string; lat: number; lon: number }
  id: number
  title: string
  kind: string
  grp: string
  publisher: string
  version: string
  added: number
  size: number
  url: string
  pages: number
  text: string
  digest: string
  searchable: number
  preferred: number
  previous: boolean
  source: string
  scope?: string
  rights?: string
  neighbors?: { id: number; title: string }[]
  blocks?: { type: string; text: string; data: string }[]
}
export let shelf: Data | undefined
const $ = (id: string) => document.getElementById(id)!
function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  cls = '',
) {
  const n = document.createElement(tag)
  n.textContent = text
  n.className = cls
  return n
}
function link(title: string, href: string) {
  const a = node('a', title)
  a.href = href
  return a
}
function note(e: unknown) {
  $('shelf-note').textContent = e instanceof Error ? e.message : String(e)
}
function action(title: string, fn: () => Promise<unknown> | void) {
  const b = node('button', title)
  b.onclick = async () => {
    b.disabled = true
    try {
      await fn()
    } catch (e) {
      if ($('manage').hidden) $('status').textContent = String(e)
      else note(e)
    } finally {
      b.disabled = false
    }
  }
  return b
}
const size = (n: number) =>
  n >= 1e9
    ? (n / 1e9).toFixed(2) + ' GB'
    : n >= 1e6
      ? (n / 1e6).toFixed(1) + ' MB'
      : Math.ceil(n / 1e3) + ' KB'
const date = (n: number) => new Date(n * 1000).toLocaleDateString()
async function request<T>(route: string, body?: object) {
  const r = await fetch('/api/shelf/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Knowledge': '1' },
    body: body instanceof File ? body : body ? JSON.stringify(body) : undefined,
  })
  if (!r.headers.get('Content-Type')?.includes('json'))
    throw Error('Document service unavailable')
  const data = await r.json()
  if (!r.ok) throw Error(data.error)
  return data as T
}
export async function loadShelf() {
  const manage = new URLSearchParams(location.search).has('library')
  shelf = await request<Data>(manage ? 'groups?inventory=1' : 'groups')
  if (manage) inventoryChecked = Date.now()
}
let timer = 0
async function change(g: Group, values: object) {
  shelf = await request<Data>('settings?inventory=1', {
    group: g.id,
    ...values,
  })
  controls()
}
function check(
  text: string,
  selected: boolean,
  onChange: (value: boolean) => Promise<void>,
) {
  const label = node('label', '', 'tick')
  const input = node('input')
  input.type = 'checkbox'
  input.checked = selected
  input.onchange = async () => {
    input.disabled = true
    try {
      await onChange(input.checked)
    } catch (e) {
      input.checked = !input.checked
      note(e)
    } finally {
      input.disabled = false
    }
  }
  label.append(input, text)
  return label
}
type Stock = ReturnType<typeof stock>
function stock(g: Group) {
  const files = g.files
  if (!files) throw Error('Could not verify documents on the server.')
  const jobs = g.jobs.map((job) => {
    const documents = files.filter((f) => f.source === job.id)
    const saved = documents.filter((f) => f.available).length
    const broken = documents.length - saved
    return {
      ...job,
      documents,
      saved,
      broken,
      missing: !saved || !!broken,
      issue: !!broken || !!job.error,
    }
  })
  const extra = files.filter((f) => !g.jobs.some((j) => j.id === f.source))
  const available = files.filter((f) => f.available)
  return {
    jobs,
    extra,
    available,
    missing: jobs.filter((j) => j.missing).length,
    issues:
      jobs.filter((j) => j.issue).length +
      extra.filter((f) => !f.available).length,
    bytes: available.reduce((n, f) => n + f.size, 0),
  }
}

type Source = Stock['jobs'][number]
const count = (n: number, noun: string) =>
  n.toLocaleString() + ' ' + noun + (n === 1 ? '' : 's')
const busy = (j: Job) => ['working', 'pending', 'queued'].includes(j.status)
const requestedFilter = new URLSearchParams(location.search).get('view') || ''
let filter = ['saved', 'missing', 'issues'].includes(requestedFilter)
  ? requestedFilter
  : 'all'

function summary(g: Group, s: Stock) {
  const info = node('span', '', 'group-count')
  const n = s.available.length
  if (filter === 'all' || filter === 'saved')
    info.append(node('span', count(n, 'document'), n ? 'available' : ''))
  if (!g.enabled) info.append(node('span', 'Disabled'))
  if (filter === 'saved') {
    info.append(node('span', size(s.bytes)))
    return info
  }
  const active = s.jobs.filter(busy)
  if (active.length)
    info.append(
      node(
        'span',
        active.some((j) => j.status === 'working') ? 'Updating' : 'Queued',
        'ongoing',
      ),
    )
  if (filter !== 'issues') {
    if (s.missing)
      info.append(
        node('span', count(s.missing, 'source') + ' missing', 'absent'),
      )
    else if (s.jobs.length)
      info.append(node('span', 'All sources saved', 'available'))
  }
  if (s.issues) info.append(node('span', s.issues + ' to review', 'problem'))
  return info
}

function jobStatus(j: Job) {
  if (j.status === 'queued') return 'Queued'
  if (busy(j)) return j.progress || 'Checking source…'
  if (j.error) return j.error
  return j.success ? 'Checked ' + date(j.success) : ''
}

function fileList(files: ServerFile[], enabled: boolean) {
  const list = node('div', '', 'file-list')
  let offset = 0
  function more() {
    for (const f of files.slice(offset, offset + 25)) {
      const line = node('div', '', 'file-line')
      const format =
        ({ json: 'Web', zim: 'Archive' } as Record<string, string>)[f.kind] ||
        f.kind.toUpperCase()
      line.append(
        f.available && enabled
          ? link(f.title, '/?doc=' + f.id)
          : node('span', f.title),
        f.available
          ? node('small', format + ' · ' + size(f.size))
          : node('small', 'File unavailable', 'problem'),
      )
      list.append(line)
    }
    offset += 25
    if (files.length > offset) {
      const next = action('Show more', () => {
        next.remove()
        more()
      })
      list.append(next)
    }
  }
  more()
  return list
}

function sourceLine(g: Group, j: Source) {
  const line = node('div', '', 'source-line')
  line.id = 'source-' + j.id
  const copy = node('div', '', 'source-copy')
  const source = link(j.publisher, j.url)
  source.target = '_blank'
  source.rel = 'noreferrer'
  const single = j.documents.length === 1 && j.saved && g.enabled
  const title = single
    ? link(j.documents[0].title, '/?doc=' + j.documents[0].id)
    : node('b', j.title)
  title.className = 'source-title'
  const state = node(
    'p',
    jobStatus(j),
    'job-status' + (busy(j) ? ' ongoing' : j.error ? ' problem' : ''),
  )
  state.id = 'state-' + j.id
  copy.append(title, source, state)
  const status = node(
    'span',
    j.broken
      ? j.saved
        ? 'Partial'
        : 'File unavailable'
      : j.saved
        ? 'On server'
        : 'Missing',
    'stock ' + (j.broken ? 'problem' : j.saved ? 'available' : 'absent'),
  )
  const options = node('div', '', 'source-actions')
  const toggle = check('Updates', !!j.enabled, (enabled) =>
    change(g, { source: j.id, enabled }),
  )
  toggle
    .querySelector('input')!
    .setAttribute('aria-label', 'Updates for ' + j.title)
  options.append(toggle)
  if (g.enabled && j.enabled && !busy(j)) {
    const label = j.error || j.broken ? 'Retry' : j.saved ? 'Check' : 'Download'
    const button = action(label, () =>
      change(g, { source: j.id, refresh: true }),
    )
    button.setAttribute('aria-label', label + ' ' + j.title)
    options.append(button)
  }
  line.append(copy, status, options)
  if (j.documents.length > 1 || j.broken) {
    const details = node('details', '', 'source-files')
    details.id = 'files-' + j.id
    const names =
      count(j.saved, 'document') +
      ' on server' +
      (j.broken ? ' · ' + j.broken + ' unavailable' : '')
    details.append(node('summary', names), fileList(j.documents, !!g.enabled))
    details.open = !!j.broken
    line.append(details)
  }
  return line
}

function buildGroup(g: Group, s: Stock) {
  const jobs = s.jobs.filter(
    (j) => filter === 'all' || (filter === 'issues' ? j.issue : j.missing),
  )
  const extra = s.extra.filter((f) => filter === 'all' || !f.available)
  if (
    filter === 'saved'
      ? !s.available.length
      : filter !== 'all' && !jobs.length && !extra.length
  )
    return
  const row = node('details', '', 'shelf-group')
  row.id = 'group-' + g.id
  row.open = filter !== 'all'
  const head = node('summary')
  head.append(artwork(g.id), node('b', g.name), summary(g, s))
  row.append(head)
  if (filter === 'saved') {
    row.append(fileList(s.available, !!g.enabled))
    return row
  }
  if (filter === 'all' || !g.enabled || g.id === 'personal')
    groupControls(row, g, s)
  for (const job of jobs) row.append(sourceLine(g, job))
  if (extra.length) row.append(fileList(extra, !!g.enabled))
  return row
}

function groupControls(row: HTMLDetailsElement, g: Group, s: Stock) {
  const toolbar = node('div', '', 'shelf-tools')
  toolbar.append(
    check('Enabled', !!g.enabled, (enabled) => change(g, { enabled })),
  )
  if (s.available.length && g.enabled)
    toolbar.append(link('Browse', '/?browse=1&source=@' + g.id))
  if (g.id !== 'personal') {
    const select = node('select')
    select.setAttribute('aria-label', g.name + ' update interval')
    for (const [n, label] of [
      [0, 'Manual'],
      [1, 'Daily'],
      [7, 'Weekly'],
      [14, 'Every 2 weeks'],
      [30, 'Every 30 days'],
      [90, 'Every 90 days'],
      [365, 'Yearly'],
    ] as const)
      select.add(new Option(label, String(n)))
    select.value = String(g.days)
    select.disabled = !g.enabled
    select.onchange = () =>
      change(g, { days: Number(select.value) }).catch(note)
    toolbar.append(select)
    if (g.enabled)
      toolbar.append(action('Check now', () => change(g, { refresh: true })))
  } else {
    const restore = node('input')
    restore.type = 'file'
    restore.hidden = true
    restore.accept = '.zip'
    restore.setAttribute('aria-label', 'Household backup')
    restore.onchange = async () => {
      const file = restore.files?.[0]
      restore.value = ''
      if (
        !file ||
        !confirm(
          'Add missing personal documents from this trusted backup? Existing copies keep their labels.',
        )
      )
        return
      try {
        note('Checking backup…')
        const result = await request<{ count: number }>('restore', file)
        note('Documents restored · ' + result.count)
        await loadShelf()
        controls()
      } catch (e) {
        note(e)
      }
    }
    toolbar.append(
      link('Back up documents', '/api/shelf/backup'),
      restore,
      action('Restore backup', () => restore.click()),
    )
  }
  if (s.available.length)
    toolbar.append(node('small', size(s.bytes), 'group-size'))
  row.append(toolbar)
  if (g.id === 'navigation') {
    const states = node('details', '', 'state-picker')
    states.id = 'topo-states'
    states.append(
      node('summary', 'Topographic states · ' + g.states.split(',').join(', ')),
    )
    const grid = node('div', '', 'state-grid')
    for (const code of shelf!.states) {
      grid.append(
        check(code, g.states.split(',').includes(code), (on) => {
          const selected = new Set(g.states.split(','))
          if (on) selected.add(code)
          else selected.delete(code)
          return change(g, { states: [...selected] })
        }),
      )
    }
    states.append(
      grid,
      node(
        'p',
        'Removing a state stops future downloads. Saved sheets stay available.',
      ),
    )
    row.append(
      states,
      node(
        'p',
        'Find installed US Topo sheets by name or coordinates, such as 42.96, -85.67.',
        'shelf-note',
      ),
    )
  }
}

function renderInventory(reset = false) {
  const rows = $('shelf-rows')
  const open = new Map(
    Array.from(rows.querySelectorAll<HTMLDetailsElement>('details'), (d) => [
      d.id,
      d.open,
    ]),
  )
  const groups = shelf!.groups.map((g) => ({ g, s: stock(g) }))
  const total = groups.reduce((n, { s }) => n + s.available.length, 0)
  const bytes = groups.reduce((n, { s }) => n + s.bytes, 0)
  const issues = groups.reduce((n, { s }) => n + s.issues, 0)
  const missing = groups.reduce((n, { s }) => n + s.missing, 0)
  const sources = groups.reduce((n, { s }) => n + s.jobs.length, 0)
  $('inventory-count').textContent = count(total, 'document') + ' on server'
  $('inventory-size').textContent =
    size(bytes) +
    ' · ' +
    missing +
    ' of ' +
    count(sources, 'source') +
    ' missing'
  $('shelf-mode').hidden = shelf!.auto || filter === 'saved'
  for (const button of $('stock-filters').querySelectorAll('button')) {
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.filter === filter),
    )
    if (button.dataset.filter === 'issues')
      button.textContent =
        'Needs attention' + (issues ? ' (' + issues + ')' : '')
    button.onclick = () => {
      if (filter === button.dataset.filter) return
      filter = button.dataset.filter!
      const url = new URL(location.href)
      if (filter === 'all') url.searchParams.delete('view')
      else url.searchParams.set('view', filter)
      history.replaceState(history.state, '', url)
      renderInventory(true)
    }
  }
  const list = groups
    .map(({ g, s }) => buildGroup(g, s))
    .filter((row) => row !== undefined)
  rows.replaceChildren(...list)
  if (!list.length)
    rows.append(
      node(
        'p',
        filter === 'issues'
          ? 'No issues to review.'
          : filter === 'saved'
            ? 'No documents on this server yet.'
            : 'No missing sources.',
        'shelf-note',
      ),
    )
  if (!reset)
    for (const d of rows.querySelectorAll<HTMLDetailsElement>('details')) {
      if (open.has(d.id)) d.open = open.get(d.id)!
    }
}

// Progress ticks only need the small catalog. Recheck files on completion,
// even when an update replaced a file without changing the document count.
function revision(data: Data) {
  return JSON.stringify(
    data.groups.map((g) => [
      g.enabled,
      g.days,
      g.states,
      g.size,
      g.count,
      g.jobs.map((j) => [j.installed, j.enabled, j.status, j.checked, j.error]),
    ]),
  )
}

function showRecognition({ ocr }: Data) {
  const note = $('ocr-progress')
  note.hidden =
    !ocr || (!ocr.checking && ocr.done === ocr.total && !ocr.failed.length)
  if (!ocr || note.hidden) return
  const errors = ocr.failed
    .map((f) => f.title + (f.page ? ' p. ' + f.page : ''))
    .join(', ')
  note.textContent =
    (ocr.paused
      ? 'Text recognition paused for disk space'
      : 'Text recognition') +
    ' · ' +
    ocr.done +
    ' of ' +
    ocr.total +
    ' pages checked' +
    (ocr.checking ? ' · Checking older documents' : '') +
    (errors ? ' · Failed on ' + errors : '')
}
let inventoryChecked = 0
let refreshing = false
async function poll() {
  if (document.hidden || !shelf || refreshing) return
  const current = shelf
  refreshing = true
  try {
    const next = await request<Data>('groups')
    if (shelf !== current) return
    showRecognition(next)
    current.ocr = next.ocr
    if (
      revision(current) !== revision(next) ||
      Date.now() - inventoryChecked >= 60000
    ) {
      const full = await request<Data>('groups?inventory=1')
      if (shelf !== current) return
      inventoryChecked = Date.now()
      if (
        revision(current) !== revision(full) ||
        full.groups.some(
          (g, i) =>
            JSON.stringify(g.files) !== JSON.stringify(current.groups[i].files),
        )
      ) {
        shelf = full
        controls()
      }
    } else {
      for (const g of next.groups)
        for (const job of g.jobs) {
          const status = $('state-' + job.id)
          if (status && busy(job)) status.textContent = jobStatus(job)
        }
    }
    $('inventory-error').hidden = true
  } catch {
    $('inventory-error').hidden = false
  } finally {
    refreshing = false
  }
}
let refreshNavigation: () => void
export function controls(onRefresh?: () => void) {
  showRecognition(shelf!)
  if (onRefresh) refreshNavigation = onRefresh
  refreshNavigation?.()
  $('shelf').hidden = false
  $('add-manual').hidden = false
  const file = $('manual-file') as HTMLInputElement
  $('add-manual').onclick = () => file.click()
  file.onchange = async () => {
    const files = Array.from(file.files || [])
    file.value = ''
    for (const doc of files) {
      try {
        note('Indexing ' + doc.name + '…')
        const kind = doc.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'txt'
        const result = await request<{ id: number }>(
          'upload?' +
            new URLSearchParams({
              title: doc.name.replace(/\.(txt|pdf)$/i, ''),
              kind,
            }),
          doc,
        )
        note('Saved in Personal library. ')
        $('shelf-note').append(link('Open document', '/?doc=' + result.id))
      } catch (e) {
        note(e)
        break
      }
    }
    await loadShelf()
    controls()
  }
  renderInventory()
  window.clearInterval(timer)
  timer = window.setInterval(poll, 5000)
}

export async function readDocument(params: URLSearchParams) {
  const id = Number(params.get('doc'))
  let page = Math.max(1, Number(params.get('page')) || 1)
  const query = new URLSearchParams({ id: String(id), page: String(page) })
  if (params.has('entry')) query.set('entry', params.get('entry')!)
  const doc = await request<Doc>('document?' + query)
  let recent
  page = Math.min(page, doc.pages)
  $('reading').hidden = false
  $('reading').classList.toggle(
    'wide',
    doc.kind === 'pdf' || doc.source === 'maps',
  )
  const group = shelf?.groups.find((x) => x.id === doc.grp)?.name || ''
  $('origin').textContent = group
  $('title').textContent = doc.title
  document.title = doc.title + ' · Knowledge'
  const content = document.querySelector('article')!,
    tools = node('div', '', 'shelf-tools doc-tools')
  content.before(tools)
  const credit = $('attribution')
  credit.textContent = [
    doc.publisher,
    doc.scope,
    doc.version
      ? (doc.kind === 'zim' || doc.source === 'topo'
          ? 'Edition '
          : 'Modified ') + doc.version
      : '',
    'Saved ' + date(doc.added),
    size(doc.size),
  ]
    .filter(Boolean)
    .join(' · ')
  if (doc.url?.startsWith('https://')) {
    const orig = link('Publisher', doc.url)
    orig.rel = 'noreferrer'
    credit.append(' · ', orig)
  }
  if (doc.rights && doc.rights !== doc.publisher && doc.grp !== 'personal')
    credit.append(node('p', doc.rights))
  if (
    ['codes', 'nwr', 'stations', 'fish', 'wellogic', 'roads', 'lakes'].includes(
      doc.source,
    )
  )
    tools.append(
      node(
        'span',
        'Saved reference only. Local conditions and advisories can change.',
      ),
    )
  if (doc.kind === 'pdf' || doc.kind === 'txt' || doc.kind === 'zip')
    tools.append(link('Download original', '/api/shelf/file?id=' + id))
  const addr = (n: number) => '/?doc=' + id + '&page=' + n
  if (doc.atlas && shelf) {
    const dest = new URL(location.origin)
    dest.port = String(shelf.archivePort)
    dest.pathname = '/' + doc.atlas.digest + '/index.html'
    dest.hash = new URLSearchParams({
      lat: String(doc.atlas.lat),
      lon: String(doc.atlas.lon),
      zoom: '12',
    }).toString()
    const atlas = link('Sheet center in street atlas ↗', dest.href)
    atlas.rel = 'noreferrer'
    atlas.target = '_blank'
    tools.append(atlas)
  }
  if (doc.kind === 'pdf') {
    let loaded = false
    $('status').textContent = 'Opening PDF…'
    try {
      const { openReader } = await import('./pdf.ts')
      await openReader(doc, params)
      $('status').textContent = ''
      loaded = true
    } catch (error) {
      console.warn('PDF viewer unavailable', error)
      document.getElementById('pdf')?.remove()
      document.body.classList.remove('pdf-open')
      $('status').textContent = 'Using basic page view.'
    }
    if (!loaded) {
      const go = node('input')
      go.type = 'number'
      go.min = '1'
      go.max = String(doc.pages)
      go.value = String(page)
      go.setAttribute('aria-label', 'Page number')
      go.onchange = () => {
        if (go.checkValidity() && go.value) {
          rememberRoute(addr(+go.value))
          location.assign(addr(+go.value))
        }
      }
      if (page > 1) tools.append(link('← Previous', addr(page - 1)))
      tools.append(go, 'of ' + doc.pages)
      if (page < doc.pages) tools.append(link('Next →', addr(page + 1)))
      const frame = node('div', '', 'page-frame'),
        img = node('img')
      img.alt = doc.title + ', page ' + page
      const src =
        '/api/shelf/page?id=' + id + '&page=' + page + '&digest=' + doc.digest
      img.src = src
      img.onerror = () => {
        $('status').textContent =
          'Cannot render this page. Download the original to view it.'
      }
      tools.append(
        action('Zoom', () => {
          const large = frame.classList.toggle('zoom')
          img.src = src + (large ? '&large=1' : '')
        }),
      )
      frame.append(img)
      content.append(frame)
    }
    if (doc.neighbors?.length) {
      const adjacent = node('details')
      adjacent.append(node('summary', 'Neighboring sheets'))
      for (const other of doc.neighbors) {
        const line = node('p')
        line.append(link(other.title, '/?doc=' + other.id))
        adjacent.append(line)
      }
      content.append(adjacent)
    }
    if (!loaded && doc.searchable) {
      const text = node('details')
      text.append(
        node('summary', 'Extracted text'),
        node('pre', doc.text, 'plain'),
      )
      content.append(text)
    }
  } else if (doc.article) {
    const { title, entry } = doc.article
    $('origin').textContent =
      doc.title.replace(/ with images$/, '') +
      (doc.version ? ' · ' + doc.version : '')
    $('title').textContent = title
    document.title = title + ' · Knowledge'
    tools.className = 'wiki-tools'
    credit.textContent = [doc.publisher, doc.version]
      .filter(Boolean)
      .join(' · ')
    renderWiki(doc.article, id, doc.digest, content, tools, credit)
    tools.append(
      link(
        'Browse A–Z',
        '/?' +
          new URLSearchParams({
            browse: '1',
            source: '@' + doc.grp + ':' + doc.source,
          }),
      ),
    )
    recent = {
      id,
      entry,
      title,
      source: '@' + doc.grp,
      name: doc.title,
      snippet: '',
    }
  } else if (doc.kind === 'zim') {
    const dest = new URL(location.origin)
    dest.port = String(shelf!.archivePort)
    const entry = params.get('entry') || ''
    dest.pathname =
      '/' +
      doc.digest +
      '/' +
      entry.split('/').map(encodeURIComponent).join('/')
    const a = link('Open offline archive ↗', dest.href)
    a.rel = 'noreferrer'
    a.target = '_blank'
    tools.append(a)
    content.append(node('p', doc.text))
  } else if (doc.blocks) {
    for (const block of doc.blocks) {
      if (
        block.type === 'img' &&
        /^data:image\/(png|jpeg);base64,/.test(block.data)
      ) {
        const img = node('img')
        img.src = block.data
        img.alt = block.text
        content.append(img)
      } else if (block.type === 'table' || block.type === 'pre')
        content.append(node('pre', block.text, 'plain'))
      else
        content.append(
          node(block.type.startsWith('h') ? 'h2' : 'p', block.text),
        )
    }
    if (['nwr', 'codes'].includes(doc.source)) {
      if (page > 1)
        tools.append(link('← Previous', addr(Math.max(1, page - 20))))
      if (page + 19 < doc.pages) tools.append(link('Next →', addr(page + 20)))
    }
  } else content.append(node('pre', doc.text, 'plain'))
  if (doc.grp === 'personal') {
    const edit = node('details', '', 'personal-label')
    edit.append(node('summary', 'Edit title and model'))
    const field = node('input')
    field.value = doc.title
    field.maxLength = 260
    field.setAttribute('aria-label', 'Document title and model')
    let preferred = !!doc.preferred
    edit.append(
      field,
      check('Prioritize in search', preferred, async (v) => {
        preferred = v
      }),
      action('Save', async () => {
        await request('label', { id, title: field.value, preferred })
        location.reload()
      }),
    )
    tools.after(edit)
  }
  if (doc.previous)
    tools.append(
      action('Restore previous edition', async () => {
        if (confirm('Restore the previous edition of ' + doc.title + '?')) {
          await request('rollback', { id })
          location.reload()
        }
      }),
    )
  const meta = document.getElementById('pdf-meta')
  if (meta)
    meta.append(
      $('origin'),
      credit,
      tools,
      ...document.querySelectorAll('.personal-label'),
      ...content.childNodes,
    )
  return recent
}
