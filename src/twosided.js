// Two-sided puzzle pieces: A on the fronts, A' on the backs; rearranged, B on
// the backs and B' on the fronts. A' is A rebuilt from B's tiles, B' is B
// rebuilt from A's.
//
// Each piece carries an A tile on its front and a B tile on its back. Turning
// the whole puzzle over (left to right, like a page) mirrors POSITIONS: what sat
// in slot a is seen from behind in slot m(a), the same row, mirrored column.
// The backs are printed to be read from behind, so their images are not
// mirrored, only where they sit.
//
//   arrangement 1  piece a in slot a, front up: the fronts show A exactly.
//                  From behind, slot m(a) shows piece a's back. For that view to
//                  be A', piece a's back (B tile b, turned q) should look like A
//                  at m(a).
//   arrangement 2  pieces placed BACK up so the backs show B exactly: the piece
//                  with B tile b in slot b, turned so b is upright. A piece
//                  turned q (counter-clockwise, seen from the front) is turned
//                  -q seen from behind, so un-turning its back turns its front
//                  by +q. Turned over again, slot m(b) shows its front, A tile a
//                  turned q: for that view to be B', it should look like B at m(b).
//
// So pairing A tile a with B tile b at turn q costs
//     d(B_b turned q, A at m(a)) + d(A_a turned q, B at m(b))
// -- each pair's cost stands alone, so the best puzzle for BOTH sides at once
// is an assignment problem, solved exactly (Hungarian). `balance` weights the
// two sides (0: only A' matters, 1: only B').
//
// Printing: the front sheet is A; the back sheet is A' itself, printed on the
// reverse and turned over left to right. tests/twosided.js simulates the whole
// physical process pixel by pixel.

import { toRGBA, makeRaster } from './core/raster.js';
import { thumbnails } from './core/grid.js';
import { toSpace, UNIT_LAB_DE } from './core/color.js';
import { recolor } from './core/paletteSwap.js';
import { hungarian, ssd } from './core/assign.js';
import { allowedTurns, turnThumbs, turnPoint, TURN_NAMES } from './core/turn.js';
import { maskSet, eachPixel, fits, tabTurns } from './core/tabs.js';
import { metricFor } from './core/metric.js';

export const TWOSIDED_DEFAULTS = { balance: 0.5 };

/** The slot seen in place of slot i when the puzzle is turned over left to right. */
export const mirrorSlot = (i, g) => {
  const c = i % g.cols;
  return (i - c) + (g.cols - 1 - c);
};

const origin = (i, g) => ({ c: i % g.cols, r: Math.floor(i / g.cols), x: (i % g.cols) * g.tw, y: Math.floor(i / g.cols) * g.th });

/**
 * The combined cost of every pairing, at its best turn.
 * @param {Float32Array} A, B      thumbnails of A and B (what each side should look like), d values each
 * @param {Float32Array[]} AmT, BmT  thumbnails compared against them (maybe recolored), one array per turn
 * @returns {{C: Float64Array, Q: Uint8Array}}  C[a*n + b], Q the turn
 */
export function pairCosts(A, B, AmT, BmT, g, d, turns, balance = 0.5, allowed = null, cost = null) {
  const D = cost || ((x, i, y, j) => ssd(x, i, y, j, d));
  const n = g.n, wA = 1 - balance, wB = balance;
  const C = new Float64Array(n * n), Q = new Uint8Array(n * n);
  let max = 0;
  for (let a = 0; a < n; a++) {
    const ma = mirrorSlot(a, g);
    for (let b = 0; b < n; b++) {
      const mb = mirrorSlot(b, g);
      let best = Infinity, bq = 0;
      turns.forEach((q, t) => {
        if (allowed && !allowed(a, b, q)) return;
        const c = wA * D(BmT[t], b, A, ma) + wB * D(AmT[t], a, B, mb);
        if (c < best) { best = c; bq = q; }
      });
      C[a * n + b] = best; Q[a * n + b] = bq;
      if (best < Infinity && best > max) max = best;
    }
  }
  // a pairing whose shapes cannot fit costs more than any whole puzzle
  const big = (max + 1) * (n + 1);
  for (let k = 0; k < n * n; k++) if (C[k] === Infinity) C[k] = big;
  return { C, Q };
}

/** Copies tile `from` of raster S, turned q, into tile `to` of raster D (same grid). */
function placeTile(S, D, g, from, to, q) {
  const f = origin(from, g), t = origin(to, g);
  for (let y = 0; y < g.th; y++) {
    for (let x = 0; x < g.tw; x++) {
      const [X, Y] = turnPoint(q, x, y, g.tw, g.th);
      const s = 3 * ((f.y + y) * g.W + f.x + x), dd = 3 * ((t.y + Y) * g.W + t.x + X);
      D.data[dd] = S.data[s]; D.data[dd + 1] = S.data[s + 1]; D.data[dd + 2] = S.data[s + 2];
    }
  }
}

/**
 * After the shared fit: A = srcWork (cropped to the grid), B = tgtWork.
 * @returns the pipeline result for layout 'twosided'
 */
