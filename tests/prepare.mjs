import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
const dir = 'artifacts/samples'
mkdirSync(dir, { recursive: true })
const run = (...args) =>
  execFileSync(process.execPath, args, { stdio: 'inherit' })
run(
  'builder/build.ts',
  'tests/fixtures/sample.xml',
  dir,
  'simplewiki',
  'sample-1',
)
run(
  'builder/build.ts',
  'tests/fixtures/other.xml',
  dir,
  'second',
  'sample-1',
  'Second collection',
)
const names = ['Globe.png', 'Plot.png']
const credits = {}
for (const [i, file] of names.entries()) {
  await sharp({
    create: {
      width: 100,
      height: 60,
      channels: 3,
      background: i ? '#a50' : '#184',
    },
  })
    .png()
    .toFile('artifacts/' + file)
  credits[file] = { path: file, credit: 'Synthetic test image' }
}
writeFileSync('artifacts/credits.json', JSON.stringify(credits))
run('builder/media.ts', dir, 'simplewiki', 'artifacts/credits.json')
