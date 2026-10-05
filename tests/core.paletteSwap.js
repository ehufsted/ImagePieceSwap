import { section, check, num, randFloats, pictureRGBA } from './runner.js';
import { fromRGBA } from '../src/core/raster.js';
import { toSpace } from '../src/core/color.js';
import { recolor, matchMeanStd, matchHistogram, mycdf, chooseColors, matchPalette, matchCovariance, matchLightness,
  covariance, eigSym3 } from '../src/core/paletteSwap.js';
import { mkRand } from './runner.js';

/** n correlated triples: x = mean + L z, z standard normal (Box-Muller), seeded. */
function correlated(n, seed, mean, L) {
  const rand = mkRand(seed), out = new Float32Array(3 * n);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  for (let i = 0; i < n; i++) {
    const z = [gauss(), gauss(), gauss()];
    for (let c = 0; c < 3; c++) out[3 * i + c] = mean[c] + L[c][0] * z[0] + L[c][1] * z[1] + L[c][2] * z[2];
  }
  return out;
}
const maxAbs = (A, B) => Math.max(...A.flat().map((v, i) => Math.abs(v - B.flat()[i])));

const stats = (buf, c) => {
  let m = 0, n = buf.length / 3;
  for (let p = c; p < buf.length; p += 3) m += buf[p];
  m /= n;
  let v = 0;
  for (let p = c; p < buf.length; p += 3) v += (buf[p] - m) ** 2;
  return [m, Math.sqrt(v / n)];
};

