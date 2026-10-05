import { section, check, noiseRGBA, randFloats } from './runner.js';
import { fromRGBA, rotate90ccw, makeRaster } from '../src/core/raster.js';
import { thumbnails } from '../src/core/grid.js';
import { turnPoint, turnBlock, turnThumbs, allowedTurns, turnedSize } from '../src/core/turn.js';

export function run() {
  section('core.turn', 'Prediction: one quarter turn is the raster\'s rot90; four are the identity; turning ' +
    'a tile and then taking its thumbnail equals taking the thumbnail and turning it; non-square pieces get ' +
    'half turns only.');

  const im = fromRGBA(noiseRGBA(7, 5, 2));
  const r1 = turnBlock(im.data, 7, 5, 1), ref = rotate90ccw(im);
  check('one quarter turn = rotate90ccw (counter-clockwise, as MATLAB rot90)', r1.every((v, i) => v === ref.data[i]));
  const [w1, h1] = turnedSize(1, 7, 5);
  const r2 = turnBlock(turnBlock(turnBlock(r1, w1, h1, 1), 7, 5, 1), w1, h1, 1);
  check('four quarter turns are the identity', r2.every((v, i) => v === im.data[i]));
  const half = turnBlock(turnBlock(im.data, 7, 5, 1), 5, 7, 1);
  check('two quarter turns = one half turn', half.every((v, i) => v === turnBlock(im.data, 7, 5, 2)[i]));
  let inv = true;
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
    const [a, b] = turnPoint(1, x, y, 5, 5);
    const [c, d] = turnPoint(3, a, b, 5, 5);
    if (c !== x || d !== y) inv = false;
  }
  check('three quarter turns undo one', inv);

  // a 2x2 grid of 9 px square tiles; tile 0 is turned in the raster, and its 3x3 thumbnail must equal the turned thumbnail
  const g = { cols: 2, rows: 2, tw: 9, th: 9, W: 18, H: 18, n: 4 };
  const base = fromRGBA(noiseRGBA(18, 18, 8));
  let ok = true;
  for (const q of [1, 2, 3]) {
    const turned = makeRaster(18, 18);
    turned.data.set(base.data);
    const tile = new Float32Array(9 * 9 * 3);
    for (let y = 0; y < 9; y++) tile.set(base.data.subarray(3 * (y * 18), 3 * (y * 18 + 9)), 3 * y * 9);
    const tt = turnBlock(tile, 9, 9, q);
    for (let y = 0; y < 9; y++) turned.data.set(tt.subarray(3 * y * 9, 3 * (y + 1) * 9), 3 * (y * 18));
    const A = thumbnails(base, g, 3), B = thumbnails(turned, g, 3);
    const At = turnThumbs(A.data, g.n, A.kx, A.ky, q);
    for (let k = 0; k < A.d; k++) if (Math.abs(At[k] - B.data[k]) > 1e-6) ok = false;
  }
  check('thumbnail of a turned tile = turned thumbnail (q 1-3, fractional 3-px footprints)', ok);
  let threw = false;
  try { turnThumbs(randFloats(2 * 6 * 3, 1), 2, 3, 2, 1); } catch { threw = true; }
  check('a quarter turn of non-square thumbnails is refused', threw);

  const t = (r, w, h) => allowedTurns(r, w, h).turns.join(',');
  check('square pieces, 90° steps: 0, 1, 2, 3 quarter turns', t('90', 10, 10) === '0,1,2,3');
  check('rectangles, 90° steps: half turns only, and flagged', t('90', 10, 20) === '0,2' && allowedTurns('90', 10, 20).limited);
  check('180° only: 0 and 2 on any piece', t('180', 10, 10) === '0,2' && t('180', 10, 20) === '0,2');
  check('off: no turn', t('none', 10, 10) === '0');
}
