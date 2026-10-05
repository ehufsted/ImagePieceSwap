// Cutting freeform pieces out of a slab: where in the source each target piece
// fits best, at a fixed set of angles, without reusing source.
//
// unevenPatchesWithRotation.m searched by random perturbation. Its header notes
// the better way: convolution. For a piece (mask M, colors T) turned by theta
// and placed with its center over source pixel u, the difference is
//
//   SSD(u) = sum_v M(v) |S(u+v) - T(v)|^2
//          = corr(sum_c S_c^2, M) - 2 sum_c corr(S_c, M T_c) + sum M |T|^2
//
// so ONE pass of FFT correlations gives it at EVERY u at once, for that angle.
// The overlap with source already used is one more correlation, corr(U, M),
// and must be 0. FFTs of the source are made once; per angle the kernel needs
// 2 forward transforms (two real kernels packed into each complex one) and 2
// inverse (two real results packed into one), or 1 + 2 for a 1-channel compare.
//
// Geometry: pixel centers sit at (i + 0.5, j + 0.5). A piece's center c is its
// centroid snapped to a pixel center, and a placement maps target point p to
// source point q = (u + 0.5) + R(theta)(p - c), R the canvas rotation (y down).
// At theta = 0 that is an integer shift, so an unturned piece copies pixels
// exactly; at 90 degrees too.
//
// Coarse to fine (Placer): the FFT search runs on the source at half size, with
// kernels built at half scale from a 2x2-averaged target, and each coarse
// candidate is then refined at full search resolution by the DIRECT difference
// over a +-2 pixel window, off used source checked cell by cell. The FFTs are a
// quarter the size (and fit in cache): about 10x less work per angle.

import { fft2, nextPow2 } from './fft.js';

/** The fixed angles for a step in degrees (0, or 360 and up: no turning). */
export function angles(stepDeg) {
  if (!(stepDeg > 0) || stepDeg >= 360) return [0];
  const K = Math.max(1, Math.round(360 / stepDeg));
  return Array.from({ length: K }, (_, k) => (2 * Math.PI * k) / K);
}

/** Per label: pixel count, bounding box, and center (centroid snapped to a pixel center). */
export function regionInfo(labels, w, h, n) {
  const info = Array.from({ length: n }, () => ({ count: 0, sx: 0, sy: 0, x0: w, y0: h, x1: -1, y1: -1 }));
  for (let q = 0; q < w * h; q++) {
    const r = info[labels[q]], x = q % w, y = Math.floor(q / w);
    r.count++; r.sx += x; r.sy += y;
    if (x < r.x0) r.x0 = x; if (y < r.y0) r.y0 = y; if (x > r.x1) r.x1 = x; if (y > r.y1) r.y1 = y;
  }
  for (const r of info) {
    r.cx = Math.round(r.sx / Math.max(1, r.count)) + 0.5;
    r.cy = Math.round(r.sy / Math.max(1, r.count)) + 0.5;
  }
  return info;
}

/**
 * Piece L turned by theta, as a kernel on the source's pixel grid. Cell (kx, ky)
 * is the source offset v = (kx - ox, ky - oy) from u; it belongs to the piece
 * when the target pixel under c + R^-1 v is labelled L, and carries that pixel's
 * C channel values.
 */
export function buildKernel(labels, w, h, T, C, L, r, theta, scale = 1) {
  const co = Math.cos(theta), si = Math.sin(theta);
  let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
  for (const [x, y] of [[r.x0, r.y0], [r.x1 + 1, r.y0], [r.x0, r.y1 + 1], [r.x1 + 1, r.y1 + 1]]) {
    const dx = x - r.cx, dy = y - r.cy;
    const qx = (co * dx - si * dy) / scale, qy = (si * dx + co * dy) / scale;
    mnx = Math.min(mnx, qx); mxx = Math.max(mxx, qx); mny = Math.min(mny, qy); mxy = Math.max(mxy, qy);
  }
  const vx0 = Math.floor(mnx) - 1, vy0 = Math.floor(mny) - 1, vx1 = Math.ceil(mxx) + 1, vy1 = Math.ceil(mxy) + 1;
  const kw = vx1 - vx0 + 1, kh = vy1 - vy0 + 1;
  const mask = new Float32Array(kw * kh), vals = new Float32Array(kw * kh * C);
  let count = 0, sumT2 = 0;
  for (let ky = 0; ky < kh; ky++) {
    const vy = ky + vy0;
    for (let kx = 0; kx < kw; kx++) {
      const vx = (kx + vx0) * scale, svy = vy * scale;
      const px = r.cx + co * vx + si * svy, py = r.cy - si * vx + co * svy;
      const ix = Math.floor(px), iy = Math.floor(py);
      if (ix < 0 || iy < 0 || ix >= w || iy >= h || labels[iy * w + ix] !== L) continue;
      const k = ky * kw + kx;
      mask[k] = 1; count++;
      for (let c = 0; c < C; c++) { const t = T[C * (iy * w + ix) + c]; vals[k * C + c] = t; sumT2 += t * t; }
    }
  }
  return { theta, kw, kh, ox: -vx0, oy: -vy0, mask, vals, count, sumT2 };
}

