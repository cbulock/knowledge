import { decode } from 'html-entities'
import katex from 'katex'
const esc = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
export function key(s: string) {
  const t = s.replaceAll('_', ' ').trim().replace(/\s+/g, ' ').normalize()
  return t.slice(0, 1).toUpperCase() + t.slice(1)
}

export function render(
  raw: string,
  source: string,
  lookup: (title: string) => number | undefined,
  title = '',
) {
  // Escape input before assembling markup. Opaque tokens preserve nested delimiters.
  const chunks: string[] = [],
    images = new Map<string, string>()
  const token = (v: string) => '\x01' + (chunks.push(v) - 1) + '\x02'
  const expand = (s: string) =>
    s.replace(/\x01(\d+)\x02/g, (_, n) => chunks[+n] ?? '')
  const plain = (s: string) =>
    decode(expand(s).replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim()
  function image(name: string, caption = '', alt = '') {
    name = key(plain(name).replace(/^(file|image):/i, ''))
    if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(name) || name.length > 300)
      return ''
    images.set(name, plain(caption))
    return token(
      '<figure data-file="' +
        esc(name) +
        '" data-alt="' +
        esc(plain(alt) || name) +
        '">' +
        (caption ? '<figcaption>' + expand(caption) + '</figcaption>' : '') +
        '</figure>',
    )
  }
  function link(inner: string) {
    const [target, ...opts] = inner.split('|')
    const name = key(plain(target).split('#')[0])
    if (/^(File|Image):/i.test(name)) {
      const cap = opts
        .filter(
          (p) =>
            !/^(thumb(nail)?|left|right|frame(less)?|center|none|\d*px|upright.*|[a-z]+=.*)$/i.test(
              p.trim(),
            ),
        )
        .at(-1)
      return image(name, cap, opts.find((x) => x.startsWith('alt='))?.slice(4))
    }
    if (/^(Category|Help|Wikipedia|Template|Portal):/i.test(name)) return ''
    const label = expand(opts.at(-1) || target.replaceAll('_', ' ')),
      id = lookup(name)
    return id
      ? token('<a href="/read/' + source + '/' + id + '">' + label + '</a>')
      : label
  }
  function template(inner: string) {
    const [type, ...args] = inner.split('|').map((s) => s.trim())
    if (/^infobox\b/i.test(type)) {
      const props: Record<string, string> = Object.create(null),
        rows: string[] = []
      for (const arg of args) {
        const mid = arg.indexOf('=')
        if (mid < 1) continue
        const field = arg
            .slice(0, mid)
            .trim()
            .toLowerCase()
            .replaceAll('_', ' '),
          val = arg.slice(mid + 1).trim()
        if (!val) continue
        props[field] = val
        if (
          /^(image|caption|alt$|style|background|color|colour|signature|map |width|logo|module|embed)/.test(
            field,
          )
        )
          continue
        rows.push('<dt>' + esc(plain(field)) + '</dt><dd>' + val + '</dd>')
      }
      const photo = props.image || props['image name'] || ''
      const pic = photo.includes('\x01')
        ? photo
        : image(
            photo,
            props.caption || props['image caption'],
            props['image alt'] || props.alt,
          )
      return token(
        '<aside class="facts">' +
          expand(pic + '<dl>' + rows.join('') + '</dl>') +
          '</aside>',
      )
    }
    if (/^(wiktionary redirect|wi)$/i.test(type))
      return (
        'This entry refers to Wiktionary for the definition of ' +
        (args[0] || esc(title)) +
        '.'
      )
    if (/^(hatnote|dablink)$/i.test(type)) return args[0] || ''
    if (/^(columns-list|div col|plainlist|unbulleted list|hlist)$/i.test(type))
      return args.filter((a) => !/^[\w-]+\s*=/.test(a)).join('\n')
    if (/^(convert|cvt)$/i.test(type)) return args.slice(0, 2).join(' ')
    if (
      /^(nowrap|small|big|math|nobold|center|em|abbr|ill|main|see also|frac)$/i.test(
        type,
      )
    )
      return type === 'frac' ? args.join('/') : args[0] || ''
    if (/^lang/i.test(type)) return args.at(-1) || ''
    if (type === 'ndash') return '–'
    if (type === '!') return '|'
    return ''
  }
  let text = decode(
    raw
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<ref\b[^>]*?\/>|<ref\b[^>]*>[\s\S]*?<\/ref\s*>/gi, ''),
  )
    .replace(/[\x00-\x08]/g, '')
    .replace(/<math\b[^>]*>([\s\S]*?)<\/math>/gi, (_, tx) => {
      try {
        if (tx.length > 4096) throw Error()
        return token(
          katex.renderToString(tx, {
            output: 'mathml',
            trust: false,
            strict: 'ignore',
            maxExpand: 200,
            maxSize: 10,
          }),
        )
      } catch {
        return token('<code>' + esc(tx) + '</code>')
      }
    })
    .replace(/<br\s*\/?>/gi, () => token('<br>'))
    .replace(
      /<\/?(?:sup|sub|small|strong|em|code|blockquote|u|s|b|i)>/gi,
      (s) => token(s),
    )
    .replace(/<\/?[a-z][^<>]{0,400}>/gi, '')
  text = esc(text)
    .replace(/'''([^\n']+)'''/g, '<strong>$1</strong>')
    .replace(/''([^\n']+)''/g, '<em>$1</em>')
    .replace(/\[https?:\/\/[^\s\]]+(?:\s+([^\]]+))?\]/g, '$1')
  for (let i = 0; i < 20; i++) {
    const prev = text
    text = text
      .replace(/\[\[([^\[\]{}]+)\]\]/g, (_, s) => link(s))
      .replace(/\{\{([^{}]*)\}\}/g, (_, s) => template(s))
    if (prev === text) break
  }
  const out: string[] = []
  let table = false,
    row = false,
    list = ''
  for (let line of text.split('\n')) {
    line = line.trim()
    const kind = line.startsWith('*') ? 'ul' : line.startsWith('#') ? 'ol' : ''
    if (kind !== list) {
      if (list) out.push('</' + list + '>')
      if (kind) out.push('<' + kind + '>')
      list = kind
    }
    if (!line) continue
    if (line.startsWith('{|') && !table) {
      table = true
      out.push('<div class="gridtable"><table>')
      continue
    }
    if (table) {
      if (line.startsWith('|}')) {
        out.push((row ? '</tr>' : '') + '</table></div>')
        table = row = false
        continue
      }
      if (line.startsWith('|-')) {
        if (row) out.push('</tr>')
        row = false
        continue
      }
      if (line.startsWith('|+')) {
        out.push('<caption>' + line.slice(2) + '</caption>')
        continue
      }
      if (!row) {
        out.push('<tr>')
        row = true
      }
      const tag = line.startsWith('!') ? 'th' : 'td'
      for (const cell of line.replace(/^[!|]/, '').split(/\|\||!!/)) {
        const cut = cell.indexOf('|')
        const spans = Array.from(
          cell
            .slice(0, Math.max(cut, 0))
            .matchAll(/\b(rowspan|colspan)\s*=\s*(?:&quot;|')?(\d{1,3})/gi),
          (m) => ' ' + m[1] + '="' + m[2] + '"',
        ).join('')
        out.push(
          '<' + tag + spans + '>' + cell.slice(cut + 1) + '</' + tag + '>',
        )
      }
      continue
    }
    const head = line.match(/^(={2,6})\s*(.*?)\s*\1$/)
    if (head) {
      const h = 'h' + head[1].length
      out.push('<' + h + '>' + head[2] + '</' + h + '>')
    } else if (kind) out.push('<li>' + line.replace(/^[*#]+/, '') + '</li>')
    else if (/^----/.test(line)) out.push('<hr>')
    else out.push('<div class="para">' + line + '</div>')
  }
  if (list) out.push('</' + list + '>')
  if (table) out.push('</table></div>')
  const html = expand(out.join('\n'))
  const body = decode(
    html
      .replace(/<\/(div|li|h[2-6]|tr|td|th|dd|dt|figcaption)>/g, ' ')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim()
  return { html, body, images }
}
