import DOMPurify from 'dompurify'
import './wiki.css'

export type WikiArticle = { title: string; entry: string; html: string }

function wikiURL(doc: number, entry: string) {
  return '/?' + new URLSearchParams({ doc: String(doc), page: '1', entry })
}

function decode(value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

// Resolve against the archive path, never the reader's origin or the page's <base>.
function target(raw: string, entry: string) {
  if (!raw || /[\\\u0000-\u001f]/.test(raw) || raw.startsWith('//')) return
  try {
    const base =
      'https://archive.invalid/' +
      entry.split('/').map(encodeURIComponent).join('/')
    const url = new URL(
      /^(?:Wikipedia|Wiktionary|Category|Help|Portal|Appendix|Template):/i.test(
        raw,
      )
        ? './' + raw
        : raw,
      base,
    )
    if (url.origin !== 'https://archive.invalid') return
    return {
      entry: decode(url.pathname.slice(1)),
      hash: url.hash
        ? '#wiki-' + encodeURIComponent(decode(url.hash.slice(1)))
        : '',
    }
  } catch {
    return
  }
}

function rewriteLink(
  a: HTMLAnchorElement,
  raw: string,
  id: number,
  entry: string,
) {
  if (/^https?:\/\//i.test(raw)) {
    a.href = raw
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.className = 'wiki-external'
    return
  }
  const dest = target(raw, entry)
  if (!dest || !dest.entry || dest.entry.startsWith('_assets_/')) {
    a.removeAttribute('href')
    return
  }
  a.href =
    (dest.entry === entry && dest.hash ? '' : wikiURL(id, dest.entry)) +
    dest.hash
}

function contents(root: HTMLElement, tools: HTMLElement) {
  const headings = root.querySelectorAll<HTMLElement>('h2,h3')
  if (!headings.length) return
  const menu = document.createElement('details')
  menu.className = 'wiki-contents'
  const summary = document.createElement('summary')
  summary.textContent = 'Contents'
  menu.append(summary)
  headings.forEach((heading, i) => {
    const title = heading.textContent?.trim()
    if (!title) return
    heading.id ||= 'wiki-section-' + i
    const a = document.createElement('a')
    a.href = '#' + encodeURIComponent(heading.id)
    a.textContent = title
    if (heading.tagName === 'H3') a.className = 'subsection'
    a.onclick = () => {
      menu.open = false
    }
    menu.append(a)
  })
  tools.append(menu)
}

export function renderWiki(
  article: WikiArticle,
  id: number,
  digest: string,
  content: HTMLElement,
  tools: HTMLElement,
  credit: HTMLElement,
) {
  // Parse inertly. Only attach sanitized nodes with reader-generated URLs.
  const template = document.createElement('template')
  template.innerHTML = article.html
  const fragment = template.content
  const source =
    fragment.querySelector('.mw-parser-output') ||
    fragment.querySelector('#mw-content-text, #mw-content-text-skin') ||
    fragment.querySelector('main, article') ||
    fragment
  const footer = fragment.querySelector('.zim-footer')
  const root = fragment.ownerDocument.createElement('div')
  const attribution = fragment.ownerDocument.createElement('div')
  if (footer) attribution.append(footer)
  while (source.firstChild) root.append(source.firstChild)
  root
    .querySelectorAll(
      'h1, .mw-editsection, .mw-empty-elt, .mw-jump-link, .catlinks, .navbox, .noprint, .mw-hidden-catlinks, .mw-indicators, .toc, .shortdescription, .metadata, .mw-cite-backlink:empty, script, style, template, link, meta, form, iframe, object, embed, video, audio, [hidden]',
    )
    .forEach((n) => n.remove())
  root.append(attribution)
  const links = new WeakMap<Element, string>()
  for (const n of root.querySelectorAll('a,img,[id],[class]')) {
    if (n.localName === 'a' || n.localName === 'img')
      links.set(
        n,
        (n.getAttribute(n.localName === 'a' ? 'href' : 'src') || '').trim(),
      )
    if (n.id) n.id = 'wiki-' + n.id
    if (!n.hasAttribute('class')) continue
    const classes = [
      'infobox',
      'hatnote',
      'references',
      'reference',
      'gallery',
      'gallerybox',
      'mw-math-fallback-image-inline',
    ].filter((c) => n.classList.contains(c))
    n.removeAttribute('class')
    if (classes.length) n.setAttribute('class', classes.join(' '))
  }
  DOMPurify.sanitize(root, {
    IN_PLACE: true,
    ALLOWED_TAGS: (
      'div section h2 h3 h4 h5 h6 p hr br wbr a b strong i em s u del ins abbr bdi bdo cite q blockquote code pre kbd samp var sub sup mark span small ruby rt rp ' +
      'ul ol li dl dt dd table thead tbody tfoot tr td th caption figure figcaption img ' +
      'math semantics mrow mi mn mo ms mtext mspace mfrac msqrt mroot msub msup msubsup munder mover munderover mtable mtr mtd mfenced mpadded mstyle'
    ).split(' '),
    ALLOWED_ATTR: [
      'id',
      'class',
      'title',
      'lang',
      'dir',
      'alt',
      'width',
      'height',
      'colspan',
      'rowspan',
      'scope',
      'start',
      'display',
      'mathvariant',
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  })
  for (const a of root.querySelectorAll('a'))
    rewriteLink(a, links.get(a) || '', id, article.entry)
  for (const img of root.querySelectorAll('img')) {
    const dest = target(links.get(img) || '', article.entry)
    if (
      !dest?.entry ||
      dest.entry === article.entry ||
      (img.classList.contains('mw-math-fallback-image-inline') &&
        img.parentElement?.querySelector('math'))
    ) {
      img.remove()
      continue
    }
    img.loading = 'lazy'
    img.decoding = 'async'
    img.onerror = () => img.replaceWith(img.alt)
    img.src =
      '/api/shelf/wiki-image?' +
      new URLSearchParams({ id: String(id), digest, entry: dest.entry })
  }
  if (attribution.textContent?.trim()) credit.append(attribution)
  else attribution.remove()
  for (const table of root.querySelectorAll('table')) {
    if (table.parentElement?.closest('table')) continue
    const wrap = document.createElement('div')
    wrap.className = table.classList.contains('infobox')
      ? 'wiki-facts'
      : 'gridtable'
    table.before(wrap)
    wrap.append(table)
  }
  // Keep the opening paragraph above lead illustrations on small screens.
  const lead = root.querySelector(':scope > section:first-of-type') || root
  const paragraph = Array.from(lead.children).find(
    (n) => n.localName === 'p' && n.textContent?.trim(),
  )
  if (
    paragraph &&
    lead !== root &&
    lead.querySelector(':scope > figure, :scope > .wiki-facts')
  ) {
    lead.classList.add('wiki-lead')
    paragraph.classList.add('wiki-intro')
  }
  contents(root, tools)
  root.className = 'wiki-body'
  content.replaceChildren(root)
  // The browser may attempt a cross-page jump before the article request finishes.
  function jump() {
    root.querySelector('.wiki-target')?.classList.remove('wiki-target')
    const hash = decode(location.hash.slice(1))
    const target = hash.startsWith('wiki-') && document.getElementById(hash)
    if (target) {
      target.classList.add('wiki-target')
      target.scrollIntoView()
    }
  }
  window.addEventListener('hashchange', jump)
  jump()
}