export function run() {
  section('core.paletteSwap', 'Prediction: mean/std matching lands on the target\'s per-channel mean and std; ' +
    'histogram matching is monotone and reproduces the target\'s quantiles; the palette finds the colors that are ' +
    'there; everything is deterministic.');

  // S: low-contrast, bright; T: full-range noise
  const S = randFloats(3 * 4000, 1).map((v) => 0.6 + 0.1 * v);
  const T = randFloats(3 * 5000, 2);
  const ms = matchMeanStd(S, T);
  let e = 0;
  for (let c = 0; c < 3; c++) {
    const [a, b] = stats(ms, c), [a0, b0] = stats(S, c);
    e = Math.max(e, Math.abs(a - a0), Math.abs(b - b0));
  }
  check('mean/std: output mean and std equal the target\'s', e < 1e-5, `max difference ${e.toExponential(2)}`);

  const c0 = mycdf([1, 1, 2, 3]);
  check('mycdf of [1 1 2 3]: CX [0 1 2 3], CY [0 .5 .75 1]',
    [0, 1, 2, 3].every((v, i) => c0.CX[i] === v) && [0, 0.5, 0.75, 1].every((v, i) => c0.CY[i] === v),
    `CX [${[...c0.CX]}], CY [${[...c0.CY]}]`);

  const hm = matchHistogram(S, T);
  let mono = true;
  for (let c = 0; c < 3; c++) {
    const idx = Array.from({ length: T.length / 3 }, (_, i) => i).sort((a, b) => T[3 * a + c] - T[3 * b + c]);
    for (let k = 1; k < idx.length; k++) if (hm[3 * idx[k] + c] < hm[3 * idx[k - 1] + c] - 1e-7) mono = false;
  }
  check('histogram: output is monotone in the input, per channel', mono);
  let qe = 0;
  for (let c = 0; c < 3; c++) {
    const a = Float64Array.from({ length: hm.length / 3 }, (_, i) => hm[3 * i + c]).sort();
    const b = Float64Array.from({ length: S.length / 3 }, (_, i) => S[3 * i + c]).sort();
    for (const q of [0.05, 0.25, 0.5, 0.75, 0.95]) qe = Math.max(qe, Math.abs(a[Math.floor(q * (a.length - 1))] - b[Math.floor(q * (b.length - 1))]));
  }
  check('histogram: output quantiles match the target\'s within 0.002', qe < 0.002, `max ${num(qe, 5)}`);

  // three exact colors (on the 20-level lattice, so quantization does not move them)
  const three = [[0, 0, 0], [1, 1, 1], [19 / 19, 0, 0]];
  const buf3 = new Float32Array(3 * 300);
  for (let i = 0; i < 300; i++) buf3.set(three[i % 3], 3 * i);
  const pal = chooseColors(buf3, 8);
  const found = three.every((c) => pal.some((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) < 1e-9));
  check('palette (chooseColorsVoronoi): finds each of three colors present', found && pal.length === 8, `${pal.length} colors`);

  const pic = fromRGBA(pictureRGBA(60, 40)), tgt = fromRGBA(pictureRGBA(60, 40, 0.37));
  const p1 = matchPalette(toSpace(tgt.data, 'rgb'), toSpace(pic.data, 'rgb'));
  const p2 = matchPalette(toSpace(tgt.data, 'rgb'), toSpace(pic.data, 'rgb'));
  check('palette mode is deterministic', p1.every((v, i) => v === p2[i]));

  // ---- covariance (MKL) ----
  const A = [[0.04, 0.01, -0.005], [0.01, 0.03, 0.002], [-0.005, 0.002, 0.02]];
  const { vals, vecs: V } = eigSym3(A);
  const back = [0, 1, 2].map((i) => [0, 1, 2].map((j) => V[i][0] * vals[0] * V[j][0] + V[i][1] * vals[1] * V[j][1] + V[i][2] * vals[2] * V[j][2]));
  const VtV = [0, 1, 2].map((i) => [0, 1, 2].map((j) => V[0][i] * V[0][j] + V[1][i] * V[1][j] + V[2][i] * V[2][j]));
  check('eigSym3: V D V^T rebuilds the matrix, V orthonormal', maxAbs(back, A) < 1e-12 &&
    maxAbs(VtV, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) < 1e-12, `error ${maxAbs(back, A).toExponential(2)}`);

  // T: strongly correlated channels; S: differently correlated, other mean
  const Tc = correlated(20000, 41, [0.4, 0.5, 0.3], [[0.1, 0, 0], [0.08, 0.04, 0], [0.02, -0.05, 0.03]]);
  const Sc = correlated(15000, 42, [0.6, 0.4, 0.5], [[0.05, 0, 0], [-0.03, 0.06, 0], [0.01, 0.02, 0.08]]);
  const mk = matchCovariance(Sc, Tc), cs = covariance(Sc), co = covariance(mk);
  const covErr = maxAbs(co.cov, cs.cov), meanErr = Math.max(...co.mean.map((v, i) => Math.abs(v - cs.mean[i])));
  check('covariance: output mean and full 3x3 covariance equal the target\'s', covErr < 1e-6 && meanErr < 1e-6,
    `covariance error ${covErr.toExponential(2)}, mean ${meanErr.toExponential(2)}`);
  const msCov = covariance(matchMeanStd(Sc, Tc)).cov;
  const offMs = Math.max(Math.abs(msCov[0][1] - cs.cov[0][1]), Math.abs(msCov[0][2] - cs.cov[0][2]), Math.abs(msCov[1][2] - cs.cov[1][2]));
  check('... which mean & spread does not (it misses the cross-channel terms)', offMs > 100 * covErr,
    `mean & spread off-diagonal error ${num(offMs, 5)}`);
  const same = matchCovariance(Tc, Tc);
  const idErr = Math.max(...same.map((v, i) => Math.abs(v - Tc[i])));
  check('covariance onto its own distribution is the identity', idErr < 1e-5, `max change ${idErr.toExponential(2)}`);
  const flat = new Float32Array(300).fill(0.5);
  check('covariance from a flat image stays finite', matchCovariance(Sc.subarray(0, 300), flat).every(Number.isFinite));

  // ---- lightness only ----
  const picL = toSpace(pic.data, 'lab'), tgtL = toSpace(tgt.data, 'lab');
  for (const mode of ['meanstd', 'hist']) {
    const out = matchLightness(tgtL, picL, mode);
    let kept = true;
    for (let p = 0; p < out.length; p += 3) if (out[p + 1] !== picL[p + 1] || out[p + 2] !== picL[p + 2]) kept = false;
    const [m1, s1] = stats(out, 0), [m0, s0] = stats(tgtL, 0);
    check(`lightness only (${mode}): a and b kept exactly; L takes the target's mean and spread`,
      kept && Math.abs(m1 - m0) < 1e-3 && Math.abs(s1 - s0) < 1e-3, `L mean ${num(m1, 4)} vs ${num(m0, 4)}`);
  }
  let refused = false;
  try { recolor(pic, tgt, { mode: 'palette', lightnessOnly: true }); } catch { refused = true; }
  check('lightness only refuses palette matching (it needs color)', refused);

  // ---- strength ----
  const full = recolor(pic, tgt, { mode: 'hist' }), halfR = recolor(pic, tgt, { mode: 'hist', strength: 0.5 });
  let he = 0;
  for (let i = 0; i < pic.data.length; i++) he = Math.max(he, Math.abs(halfR.data[i] - (pic.data[i] + full.data[i]) / 2));
  check('strength 0.5 is exactly halfway between the original and the full recolor', he < 1e-6, `max error ${he.toExponential(2)}`);
  check('strength 0 returns the original itself', recolor(pic, tgt, { mode: 'hist', strength: 0 }) === pic);

  for (const mode of ['meanstd', 'hist', 'mkl', 'palette']) {
    for (const space of ['rgb', 'lab']) {
      const out = recolor(pic, tgt, { mode, space });
      const ok = out.w === pic.w && out.data.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
      check(`recolor ${mode}/${space}: finite and in [0, 1]`, ok);
    }
  }
  check('recolor off returns the pieces image itself', recolor(pic, tgt, { mode: 'off' }) === pic);
}
