import { section, check, num, pictureRGBA, noiseRGBA, makeRGBA, randFloats, mkRand } from './runner.js';
import { runPipeline } from '../src/pipeline.js';
import { mirrorSlot, pairCosts } from '../src/twosided.js';
import { turnPoint } from '../src/core/turn.js';
import { hungarian } from '../src/core/assign.js';
import { buildCutSheet, buildBackSheet } from '../src/core/cutsheet.js';

/** Tile i of an RGBA image on grid g, turned q (counter-clockwise), as a flat array. */
function tileOf(im, g, i, q = 0) {
  const c = i % g.cols, r = Math.floor(i / g.cols), out = new Uint8ClampedArray(g.tw * g.th * 4);
  for (let y = 0; y < g.th; y++) for (let x = 0; x < g.tw; x++) {
    const [X, Y] = turnPoint(q, x, y, g.tw, g.th);
    const s = 4 * ((r * g.th + y) * im.width + c * g.tw + x), d = 4 * (Y * g.tw + X);
    for (let k = 0; k < 4; k++) out[d + k] = im.data[s + k];
  }
  return out;
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The physical puzzle, simulated from the two printed sheets alone: cut the
 * fronts (A) and the backs (A' as printed, read from behind), then do what a
 * person does. Returns what each view shows, tile by tile.
 */
function simulate(out) {
  const g = out.grid, A = out.images.source, Ap = out.images.result;
  const pieces = out.pieces.map((p) => ({
    id: p.id,
    front: tileOf(A, g, p.id),                    // its front, as printed
    back: tileOf(Ap, g, mirrorSlot(p.id, g)),     // its back, read from behind, as printed
  }));
  // arrangement 2: the solver's instructions -- back up in slot dst, turned by rot
  const backUp = new Array(g.n), frontUp = new Array(g.n);
  for (const p of out.pieces) {
    const pc = pieces[p.id], j = p.dst.r * g.cols + p.dst.c;
    // turning the piece q (seen from the front) turns its back -q seen from behind
    backUp[j] = turnFlat(pc.back, g, (4 - p.rot) % 4);
    frontUp[mirrorSlot(j, g)] = turnFlat(pc.front, g, p.rot);
  }
  return { backUp, frontUp };
}
function turnFlat(t, g, q) {
  const out = new Uint8ClampedArray(t.length);
  for (let y = 0; y < g.th; y++) for (let x = 0; x < g.tw; x++) {
    const [X, Y] = turnPoint(q, x, y, g.tw, g.th);
    for (let k = 0; k < 4; k++) out[4 * (Y * g.tw + X) + k] = t[4 * (y * g.tw + x) + k];
  }
  return out;
}

export function run() {
  section('twosided', 'Prediction: from the printed sheets alone, rearranging the pieces as instructed shows B exactly ' +
    'on the backs and B\' on the fronts; every B tile is on exactly one back; when a perfect two-sided puzzle exists ' +
    'it is found; the pairing is optimal for both sides at once (brute force); the balance trades A\' against B\'.');

  const A = pictureRGBA(160, 100), B = pictureRGBA(160, 100, 0.45);
  const base = { layout: 'twosided', cols: 8, outWidth: 160, k: 3, colorMatch: { mode: 'off' } };
  for (const rotation of ['none', '90']) {
    const out = runPipeline(A, B, { ...base, rotation });
    const g = out.grid, sim = simulate(out);
    let bExact = true, bpExact = true;
    for (let j = 0; j < g.n; j++) {
      if (!same(sim.backUp[j], tileOf(out.images.target, g, j))) bExact = false;
      if (!same(sim.frontUp[j], tileOf(out.images.bprime, g, j))) bpExact = false;
    }
    check(`${rotation === '90' ? 'with quarter turns' : 'no turns'}: rearranged back up, the backs show B exactly (simulated from the printed sheets)`,
      bExact, `${out.stats.turned} pieces turned`);
    check(`... and turned over, the fronts show B' exactly as the app draws it`, bpExact);
  }
  const out = runPipeline(A, B, { ...base, rotation: '90' });
  const backs = new Set(out.pieces.map((p) => p.back));
  check('every B tile is on exactly one back', backs.size === out.grid.n);

  // a perfect puzzle exists when B is A with its tiles' columns mirrored: piece a pairs with B tile a
  const g0 = runPipeline(noiseRGBA(96, 64, 3), noiseRGBA(96, 64, 3), { ...base, cols: 6, outWidth: 96 }).grid;
  const noise = noiseRGBA(96, 64, 3);
  const mirrored = makeRGBA(96, 64, (x, y) => {
    const c = Math.floor(x / g0.tw), xx = (g0.cols - 1 - c) * g0.tw + (x % g0.tw), p = 4 * (y * 96 + xx);
    return [noise.data[p], noise.data[p + 1], noise.data[p + 2]];
  });
  const perfect = runPipeline(noise, mirrored, { ...base, cols: 6, outWidth: 96, rotation: '90', k: 16 });
  check('a perfect two-sided puzzle, when one exists, is found: A\' = A and B\' = B exactly',
    same(perfect.images.result.data, perfect.images.source.data) && same(perfect.images.bprime.data, perfect.images.target.data),
    `errors ${num(perfect.stats.errorA, 3)}, ${num(perfect.stats.errorB, 3)}`);

  // ... and one that NEEDS turns: B's tile i is A's tile m(i) turned -q_i, with q_m(i) = -q_i. The perfect
  // puzzle pairs piece a with B tile a at turn q_a, so it only comes out exact if every turn is right on both sides.
  {
    const gg = g0, rnd = mkRand(17), q = new Int32Array(gg.n);
    for (let i = 0; i < gg.n; i++) {
      const m = mirrorSlot(i, gg);
      if (m > i) { q[i] = Math.floor(rnd() * 4); q[m] = (4 - q[i]) % 4; }
    }
    const turnedB = { width: 96, height: 64, data: new Uint8ClampedArray(96 * 64 * 4) };
    for (let i = 0; i < gg.n; i++) {
      const t = tileOf(noise, gg, mirrorSlot(i, gg), (4 - q[i]) % 4);
      const c = i % gg.cols, r = Math.floor(i / gg.cols);
      for (let y = 0; y < gg.th; y++) for (let x = 0; x < gg.tw; x++) {
        for (let k = 0; k < 4; k++) turnedB.data[4 * ((r * gg.th + y) * 96 + c * gg.tw + x) + k] = t[4 * (y * gg.tw + x) + k];
      }
    }
    const pt = runPipeline(noise, turnedB, { ...base, cols: 6, outWidth: 96, rotation: '90', k: 16 });
    const sim = simulate(pt);
    let simOk = true;
    for (let j = 0; j < gg.n; j++) if (!same(sim.backUp[j], tileOf(pt.images.target, gg, j)) || !same(sim.frontUp[j], tileOf(pt.images.target, gg, j))) simOk = false;
    check('one that needs quarter turns is found too, A\' = A and B\' = B exactly; simulated, both rearranged sides show B',
      same(pt.images.result.data, pt.images.source.data) && same(pt.images.bprime.data, pt.images.target.data) && simOk && pt.stats.turned > 0,
      `${pt.stats.turned} of ${gg.n} pieces turned`);
  }

  // optimal for both sides at once: Hungarian = brute force over all pairings (2 x 2 grid, every turn)
  const g = { cols: 2, rows: 2, n: 4 }, n = 4, d = 12, turns = [0, 1, 2, 3];
  let worst = 0;
  for (let seed = 0; seed < 10; seed++) {
    const r = (k) => randFloats(n * d, 100 * seed + k);
    const AT = r(1), BT = r(2), AmT = turns.map((q) => r(10 + q)), BmT = turns.map((q) => r(20 + q));
    const { C } = pairCosts(AT, BT, AmT, BmT, g, d, turns, 0.5);
    const colRow = hungarian(C, n);
    let hung = 0;
    for (let b = 0; b < n; b++) hung += C[colRow[b] * n + b];
    let brute = Infinity;
    const perm = [0, 1, 2, 3];
    const rec = (k) => {
      if (k === n) { let s = 0; for (let b = 0; b < n; b++) s += C[perm[b] * n + b]; brute = Math.min(brute, s); return; }
      for (let i = k; i < n; i++) { [perm[k], perm[i]] = [perm[i], perm[k]]; rec(k + 1); [perm[k], perm[i]] = [perm[i], perm[k]]; }
    };
    rec(0);
    worst = Math.max(worst, Math.abs(hung - brute));
  }
  check('the pairing is the best for both sides together (= brute force, 10 random cases, all turns)', worst < 1e-9,
    `max gap ${worst.toExponential(1)}`);

  // balance: A' gets better and B' worse as it moves toward A'
  const runs = [0, 0.5, 1].map((balance) => runPipeline(A, B, { ...base, rotation: '90', twoSided: { balance } }).stats);
  check('balance 0 favors A\', 1 favors B\' (each side\'s error moves the right way)',
    runs[0].errorA <= runs[1].errorA + 1e-9 && runs[1].errorA <= runs[2].errorA + 1e-9 &&
    runs[2].errorB <= runs[1].errorB + 1e-9 && runs[1].errorB <= runs[0].errorB + 1e-9,
    `A' ${runs.map((r) => num(r.errorA, 1)).join(' / ')}, B' ${runs.map((r) => num(r.errorB, 1)).join(' / ')} ${runs[0].errorUnit}`);

  // print sheets: with a kerf, each piece's back sits exactly behind its front once turned over
  const k = 2, front = buildCutSheet(out, { widthMm: 160, kerfMm: k }), back = buildBackSheet(out, { widthMm: 160, kerfMm: k });
  let aligned = front.W === back.W && front.H === back.H;
  for (const p of out.pieces) {
    const fx = p.src.x + front.images[p.id].dx;                                   // the piece's front on the front sheet
    const j = mirrorSlot(p.id, out.grid);
    const bx = (j % out.grid.cols) * out.grid.tw + back.images[j].dx;             // its back, on the back sheet read from behind
    if (Math.abs(bx - (back.W - fx - out.grid.tw)) > 1e-9) aligned = false;     // turned over: mirrored across the sheet
  }
  check('kerf 2 mm: front and back sheets the same size, every back exactly behind its front', aligned && back.lines.length === 0 && back.labels.length === 0);
}
