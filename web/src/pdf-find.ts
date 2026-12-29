import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { EventBus, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'

type Word = [string, number, number, number, number]
type Batch = {
  done: number
  total: number
  failed: number
  paused: boolean
  pages: Record<number, Word[]>
}
type Hit = {
  page: number
  start: number
  end: number
  boxes?: Word[]
  top: number
  terms: boolean
}
type Reader = {
  pdf: PDFDocumentProxy
  viewer: PDFViewer
  bus: EventBus
  file: string
  go: (page: number) => void
  el: (id: string) => HTMLElement
  query: string
  initial: boolean
  save: () => void
}

// Map folded offsets back to original UTF-16 ranges, including accented text.
function matches(
  parts: string[],
  term: string,
  page: number,
  tops: number[],
  words?: Word[],
  fallback = false,
) {
  const raw = parts.join(' '),
    offsets: number[] = []
  let text = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = fold(raw[i])
    text += ch
    for (let k = 0; k < ch.length; k++) offsets.push(i)
  }
  offsets.push(raw.length)
  const hits: Hit[] = []
  const escaped = fold(term.trim())
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => s.replace(/[.*+?^${()|[\]\\]/g, '\\$&'))
  if (!escaped.length) return hits
  const pattern = new RegExp(escaped.join(fallback ? '|' : '\\s+'), 'g')
  let part = 0,
    base = 0
  for (const m of text.matchAll(pattern)) {
    const start = offsets[m.index!],
      end = offsets[m.index! + m[0].length]
    while (part < parts.length - 1 && base + parts[part].length <= start)
      base += parts[part++].length + 1
    let last = part,
      limit = base + parts[part].length
    while (last < parts.length - 1 && limit < end)
      limit += parts[++last].length + 1
    hits.push({
      page,
      start,
      end,
      top: tops[part] || 0,
      boxes: words?.slice(part, last + 1),
      terms: fallback,
    })
  }
  return hits
}
const fold = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

