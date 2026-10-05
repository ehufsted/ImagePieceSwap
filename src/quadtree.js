// Quadtree pieces: big squares where the target is flat, small ones where it is
// detailed, swapped within each size.
//
//   split   a base grid of square cells (the grid mode's columns), each split
//           into four where it most reduces the target's error about cell
//           means, greedily: the cell whose split gains the most goes next,
//           until the piece count is reached or every cell is at the deepest
//           level. Errors come in constant time from summed-area tables of
//           the target's Lab channels and their squares. No randomness.
//   match   both images are cut with the SAME split, so each size class is a
//           set of interchangeable squares: every class is solved on its own
//           by the grid mode's solvers (optimal or greedy, any turns, same-
//           image), on k x k thumbnails of each piece.
//
// The base tile is a multiple of 2^levels, so every split lands on whole pixels.

import { resampleRect } from './core/raster.js';
import { toSpace } from './core/color.js';
import { solveGreedy, solveOptimal } from './core/assign.js';
import { allowedTurns, turnThumbs, TURN_NAMES } from './core/turn.js';
import { metricFor } from './core/metric.js';
import { UNIT_LAB_DE } from './core/color.js';

export const QUAD_DEFAULTS = { cols: 8, levels: 3, pieces: 200 };

/** Summed-area tables of C channels and their squares (one per channel), (w+1) x (h+1). */
function integrals(data, C, w, h) {
  const W1 = w + 1, sum = [], sq = [];
  for (let c = 0; c < C; c++) { sum.push(new Float64Array(W1 * (h + 1))); sq.push(new Float64Array(W1 * (h + 1))); }
  for (let y = 0; y < h; y++) {
    for (let c = 0; c < C; c++) {
      let rs = 0, rq = 0;
      for (let x = 0; x < w; x++) {
        const v = data[C * (y * w + x) + c];
        rs += v; rq += v * v;
        sum[c][(y + 1) * W1 + x + 1] = sum[c][y * W1 + x + 1] + rs;
        sq[c][(y + 1) * W1 + x + 1] = sq[c][y * W1 + x + 1] + rq;
      }
    }
  }
  return { sum, sq, W1, C };
}

/** Squared error of a square cell about its own mean, all channels. */
function cellError(I, x, y, s) {
  const { sum, sq, W1, C } = I, n = s * s;
  const at = (A) => A[(y + s) * W1 + x + s] - A[y * W1 + x + s] - A[(y + s) * W1 + x] + A[y * W1 + x];
  let e = 0;
  for (let c = 0; c < C; c++) { const S = at(sum[c]); e += at(sq[c]) - (S * S) / n; }
  return Math.max(0, e);
}

/**
 * The split: square cells {x, y, s, level} covering the W x H target exactly.
 * @param {Float32Array} lab  target, W*H*3 (any channels; Lab is what the pipeline passes)
 */
export function quadSplit(lab, W, H, { tile, cols, rows, levels, pieces }) {
  const I = integrals(lab, 3, W, H);
  const cells = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push({ x: c * tile, y: r * tile, s: tile, level: 0 });
  const gain = (cell) => {
    if (cell.level >= levels || cell.s < 2) return -1;
    const h = cell.s / 2;
    // a flat cell gains 0, but rounding can make that -1e-12: clamp, so it still splits when asked
    return Math.max(0, cellError(I, cell.x, cell.y, cell.s) - cellError(I, cell.x, cell.y, h) - cellError(I, cell.x + h, cell.y, h)
      - cellError(I, cell.x, cell.y + h, h) - cellError(I, cell.x + h, cell.y + h, h));
  };
  // a max-heap of [gain, order, cell]; ties go to the earlier cell
  const heap = [];
  let order = 0;
  const push = (cell) => {
    const g = gain(cell);
    if (g < 0) return;
    heap.push([g, order++, cell]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (better(heap[p], heap[i])) break;
      [heap[p], heap[i]] = [heap[i], heap[p]]; i = p;
    }
  };
  const better = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] < b[1]);
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && better(heap[l], heap[m])) m = l;
        if (r < heap.length && better(heap[r], heap[m])) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  const done = new Set();
  for (const cell of cells) push(cell);
  let count = cells.length;
  while (heap.length && count + 3 <= pieces) {
    const [, , cell] = pop();
    done.add(cell);
    const h = cell.s / 2, level = cell.level + 1;
    for (const [dx, dy] of [[0, 0], [h, 0], [0, h], [h, h]]) {
      const child = { x: cell.x + dx, y: cell.y + dy, s: h, level };
      cells.push(child);
      push(child);
    }
    count += 3;
  }
  // the leaves, in reading order (top to bottom, then left to right)
  return cells.filter((c) => !done.has(c)).sort((a, b) => a.y - b.y || a.x - b.x);
}

