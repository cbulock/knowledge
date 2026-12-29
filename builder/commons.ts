import { decode } from 'html-entities'
import { setTimeout as sleep } from 'node:timers/promises'
import sharp from 'sharp'

type FileInfo = {
  title: string
  imageinfo?: Array<{
    url: string
    thumburl?: string
    descriptionurl: string
    extmetadata?: Record<string, { value: string }>
  }>
}
type Reply = {
  error?: { code: string; info: string }
  continue?: unknown
  query?: { pages: FileInfo[]; normalized?: Mapping[]; redirects?: Mapping[] }
}
type Mapping = { from: string; to: string }
export class Unavailable extends Error {}
const clean = (value = '') =>
  decode(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
export function describe(page?: FileInfo) {
  const info = page?.imageinfo?.[0]
  if (!info) throw new Unavailable('Not found on Commons')
  const meta = info.extmetadata
  const license = clean(meta?.LicenseShortName?.value)
  const artist = clean(meta?.Attribution?.value) || clean(meta?.Artist?.value)
  if (!artist || !info.descriptionurl)
    throw new Unavailable('Missing source or creator')
  if (
    !/^(CC BY(-SA)? ([1-4]\.0|2\.5)( [a-z]{2,3})?|CC0( 1\.0)?|Public domain)$/i.test(
      license,
    )
  )
    throw new Unavailable('Unsupported license: ' + license)
  const url = new URL(info.thumburl || info.url)
  if (
    !['https://upload.wikimedia.org', 'https://thumb.wikimedia.org'].includes(
      url.origin,
    )
  )
    throw new Unavailable('Unexpected media host')
  return {
    url,
    credit: [
      artist,
      license,
      clean(meta?.LicenseUrl?.value),
      info.descriptionurl,
      'Resized to WebP',
    ]
      .filter(Boolean)
      .join(' · '),
  }
}
export function resolveTitles(q: NonNullable<Reply['query']>, names: string[]) {
  const redirects = new Map(
    [...(q.normalized || []), ...(q.redirects || [])].map((m) => [
      m.from,
      m.to,
    ]),
  )
  const byTitle = new Map(q.pages.map((p) => [p.title, p]))
  return names.map((name) => {
    let title = 'File:' + name
    for (let i = 0; i < 20 && redirects.has(title); i++)
      title = redirects.get(title)!
    return byTitle.get(title)
  })
}

// One serial Action API request at a time. Shared cooldown also applies to both media streams.
export function commonsClient(agent: string, report: (msg: string) => void) {
  if (!agent)
    throw Error('Set WIKI_AGENT with your application name and public contact')
  let pauseUntil = 0,
    nextStart = 0,
    nextAPI = 0
  async function throttle(api: boolean) {
    while (true) {
      const delay =
        Math.max(pauseUntil, nextStart, api ? nextAPI : 0) - Date.now()
      if (delay <= 0) break
      await sleep(delay)
    }
    nextStart = Date.now() + 350
  }
  async function request<T>(
    url: URL,
    api: boolean,
    read: (r: Response) => Promise<T>,
  ): Promise<T> {
    let redirects = 0
    for (let i = 0; ; i++) {
      await throttle(api)
      const start = Date.now()
      let delay = Math.min(300_000, 3000 * 2 ** i)
      try {
        const r = await fetch(url, {
          headers: {
            'User-Agent': agent,
            'Accept-Encoding': api ? 'gzip' : 'identity',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(60_000),
        })
        if (!r.ok) {
          await r.body?.cancel()
          const after = r.headers.get('retry-after')
          if (after)
            delay = Math.max(
              delay,
              Number(after) * 1000 || Date.parse(after) - Date.now() || 0,
            )
          if (!api && [400, 404, 410, 422].includes(r.status))
            throw new Unavailable('Image HTTP ' + r.status)
          if (
            !api &&
            r.status >= 300 &&
            r.status < 400 &&
            r.headers.has('location')
          ) {
            const target = new URL(r.headers.get('location')!, url)
            if (
              ++redirects > 3 ||
              ![
                'https://upload.wikimedia.org',
                'https://thumb.wikimedia.org',
              ].includes(target.origin)
            )
              throw new Unavailable('Unexpected thumbnail redirect')
            url = target
            continue
          }
          if (r.status === 403) throw new Error('Access refused by Wikimedia')
          if (r.status === 429 || r.status === 503)
            delay = Math.max(60_000, delay)
          if (r.status === 414 && api)
            throw new Unavailable('Split metadata batch')
          throw Error('HTTP ' + r.status)
        }
        return await read(r)
      } catch (e) {
        if (
          e instanceof Unavailable ||
          String(e).includes('Access refused') ||
          i >= 7
        )
          throw e
        pauseUntil = Math.max(pauseUntil, Date.now() + delay)
        report(
          String(e) + '; waiting until ' + new Date(pauseUntil).toISOString(),
        )
      } finally {
        if (api && Date.now() - start > 1000) nextAPI = Date.now() + 5000
      }
    }
  }
  async function metadata(
    names: string[],
  ): Promise<Array<FileInfo | undefined>> {
    const url = new URL('https://commons.wikimedia.org/w/api.php')
    url.search = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'imageinfo',
      iiprop: 'url|extmetadata',
      iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|Attribution',
      iiurlwidth: '960',
      titles: names.map((n) => 'File:' + n).join('|'),
      redirects: '1',
      maxlag: '5',
    }).toString()
    const split = async () => {
      const mid = Math.ceil(names.length / 2)
      return [
        ...(await metadata(names.slice(0, mid))),
        ...(await metadata(names.slice(mid))),
      ]
    }
    if (names.length > 1 && url.href.length > 4500) return split()
    try {
      const data = await request(url, true, async (r) => {
        const j: Reply = await r.json()
        if (j.error?.code === 'maxlag') throw Error('Wikimedia replica lag')
        return j
      })
      if ((data.error || data.continue) && names.length > 1) return split()
      if (!data.query) throw Error('Metadata unavailable: ' + data.error?.info)
      return resolveTitles(data.query, names)
    } catch (e) {
      if (e instanceof Unavailable && names.length > 1) return split()
      throw e
    }
  }
  async function download(page?: FileInfo) {
    const { url, credit } = describe(page)
    const data = await request(url, false, async (r) => {
      if (!r.body || !r.headers.get('content-type')?.startsWith('image/'))
        throw new Unavailable('Invalid image response')
      const chunks: Uint8Array[] = []
      let size = 0
      const began = Date.now()
      for await (const chunk of r.body) {
        size += chunk.length
        if (size > 16_000_000) throw new Unavailable('Image too large')
        chunks.push(chunk)
        // At most 1.4 MB/s on each of two connections.
        const delay = began + size / 1400 - Date.now()
        if (delay > 5) await sleep(delay)
      }
      return Buffer.concat(chunks)
    })
    try {
      const webp = await sharp(data, { limitInputPixels: 40_000_000 })
        .resize({ width: 960, withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer()
      return { webp, credit }
    } catch {
      throw new Unavailable('Image decoding failed')
    }
  }
  return { metadata, download }
}