export function finishTwoSided(srcWork, tgtWork, matchA, g, fit, s, timing, lap, onProgress) {
  onProgress('matching colors both ways');
  const matchB = recolor(tgtWork, srcWork, s.colorMatch);   // B moved toward A, for A'
  lap('recolor B');
  onProgress('comparing');
  const lum = s.compare === 'lum';
  const conv = (data) => (s.compare === 'rgb' ? data : toSpace(data, 'lab'));
  const keepL = (data) => (lum ? Float32Array.from({ length: data.length / 3 }, (_, i) => data[3 * i]) : data);
  const tA = thumbnails(srcWork, g, s.k), tB = thumbnails(tgtWork, g, s.k);
  const tAm = thumbnails(matchA, g, s.k), tBm = thumbnails(matchB, g, s.k);
  const { kx, ky } = tA, d3 = tA.d, d = lum ? d3 / 3 : d3;
  const allowedT = allowedTurns(s.rotation, g.tw, g.th), limited = allowedT.limited;
  const tabStyle = (s.tabs || {}).style || 'off', tabbed = tabStyle !== 'off';
  const turns = tabbed ? tabTurns(tabStyle, allowedT.turns) : allowedT.turns;
  // with tabs, in arrangement 2 (seen from the front) piece a sits in slot m(b) turned q: its shape must fit there
  const allowed = tabbed ? (a, b, q) => fits(a, mirrorSlot(b, g), q, g) : null;
  // turn as triples, then reduce to lightness if asked
  const metric = metricFor(s.metric, { kx, ky, C: lum ? 1 : 3, d, scale: s.compare === 'rgb' ? 255 : UNIT_LAB_DE });
  const A = metric.prep(keepL(conv(tA.data))), B = metric.prep(keepL(conv(tB.data)));
  const AmRaw = conv(tAm.data), BmRaw = conv(tBm.data);
  const balance = Math.min(1, Math.max(0, (s.twoSided || {}).balance ?? 0.5));
  // turned as triples, then (for lightness) reduced to L
  const AmT = turns.map((q) => metric.prep(keepL(turnThumbs(AmRaw, g.n, kx, ky, q))));
  const BmT = turns.map((q) => metric.prep(keepL(turnThumbs(BmRaw, g.n, kx, ky, q))));
  const { C, Q } = pairCosts(A, B, AmT, BmT, g, d, turns, balance, allowed, metric.cost);
  lap('compare');
  onProgress('pairing fronts and backs');
  const colRow = hungarian(C, g.n, (done, n) => onProgress(`pairing ${done}/${n}`));   // colRow[b] = a
  lap('assign');

  onProgress('assembling both sides');
  const Ap = makeRaster(g.W, g.H), Bp = makeRaster(g.W, g.H);
  const pieces = new Array(g.n);
  let turned = 0, eA = 0, eB = 0;
  const masks = tabbed ? maskSet(tabStyle, g, (s.tabs || {}).size || 1) : null;
  const copy = (S, si, D, di) => { D.data[di] = S.data[si]; D.data[di + 1] = S.data[si + 1]; D.data[di + 2] = S.data[si + 2]; };
  for (let b = 0; b < g.n; b++) {
    const a = colRow[b], q = Q[a * g.n + b], ma = mirrorSlot(a, g), mb = mirrorSlot(b, g);
    if (tabbed) {
      // piece a with its own shape: in arrangement 2 (seen from the front) it lies in slot m(b), turned q
      eachPixel(masks, g, a, mb, q, (sx, sy, dx, dy) => {
        // B': its front there shows A where it was cut
        copy(srcWork, 3 * (sy * g.W + sx), Bp, 3 * (dy * g.W + dx));
        // its back, seen from behind there (mirrored), shows B; in arrangement 1 that back is
        // seen from behind at the mirror of where it was cut -- so A' gets B's pixel
        copy(tgtWork, 3 * (dy * g.W + (g.W - 1 - dx)), Ap, 3 * (sy * g.W + (g.W - 1 - sx)));
      });
    } else {
      placeTile(tgtWork, Ap, g, b, ma, q);   // A' = the backs, seen from behind in arrangement 1
      placeTile(srcWork, Bp, g, a, mb, q);   // B' = the fronts, seen from in front in arrangement 2
    }
    const t = turns.indexOf(q);
    const errA = metric.error(metric.cost(BmT[t], b, A, ma)), errB = metric.error(metric.cost(AmT[t], a, B, mb));
    eA += errA; eB += errB;
    if (q) turned++;
    pieces[a] = {
      id: a, label: a + 1, w: g.tw, h: g.th,
      src: origin(a, g),           // its front: A's slot (arrangement 1)
      dst: origin(b, g),           // its back's slot in B (arrangement 2, back up)
      back: b,                     // the B tile printed on its back
      aBack: origin(ma, g),        // where its back is seen in A' (arrangement 1, from behind)
      bBack: origin(mb, g),        // where its front is seen in B' (arrangement 2, from behind)
      rot: q, transform: TURN_NAMES[q],
      errorA: errA, errorB: errB, error: (errA + errB) / 2, cost: C[a * g.n + b],
    };
  }
  lap('assemble');
  const notes = [];
  if (fit.rotate) notes.push('A turned a quarter to match B\'s orientation.');
  if (limited) notes.push('Pieces are not square, so they turn by half turns only.');
  if (tabbed && tabStyle === 'classic' && allowedT.turns.length > 1) notes.push('Classic tabs only fit one way round, so pieces do not turn.');
  return {
    mode: 'twosided',
    grid: g,
    fit,
    settings: s,
    pieces,
    slotPiece: colRow,
    stats: {
      meanError: (eA + eB) / (2 * g.n),
      errorA: eA / g.n,
      errorB: eB / g.n,
      errorUnit: metric.unit || { rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[s.compare] || '/255',
      moved: g.n,
      turned,
      turns,
      balance,
    },
    images: {
      source: toRGBA(srcWork),   // A: the fronts
      target: toRGBA(tgtWork),   // B: the backs, rearranged
      result: toRGBA(Ap),        // A': the backs, as printed
      bprime: toRGBA(Bp),        // B': the fronts, rearranged
      recolored: matchA === srcWork ? null : toRGBA(matchA),
    },
    notes,
    timing,
  };
}