/** k x k thumbnails of each rect (area averages), flattened. */
function rectThumbs(im, rects, k) {
  const d = k * k * 3, out = new Float32Array(rects.length * d);
  rects.forEach((r, i) => out.set(resampleRect(im, { x: r.x, y: r.y, w: r.s, h: r.s }, k, k).data, i * d));
  return out;
}

/**
 * Every size class matched on its own. Returns pieces (indexed by source rect,
 * labelled in reading order) in the grid mode's shape, plus per-class sizes.
 * @param {object} srcMatch  source raster to compare (maybe recolored)
 * @param {object} tgt       target raster
 */
export function matchQuadtree(srcMatch, tgt, rects, W, H, s, { onProgress = () => {} } = {}) {
  const levels = [...new Set(rects.map((r) => r.s))].sort((a, b) => b - a);
  const pieces = new Array(rects.length);
  const classes = [];
  const lum = s.compare === 'lum';
  for (const size of levels) {
    const idx = rects.map((r, i) => (r.s === size ? i : -1)).filter((i) => i >= 0);
    const R = idx.map((i) => rects[i]);
    const k = Math.max(1, Math.min(size, s.k));
    const conv = (data) => (s.compare === 'rgb' ? data : toSpace(data, 'lab'));
    const A = conv(rectThumbs(srcMatch, R, k)), B = conv(rectThumbs(tgt, R, k));
    const keepL = (data) => (lum ? Float32Array.from({ length: data.length / 3 }, (_, i) => data[3 * i]) : data);
    const { turns } = allowedTurns(s.rotation, size, size);
    const d = lum ? k * k : k * k * 3;
    const metric = metricFor(s.metric, { kx: k, ky: k, C: lum ? 1 : 3, d, scale: s.compare === 'rgb' ? 255 : UNIT_LAB_DE });
    const As = turns.map((q) => ({ q, data: metric.prep(keepL(turnThumbs(A, R.length, k, k, q))) }));
    const Bk = metric.prep(keepL(B));
    const r2 = (r) => (r.x + r.s / 2 - W / 2) ** 2 + (r.y + r.s / 2 - H / 2) ** 2;
    const order = Int32Array.from(R.map((_, i) => i)).sort((a, b) => r2(R[a]) - r2(R[b]) || a - b);
    const opts = { forbidSame: !!s.sameImage, onProgress: (done, n) => onProgress(`placing ${size} px pieces ${done}/${n}`),
      cost: metric.kind === 'ssd' ? null : metric.cost };
    const { slotPiece, slotCost, slotRot } = s.method === 'greedy'
      ? solveGreedy(As, Bk, R.length, d, order, opts)
      : solveOptimal(As, Bk, R.length, d, opts);
    for (let j = 0; j < R.length; j++) {
      const i = idx[slotPiece[j]], from = rects[i], to = R[j];
      const rot = slotRot[j] & 3;
      pieces[i] = {
        id: i, label: i + 1, level: from.level,
        src: { x: from.x, y: from.y }, dst: { x: to.x, y: to.y },
        w: size, h: size, outline: [[0, 0], [size, 0], [size, size], [0, size]],
        rot, transform: TURN_NAMES[rot], cost: slotCost[j], d, error: metric.error(slotCost[j]),
      };
    }
    classes.push({ size, count: R.length, turns: turns.length });
  }
  return { pieces, classes };
}
