const sidebar = document.getElementById('sidebar')!
const workspace = document.getElementById('workspace')!
const menu = document.getElementById('menu')!
const dismiss = document.getElementById('dismiss')!
const scrim = document.getElementById('scrim')!
const phone = matchMedia('(max-width: 720px)')

export function navigation(reading: boolean) {
  const body = document.body
  body.classList.toggle('reading', reading)
  function display(open: boolean) {
    const modal = open && phone.matches
    body.classList.toggle('with-sidebar', open)
    menu.setAttribute('aria-expanded', String(open))
    menu.setAttribute(
      'aria-label',
      open ? 'Close collections' : 'Open collections',
    )
    workspace.inert = modal
    sidebar.inert = !open
    scrim.hidden = !modal
    if (modal) dismiss.focus()
  }
  function close() {
    display(false)
    menu.focus()
  }
  const reset = () => display(!reading && !phone.matches)
  reset()
  phone.addEventListener('change', reset)
  menu.onclick = () => display(sidebar.inert)
  dismiss.onclick = scrim.onclick = close
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !sidebar.inert && (phone.matches || reading))
      close()
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) reset()
  })
  for (const button of document.querySelectorAll<HTMLButtonElement>('.theme')) {
    button.onclick = () => {
      const mode = document.documentElement.classList.toggle('dark')
        ? 'dark'
        : 'light'
      try {
        localStorage.theme = mode
      } catch {
        /* Use this theme for the current page. */
      }
    }
  }
}

export function artwork(group: string) {
  const img = new Image()
  img.alt = ''
  img.src =
    '/subjects/' +
    (document.getElementById('icon-' + group) ? group : 'other') +
    '.webp'
  return img
}

// Carry only the originating list across full page navigations. A one-use
// handoff leaves shared URLs clean, and history.state survives back/forward.
type Origin = { url: string; y: number; query: boolean }
const key = 'knowledge:list'
const here = location.pathname + location.search
function receive(): Origin | undefined {
  try {
    const pending = sessionStorage.getItem(key)
    sessionStorage.removeItem(key)
    if (pending) {
      const { dest, origin } = JSON.parse(pending)
      if (
        dest === here &&
        new URL(origin.url, location.origin).origin === location.origin
      ) {
        history.replaceState({ ...history.state, list: origin }, '')
      }
    }
  } catch {
    /* Direct links still work if storage is unavailable. */
  }
  return history.state?.list
}
const origin = receive()

export function rememberRoute(href: string) {
  const dest = new URL(href, location.href)
  if (dest.origin !== location.origin) return
  const page = dest.pathname + dest.search
  if (page === here) return
  const isReader =
    dest.pathname.startsWith('/read/') || dest.searchParams.has('doc')
  const inList = !document.getElementById('listing')!.hidden
  const list =
    inList && isReader
      ? {
          url: here,
          y: window.scrollY,
          query: !!new URLSearchParams(location.search).get('q'),
        }
      : origin
  if (!list || (!isReader && page !== list.url)) return
  try {
    if (inList && isReader) {
      // Back may reload this page before the asynchronous list has any height.
      history.replaceState({ ...history.state, list }, '')
    }
    sessionStorage.setItem(key, JSON.stringify({ dest: page, origin: list }))
  } catch {
    /* Storage can be disabled. */
  }
}

export function readerLinks(reading: boolean) {
  if (reading && origin) {
    const back = document.getElementById('back') as HTMLAnchorElement
    back.href = origin.url
    back.querySelector('span')!.textContent = origin.query
      ? 'Back to results'
      : 'Back to Directory'
    // A section or footnote creates a new history entry with no state.
    // Preserve the return target even if Back has to reload that entry.
    window.addEventListener('hashchange', () => {
      if (!history.state?.list)
        history.replaceState({ ...history.state, list: origin }, '')
    })
  }
  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    const a = (event.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (a && !a.target && !a.hasAttribute('download')) rememberRoute(a.href)
  })
}

export function restoreList() {
  if (origin?.url === here) {
    document.fonts.ready.then(() => window.scrollTo(0, origin.y))
  }
}
