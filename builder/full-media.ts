import { DatabaseSync } from 'node:sqlite'
import {
  statSync,
  statfsSync,
  writeFileSync,
  renameSync,
  appendFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { commonsClient, Unavailable } from './commons.ts'
import { start } from './package.ts'

export async function fullMedia(
  text: DatabaseSync,
  dir: string,
  cache: string,
  pkg: { source: string; edition: string; name: string; sha256: string },
) {
  const base = join(cache, pkg.sha256)
  const checkpoint = base + '.images.sqlite'
  const status = base + '.progress.json'
  const gaps = base + '.gaps.ndjson'
  const { db, publish } = start(
    dir,
    pkg.source,
    pkg.edition,
    pkg.name,
    'media',
    checkpoint,
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS images(name TEXT PRIMARY KEY, data BLOB NOT NULL, credit TEXT NOT NULL); CREATE TABLE IF NOT EXISTS skipped(name TEXT PRIMARY KEY,reason TEXT NOT NULL) WITHOUT ROWID;',
  )
  // Retry files rejected by earlier versions of the license filter.
  const retry = db
    .prepare(
      "SELECT name FROM skipped WHERE reason LIKE 'Unsupported license: CC BY% 2.5%'",
    )
    .all()
    .map((row) => String(row.name))
  db.exec(
    "DELETE FROM skipped WHERE reason LIKE 'Unsupported license: CC BY% 2.5%'",
  )
  const known = new Set(
    db
      .prepare('SELECT name FROM images UNION ALL SELECT name FROM skipped')
      .all()
      .map((row) => row.name),
  )
  const all = text.prepare('SELECT name FROM assets ORDER BY random()').all()
  const names = all
    .map((row) => String(row.name))
    .filter((n) => !known.has(n))
    .sort((a, b) => Number(retry.includes(b)) - Number(retry.includes(a)))
  const total = all.length
  text.close()
  const insert = db.prepare('INSERT INTO images VALUES(?,?,?)')
  const skip = db.prepare('INSERT INTO skipped VALUES(?,?)')
  let saved = Number(db.prepare('SELECT count(*) AS n FROM images').get()!.n)
  let missed = known.size - saved
  writeFileSync(
    gaps,
    db
      .prepare('SELECT name,reason FROM skipped')
      .all()
      .map((row) => JSON.stringify(row) + '\n')
      .join(''),
  )
  const began = Date.now()
  const initial = known.size
  let last = 0
  function progress(state: string, detail = '') {
    const checked = saved + missed
    const bytes = statSync(checkpoint).size
    const info = {
      state,
      updated: new Date().toISOString(),
      total,
      checked,
      saved,
      missed,
      bytes,
      estimate: checked ? Math.round((bytes * total) / checked) : null,
      ratePerHour: Math.round(
        (3600000 * (checked - initial)) / Math.max(Date.now() - began, 1),
      ),
      detail,
    }
    writeFileSync(status + '.tmp', JSON.stringify(info, null, 2))
    renameSync(status + '.tmp', status)
    if (Date.now() - last >= 60000 || state !== 'building') {
      console.log(JSON.stringify(info))
      last = Date.now()
    }
  }
  const client = commonsClient(process.env.WIKI_AGENT || '', (msg) =>
    progress('retrying', msg),
  )
  const batchSize = 20
  try {
    progress('building')
    for (let i = 0; i < names.length; i += batchSize) {
      if (i % 1000 === 0) {
        const disk = statfsSync(cache)
        if (disk.bavail * disk.bsize < 2e9 + statSync(checkpoint).size)
          throw Error('Insufficient free space for package')
      }
      const batch = names.slice(i, i + batchSize)
      const pages = await client.metadata(batch)
      const data = new Map<string, { webp: Buffer; credit: string }>()
      const errors = new Map<string, string>()
      for (let j = 0; j < batch.length; j += 2) {
        await Promise.all(
          batch.slice(j, j + 2).map(async (name, k) => {
            try {
              data.set(name, await client.download(pages[j + k]))
            } catch (e) {
              if (!(e instanceof Unavailable)) throw e
              errors.set(name, e.message)
            }
          }),
        )
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const [name, img] of data) insert.run(name, img.webp, img.credit)
        for (const [name, reason] of errors) skip.run(name, reason)
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
      saved += data.size
      missed += errors.size
      if (errors.size)
        appendFileSync(
          gaps,
          Array.from(
            errors,
            ([name, reason]) => JSON.stringify({ name, reason }) + '\n',
          ).join(''),
        )
      progress('building')
    }
    if (saved + missed !== total || !saved)
      throw Error('Incomplete image inventory')
    progress('packaging')
    await publish(saved, { parent: pkg.sha256, missing: missed })
    progress('complete')
  } catch (e) {
    progress('stopped', String(e))
    throw e
  }
}
