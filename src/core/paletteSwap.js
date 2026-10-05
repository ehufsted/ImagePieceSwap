// paletteSwap.m: move the pieces image's colors toward the target's, so that
// matching compares structure rather than overall color. The recolored copy is
// used ONLY for choosing pieces; the result is always built from the original
// pixels (photomosaicFn.m's im30 / imOpt0).
//
// Modes (methodNumber in the reference):
//   'meanstd'  per channel: shift and scale to the target's mean and std
//   'hist'     per channel: histogram matching through piecewise-linear CDFs
//              (mycdf.m + two interp1 calls)
//   'palette'  8-color palettes of both images (chooseColorsVoronoi.m), paired
//              by the Hungarian algorithm, and each pixel rebuilt as an
//              exponentially weighted blend of the target's palette, weighted by
//              its distance to the pieces' palette
//   'mkl'      (not in the reference) the linear Monge-Kantorovich transfer
//              (Pitie & Kokaram 2007): the mean AND the full 3x3 covariance, so
//              correlations between channels carry over too; the least-motion
//              linear map that does so
// Each in 'rgb' or unit 'lab'. (The reference's HSV option is left out.)
//
// Two options on top of any mode:
//   lightnessOnly  work in unit Lab on L alone; a and b are kept, so pieces are
//                  matched by tone whatever their colors. Mean & spread and
//                  histogram only: palette needs color, and covariance in one
//                  channel is just mean & spread.
//   strength       blend of the original (0) and the fully recolored copy (1),
//                  in encoded RGB

import { toSpace, fromSpace } from './color.js';
import { hungarian } from './assign.js';

export const MODES = ['off', 'meanstd', 'hist', 'mkl', 'palette'];

/**
 * @param {{w,h,data}} pieces     image whose colors move (sRGB raster)
 * @param {{w,h,data}} reference  image whose colors they move toward
 * @param {{mode?:string, space?:string, lightnessOnly?:boolean, strength?:number}} opts
 * @returns a new raster (or `pieces` itself when mode is 'off' or strength 0)
 */
export function recolor(pieces, reference, { mode = 'off', space = 'rgb', lightnessOnly = false, strength = 1 } = {}) {
  const k = Math.min(1, Math.max(0, strength ?? 1));
  if (!mode || mode === 'off' || k === 0) return pieces;
  if (lightnessOnly) space = 'lab';
  const T = toSpace(pieces.data, space);
  const S = toSpace(reference.data, space);
  let out;
  if (lightnessOnly) out = matchLightness(S, T, mode);
  else if (mode === 'meanstd') out = matchMeanStd(S, T);
  else if (mode === 'hist') out = matchHistogram(S, T);
  else if (mode === 'mkl') out = matchCovariance(S, T);
  else if (mode === 'palette') out = matchPalette(S, T);
  else throw new Error(`unknown color match mode: ${mode}`);
  const data = fromSpace(out, space);
  if (k < 1) for (let i = 0; i < data.length; i++) data[i] = (1 - k) * pieces.data[i] + k * data[i];
  return { w: pieces.w, h: pieces.h, data };
}

/** Unit-Lab buffers: L matched by `mode` ('meanstd' | 'hist'; 'mkl' is 'meanstd' in one channel), a and b kept. */
export function matchLightness(S, T, mode) {
  if (mode === 'palette') throw new Error('palette matching needs color: not available with lightness only');
  const out = mode === 'hist' ? matchHistogram(S, T) : matchMeanStd(S, T);
  for (let p = 0; p < T.length; p += 3) { out[p + 1] = T[p + 1]; out[p + 2] = T[p + 2]; }
  return out;
}

/** Mean and 3x3 covariance (population) of a buffer of triples. */
export function covariance(buf) {
  const n = buf.length / 3, m = [0, 0, 0];
  for (let p = 0; p < buf.length; p += 3) { m[0] += buf[p]; m[1] += buf[p + 1]; m[2] += buf[p + 2]; }
  m[0] /= n; m[1] /= n; m[2] /= n;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let p = 0; p < buf.length; p += 3) {
    const d = [buf[p] - m[0], buf[p + 1] - m[1], buf[p + 2] - m[2]];
    for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) C[i][j] += d[i] * d[j];
  }
  for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) { C[i][j] /= n; C[j][i] = C[i][j]; }
  return { mean: m, cov: C };
}

const mul3 = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));

/** Eigen-decomposition of a symmetric 3x3 matrix by cyclic Jacobi: {vals, vecs (columns)}. */
export function eigSym3(A) {
  const a = A.map((r) => r.slice());
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2;
    if (off < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { // a = J^T a J
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = V[k][p], vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
      }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], vecs: V };
}

