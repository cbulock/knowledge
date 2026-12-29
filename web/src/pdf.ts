import {
  getDocument,
  GlobalWorkerOptions,
  AnnotationEditorType,
  AnnotationMode,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import {
  EventBus,
  PDFLinkService,
  PDFViewer,
  LinkTarget,
} from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import 'pdfjs-dist/legacy/web/pdf_viewer.css'
import './pdf.css'
import { setupFind } from './pdf-find.ts'
import type { Doc } from './shelf.ts'

const el = (id: string) => document.getElementById('pdf-' + id)!
const button = (id: string) => el(id) as HTMLButtonElement
type Position = {
  digest: string
  page: number
  x: number
  y: number
  zoom: string
}
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n))

export async function openReader(doc: Doc, params: URLSearchParams) {
  const key = 'knowledge:pdf:' + doc.id
  const file = 'id=' + doc.id + '&digest=' + doc.digest
  const assets = new URL('/pdf-assets/', location.href).href
  GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
    import.meta.url,
  ).href
  const task = getDocument({
    url: '/api/shelf/pdf?' + file,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 262144,
    cMapUrl: assets + 'cmaps/',
    standardFontDataUrl: assets + 'standard_fonts/',
    wasmUrl: assets + 'wasm/',
    iccUrl: assets + 'iccs/',
    useWasm: false,
  })
  let pdf: PDFDocumentProxy
  try {
    pdf = await task.promise
    await pdf.getPage(1)
  } catch (e) {
    await task.destroy()
    throw e
  }
  const root = (
    el('reader') as HTMLTemplateElement
  ).content.firstElementChild!.cloneNode(true) as HTMLElement
  document.body.append(root)
  const container = el('scroll') as HTMLDivElement
  const bus = new EventBus()
  const links = new PDFLinkService({
    eventBus: bus,
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: 'noopener noreferrer',
  })
  const viewer = new PDFViewer({
    container,
    eventBus: bus,
    linkService: links,
    removePageBorders: true,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    annotationMode: AnnotationMode.ENABLE,
    enableSelectionRendering: false,
    enableAutoLinking: false,
    maxCanvasPixels: 5000000,
    maxCanvasDim: 8192,
  })
  links.setViewer(viewer)
  links.setDocument(pdf)
  const ready = new Promise<void>((resolve) =>
    bus.on('pagesinit', () => resolve(), { once: true }),
  )
  viewer.setDocument(pdf)
  await ready
  document.body.classList.add('pdf-open')
  const back = document.getElementById('back')!
  back.setAttribute('aria-label', back.textContent?.trim() || 'Back')
  const title = document.getElementById('title')!
  title.title = title.textContent || ''
  root.querySelector('.pdf-name')!.append(back, title)
  root
    .querySelector('.pdf-actions')!
    .append(document.querySelector('#bar .theme')!)
  const details = el('details') as HTMLDialogElement
  const field = el('number') as HTMLInputElement
  const total = pdf.numPages
  field.max = String(total)
  el('total').textContent = '/ ' + total
  const pageAt = (n: number) => viewer.getPageView(n - 1).div as HTMLDivElement
  let state = history.state?.pdf as Position | undefined
  const fromHistory = state?.digest === doc.digest
  let tracking = fromHistory ? !!history.state?.tracking : !params.has('page')
  if (!fromHistory) {
    state = undefined
    if (tracking)
      try {
        const saved = JSON.parse(localStorage.getItem(key) || 'null')
        if (saved?.digest === doc.digest) state = saved
      } catch {
        /* Optional browser storage. */
      }
  }
  const start = clamp(
    Math.trunc(state?.page || Number(params.get('page')) || 1),
    1,
    total,
  )
  const query =
    new URLSearchParams(location.hash.slice(1)).get('find') ??
    history.state?.find ??
    ''
  let initialized = false,
    saveTimer = 0,
    restoring = false,
    lastSaved = ''
  const current = () => viewer.currentPageNumber
  const dimensions = () => container.clientWidth + ':' + container.clientHeight
  let size = dimensions(),
    lastView: Position | undefined
  function snapshot(): Position {
    const page = current(),
      node = pageAt(page)
    return {
      digest: doc.digest,
      page,
      zoom: String(viewer.currentScaleValue),
      x: (container.scrollLeft - node.offsetLeft) / node.clientWidth,
      y: (container.scrollTop - node.offsetTop) / node.clientHeight,
    }
  }
  function save() {
    if (!initialized || restoring) return
    clearTimeout(saveTimer)
    const pos = snapshot()
    const find = (el('query') as HTMLInputElement).value
    history.replaceState(
      { ...history.state, pdf: pos, tracking, find },
      '',
      '/?doc=' + doc.id + '&page=' + pos.page,
    )
    const serialized = JSON.stringify(pos)
    if (tracking && serialized !== lastSaved)
      try {
        localStorage.setItem(key, serialized)
        lastSaved = serialized
      } catch {
        /* Read-only browser. */
      }
  }
  function schedule() {
    if (initialized && !restoring) {
      // PDF.js may report a different page after the viewport changes but
      // before ResizeObserver has fitted the document to the new width.
      if (size === dimensions()) lastView = snapshot()
      clearTimeout(saveTimer)
      saveTimer = window.setTimeout(save, 180)
    }
  }
  function restore(n: number, pos?: Position) {
    restoring = true
    viewer.currentPageNumber = n
    viewer.currentScaleValue = pos?.zoom || 'page-width'
    viewer.currentPageNumber = n
    if (pos) {
      const node = pageAt(n)
      container.scrollTo(
        node.offsetLeft + pos.x * node.clientWidth,
        node.offsetTop + pos.y * node.clientHeight,
      )
    }
    viewer.update()
    restoring = false
  }
  const thumbnails = setupThumbnails(pdf, go, bus)
  function update() {
    const n = current()
    if (document.activeElement !== field) field.value = String(n)
    button('prev').disabled = n === 1
    button('next').disabled = n === total
    el('fit').textContent = Math.round(viewer.currentScale * 100) + '%'
    thumbnails(n)
    schedule()
  }
  function go(n: number) {
    if (!Number.isInteger(n) || n < 1 || n > total) return
    save()
    if (n !== current())
      history.pushState(
        { ...history.state },
        '',
        '/?doc=' + doc.id + '&page=' + n,
      )
    tracking = true
    viewer.currentPageNumber = n
    update()
    save()
  }
  bus.on('pagechanging', update)
  bus.on('scalechanging', update)
  bus.on('updateviewarea', schedule)
  restore(start, state)
  const find = setupFind({
    pdf,
    viewer,
    bus,
    file,
    go,
    el,
    query,
    initial: !fromHistory,
    save: schedule,
  })
  initialized = true
  update()
  save()
  window.addEventListener('pagehide', save)
  window.addEventListener('storage', (e) => {
    if (e.key === null || (e.key === key && !e.newValue)) tracking = false
  })
  window.addEventListener('popstate', (e) => {
    const pos = e.state?.pdf
    if (pos?.digest !== doc.digest) return
    clearTimeout(saveTimer)
    tracking = e.state.tracking
    restore(pos.page, pos)
    find.restore(e.state.find || '')
    update()
  })
  field.onchange = () => {
    const n = field.valueAsNumber
    if (field.checkValidity() && Number.isInteger(n)) go(n)
    field.value = String(current())
  }
  field.onkeydown = (e) => {
    if (e.key === 'Enter') field.blur()
  }
  button('prev').onclick = () => go(current() - 1)
  button('next').onclick = () => go(current() + 1)
  button('info').onclick = () => {
    details.showModal()
    void find.extracted(current())
  }
  details.onclick = (e) => {
    if (e.target === details) details.close()
  }
  el('fit').onclick = () => (viewer.currentScaleValue = 'page-width')
  el('whole').onclick = () => (viewer.currentScaleValue = 'page-fit')
  const zoom = (scaleFactor: number, origin?: number[], pan?: number[]) => {
    viewer.updateScale({ scaleFactor, origin, pan, drawingDelay: 140 })
  }
  el('out').onclick = () => zoom(1 / 1.2)
  el('in').onclick = () => zoom(1.2)
  new ResizeObserver(() => {
    const next = dimensions()
    if (next === size) return
    size = next
    // In portrait the last page can share the viewport with the previous one.
    // Anchor the selected page, not the first sliver visible before a resize.
    const anchor = lastView ?? snapshot()
    anchor.y = Math.max(0, anchor.y)
    restore(anchor.page, anchor)
    update()
  }).observe(container)
  function navigate() {
    tracking = true
    find.interacted()
    schedule()
  }
  container.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) {
        if (
          e.deltaY !== 0 &&
          (e.deltaY < 0
            ? container.scrollTop > 0
            : container.scrollTop + container.clientHeight <
              container.scrollHeight)
        )
          navigate()
        return
      }
      e.preventDefault()
      zoom(Math.exp(-clamp(e.deltaY, -100, 100) * 0.003), [
        e.clientX,
        e.clientY,
      ])
    },
    { passive: false },
  )
  container.addEventListener('pointerdown', (e) => {
    if (e.target === container || (e.target as Element).closest('a')) navigate()
  })
  let pinch: { d: number; x: number; y: number } | undefined
  function gesture(e: TouchEvent) {
    if (e.touches.length !== 2) {
      if (e.type === 'touchmove' && !pinch && e.touches.length === 1) navigate()
      if (!e.touches.length) pinch = undefined
      return
    }
    e.preventDefault()
    const [a, b] = Array.from(e.touches)
    const x = (a.clientX + b.clientX) / 2,
      y = (a.clientY + b.clientY) / 2
    const d = Math.max(
      1,
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    )
    if (pinch) zoom(d / pinch.d, [pinch.x, pinch.y], [x - pinch.x, y - pinch.y])
    pinch = { x, y, d }
  }
  for (const event of [
    'touchstart',
    'touchmove',
    'touchend',
    'touchcancel',
  ] as const)
    container.addEventListener(event, gesture, { passive: false })
  document.addEventListener('keydown', (e) => {
    if (details.open) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      find.open()
      return
    }
    if (e.key === 'Escape') {
      if (!el('search').hidden) find.restore('')
      else if (!el('thumbs').hidden) button('pages').click()
      container.focus()
      return
    }
    if (
      e.target instanceof HTMLInputElement ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return
    if (e.key === '+' || e.key === '=') zoom(1.2)
    else if (e.key === '-') zoom(1 / 1.2)
    else if (e.key === '0') button('fit').click()
    else if (
      e.key === 'PageDown' ||
      (e.key === 'ArrowRight' && !viewer.isHorizontalScrollbarEnabled)
    )
      go(current() + 1)
    else if (
      e.key === 'PageUp' ||
      (e.key === 'ArrowLeft' && !viewer.isHorizontalScrollbarEnabled)
    )
      go(current() - 1)
    else if (e.key === 'Home') go(1)
    else if (e.key === 'End') go(total)
    else if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      navigate()
      container.scrollBy(0, e.key === 'ArrowDown' ? 60 : -60)
    } else return
    e.preventDefault()
  })
  bus.on(
    'pagerendered',
    ({ error, pageNumber }: { error?: Error; pageNumber: number }) => {
      if (!error) return
      const node = pageAt(pageNumber)
      const img = new Image()
      img.alt = 'Basic page view ' + pageNumber
      img.className = 'pdf-fallback'
      img.src = '/api/shelf/page?' + file + '&page=' + pageNumber + '&large=1'
      img.onerror = () => {
        el('notice').hidden = false
        el('notice').textContent =
          'Page unavailable. Reload or download the original from Document details.'
      }
      node.append(img)
    },
  )
}

