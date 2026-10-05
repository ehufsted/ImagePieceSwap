import { section, check, num, randFloats, randPerm, pictureRGBA, noiseRGBA } from './runner.js';
import { ssimPrep, ssimCost, metricFor } from '../src/core/metric.js';
import { hungarian, costMatrix, solveOptimal } from '../src/core/assign.js';
import { turnThumbs } from '../src/core/turn.js';
import { runPipeline } from '../src/pipeline.js';

/** Reference SSIM of two equal-length vectors as one window (straight from the formula). */
function ssimRef(x, y) {
  const n = x.length, C1 = 1e-4, C2 = 9e-4;
  const mx = x.reduce((a, v) => a + v, 0) / n, my = y.reduce((a, v) => a + v, 0) / n;
  let vx = 0, vy = 0, cv = 0;
  for (let i = 0; i < n; i++) { vx += (x[i] - mx) ** 2; vy += (y[i] - my) ** 2; cv += (x[i] - mx) * (y[i] - my); }
  vx /= n; vy /= n; cv /= n;
  return ((2 * mx * my + C1) * (2 * cv + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2));
}

export function run() {
  section('metric', 'Prediction: SSIM is 1 for identical pieces and matches the formula; it is symmetric; it prefers ' +
    'the right structure over the right average where SSD does the opposite; solvers using it stay exact (brute ' +
    'force, a shuffled copy rebuilt, with turns); every layout runs with it.');

  // one 4 x 4 window, one channel: against the formula
  const x = randFloats(16, 1), y = randFloats(16, 2);
  const P = ssimPrep(Float32Array.from([...x, ...y]), 2, 4, 4, 1);
  const got = 1 - ssimCost(P, 0, P, 1), want = ssimRef([...x], [...y]);
  check('one window: SSIM equals the formula', Math.abs(got - want) < 1e-9, `${num(got, 6)} vs ${num(want, 6)}`);
  check('identical pieces: SSIM 1 (cost 0); symmetric', Math.abs(ssimCost(P, 0, P, 0)) < 1e-12 && Math.abs(ssimCost(P, 0, P, 1) - ssimCost(P, 1, P, 0)) < 1e-12);

  // the point of SSIM: a textured block x, the same texture brightened (y1), and a flat block at x's mean (y2)
  const tex = Float32Array.from({ length: 64 }, (_, i) => 0.45 + 0.08 * Math.sin(i * 1.7) * Math.cos(i * 0.6));
  const mean = tex.reduce((a, v) => a + v, 0) / 64;
  const bright = tex.map((v) => v + 0.15), flat = new Float32Array(64).fill(mean);
  const Q = ssimPrep(Float32Array.from([...tex, ...bright, ...flat]), 3, 8, 8, 1);
  const ssd = (a, b) => a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0);
  check('SSIM prefers the same texture brightened over a flat block of the right average; SSD prefers the flat block',
    ssimCost(Q, 0, Q, 1) < ssimCost(Q, 0, Q, 2) && ssd(tex, bright) > ssd(tex, flat),
    `1-SSIM ${num(ssimCost(Q, 0, Q, 1), 3)} vs ${num(ssimCost(Q, 0, Q, 2), 3)}; SSD ${num(ssd(tex, bright), 3)} vs ${num(ssd(tex, flat), 3)}`);

  // solvers with the SSIM cost: optimal = brute force
  let worst = 0;
  for (let seed = 0; seed < 8; seed++) {
    const n = 5, A = ssimPrep(randFloats(n * 48, 10 + seed), n, 4, 4, 3), B = ssimPrep(randFloats(n * 48, 40 + seed), n, 4, 4, 3);
    const C = costMatrix(A, B, n, 48, { cost: ssimCost });
    const colRow = hungarian(C, n);
    let h = 0;
    for (let j = 0; j < n; j++) h += C[colRow[j] * n + j];
    let brute = Infinity;
    const p = [0, 1, 2, 3, 4];
    const rec = (k) => {
      if (k === n) { let s = 0; for (let j = 0; j < n; j++) s += C[p[j] * n + j]; brute = Math.min(brute, s); return; }
      for (let i = k; i < n; i++) { [p[k], p[i]] = [p[i], p[k]]; rec(k + 1); [p[k], p[i]] = [p[i], p[k]]; }
    };
    rec(0);
    worst = Math.max(worst, Math.abs(h - brute));
  }
  check('optimal with SSIM = brute force (8 random cases)', worst < 1e-6, `max gap ${worst.toExponential(1)}`);

  // a shuffled and turned copy, matched by SSIM, comes back exactly
  {
    const n = 30, k = 4, d = k * k * 3, A = randFloats(n * d, 77), perm = randPerm(n, 78), turns = Int32Array.from({ length: n }, (_, j) => j % 4);
    const Bd = new Float32Array(n * d);
    for (let j = 0; j < n; j++) {
      const turned = turnThumbs(A.subarray(perm[j] * d, (perm[j] + 1) * d), 1, k, k, turns[j]);
      Bd.set(turned, j * d);
    }
    const m = metricFor('ssim', { kx: k, ky: k, C: 3, d });
    const As = [0, 1, 2, 3].map((q) => ({ q, data: m.prep(turnThumbs(A, n, k, k, q)) }));
    const r = solveOptimal(As, m.prep(Bd), n, d, { cost: m.cost });
    check('a shuffled, turned copy matched by SSIM is rebuilt exactly, every turn found',
      r.slotPiece.every((v, j) => v === perm[j]) && r.slotRot.every((q, j) => q === turns[j]) && r.slotCost.every((c) => Math.abs(c) < 1e-9));
  }

  // every layout runs with it
  const src = pictureRGBA(160, 100, 0.4), tgt = pictureRGBA(160, 100);
  const base = { outWidth: 160, k: 4, colorMatch: { mode: 'off' }, metric: 'ssim' };
  const grid = runPipeline(src, tgt, { ...base, cols: 8, rotation: '90' });
  const grid2 = runPipeline(src, tgt, { ...base, cols: 8, rotation: '90' });
  const quad = runPipeline(src, tgt, { ...base, layout: 'quadtree', quad: { cols: 4, levels: 2, pieces: 30 } });
  const two = runPipeline(src, tgt, { ...base, layout: 'twosided', cols: 8 });
  const free = runPipeline(noiseRGBA(200, 150, 7), tgt, { ...base, layout: 'freeform', outWidth: 240,
    freeform: { pieces: 12, searchWidth: 60, sourceScale: 6.25, angleStep: 90 } });
  const ok = (o) => o.stats.errorUnit === '1−SSIM' && o.pieces.every((p) => !(p.placed === false) ? p.error >= -1e-9 && p.error <= 2 : true);
  check('grid, quadtree, two-sided and freeform all run with SSIM, errors as 1 - SSIM', ok(grid) && ok(quad) && ok(two) && ok(free) &&
    free.stats.placed === free.grid.n,
    `mean 1-SSIM: grid ${num(grid.stats.meanError, 3)}, quadtree ${num(quad.stats.meanError, 3)}, two-sided ${num(two.stats.meanError, 3)}, freeform ${num(free.stats.meanError, 3)}`);
  check('repeatable', grid.slotPiece.every((v, i) => v === grid2.slotPiece[i]));
  const gridSSD = runPipeline(src, tgt, { ...base, cols: 8, rotation: '90', metric: 'ssd' });
  check('SSIM and SSD choose differently on the same input', grid.slotPiece.some((v, i) => v !== gridSSD.slotPiece[i]));
}