/** f applied to a symmetric matrix's eigenvalues: V f(D) V^T. */
function symFn(A, f) {
  const { vals, vecs: V } = eigSym3(A);
  const F = vals.map(f);
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => V[i][0] * F[0] * V[j][0] + V[i][1] * F[1] * V[j][1] + V[i][2] * F[2] * V[j][2]));
}

/**
 * The MKL map from T's distribution to S's: x -> M (x - mT) + mS with
 * M = Ct^-1/2 (Ct^1/2 Cs Ct^1/2)^1/2 Ct^-1/2. It sends T's covariance exactly to
 * S's, and is the linear map that moves colors least doing so. A flat channel
 * (zero variance) is floored rather than inverted.
 */
export function mklMatrix(Ct, Cs) {
  const EPS = 1e-10;
  const half = symFn(Ct, (v) => Math.sqrt(Math.max(v, EPS)));
  const ihalf = symFn(Ct, (v) => 1 / Math.sqrt(Math.max(v, EPS)));
  const mid = symFn(mul3(mul3(half, Cs), half), (v) => Math.sqrt(Math.max(v, 0)));
  return mul3(mul3(ihalf, mid), ihalf);
}

export function matchCovariance(S, T) {
  const s = covariance(S), t = covariance(T);
  const M = mklMatrix(t.cov, s.cov);
  const out = new Float32Array(T.length);
  for (let p = 0; p < T.length; p += 3) {
    const d0 = T[p] - t.mean[0], d1 = T[p + 1] - t.mean[1], d2 = T[p + 2] - t.mean[2];
    for (let i = 0; i < 3; i++) out[p + i] = M[i][0] * d0 + M[i][1] * d1 + M[i][2] * d2 + s.mean[i];
  }
  return out;
}

function channel(buf, c) {
  const n = buf.length / 3, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf[3 * i + c];
  return out;
}

function meanStd(x) {
  let m = 0;
  for (let i = 0; i < x.length; i++) m += x[i];
  m /= x.length;
  let v = 0;
  for (let i = 0; i < x.length; i++) v += (x[i] - m) ** 2;
  return [m, Math.sqrt(v / x.length)];
}

export function matchMeanStd(S, T) {
  const out = new Float32Array(T.length);
  for (let c = 0; c < 3; c++) {
    const [mt, st] = meanStd(channel(T, c));
    const [ms, ss] = meanStd(channel(S, c));
    for (let p = c; p < T.length; p += 3) out[p] = st > 0 ? ((T[p] - mt) / st) * ss + ms : ms;
  }
  return out;
}

/** mycdf.m: the distinct values and the fraction at or below each, with a point at 0 below the lowest. */
export function mycdf(x) {
  const s = Float64Array.from(x).sort();
  const n = s.length, CX = [], CY = [];
  for (let i = 0; i < n; i++) {
    if (i === n - 1 || s[i + 1] !== s[i]) { CX.push(s[i]); CY.push((i + 1) / n); }
  }
  CX.unshift(CX.length > 1 ? 2 * CX[0] - CX[1] : CX[0] - 0.1);
  CY.unshift(0);
  return { CX: Float64Array.from(CX), CY: Float64Array.from(CY) };
}

/** interp1(X, Y, x), X strictly increasing; held at the ends. */
function interp(X, Y, x) {
  if (x <= X[0]) return Y[0];
  const last = X.length - 1;
  if (x >= X[last]) return Y[last];
  let lo = 0, hi = last;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (X[m] <= x) lo = m; else hi = m; }
  return Y[lo] + ((x - X[lo]) / (X[hi] - X[lo])) * (Y[hi] - Y[lo]);
}

export function matchHistogram(S, T) {
  const out = new Float32Array(T.length);
  for (let c = 0; c < 3; c++) {
    const t = mycdf(channel(T, c)), s = mycdf(channel(S, c));
    for (let p = c; p < T.length; p += 3) out[p] = interp(s.CY, s.CX, interp(t.CX, t.CY, T[p]));
  }
  return out;
}

/**
 * chooseColorsVoronoi.m: nColors representative colors of a buffer whose values
 * lie in [0, 1]. A nPerDim^3 histogram; farthest-point seeding from the mean
 * color over occupied bins; then up to maxIter weighted Lloyd passes over the
 * bins. Deterministic (the reference's rand() draws are all overwritten). The
 * reference first halves the image; this uses every pixel, which changes only
 * the counts' scale.
 */
