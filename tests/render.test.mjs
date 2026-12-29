import test from 'node:test'
import assert from 'node:assert/strict'
import { render } from '../builder/render.ts'

test('format, images and row spans survive together', () => {
  const r = render(
    '{{Infobox planet|name=Blue|image=Blue.png|caption=Globe|image_alt=Planet}}\nBefore\n{| class="wikitable"\n! Name\n|-\n| rowspan="2" | Big\n|}\nAfter <math>\\frac{1}{1234567}</math>\n[[File:Map.png|thumb|Map]]',
    'wiki',
    () => undefined,
  )
  assert.match(
    r.html,
    /<aside class="facts">.*data-alt="Planet".*<dt>name<\/dt>/,
  )
  assert.match(r.html, /Before.*rowspan="2".*After.*<math.*<mfrac>/s)
  assert.deepEqual([...r.images.keys()], ['Map.png', 'Blue.png'])
})
test('link lookup keeps case and never passes arbitrary markup', () => {
  const r = render(
    '[[SEAT]] [[Seat]] [[Not available]] <script>alert(1)</script> &lt;img onerror=bad&gt;',
    'wiki',
    (t) => ({ SEAT: 1, Seat: 2 })[t],
  )
  assert.match(r.html, /wiki\/1">SEAT.*wiki\/2">Seat.*Not available/)
  assert.doesNotMatch(r.html, /<script|<img|undefined/)
})
