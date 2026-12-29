import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

export async function hash(file: string) {
  const sha = createHash('sha256')
  for await (const buf of createReadStream(file)) sha.update(buf)
  return sha.digest('hex')
}
export function start(
  dir: string,
  source: string,
  edition: string,
  name: string,
  kind = 'text',
  checkpoint?: string,
) {
  for (const id of [source, edition])
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))
      throw Error('Invalid identifier')
  if (!name?.trim() || name.length > 100) throw Error('Missing source name')
  mkdirSync(dir, { recursive: true })
  const temp = checkpoint ?? join(dir, randomUUID() + '.sqlite')
  const db = new DatabaseSync(temp)
  db.exec(
    'PRAGMA journal_mode=DELETE; PRAGMA synchronous=' +
      (checkpoint ? 'FULL' : 'OFF') +
      '; PRAGMA cache_size=-98304; CREATE TABLE IF NOT EXISTS metadata(source TEXT, edition TEXT, kind TEXT);',
  )
  const existing = db.prepare('SELECT * FROM metadata').get()
  if (!existing)
    db.prepare('INSERT INTO metadata VALUES(?,?,?)').run(source, edition, kind)
  else if (
    existing.source !== source ||
    existing.edition !== edition ||
    existing.kind !== kind
  )
    throw Error('Checkpoint identity mismatch')
  async function publish(count: number, extra: Record<string, unknown> = {}) {
    if (count < 1) throw Error('No records available')
    db.close()
    const check = new DatabaseSync(temp, { readOnly: true })
    if (check.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
      throw Error('Corrupt database')
    if (kind === 'text')
      check
        .prepare("SELECT rowid FROM search WHERE search MATCH 'earth' LIMIT 1")
        .get()
    check.close()
    const manifest = {
      schema: 1,
      source,
      edition,
      name,
      kind,
      count,
      size: statSync(temp).size,
      sha256: await hash(temp),
      ...extra,
    }
    const header = JSON.stringify(manifest) + '\n'
    // Media may have identical bytes but belong to a different text edition.
    const version = createHash('sha256')
      .update(header)
      .digest('hex')
      .slice(0, 16)
    const file = [source, edition, kind, version].join('.') + '.okp'
    const dest = join(dir, file),
      catalog = join(dir, 'catalog.json')
    if (Buffer.byteLength(header) > 8192)
      throw Error('Package header too large')
    const part = join(dir, version + '.part')
    const out = createWriteStream(part, { flags: 'w' })
    out.write(header)
    await pipeline(createReadStream(temp), out)
    renameSync(part, dest)
    if (!checkpoint) unlinkSync(temp)
    // A single publisher writes this catalog. Readers see only completed packages.
    const items = existsSync(catalog)
      ? JSON.parse(readFileSync(catalog, 'utf8'))
      : []
    if (
      kind === 'media' &&
      !items.some(
        (p: typeof manifest) =>
          p.kind === 'text' && p.source === source && p.sha256 === extra.parent,
      )
    )
      throw Error('Text edition changed during media build')
    const next = items.filter(
      (p: typeof manifest & { parent?: string }) =>
        p.source !== source ||
        (p.kind !== kind && (kind !== 'text' || p.parent === manifest.sha256)),
    )
    next.push({ ...manifest, file })
    const stagedCatalog = join(dir, version + '.json.part')
    writeFileSync(stagedCatalog, JSON.stringify(next, null, 2))
    renameSync(stagedCatalog, catalog)
    console.log(file, manifest)
  }
  return { db, publish }
}