export class SlabSearch {
  /** @param {Float32Array} S  source channels, interleaved C per pixel, sw*sh pixels */
  constructor(S, C, sw, sh) {
    Object.assign(this, { C, sw, sh });
    const N1 = nextPow2(sw), N2 = nextPow2(sh), N = N1 * N2;
    Object.assign(this, { N1, N2, N });
    const fwd = (fill) => {
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) re[y * N1 + x] = fill(y * sw + x);
      fft2(re, im, N1, N2);
      return { re, im };
    };
    this.FS = Array.from({ length: C }, (_, c) => fwd((q) => S[C * q + c]));
    this.FQ = fwd((q) => { let s = 0; for (let c = 0; c < C; c++) s += S[C * q + c] ** 2; return s; });
    this.FU = null;
    this.buf = Array.from({ length: 8 }, () => new Float64Array(N));
  }

  /** The source already used (1 = taken, already grown by any margin). */
  setUsed(U) {
    const { N1, N, sw, sh } = this;
    let any = false;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (U[y * sw + x]) { re[y * N1 + x] = 1; any = true; }
    if (!any) { this.FU = null; return; }
    fft2(re, im, N1, this.N2);
    this.FU = { re, im };
  }

  /**
   * The best placements over all the kernels (one per angle): local minima of
   * the per-pixel difference, at positions where the piece lies wholly inside
   * the source and off used source. Sorted best first, at most `keep`.
   * @returns {Array<{score:number, ux:number, uy:number, k:number}>} k indexes `kernels`
   */
  search(kernels, keep = 24) {
    const { N1, N2, N, C, sw, sh } = this;
    const [aRe, aIm, bRe, bIm, oRe, oIm, pRe, pIm] = this.buf;
    const top = [];
    const offer = (cand) => {
      if (top.length === keep && cand.score >= top[keep - 1].score) return;
      let i = top.length;
      top.push(cand);
      while (i > 0 && top[i - 1].score > cand.score) { top[i] = top[i - 1]; i--; }
      top[i] = cand;
      if (top.length > keep) top.pop();
    };
    kernels.forEach((K, kIndex) => {
      if (!K.count) return;
      const uxMin = K.ox, uxMax = sw - K.kw + K.ox, uyMin = K.oy, uyMax = sh - K.kh + K.oy;
      if (uxMin > uxMax || uyMin > uyMax) return;
      aRe.fill(0); aIm.fill(0);
      if (C === 3) { bRe.fill(0); bIm.fill(0); }
      for (let ky = 0; ky < K.kh; ky++) {
        const row = (((ky - K.oy) % N2) + N2) % N2 * N1;
        for (let kx = 0; kx < K.kw; kx++) {
          const k = ky * K.kw + kx;
          if (!K.mask[k]) continue;
          const idx = row + ((((kx - K.ox) % N1) + N1) % N1);
          aRe[idx] = 1; aIm[idx] = K.vals[k * C];
          if (C === 3) { bRe[idx] = K.vals[k * C + 1]; bIm[idx] = K.vals[k * C + 2]; }
        }
      }
      fft2(aRe, aIm, N1, N2);
      if (C === 3) fft2(bRe, bIm, N1, N2);
      const FQ = this.FQ, FS = this.FS, FU = this.FU;
      for (let ky = 0; ky < N2; ky++) {
        const nky = (N2 - ky) % N2;
        for (let kx = 0; kx < N1; kx++) {
          const i = ky * N1 + kx, j = nky * N1 + ((N1 - kx) % N1);
          // unpack: Z = F(x) + i F(y)  ->  F(x) = (Z + conj Zj)/2, F(y) = (Z - conj Zj)/(2i)
          const mR = (aRe[i] + aRe[j]) / 2, mI = (aIm[i] - aIm[j]) / 2;
          const t0R = (aIm[i] + aIm[j]) / 2, t0I = -(aRe[i] - aRe[j]) / 2;
          // P1 = FQ conj(FM), P2 = sum FS_c conj(FMT_c), P3 = FU conj(FM)
          const p1R = FQ.re[i] * mR + FQ.im[i] * mI, p1I = FQ.im[i] * mR - FQ.re[i] * mI;
          let p2R = FS[0].re[i] * t0R + FS[0].im[i] * t0I, p2I = FS[0].im[i] * t0R - FS[0].re[i] * t0I;
          if (C === 3) {
            const t1R = (bRe[i] + bRe[j]) / 2, t1I = (bIm[i] - bIm[j]) / 2;
            const t2R = (bIm[i] + bIm[j]) / 2, t2I = -(bRe[i] - bRe[j]) / 2;
            p2R += FS[1].re[i] * t1R + FS[1].im[i] * t1I + FS[2].re[i] * t2R + FS[2].im[i] * t2I;
            p2I += FS[1].im[i] * t1R - FS[1].re[i] * t1I + FS[2].im[i] * t2R - FS[2].re[i] * t2I;
          }
          oRe[i] = p1R - p2I; oIm[i] = p1I + p2R;   // P1 + i P2
          if (FU) { pRe[i] = FU.re[i] * mR + FU.im[i] * mI; pIm[i] = FU.im[i] * mR - FU.re[i] * mI; }
        }
      }
      fft2(oRe, oIm, N1, N2, true);   // re = corr(Q, M), im = sum corr(S_c, M T_c)
      if (FU) fft2(pRe, pIm, N1, N2, true);
      const score = (ux, uy) => {
        const i = uy * N1 + ux;
        return (oRe[i] - 2 * oIm[i] + K.sumT2) / K.count;
      };
      const free = (ux, uy) => !FU || pRe[uy * N1 + ux] < 0.5;
      for (let uy = uyMin; uy <= uyMax; uy++) {
        for (let ux = uxMin; ux <= uxMax; ux++) {
          if (!free(ux, uy)) continue;
          const s = score(ux, uy);
          if (top.length === keep && s >= top[keep - 1].score) continue;
          // a local minimum among valid neighbors, so the list holds distinct places
          let isMin = true;
          for (let dy = -1; dy <= 1 && isMin; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const x = ux + dx, y = uy + dy;
              if (x < uxMin || x > uxMax || y < uyMin || y > uyMax || !free(x, y)) continue;
              if (score(x, y) < s) { isMin = false; break; }
            }
          }
          if (isMin) offer({ score: Math.max(0, s), ux, uy, k: kIndex });
        }
      }
    });
    return top;
  }
}

