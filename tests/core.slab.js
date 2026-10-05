import { section, check, num, randFloats, mkRand } from './runner.js';
import { angles, regionInfo, buildKernel, SlabSearch, directScore, Placer, blur2, mergeCandidates } from '../src/core/slab.js';

/** A w x h label map of nx x ny blobs with wavy borders (so pieces are not rectangles). */
function blobs(w, h, nx, ny) {
  const L = new Int32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const bx = Math.min(nx - 1, Math.floor((x + 2 * Math.sin(y / 3)) / (w / nx)));
    const by = Math.min(ny - 1, Math.floor((y + 2 * Math.cos(x / 4)) / (h / ny)));
    L[y * w + x] = Math.max(0, by) * nx + Math.max(0, bx);
  }
  return L;
}

/** A smooth random source (sum of a few waves plus noise), C channels. */
function source(sw, sh, C, seed) {
  const rand = mkRand(seed), S = new Float32Array(sw * sh * C);
  const waves = Array.from({ length: 6 * C }, () => [rand() * 0.4, rand() * 0.4, rand() * 6]);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let c = 0; c < C; c++) {
    let v = 0;
    for (let k = 0; k < 6; k++) { const [a, b, p] = waves[c * 6 + k]; v += Math.sin(a * x + b * y + p); }
    S[C * (y * sw + x) + c] = 0.5 + v / 12 + (rand() - 0.5) * 0.2;
  }
  return S;
}

