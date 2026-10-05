import { section, check, num, pictureRGBA, noiseRGBA } from './runner.js';
import { runPipeline } from '../src/pipeline.js';
import { buildCutSheet } from '../src/core/cutsheet.js';
import { cutSheetSVG } from '../src/core/svg.js';
import { cutSheetDXF, parseDXF } from '../src/core/dxf.js';

const code = (e, c) => { const p = e.codes.find((q) => q[0] === c); return p ? +p[1] : NaN; };

export function run() {
  section('cutsheet', 'Prediction: with a kerf k, grid and quadtree pieces sit k apart on the cut sheet, each printed with ' +
    'k/2 of real source as bleed, and every piece edge is exactly k/2 from its cut, so the beam takes the gap and ' +
    'nothing of a piece; with k = 0 the sheet is the source cut on its own edges; the DXF reads back with y flipped, ' +
    'rotations reversed, cut and engrave on their own layers; labels can be left out.');

  const tgt = pictureRGBA(160, 100), src = pictureRGBA(160, 100, 0.4);
  const grid = runPipeline(src, tgt, { cols: 8, outWidth: 160, k: 2, colorMatch: { mode: 'off' } });
  const g = grid.grid;   // 8 x 5 tiles of 20 px, printMm = 160 -> 1 px per mm
  const s0 = buildCutSheet(grid, { widthMm: 160, kerfMm: 0 });
  check('grid, no kerf: the sheet is the source as it is, cut on the tile edges',
    s0.W === g.W && s0.H === g.H && s0.images.length === 1 && !s0.images[0].clip &&
    s0.lines.filter((l) => l[0] === l[2]).every((l, i) => l[0] === i * g.tw), `${s0.lines.length} lines`);

  const k = 2, sk = buildCutSheet(grid, { widthMm: 160, kerfMm: k });
  check('grid, kerf 2 mm: sheet grows by a kerf per gap plus a kerf of margin each side',
    sk.W === g.W + (g.cols - 1) * k + 2 * k && sk.H === g.H + (g.rows - 1) * k + 2 * k, `${sk.W} x ${sk.H}`);
  // every tile's spaced rectangle, and its distance to the nearest vertical / horizontal cut on each side
  const xs = sk.lines.filter((l) => l[0] === l[2]).map((l) => l[0]), ys = sk.lines.filter((l) => l[1] === l[3]).map((l) => l[1]);
  let worst = 0, bleedOk = true;
  sk.images.forEach((im, i) => {
    const c = i % g.cols, r = Math.floor(i / g.cols);
    const x0 = c * g.tw + im.dx, y0 = r * g.th + im.dy;      // where the tile's own pixels land
    const near = (arr, v) => Math.min(...arr.map((a) => Math.abs(a - v)));
    worst = Math.max(worst, Math.abs(near(xs, x0) - k / 2), Math.abs(near(xs, x0 + g.tw) - k / 2),
      Math.abs(near(ys, y0) - k / 2), Math.abs(near(ys, y0 + g.th) - k / 2));
    if (Math.abs(im.clip.x - (c * g.tw - k / 2)) > 1e-9 || Math.abs(im.clip.w - (g.tw + k)) > 1e-9) bleedOk = false;
  });
  check('grid, kerf: every tile edge is exactly k/2 from its cut line (so a k-wide beam removes exactly the gap)',
    worst < 1e-9, `worst ${worst.toExponential(1)}`);
  check('grid, kerf: each tile is printed with k/2 of its own neighbors\' pixels as bleed', bleedOk && sk.images.length === g.n);
  check('grid, kerf: one straight cut per gap, through the whole sheet', sk.lines.length === g.cols + 1 + g.rows + 1);

  const quad = runPipeline(src, tgt, { layout: 'quadtree', outWidth: 160, k: 2, quad: { cols: 4, levels: 2, pieces: 30 }, colorMatch: { mode: 'off' } });
  const sq = buildCutSheet(quad, { widthMm: 160, kerfMm: 1.5 });
  // squares, grown by k/2, must not overlap: then no beam reaches a neighbor
  const R = sq.loops.map((l) => ({ x0: l.xs[0], y0: l.ys[0], x1: l.xs[1], y1: l.ys[2] }));
  let overlap = 0;
  for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
    const a = R[i], b = R[j];
    if (a.x0 < b.x1 - 1e-9 && b.x0 < a.x1 - 1e-9 && a.y0 < b.y1 - 1e-9 && b.y0 < a.y1 - 1e-9) overlap++;
  }
  const sizesOk = sq.loops.every((l, i) => Math.abs((l.xs[1] - l.xs[0]) - (quad.pieces[i].w + 1.5)) < 1e-9);
  check('quadtree, kerf 1.5 mm: each square\'s cut is k/2 outside it, and no two cuts overlap', overlap === 0 && sizesOk,
    `${R.length} squares, ${overlap} overlaps`);

  // labels on and off; SVG layers
  const svgOn = cutSheetSVG(sk, 'data:x', g.W, g.H), svgOff = cutSheetSVG(buildCutSheet(grid, { widthMm: 160, kerfMm: k, labels: false }), 'data:x', g.W, g.H);
  check('SVG: print, cut (red) and engrave groups; one clip per tile', /<g id="print">/.test(svgOn) && /<g id="cut"[^>]*stroke="#ff0000"/.test(svgOn) &&
    /<g id="engrave"/.test(svgOn) && (svgOn.match(/<clipPath /g) || []).length === g.n);
  check('labels off: no engrave layer, no numbers', !/<g id="engrave"/.test(svgOff) && !/<text/.test(svgOff));

  // DXF
  const dx = parseDXF(cutSheetDXF(sk));
  const texts = dx.entities.filter((e) => e.type === 'TEXT'), cuts = dx.entities.filter((e) => e.layer === 'CUT');
  check('DXF: every cut on layer CUT, every number on ENGRAVE', cuts.length === sk.lines.length &&
    texts.length === g.n && texts.every((e) => e.layer === 'ENGRAVE'), `${cuts.length} cuts, ${texts.length} numbers`);
  const t1 = texts.find((e) => e.codes.find((c) => c[0] === 1 && c[1] === '1'));
  const Hmm = sk.H / sk.pxPerMm;
  check('DXF: y runs up -- piece 1 (top left on the sheet) is near the TOP', Math.abs(code(t1, 20) - (Hmm - sk.labels[0].y / sk.pxPerMm)) < 1e-3 &&
    code(t1, 20) > Hmm / 2, `y ${num(code(t1, 20), 2)} of ${num(Hmm, 1)} mm`);
  const dxOff = parseDXF(cutSheetDXF(buildCutSheet(grid, { widthMm: 160, kerfMm: k, labels: false })));
  check('DXF, labels off: cuts only', dxOff.entities.every((e) => e.layer === 'CUT'));

  // freeform: turned numbers come out with the flipped (negated) angle
  const ff = runPipeline(noiseRGBA(200, 150, 7), tgt, { layout: 'freeform', outWidth: 240, printMm: 240, colorMatch: { mode: 'off' },
    freeform: { pieces: 12, searchWidth: 60, sourceScale: 6.25, angleStep: 90 } });
  const sf = buildCutSheet(ff, { widthMm: 240 });
  const df = parseDXF(cutSheetDXF(sf));
  const ft = df.entities.filter((e) => e.type === 'TEXT');
  const anglesOk = sf.labels.every((L, i) => Math.abs(code(ft[i], 50) + L.deg) < 1e-3);
  check('freeform DXF: one closed polyline per cut loop; numbers turned by the negated angle (y flipped)',
    df.entities.filter((e) => e.type === 'POLYLINE').length === sf.loops.length && anglesOk && sf.labels.some((L) => L.deg),
    `${sf.loops.length} loops, ${sf.labels.filter((L) => L.deg).length} turned numbers`);
}