export function chooseColors(buf, nColors = 8, nPerDim = 20, maxIter = 20) {
  const N = nPerDim, NN = N * N, nb = N * N * N;
  const Ct = new Float64Array(nb);
  const mean = [0, 0, 0];
  const n = buf.length / 3;
  const q = (v) => Math.round(Math.min(1, Math.max(0, v)) * (N - 1));
  for (let p = 0; p < buf.length; p += 3) {
    Ct[q(buf[p]) + N * q(buf[p + 1]) + NN * q(buf[p + 2])]++;
    for (let c = 0; c < 3; c++) mean[c] += Math.min(1, Math.max(0, buf[p + c])) / n;
  }
  const v = [mean.map((m) => m * (N - 1))];
  const d2 = new Float64Array(nb).fill(Infinity);
  for (let i = 1; i < nColors; i++) {
    const [vr, vg, vb] = v[i - 1];
    let best = -1, bestI = 0;
    for (let k = 0; k < nb; k++) {
      const r = k % N, g = Math.floor(k / N) % N, b = Math.floor(k / NN);
      const e = (r - vr) ** 2 + (g - vg) ** 2 + (b - vb) ** 2;
      if (e < d2[k]) d2[k] = e;
      const score = Ct[k] > 0 ? d2[k] : 0;
      if (score > best) { best = score; bestI = k; }
    }
    v.push([bestI % N, Math.floor(bestI / N) % N, Math.floor(bestI / NN)]);
  }
  const occupied = [];
  for (let k = 0; k < nb; k++) if (Ct[k] > 0) occupied.push(k);
  let prev = null;
  for (let it = 0; it < maxIter - 1; it++) {
    const lab = new Int32Array(occupied.length);
    const acc = v.map(() => [0, 0, 0, 0]);
    occupied.forEach((k, o) => {
      const r = k % N, g = Math.floor(k / N) % N, b = Math.floor(k / NN);
      let bj = 0, bd = Infinity;
      for (let j = 0; j < v.length; j++) {
        const e = (r - v[j][0]) ** 2 + (g - v[j][1]) ** 2 + (b - v[j][2]) ** 2;
        if (e < bd) { bd = e; bj = j; }
      }
      lab[o] = bj;
      const a = acc[bj], w = Ct[k];
      a[0] += w * r; a[1] += w * g; a[2] += w * b; a[3] += w;
    });
    if (prev && lab.every((l, o) => l === prev[o])) break;
    prev = lab;
    acc.forEach((a, j) => { if (a[3] > 0) v[j] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
  }
  return v.map((c) => c.map((x) => x / (N - 1)));
}

export function matchPalette(S, T, nCols = 8) {
  const cols = chooseColors(S, nCols), colt = chooseColors(T, nCols);
  const W = new Float64Array(nCols * nCols);
  for (let i = 0; i < nCols; i++) {
    for (let j = 0; j < nCols; j++) {
      W[i * nCols + j] = (cols[i][0] - colt[j][0]) ** 2 + (cols[i][1] - colt[j][1]) ** 2 + (cols[i][2] - colt[j][2]) ** 2;
    }
  }
  // munkres(W): row i (a target color) gets column assignment[i] (a pieces color)
  const colRow = hungarian(W, nCols);
  const assignment = new Int32Array(nCols);
  for (let j = 0; j < nCols; j++) assignment[colRow[j]] = j;
  const colt2 = Array.from(assignment, (j) => colt[j]);
  // every color takes part (nWts = nCols), so dScale is the mean pair distance / 4
  let dScale = 0;
  for (let i = 0; i < nCols; i++) dScale += Math.sqrt(W[i * nCols + assignment[i]]) / nCols;
  dScale = Math.max(1e-6, dScale / 4);
  const out = new Float32Array(T.length);
  const dist = new Float64Array(nCols);
  for (let p = 0; p < T.length; p += 3) {
    let dmin = Infinity;
    for (let i = 0; i < nCols; i++) {
      dist[i] = Math.hypot(T[p] - colt2[i][0], T[p + 1] - colt2[i][1], T[p + 2] - colt2[i][2]);
      if (dist[i] < dmin) dmin = dist[i];
    }
    let sw = 0, r = 0, g = 0, b = 0;
    for (let i = 0; i < nCols; i++) {
      // shifting by dmin cancels in the normalization, and keeps exp from underflowing
      const w = Math.exp(-(dist[i] - dmin) / dScale);
      sw += w; r += w * cols[i][0]; g += w * cols[i][1]; b += w * cols[i][2];
    }
    out[p] = r / sw; out[p + 1] = g / sw; out[p + 2] = b / sw;
  }
  return out;
}
