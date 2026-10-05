import { section, check, makeRGBA, noiseRGBA, pictureRGBA, mkRand } from './runner.js';
import { fromRGBA, makeRaster } from '../src/core/raster.js';
import { toSpace } from '../src/core/color.js';
import { quadSplit, matchQuadtree } from '../src/quadtree.js';
import { assemble } from '../src/core/assemble.js';
import { turnPoint } from '../src/core/turn.js';
import { runPipeline } from '../src/pipeline.js';
import { pieceMapSVGs, mappingCSV } from '../src/core/svg.js';

/** Every piece's destination holds its source square, turned by its rot (RGBA images). */
function isTurnedRearrangement(out) {
  const W = out.grid.W, { source, result } = out.images;
  for (const p of out.pieces) {
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) {
      const [X, Y] = turnPoint(p.rot, x, y, p.w, p.h);
      const s = 4 * ((p.src.y + y) * W + p.src.x + x), d = 4 * ((p.dst.y + Y) * W + p.dst.x + X);
      for (let c = 0; c < 3; c++) if (result.data[d + c] !== source.data[s + c]) return false;
    }
  }
  return true;
}

export function run() {
  section('quadtree', 'Prediction: the split covers the image exactly once, with about the pieces asked and no ' +
    'deeper than the levels; small pieces go where the target is detailed; within each size, a shuffled and turned ' +
    'copy is rebuilt exactly; the result is the source\'s squares, moved and turned.');

  // left half flat, right half noisy
  const W = 128, H = 64, rand = mkRand(2);
  const half = fromRGBA(makeRGBA(W, H, (x) => (x < 64 ? [120, 120, 120] : [rand() * 255, rand() * 255, rand() * 255])));
  const lab = toSpace(half.data, 'lab');
  const opts = { tile: 32, cols: 4, rows: 2, levels: 3, pieces: 60 };
  const rects = quadSplit(lab, W, H, opts);
  const cover = new Uint8Array(W * H);
  for (const r of rects) for (let y = r.y; y < r.y + r.s; y++) for (let x = r.x; x < r.x + r.s; x++) cover[y * W + x]++;
  check('the split covers every pixel exactly once', cover.every((v) => v === 1));
  check('about the pieces asked (60: within 3), never deeper than 3 levels', rects.length >= 57 && rects.length <= 60 &&
    rects.every((r) => r.level <= 3 && r.s === 32 >> r.level), `${rects.length} pieces`);
  const small = rects.filter((r) => r.level === Math.max(...rects.map((q) => q.level)));
  const right = small.filter((r) => r.x >= 64).length;
  check('the smallest pieces are where the target is detailed (right half)', right / small.length >= 0.9,
    `${right}/${small.length} on the right`);
  const again = quadSplit(lab, W, H, opts);
  check('deterministic', again.length === rects.length && again.every((r, i) => r.x === rects[i].x && r.y === rects[i].y && r.s === rects[i].s));
  check('one level only: at most 4 per base cell', quadSplit(lab, W, H, { ...opts, levels: 1, pieces: 1000 }).length === 32);

  // scramble within classes, with turns: rebuilt exactly
  const src = fromRGBA(noiseRGBA(W, H, 5));
  const R = quadSplit(toSpace(src.data, 'lab'), W, H, { ...opts, pieces: 40 });
  const tgt = makeRaster(W, H);
  const r2 = mkRand(9);
  for (const size of new Set(R.map((r) => r.s))) {
    const cls = R.filter((r) => r.s === size), perm = cls.map((_, i) => i);
    for (let i = perm.length - 1; i > 0; i--) { const j = Math.floor(r2() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    cls.forEach((to, j) => {
      const from = cls[perm[j]], q = Math.floor(r2() * 4);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const [X, Y] = turnPoint(q, x, y, size, size);
        tgt.data.set(src.data.subarray(3 * ((from.y + y) * W + from.x + x), 3 * ((from.y + y) * W + from.x + x) + 3), 3 * ((to.y + Y) * W + to.x + X));
      }
    });
  }
  const s = { compare: 'rgb', k: 4, rotation: '90', method: 'optimal', sameImage: false };
  const { pieces, classes } = matchQuadtree(src, tgt, R, W, H, s);
  const out = assemble(src, { W, H }, pieces);
  check('a copy shuffled and turned within each size is rebuilt exactly', out.data.every((v, i) => v === tgt.data[i]),
    classes.map((c) => `${c.count}×${c.size}`).join(', '));
  check('every piece goes to a slot of its own size', pieces.every((p) => R.some((r) => r.x === p.dst.x && r.y === p.dst.y && r.s === p.w)));
  const gr = matchQuadtree(src, tgt, R, W, H, { ...s, method: 'greedy' });
  const outG = assemble(src, { W, H }, gr.pieces);
  check('... greedy too', outG.data.every((v, i) => v === tgt.data[i]));

  // the whole pipeline
  const base = { layout: 'quadtree', outWidth: 256, k: 3, colorMatch: { mode: 'off' }, quad: { cols: 4, levels: 3, pieces: 80 } };
  const run1 = runPipeline(pictureRGBA(90, 140, 0.5), pictureRGBA(160, 100), { ...base, rotation: '90' });
  check('pipeline: quadtree mode, about the pieces asked, base tile a multiple of 2^levels',
    run1.mode === 'quadtree' && run1.pieces.length >= 77 && run1.pieces.length <= 80 && run1.grid.base % 8 === 0,
    `${run1.pieces.length} pieces, base ${run1.grid.base} px, ${run1.notes.join(' ')}`);
  check('pipeline: the result is the source\'s squares, moved and turned', isTurnedRearrangement(run1) && run1.stats.turned > 0,
    `${run1.stats.turned} turned`);
  const same = runPipeline(pictureRGBA(160, 100), null, { ...base, sameImage: true });
  const singles = same.classes.filter((c) => c.count === 1).length;
  check('pipeline: same image, every piece leaves its place (bar any size with only one piece)',
    same.stats.moved >= same.pieces.length - singles, `${same.stats.moved}/${same.pieces.length} moved`);

  const { source: sSvg, layout: lSvg } = pieceMapSVGs(run1.grid, run1.pieces, { widthMm: 200 });
  const nRects = (svg) => (svg.match(/M\d+ \d+h\d+v\d+h-\d+Z/g) || []).length;
  const nLoops = (svg) => (svg.match(/<path d="M[^"]*Z"\/>/g) || []).length;
  const sizes = new Set([...sSvg.matchAll(/<g font-size="([\d.]+)"><text/g)].map((m) => m[1]));
  check('piece map: each sheet outlines every square and numbers it, sized to its piece',
    nLoops(sSvg) === run1.pieces.length && nRects(lSvg) === run1.pieces.length &&
    (sSvg.match(/<text /g) || []).length === run1.pieces.length && sizes.size === run1.classes.length,
    `${sizes.size} label sizes`);
  const csv = mappingCSV(run1.pieces).trim().split('\n');
  check('CSV: sizes and positions in pixels, a row per piece', csv[0].startsWith('piece,size_px') && csv.length === run1.pieces.length + 1);
}