/** Direct SSD of kernel K at source position u (for checking the FFT). */
export function directScore(S, C, sw, sh, K, ux, uy) {
  let s = 0;
  for (let ky = 0; ky < K.kh; ky++) {
    for (let kx = 0; kx < K.kw; kx++) {
      const k = ky * K.kw + kx;
      if (!K.mask[k]) continue;
      const x = ux + kx - K.ox, y = uy + ky - K.oy;
      if (x < 0 || y < 0 || x >= sw || y >= sh) return Infinity;
      for (let c = 0; c < C; c++) s += (S[C * (y * sw + x) + c] - K.vals[k * C + c]) ** 2;
    }
  }
  return s / K.count;
}

/** 2x2 area average of a C-channel raster (odd edges dropped). */
export function halve(S, C, w, h) {
  const w2 = Math.floor(w / 2), h2 = Math.floor(h / 2), out = new Float32Array(w2 * h2 * C);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) for (let c = 0; c < C; c++) {
    const a = (q) => S[C * q + c];
    const q = 2 * y * w + 2 * x;
    out[C * (y * w2 + x) + c] = (a(q) + a(q + 1) + a(q + w) + a(q + w + 1)) / 4;
  }
  return { S: out, w: w2, h: h2 };
}

/** Each pixel the mean of its 2x2 block starting at it (for kernels sampled at half scale). */
export function blur2(T, C, w, h) {
  const out = new Float32Array(T.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x1 = Math.min(w - 1, x + 1), y1 = Math.min(h - 1, y + 1);
    for (let c = 0; c < C; c++) {
      out[C * (y * w + x) + c] = (T[C * (y * w + x) + c] + T[C * (y * w + x1) + c] + T[C * (y1 * w + x) + c] + T[C * (y1 * w + x1) + c]) / 4;
    }
  }
  return out;
}