// Keep a small window of thumbnail canvases, including on very long manuals.
function setupThumbnails(
  pdf: PDFDocumentProxy,
  go: (n: number) => void,
  bus: EventBus,
) {
  const nav = el('thumbs'),
    toggle = button('pages')
  const list = document.createElement('div')
  const step = 164
  list.style.height = step * pdf.numPages + 'px'
  nav.append(list)
  let active = 1
  const entries = new Map<number, HTMLButtonElement>()
  let rendering: { page: number; cancel: () => void } | undefined
  let busy = false
  async function draw() {
    if (busy) return
    busy = true
    try {
      for (const [n, item] of entries) {
        if (item.firstElementChild) continue
        const canvas = document.createElement('canvas')
        item.prepend(canvas)
        try {
          const page = await pdf.getPage(n)
          if (!item.isConnected) continue
          const base = page.getViewport({ scale: 1 })
          const viewport = page.getViewport({
            scale: Math.min(210 / base.width, 242 / base.height),
          })
          canvas.width = viewport.width
          canvas.height = viewport.height
          const task = page.render({ canvas, viewport })
          rendering = { page: n, cancel: () => task.cancel() }
          try {
            await task.promise
          } finally {
            rendering = undefined
            bus.dispatch('thumbnailrendered', { pageNumber: n, pdfPage: page })
          }
        } catch {
          canvas.remove()
        }
      }
    } finally {
      busy = false
    }
  }
  function refresh() {
    const first = Math.max(1, Math.floor(nav.scrollTop / step))
    const last = nav.hidden
      ? 0
      : Math.min(pdf.numPages, first + Math.ceil(nav.clientHeight / step) + 3)
    for (const [n, item] of entries)
      if (n < first || n > last) {
        if (rendering?.page === n) rendering.cancel()
        item.remove()
        entries.delete(n)
      }
    for (let n = first; n <= last; n++) {
      if (!entries.has(n)) {
        const item = document.createElement('button')
        item.textContent = String(n)
        item.setAttribute('aria-label', 'Go to page ' + n)
        item.style.top = (n - 1) * step + 'px'
        item.onclick = () => {
          if (matchMedia('(max-width:720px)').matches) toggle.click()
          go(n)
        }
        list.insertBefore(item, entries.get(n + 1) ?? null)
        entries.set(n, item)
      }
      entries
        .get(n)!
        .setAttribute('aria-current', n === active ? 'page' : 'false')
    }
    void draw()
  }
  function reveal(n: number) {
    if (nav.hidden) {
      active = n
      return
    }
    if (n !== active || !entries.size)
      nav.scrollTop = (n - 1) * step - (nav.clientHeight - step) / 2
    active = n
    refresh()
  }
  nav.onscroll = refresh
  new ResizeObserver(refresh).observe(nav)
  toggle.onclick = () => {
    nav.hidden = !nav.hidden
    toggle.setAttribute('aria-expanded', String(!nav.hidden))
    if (nav.hidden) refresh()
    else reveal(active)
  }
  return reveal
}
