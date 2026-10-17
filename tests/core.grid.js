import { section, check, num } from './runner.js';
import { makeRaster } from '../src/core/raster.js';
import { gridFor, fitSource, thumbnails, thumbSize, centerOrder, tileOrigin } from '../src/core/grid.js';
import { isPermutation } from '../src/core/pieces.js';

export function run() {
  section('core.grid', 'Prediction: the grid keeps the target\'s aspect to within a tile; the crop has the grid\'s ' +
    'aspect and stays inside the source; the source turns only when orientations disagree; thumbnails never ' +
    'see a neighboring tile.');

  const g = gridFor(1280, 1014, { cols: 24, square: true, outWidth: 720 });
  check('square tiles: tw = th, cols as asked', g.tw === g.th && g.cols === 24, `${g.cols}x${g.rows}, tile ${g.tw}x${g.th}`);
  check('square tiles: aspect within one tile row of the target', Math.abs(g.H - (g.W * 1014) / 1280) <= g.th / 2 + 1e-9,
    `H ${g.H} vs ${num((g.W * 1014) / 1280, 1)}`);
  const g2 = gridFor(1280, 1014, { cols: 20, rows: 8, square: false, outWidth: 720 });
  check('free rows: rows as asked, tiles not square', g2.rows === 8 && g2.tw !== g2.th, `tile ${g2.tw}x${g2.th}`);
  check('free rows: aspect within half a pixel per row', Math.abs(g2.H - (g2.W * 1014) / 1280) <= g2.rows / 2 + 1e-9,
    `H ${g2.H} vs ${num((g2.W * 1014) / 1280, 1)}`);

  const land = 1.5;
  const f1 = fitSource(400, 600, land);
  check('portrait source, landscape grid: turned', f1.rotate && f1.w === 600 && f1.h === 400);
  check('the crop has the grid\'s aspect', Math.abs(f1.rect.w / f1.rect.h - land) < 1e-9, num(f1.rect.w / f1.rect.h, 6));
  check('the crop is as large as fits', Math.abs(f1.rect.w - 600) < 1e-9 && Math.abs(f1.rect.h - 400) < 1e-9);
  check('landscape source, landscape grid: not turned', !fitSource(600, 400, land).rotate);
  check('square grid never turns the source', !fitSource(400, 600, 1).rotate && !fitSource(600, 400, 1).rotate);
  check('auto-rotate off: not turned', !fitSource(400, 600, land, { autoRotate: false }).rotate);
  const f2 = fitSource(1000, 500, 1, { zoom: 2, cx: 1, cy: 0.5 });
  check('zoom 2 halves the crop; centering at the right edge slides it back inside',
    f2.rect.w === 250 && f2.rect.x === 750 && f2.rect.y === 125, JSON.stringify(f2.rect));

  // every tile one flat color; tile 7 px against a 3-wide thumbnail, so footprints are fractional
  const gt = { cols: 5, rows: 3, tw: 7, th: 5, W: 35, H: 15, n: 15 };
  const im = makeRaster(gt.W, gt.H);
  const colorOf = (i) => [i / 15, 1 - i / 15, (i % 4) / 3];
  for (let i = 0; i < gt.n; i++) {
    const o = tileOrigin(i, gt);
    for (let y = 0; y < gt.th; y++) for (let x = 0; x < gt.tw; x++) im.data.set(colorOf(i), 3 * ((o.y + y) * gt.W + o.x + x));
  }
  const th = thumbnails(im, gt, 3);
  let e = 0;
  for (let i = 0; i < gt.n; i++) for (let k = 0; k < th.d; k++) e = Math.max(e, Math.abs(th.data[i * th.d + k] - colorOf(i)[k % 3]));
  check('thumbnails of flat tiles are exactly their color (no bleed across tiles)', e < 1e-6,
    `${th.kx}x${th.ky} per tile, max error ${e.toExponential(2)}`);
  const ts = thumbSize(gt, 50);
  check('the thumbnail is never finer than the tile', ts.kx === 7 && ts.ky === 5, `${ts.kx}x${ts.ky}`);

  const order = centerOrder(gt);
  check('the middle-out order is a permutation', isPermutation(order, gt.n));
  check('it starts at the middle tile', order[0] === 7, `first ${order[0]}`);
  const fromCorner = centerOrder(gt, 0, 0), fromFar = centerOrder(gt, 1, 1);
  check('started from the top left, it begins there and ends at the far corner; from the bottom right, the reverse',
    isPermutation(fromCorner, gt.n) && fromCorner[0] === 0 && fromCorner[gt.n - 1] === gt.n - 1 && fromFar[0] === gt.n - 1 && fromFar[gt.n - 1] === 0);
}