/** Candidate order everywhere: score, then kernel, then row, then column (what one SlabSearch gives). */
export const byScore = (a, b) => a.score - b.score || a.k - b.k || a.uy - b.uy || a.ux - b.ux;

/**
 * Merges candidate lists from searches over DISJOINT sets of kernels (k already
 * mapped back to the full list): the same as one search over all of them, since
 * each kernel's local minima do not depend on the others.
 */
export function mergeCandidates(lists, keep) {
  return lists.flat().sort(byScore).slice(0, keep);
}

/**
 * Placement search over the source: one level when the source is small, else
 * coarse (half size, FFT) then fine (direct, +-2 px). Keeps the used map.
 *
 * The FFT part can run elsewhere (the worker's pool of helpers): fftLevel() is
 * the raster it searches, fftUsed() the used map at that level, and refine()
 * turns its candidates into placements. search() does all of it here.
 */
export class Placer {
  constructor(S, C, sw, sh, { coarse = Math.min(sw, sh) >= 96 } = {}) {
    Object.assign(this, { S, C, sw, sh });
    this.used = new Uint8Array(sw * sh);
    if (coarse) {
      const h2 = halve(S, C, sw, sh);
      this.level = { S: h2.S, C, w: h2.w, h: h2.h, coarse: true };
      this.levelUsed = new Uint8Array(h2.w * h2.h);
    } else {
      this.level = { S, C, w: sw, h: sh, coarse: false };
      this.levelUsed = this.used;
    }
    this.local = null;
  }

  get coarse() { return this.level.coarse; }

  /** The raster the FFT search runs on. */
  fftLevel() { return this.level; }

  /** The used map at the FFT level. */
  fftUsed() { return this.levelUsed; }

  /** Direct difference of kernel K at u, or Infinity if it leaves the source or touches used source. */
  score(K, ux, uy) {
    const { S, C, sw, sh, used } = this;
    let s = 0;
    for (let ky = 0; ky < K.kh; ky++) {
      const y = uy + ky - K.oy;
      for (let kx = 0; kx < K.kw; kx++) {
        const k = ky * K.kw + kx;
        if (!K.mask[k]) continue;
        const x = ux + kx - K.ox;
        if (x < 0 || y < 0 || x >= sw || y >= sh) return Infinity;
        const q = y * sw + x;
        if (used[q]) return Infinity;
        for (let c = 0; c < C; c++) s += (S[C * q + c] - K.vals[k * C + c]) ** 2;
      }
    }
    return s / K.count;
  }

  /** How many FFT-level candidates to ask for, to end with `keep` placements. */
  fftKeep(keep) { return this.coarse ? 2 * keep : keep; }

  /** FFT-level candidates -> placements at search resolution, sorted, at most `keep`. */
  refine(kernels, fftCands, keep) {
    if (!this.coarse) return fftCands.slice(0, keep);
    const out = [], seen = new Set();
    for (const cand of fftCands) {
      const K = kernels[cand.k];
      let best = null;
      for (let uy = 2 * cand.uy - 2; uy <= 2 * cand.uy + 2; uy++) {
        for (let ux = 2 * cand.ux - 2; ux <= 2 * cand.ux + 2; ux++) {
          const s = this.score(K, ux, uy);
          if (s < Infinity && (!best || s < best.score)) best = { score: s, ux, uy, k: cand.k };
        }
      }
      if (!best) continue;
      const key = `${best.k},${best.ux},${best.uy}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(best);
    }
    return out.sort(byScore).slice(0, keep);
  }

  /**
   * Best placements, sorted, at most `keep`: {score, ux, uy, k} in full search
   * resolution, k indexing `kernels` (and `coarseKernels`, angle for angle).
   * All in this thread.
   */
  search(kernels, coarseKernels, keep = 24) {
    if (!this.local) {
      const L = this.level;
      this.local = new SlabSearch(L.S, L.C, L.w, L.h);
      this.local.setUsed(this.levelUsed);
    }
    const c = this.local.search(this.coarse ? coarseKernels : kernels, this.fftKeep(keep));
    return this.refine(kernels, c, keep);
  }

  /** Marks source as used (the caller grows it by any margin first). */
  setUsed(U) {
    this.used = U;
    if (this.coarse) {
      const { w, h } = this.level, used = this.levelUsed;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const q = 2 * y * this.sw + 2 * x;
        used[y * w + x] = U[q] || U[q + 1] || U[q + this.sw] || U[q + this.sw + 1] ? 1 : 0;
      }
    } else {
      this.levelUsed = U;
    }
    if (this.local) this.local.setUsed(this.levelUsed);
  }
}
