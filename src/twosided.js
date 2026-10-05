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
export function pairCosts(A, B, AmT, BmT, g, d, turns, balance = 0.5) {
  const n = g.n, wA = 1 - balance, wB = balance;
  const C = new Float64Array(n * n), Q = new Uint8Array(n * n);
  for (let a = 0; a < n; a++) {
    const ma = mirrorSlot(a, g);
    for (let b = 0; b < n; b++) {
      const mb = mirrorSlot(b, g);
      let best = Infinity, bq = 0;
      turns.forEach((q, t) => {
        const c = wA * ssd(BmT[t], b, A, ma, d) + wB * ssd(AmT[t], a, B, mb, d);
        if (c < best) { best = c; bq = q; }
      });
      C[a * n + b] = best; Q[a * n + b] = bq;
    }
  }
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
  const { turns, limited } = allowedTurns(s.rotation, g.tw, g.th);
  // turn as triples, then reduce to lightness if asked
  const A = keepL(conv(tA.data)), B = keepL(conv(tB.data));
  const AmRaw = conv(tAm.data), BmRaw = conv(tBm.data);
  const balance = Math.min(1, Math.max(0, (s.twoSided || {}).balance ?? 0.5));
  // turned as triples, then (for lightness) reduced to L
  const AmT = turns.map((q) => keepL(turnThumbs(AmRaw, g.n, kx, ky, q)));
  const BmT = turns.map((q) => keepL(turnThumbs(BmRaw, g.n, kx, ky, q)));
  const { C, Q } = pairCosts(A, B, AmT, BmT, g, d, turns, balance);
  lap('compare');
  onProgress('pairing fronts and backs');
  const colRow = hungarian(C, g.n, (done, n) => onProgress(`pairing ${done}/${n}`));   // colRow[b] = a
  lap('assign');

  onProgress('assembling both sides');
  const Ap = makeRaster(g.W, g.H), Bp = makeRaster(g.W, g.H);
  const scale = s.compare === 'rgb' ? 255 : UNIT_LAB_DE;
  const pieces = new Array(g.n);
  let turned = 0, eA = 0, eB = 0;
  for (let b = 0; b < g.n; b++) {
    const a = colRow[b], q = Q[a * g.n + b], ma = mirrorSlot(a, g), mb = mirrorSlot(b, g);
    placeTile(tgtWork, Ap, g, b, ma, q);   // A' = the backs, seen from behind in arrangement 1
    placeTile(srcWork, Bp, g, a, mb, q);   // B' = the fronts, seen from in front in arrangement 2
    const t = turns.indexOf(q);
    const errA = Math.sqrt(ssd(BmT[t], b, A, ma, d) / d) * scale, errB = Math.sqrt(ssd(AmT[t], a, B, mb, d) / d) * scale;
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
      errorUnit: { rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[s.compare] || '/255',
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
