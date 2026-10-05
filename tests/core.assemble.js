import { section, check, noiseRGBA, randPerm, mkRand } from './runner.js';
import { fromRGBA, makeRaster } from '../src/core/raster.js';
import { thumbnails, tileOrigin, centerOrder } from '../src/core/grid.js';
import { solveOptimal, solveGreedy } from '../src/core/assign.js';
import { buildPieces } from '../src/core/pieces.js';
import { assemble } from '../src/core/assemble.js';
import { turnBlock, turnThumbs } from '../src/core/turn.js';

/** True when tile j of `out` equals tile i of `src`, pixel for pixel. */
function sameTile(out, j, src, i, g) {
  const a = tileOrigin(j, g), b = tileOrigin(i, g);
  for (let y = 0; y < g.th; y++) {
    for (let x = 0; x < 3 * g.tw; x++) {
      if (out.data[3 * ((a.y + y) * g.W + a.x) + x] !== src.data[3 * ((b.y + y) * g.W + b.x) + x]) return false;
    }
  }
  return true;
}

export function run() {
  section('core.assemble', 'Prediction: the result is the source\'s tiles, moved and otherwise untouched; a target ' +
    'made by shuffling (and turning) the source\'s own tiles is rebuilt exactly, turns included.');

  const g = { cols: 8, rows: 6, tw: 9, th: 7, W: 72, H: 42, n: 48 };
  const src = fromRGBA(noiseRGBA(g.W, g.H, 21));
  const perm = randPerm(g.n, 22);
  const tgt = makeRaster(g.W, g.H);
  for (let j = 0; j < g.n; j++) {
    const a = tileOrigin(j, g), b = tileOrigin(perm[j], g);
    for (let y = 0; y < g.th; y++) {
      const s = 3 * ((b.y + y) * g.W + b.x);
      tgt.data.set(src.data.subarray(s, s + 3 * g.tw), 3 * ((a.y + y) * g.W + a.x));
    }
  }

  for (const k of [9, 3]) {
    const A = thumbnails(src, g, k), B = thumbnails(tgt, g, k);
    for (const [name, r] of [['optimal', solveOptimal(A.data, B.data, g.n, A.d)],
      ['greedy', solveGreedy(A.data, B.data, g.n, A.d, centerOrder(g))]]) {
      const out = assemble(src, g, buildPieces(g, r.slotPiece, r.slotCost));
      const exact = out.data.every((v, i) => v === tgt.data[i]);
      check(`scramble test, ${name}, compare ${A.kx}x${A.ky}: the target is rebuilt exactly`, exact);
    }
  }

  // the same with turns: square tiles, each moved AND turned by a random quarter turn
  const gs = { cols: 6, rows: 5, tw: 8, th: 8, W: 48, H: 40, n: 30 };
  const ssrc = fromRGBA(noiseRGBA(gs.W, gs.H, 31));
  const sperm = randPerm(gs.n, 32), rand = mkRand(33);
  const turns = Uint8Array.from({ length: gs.n }, () => Math.floor(rand() * 4));
  const stgt = makeRaster(gs.W, gs.H);
  for (let j = 0; j < gs.n; j++) {
    const b = tileOrigin(sperm[j], gs), a = tileOrigin(j, gs);
    const tile = new Float32Array(gs.tw * gs.th * 3);
    for (let y = 0; y < gs.th; y++) tile.set(ssrc.data.subarray(3 * ((b.y + y) * gs.W + b.x), 3 * ((b.y + y) * gs.W + b.x + gs.tw)), 3 * y * gs.tw);
    const t = turnBlock(tile, gs.tw, gs.th, turns[j]);
    for (let y = 0; y < gs.th; y++) stgt.data.set(t.subarray(3 * y * gs.tw, 3 * (y + 1) * gs.tw), 3 * ((a.y + y) * gs.W + a.x));
  }
  for (const k of [8, 4]) {
    const SA = thumbnails(ssrc, gs, k), SB = thumbnails(stgt, gs, k);
    const As = [0, 1, 2, 3].map((q) => ({ q, data: turnThumbs(SA.data, gs.n, SA.kx, SA.ky, q) }));
    const ro = solveOptimal(As, SB.data, gs.n, SA.d);
    const out = assemble(ssrc, gs, buildPieces(gs, ro.slotPiece, ro.slotCost, ro.slotRot));
    check(`scramble test with turns, optimal, compare ${SA.kx}x${SA.ky}: rebuilt exactly, every turn found`,
      out.data.every((v, i) => v === stgt.data[i]) && ro.slotRot.every((q, j) => q === turns[j]),
      `${[...turns].filter((q) => q).length}/${gs.n} pieces turned`);
    const rg = solveGreedy(As, SB.data, gs.n, SA.d, centerOrder(gs));
    const outG = assemble(ssrc, gs, buildPieces(gs, rg.slotPiece, rg.slotCost, rg.slotRot));
    check(`... and greedy, compare ${SA.kx}x${SA.ky}`, outG.data.every((v, i) => v === stgt.data[i]));
  }

  const A = thumbnails(src, g, 2), B = thumbnails(fromRGBA(noiseRGBA(g.W, g.H, 99)), g, 2);
  const r = solveOptimal(A.data, B.data, g.n, A.d);
  const out = assemble(src, g, buildPieces(g, r.slotPiece, r.slotCost));
  let ok = true;
  for (let j = 0; j < g.n; j++) ok = ok && sameTile(out, j, src, r.slotPiece[j], g);
  check('on an unrelated target, every slot holds its piece\'s pixels unchanged', ok);
}