export function setupFind({
  pdf,
  viewer,
  bus,
  file,
  go,
  el,
  query,
  initial,
  save,
}: Reader) {
  const input = el('query') as HTMLInputElement
  const count = el('count'),
    bar = el('search'),
    notice = el('notice')
  let generation = 0,
    timer = 0,
    status: Batch | undefined,
    loading = false,
    incomplete = false
  let current: Hit | undefined,
    pending: Hit | undefined,
    results: Hit[] = []
  let auto = true,
    start = viewer.currentPageNumber,
    fromLibrary = false,
    checked = 0
  async function batch(n: number, open = false, limit = 1) {
    const response = await fetch(
      '/api/shelf/ocr?' +
        file +
        '&page=' +
        n +
        '&limit=' +
        limit +
        (open ? '&open=1' : ''),
    )
    if (!response.ok) throw Error('Text recognition unavailable')
    return (await response.json()) as Batch
  }
  async function extracted(n: number) {
    const pre = el('extracted').querySelector('pre')!
    pre.textContent = 'Loading…'
    try {
      const [page, data] = await Promise.all([pdf.getPage(n), batch(n)])
      const content = await page.getTextContent()
      const native = content.items
        .map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .trim()
      const recognized = data.pages[n]?.map((w) => w[0]).join(' ') || ''
      pre.textContent =
        [native, recognized].filter(Boolean).join('\n') ||
        (data.done < n
          ? 'Text recognition pending.'
          : 'No text available on this page.')
    } catch {
      pre.textContent = 'Text unavailable on this page.'
    }
  }
  function report() {
    const i = current ? results.indexOf(current) + 1 : 0
    count.textContent = !input.value.trim()
      ? ''
      : results.length
        ? (i ? i + ' / ' : '') +
          results.length +
          (loading ? '…' : '') +
          (results.some((h) => h.terms) ? ' · Words' : '')
        : loading
          ? 'Searching…'
          : incomplete
            ? 'Partial search'
            : 'No matches'
    for (const name of ['up', 'down'])
      (el(name) as HTMLButtonElement).disabled = !results.length
    const note = !status
      ? ''
      : status.paused
        ? 'Text recognition paused for disk space'
        : status.done < pdf.numPages
          ? 'Recognizing text · Search results may be incomplete'
          : status.failed
            ? 'Text recognition failed on some pages'
            : ''
    notice.textContent = note
    notice.hidden = !note || bar.hidden
  }
  function paint(n: number) {
    const page = viewer.getPageView(n - 1).div as HTMLElement
    page.querySelector('.pdf-marks')?.remove()
    const hits = results.filter((h) => h.page === n)
    if (!hits.length || !page.querySelector('canvas')) return
    const layer = document.createElement('div')
    layer.className = 'pdf-marks'
    const rect = page.getBoundingClientRect()
    const spans = Array.from(
      page.querySelectorAll<HTMLElement>(
        '.textLayer span[role="presentation"]',
      ),
    ).filter((s) => s.textContent)
    let active: HTMLElement | undefined
    for (const hit of hits) {
      const draw = (x: number, y: number, w: number, h: number) => {
        const mark = document.createElement('i')
        if (current === hit) {
          mark.className = 'chosen'
          active ??= mark
        }
        Object.assign(mark.style, {
          left: x * 100 + '%',
          top: y * 100 + '%',
          width: w * 100 + '%',
          height: h * 100 + '%',
        })
        layer.append(mark)
      }
      if (hit.boxes) {
        for (const [, x, y, w, h] of hit.boxes) draw(x, y, w, h)
      } else {
        let pos = 0
        for (const span of spans) {
          const node = span.firstChild
          if (!node) continue
          const len = node.textContent!.length
          if (pos >= hit.end) break
          if (pos + len > hit.start && node.nodeType === Node.TEXT_NODE) {
            const range = new Range()
            range.setStart(node, Math.max(0, hit.start - pos))
            range.setEnd(node, Math.min(len, hit.end - pos))
            for (const r of range.getClientRects())
              draw(
                (r.x - rect.x) / rect.width,
                (r.y - rect.y) / rect.height,
                r.width / rect.width,
                r.height / rect.height,
              )
          }
          pos += len + 1
        }
      }
    }
    page.append(layer)
    if (active && pending === current) {
      pending = undefined
      active.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }
  function refresh() {
    el('scroll')
      .querySelectorAll('.pdf-marks')
      .forEach((x) => x.remove())
    for (const view of viewer.getCachedPageViews()) paint(view.id)
    report()
  }
  for (const event of ['textlayerrendered', 'pagerendered'])
    bus.on(event, ({ pageNumber }: { pageNumber: number }) => {
      if (results.length) paint(pageNumber)
    })
  async function inspect(
    n: number,
    needle: string,
    words: Word[],
    library: boolean,
  ) {
    const page = await pdf.getPage(n)
    const content = await page.getTextContent({ disableNormalization: true })
    const parts: string[] = [],
      tops: number[] = []
    const vp = page.getViewport({ scale: 1 })
    for (const item of content.items)
      if ('str' in item && item.str) {
        parts.push(item.str)
        tops.push(
          vp.convertToViewportPoint(item.transform[4], item.transform[5])[1] /
            vp.height,
        )
      }
    const find = (fallback: boolean) => [
      ...matches(parts, needle, n, tops, undefined, fallback),
      ...matches(
        words.map((w) => w[0]),
        needle,
        n,
        words.map((w) => w[2]),
        words,
        fallback,
      ),
    ]
    let found = find(false)
    if (library && !found.length && /\s/.test(needle)) found = find(true)
    return found.sort((a, b) => a.top - b.top)
  }
  async function search(id: number, through?: number) {
    const needle = input.value.trim()
    if (!needle || generation !== id) return
    loading = true
    const incremental = through !== undefined
    if (!incremental) incomplete = false
    report()
    const found: Hit[] = incremental
      ? results.filter((h) => h.page <= checked || h.page > through)
      : []
    const ranges = incremental
      ? [[checked + 1, through]]
      : [
          [start, pdf.numPages],
          [1, start - 1],
        ]
    let done = through
    // Start at the requested page, so the first match does not take us elsewhere.
    for (const [first, last] of ranges) {
      for (let p = first; p <= last; p += 16) {
        if (id !== generation) return
        let data: Batch | undefined
        try {
          data = await batch(p, false, Math.min(16, last - p + 1))
          done ??= data.done
        } catch {
          incomplete = true
        }
        for (let n = p; n <= Math.min(last, p + 15); n++) {
          if (id !== generation) return
          try {
            const hits = await inspect(
              n,
              needle,
              data?.pages[n] || [],
              fromLibrary,
            )
            if (id !== generation) return
            found.push(...hits)
            if (!incremental && hits.length) {
              results =
                first === start
                  ? found
                  : [...found].sort((a, b) => a.page - b.page)
              if (auto && !current && (n === start || !fromLibrary)) {
                current = pending = hits[0]
                if (n !== start) viewer.currentPageNumber = n
              }
              paint(n)
              report()
            }
          } catch {
            incomplete = true
          }
        }
      }
    }
    if (id !== generation) return
    results = found.sort((a, b) => a.page - b.page)
    checked = done ?? 0
    if (incremental) {
      const old = current
      current = results.find(
        (h) =>
          h.page === old?.page &&
          h.start === old.start &&
          !!h.boxes === !!old.boxes,
      )
      if (!current && auto)
        current = pending = results.find((h) => h.page === start)
    }
    loading = false
    refresh()
    if (status && checked < status.done) void search(id, status.done)
  }
  function step(direction: number) {
    if (!results.length) return
    auto = false
    let i = current
      ? results.indexOf(current) + direction
      : direction > 0
        ? results.findIndex((h) => h.page >= viewer.currentPageNumber)
        : results.findLastIndex((h) => h.page <= viewer.currentPageNumber)
    if (!current && direction > 0 && i < 0) i = 0
    current = pending = results[(i + results.length) % results.length]
    go(current.page)
    refresh()
  }
  function reset(library = false, focusMatch = true) {
    const id = ++generation
    clearTimeout(timer)
    start = viewer.currentPageNumber
    auto = focusMatch
    fromLibrary = library
    results = []
    current = pending = undefined
    loading = false
    incomplete = false
    refresh()
    save()
    checked = 0
    timer = 0
    if (input.value.trim())
      timer = window.setTimeout(
        () => {
          timer = 0
          void search(id)
        },
        library ? 0 : 160,
      )
  }
  function restore(value: string, focusMatch = false) {
    input.value = value
    bar.hidden = !value
    el('find').setAttribute('aria-expanded', String(!bar.hidden))
    reset(!!value, focusMatch)
  }
  function open() {
    bar.hidden = false
    el('find').setAttribute('aria-expanded', 'true')
    input.focus()
    input.select()
    report()
  }
  el('find').onclick = () => (bar.hidden ? open() : restore(''))
  el('close').onclick = () => {
    restore('')
    el('find').focus()
  }
  el('down').onclick = () => step(1)
  el('up').onclick = () => step(-1)
  input.oninput = () => reset()
  input.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    }
  }
  async function poll() {
    try {
      const next = await batch(viewer.currentPageNumber, !status)
      status = next
      report()
      if (next.done > checked && input.value.trim() && !loading && !timer)
        void search(generation, next.done)
      if (next.done >= pdf.numPages) return
    } catch {
      incomplete = true
      report()
    }
    window.setTimeout(poll, 4000)
  }
  restore(query, initial)
  void poll()
  return {
    open,
    restore,
    extracted,
    interacted() {
      auto = false
      pending = undefined
    },
  }
}