export function run() {
  section('core.slab', 'Prediction: the FFT search scores every position exactly as the direct sum does; a piece ' +
    'planted in the source (any 90° turn) is found at its exact place and turn with score 0; at 30° steps, at its ' +
    'turn and within a pixel; used source is never offered.');

  check('angles: 15° -> 24, 90° -> 4, 0 -> no turning', angles(15).length === 24 && angles(90).length === 4 &&
    angles(0).length === 1 && angles(0)[0] === 0);

  const w = 40, h = 30, C = 3;
  const labels = blobs(w, h, 4, 3), n = 12;
  const info = regionInfo(labels, w, h, n);
  const T0 = Float32Array.from(randFloats(w * h * C, 9));
  const k0 = buildKernel(labels, w, h, T0, C, 5, info[5], 0);
  const k90 = buildKernel(labels, w, h, T0, C, 5, info[5], Math.PI / 2);
  const k30 = buildKernel(labels, w, h, T0, C, 5, info[5], Math.PI / 6);
  check('kernel at 0° and 90° has exactly the piece\'s pixel count', k0.count === info[5].count && k90.count === info[5].count,
    `${info[5].count} px`);
  check('kernel at 30° within 6% of it', Math.abs(k30.count / info[5].count - 1) < 0.06, `${k30.count} vs ${info[5].count}`);

  const sw = 100, sh = 80;
  const S = source(sw, sh, C, 4);
  const search = new SlabSearch(S, C, sw, sh);
  const cands = search.search([k0, k30], 10);
  let worst = 0;
  for (const c of cands) worst = Math.max(worst, Math.abs(c.score - directScore(S, C, sw, sh, [k0, k30][c.k], c.ux, c.uy)));
  check('FFT scores = direct sums at every candidate returned', cands.length === 10 && worst < 1e-6, `max error ${worst.toExponential(2)}`);

  // plant: target pixels copied from the source through a placement at a multiple of 90 degrees
  const rand = mkRand(11);
  const plant = (step) => {
    const angs = angles(step);
    const T = new Float32Array(w * h * C), truth = [];
    const spots = [[15, 15], [45, 15], [75, 15], [15, 45], [45, 45], [75, 45], [15, 68], [45, 68], [75, 68], [28, 30], [62, 30], [62, 60]];
    for (let L = 0; L < n; L++) {
      const k = Math.floor(rand() * angs.length), th = angs[k], [ux, uy] = spots[L];
      truth.push({ k, ux, uy });
      const co = Math.cos(th), si = Math.sin(th), r = info[L];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (labels[y * w + x] !== L) continue;
        const dx = x + 0.5 - r.cx, dy = y + 0.5 - r.cy;
        const qx = Math.floor(ux + 0.5 + co * dx - si * dy), qy = Math.floor(uy + 0.5 + si * dx + co * dy);
        for (let c = 0; c < C; c++) T[C * (y * w + x) + c] = S[C * (qy * sw + qx) + c];
      }
    }
    let exact = 0, near = 0, zero = 0;
    for (let L = 0; L < n; L++) {
      const ks = angs.map((th) => buildKernel(labels, w, h, T, C, L, info[L], th));
      const best = search.search(ks, 1)[0], t = truth[L];
      if (best && best.k === t.k && best.ux === t.ux && best.uy === t.uy) exact++;
      if (best && best.k === t.k && Math.abs(best.ux - t.ux) <= 1 && Math.abs(best.uy - t.uy) <= 1) near++;
      if (best && best.score < 1e-9) zero++;
    }
    return { exact, near, zero };
  };
  const p90 = plant(90);
  check('planted at 90° steps: every piece found at its exact place and turn, score 0', p90.exact === n && p90.zero === n,
    `${p90.exact}/${n} exact, ${p90.zero}/${n} at 0`);
  const p30 = plant(30);
  check('planted at 30° steps: at least 10 of 12 found at their turn, within a pixel', p30.near >= 10, `${p30.near}/${n}`);

  // used source: block the best spot and it is not offered again
  const best = search.search([k0], 1)[0];
  const U = new Uint8Array(sw * sh);
  for (let ky = 0; ky < k0.kh; ky++) for (let kx = 0; kx < k0.kw; kx++) {
    if (k0.mask[ky * k0.kw + kx]) U[(best.uy + ky - k0.oy) * sw + best.ux + kx - k0.ox] = 1;
  }
  search.setUsed(U);
  const after = search.search([k0], 30);
  let overlaps = 0;
  for (const c of after) {
    for (let ky = 0; ky < k0.kh; ky++) for (let kx = 0; kx < k0.kw; kx++) {
      if (k0.mask[ky * k0.kw + kx] && U[(c.uy + ky - k0.oy) * sw + c.ux + kx - k0.ox]) { overlaps++; break; }
    }
  }
  check('with that source used, none of 30 candidates overlaps it', after.length > 0 && overlaps === 0,
    `${after.length} candidates, best ${num(after[0].score, 4)} vs ${num(best.score, 4)} before`);
  search.setUsed(new Uint8Array(sw * sh));
  check('clearing the used map offers it again', search.search([k0], 1)[0].ux === best.ux);

  // coarse to fine: a source big enough for the half-size search; planted at 90° steps, refined to exact
  {
    const bw = 200, bh = 160, BS = source(bw, bh, C, 21);
    const placer = new Placer(BS, C, bw, bh);
    const angs = angles(90), T = new Float32Array(w * h * C), truth = [];
    const rnd = mkRand(5);
    for (let L = 0; L < n; L++) {
      const k = Math.floor(rnd() * 4), th = angs[k];
      const ux = 20 + (L % 4) * 50, uy = 22 + Math.floor(L / 4) * 55;
      truth.push({ k, ux, uy });
      const co = Math.round(Math.cos(th)), si = Math.round(Math.sin(th)), r = info[L];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (labels[y * w + x] !== L) continue;
        const dx = x + 0.5 - r.cx, dy = y + 0.5 - r.cy;
        const qx = Math.floor(ux + 0.5 + co * dx - si * dy), qy = Math.floor(uy + 0.5 + si * dx + co * dy);
        for (let c = 0; c < C; c++) T[C * (y * w + x) + c] = BS[C * (qy * bw + qx) + c];
      }
    }
    const T2 = blur2(T, C, w, h);
    let exact = 0;
    for (let L = 0; L < n; L++) {
      const ks = angs.map((th) => buildKernel(labels, w, h, T, C, L, info[L], th));
      const cks = angs.map((th) => buildKernel(labels, w, h, T2, C, L, info[L], th, 2));
      const best = placer.search(ks, cks, 4)[0], t = truth[L];
      if (best && best.k === t.k && best.ux === t.ux && best.uy === t.uy && best.score < 1e-9) exact++;
    }
    check('coarse to fine (half-size FFT, then +-2 px direct): planted pieces found exactly, score 0', placer.coarse && exact === n,
      `${exact}/${n}`);
  }

  // angles dealt out to 3 searches (as the worker pool does) and merged = one search over all of them
  {
    const ks = angles(30).map((th) => buildKernel(labels, w, h, T0, C, 4, info[4], th));
    const one = new SlabSearch(S, C, sw, sh).search(ks, 20);
    const parts = [0, 1, 2].map((j) => {
      const idx = ks.map((_, i) => i).filter((i) => i % 3 === j);
      return new SlabSearch(S, C, sw, sh).search(idx.map((i) => ks[i]), 20).map((c) => ({ ...c, k: idx[c.k] }));
    });
    const merged = mergeCandidates(parts, 20);
    check('angles split over 3 searches and merged = one search over all 12 (same places, same order)',
      merged.length === one.length && merged.every((c, i) => c.k === one[i].k && c.ux === one[i].ux && c.uy === one[i].uy && c.score === one[i].score),
      `${one.length} candidates`);
  }

  const L1 = Float32Array.from({ length: w * h }, (_, i) => T0[3 * i]);
  const S1 = Float32Array.from({ length: sw * sh }, (_, i) => S[3 * i]);
  const s1 = new SlabSearch(S1, 1, sw, sh), k1 = buildKernel(labels, w, h, L1, 1, 5, info[5], 0);
  const c1 = s1.search([k1], 5);
  check('one-channel compare: FFT scores = direct sums', c1.every((c) => Math.abs(c.score - directScore(S1, 1, sw, sh, k1, c.ux, c.uy)) < 1e-6));
}
