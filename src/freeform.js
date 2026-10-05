// Freeform pieces cut from an oversized source (unevenPatchesWithRotation.m).
//
//   sizes     a work resolution for the search (target `searchWidth` px wide)
//             and f, the whole-number factor up to the output. The source has
//             `sourceScale` times the target's AREA (keeping its own shape), at
//             the SAME pixel scale, so pieces are cut at the size they are
//             placed. By area, not width: a tall source scaled by width got far
//             more material than a wide one (7.6x the area for the Mona Lisa
//             under Starry Night at "2x").
//   segment   the target split into pieces (core/segment.js), made at least
//             the minimum width everywhere, numbered from the middle out, which
//             is also the order they are placed in
//   recolor   a copy of the source moved toward the target's colors, for the
//             search only (as in grid mode)
//   place     each piece in turn: the FFT search (core/slab.js; coarse to fine
//             when the source is large) ranks positions at every allowed angle,
//             off source already used; each candidate is
//             then checked at FULL resolution against a keep-out map (source
//             used, grown by the kerf), and the first that passes is taken
//   improve   the worst-fitting pieces, each lifted to its best spot ignoring
//             the others; whatever was in the way (up to 3 pieces) is lifted and
//             placed again; the move is kept only if their total difference falls
//   assemble  every output pixel read from the original source through its
//             piece's placement (bilinear; exact for unturned pieces)
//   outlines  each piece's outline traced at full size: as it sits in the target,
//             and grown by half the kerf for the cut sheet
//
// No piece's source is closer than the kerf to another's, by construction (the
// full-resolution check). tests/freeform.js checks it independently.
//
// The chain is a generator that YIELDS each FFT search, so it runs the same in
// this thread (runFreeform, which the harness uses) and with the searches spread
// over a pool of workers (runFreeformAsync, which the app's worker uses): the
// pool splits the angles, and merging its lists gives exactly the one list.

import { fromRGBA, toRGBA, resize, makeRaster } from './core/raster.js';
import { rgbToLab, toSpace, UNIT_LAB_DE } from './core/color.js';
import { recolor } from './core/paletteSwap.js';
import { segment, upsampleLabels, enforceMinWidth } from './core/segment.js';
import { angles, regionInfo, buildKernel, Placer, blur2, SlabSearch } from './core/slab.js';
import { edt } from './core/edt.js';
import { traceLoops, simplifyLoop } from './core/contour.js';
import { pieceSSIMCost } from './core/metric.js';

export const FREEFORM_DEFAULTS = {
  pieces: 60,
  follow: 0.5,        // 0 compact, 1 follows the target's edges
  smooth: 1,          // outline smoothing, work pixels
  searchWidth: 120,   // work resolution of the search, target pixels across
  sourceScale: 4,     // source area / target area, at the same pixel scale
  angleStep: 15,      // degrees; 0 = no turning
  minWidth: 0,        // mm at the print width: no part of a piece narrower (0 = off)
  refine: 0,          // improvement passes: lift the worst pieces into better spots
};

/** Work and output sizes. */
export function freeformSizes(tgtW, tgtH, srcW, srcH, s) {
  const F = { ...FREEFORM_DEFAULTS, ...(s.freeform || {}) };
  const f = Math.max(1, Math.round(s.outWidth / F.searchWidth));
  const w = Math.max(8, Math.round(s.outWidth / f)), h = Math.max(8, Math.round((w * tgtH) / tgtW));
  const sw = Math.max(8, Math.round(Math.sqrt((F.sourceScale * w * h * srcW) / srcH))), sh = Math.max(8, Math.round((sw * srcH) / srcW));
  return { F, f, w, h, W: w * f, H: h * f, sw, sh, SW: sw * f, SH: sh * f };
}

function compareChannels(data, mode) {
  if (mode === 'rgb') return { C: 3, d: data };
  const lab = toSpace(data, 'lab');
  if (mode === 'lab') return { C: 3, d: lab };
  const L = new Float32Array(lab.length / 3);
  for (let i = 0; i < L.length; i++) L[i] = lab[3 * i];
  return { C: 1, d: L };
}

/** Bilinear read of an RGB raster at continuous pixel coordinates (centers at +0.5), clamped. */
function sample(im, x, y, out, o) {
  const fx = x - 0.5, fy = y - 0.5;
  const x0 = Math.max(0, Math.min(im.w - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(im.h - 1, Math.floor(fy)));
  const x1 = Math.min(im.w - 1, x0 + 1), y1 = Math.min(im.h - 1, y0 + 1);
  const tx = Math.min(1, Math.max(0, fx - x0)), ty = Math.min(1, Math.max(0, fy - y0));
  for (let c = 0; c < 3; c++) {
    const a = im.data[3 * (y0 * im.w + x0) + c], b = im.data[3 * (y0 * im.w + x1) + c];
    const d = im.data[3 * (y1 * im.w + x0) + c], e = im.data[3 * (y1 * im.w + x1) + c];
    out[o + c] = (1 - ty) * ((1 - tx) * a + tx * b) + ty * ((1 - tx) * d + tx * e);
  }
}

/**
 * The source pixels a placement takes, at full resolution: every source pixel
 * whose center maps back into piece L. Null if any of it falls off the source.
 */
export function footprint(labels, W, H, L, box, P, SW, SH) {
  const co = Math.cos(P.theta), si = Math.sin(P.theta);
  let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity;
  for (const [x, y] of [[box.x0, box.y0], [box.x1 + 1, box.y0], [box.x0, box.y1 + 1], [box.x1 + 1, box.y1 + 1]]) {
    const dx = x - P.cx, dy = y - P.cy;
    const qx = P.ux + co * dx - si * dy, qy = P.uy + si * dx + co * dy;
    mnx = Math.min(mnx, qx); mxx = Math.max(mxx, qx); mny = Math.min(mny, qy); mxy = Math.max(mxy, qy);
  }
  const qx0 = Math.floor(mnx) - 1, qy0 = Math.floor(mny) - 1, qx1 = Math.ceil(mxx) + 1, qy1 = Math.ceil(mxy) + 1;
  const px = [];
  for (let qy = qy0; qy <= qy1; qy++) {
    for (let qx = qx0; qx <= qx1; qx++) {
      const dx = qx + 0.5 - P.ux, dy = qy + 0.5 - P.uy;
      const ix = Math.floor(P.cx + co * dx + si * dy), iy = Math.floor(P.cy - si * dx + co * dy);
      if (ix < 0 || iy < 0 || ix >= W || iy >= H || labels[iy * W + ix] !== L) continue;
      if (qx < 0 || qy < 0 || qx >= SW || qy >= SH) return null;
      px.push(qy * SW + qx);
    }
  }
  return px;
}

/** Marks a footprint as kept out, and everything within r of it. */
function stamp(keep, SW, SH, fp, r) {
  for (const q of fp) keep[q] = 1;
  if (!(r > 0)) return;
  const R = Math.ceil(r), r2 = r * r;
  const inFp = new Set(fp);
  for (const q of fp) {
    const x = q % SW, y = Math.floor(q / SW);
    // only boundary pixels need the disc
    if (inFp.has(q - 1) && inFp.has(q + 1) && inFp.has(q - SW) && inFp.has(q + SW)) continue;
    for (let dy = -R; dy <= R; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= SH) continue;
      for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= SW || dx * dx + dy * dy > r2) continue;
        keep[yy * SW + xx] = 1;
      }
    }
  }
}

/** Outline loops of piece L at full size: level 0 is its edge, level d is d outside it. */
function outlines(labels, W, H, L, box, levels) {
  const pad = Math.ceil(Math.max(...levels)) + 2;
  const x0 = box.x0 - pad, y0 = box.y0 - pad, bw = box.x1 - box.x0 + 1 + 2 * pad, bh = box.y1 - box.y0 + 1 + 2 * pad;
  const inside = new Uint8Array(bw * bh), outside = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const X = x + x0, Y = y + y0;
      const on = X >= 0 && Y >= 0 && X < W && Y < H && labels[Y * W + X] === L;
      inside[y * bw + x] = on ? 1 : 0; outside[y * bw + x] = on ? 0 : 1;
    }
  }
  const dIn = edt(inside, bw, bh), dOut = edt(outside, bw, bh);
  // signed distance from the pixel-edge boundary: +outside, -inside
  const sd = new Float32Array(bw * bh);
  for (let i = 0; i < sd.length; i++) sd[i] = inside[i] ? -(dOut[i] - 0.5) : dIn[i] - 0.5;
  return levels.map((lv) => traceLoops(sd, bw, bh, lv).map((lp) => {
    const s = simplifyLoop(lp.xs, lp.ys, 0.5);
    return { xs: s.xs.map((v) => v + x0), ys: s.ys.map((v) => v + y0) };
  }));
}

/**
 * The whole freeform chain as a generator: every FFT search is YIELDED as a
 * request, so a driver can answer it here (runFreeform) or across a pool of
 * workers (runFreeformAsync). Requests:
 *   {type: 'init', S, C, w, h}    the raster the FFT searches (once)
 *   {type: 'used', used}          its used map changed
 *   {type: 'search', kernels, keep} -> candidates (core/slab.js SlabSearch.search)
 */
export function* freeformSteps(srcRGBA, tgtRGBA, s, onProgress = () => {}) {
  const timing = {};
  let t0 = performance.now();
  const lap = (name) => { const t = performance.now(); timing[name] = (timing[name] || 0) + t - t0; t0 = t; };
  onProgress('fitting');
  const src = fromRGBA(srcRGBA), tgt = fromRGBA(tgtRGBA);
  const Z = freeformSizes(tgt.w, tgt.h, src.w, src.h, s);
  const { F, f, w, h, W, H, sw, sh, SW, SH } = Z;
  const tgtWork = resize(tgt, w, h), tgtOut = resize(tgt, W, H);
  const srcWork = resize(src, sw, sh), srcOut = resize(src, SW, SH);
  const printMm = s.printMm || 200;
  const mmPx = W / printMm;                                 // output pixels per mm
  lap('fit');

  onProgress('splitting the target');
  const lab = new Float32Array(w * h * 3);
  for (let p = 0; p < lab.length; p += 3) lab.set(rgbToLab(tgtWork.data[p], tgtWork.data[p + 1], tgtWork.data[p + 2]), p);
  const seg = segment(lab, w, h, { n: F.pieces, follow: F.follow, smooth: F.smooth });
  let full = upsampleLabels(seg.labels, w, h, seg.n, f), n = seg.n;
  const notes = [];
  const minW = (F.minWidth || 0) * mmPx;
  let thinLeft = 0;
  if (minW > 0) {
    onProgress('enforcing the minimum width');
    const mw = enforceMinWidth(full, W, H, n, minW, Math.floor((0.2 * W * H) / Math.max(1, F.pieces)));
    full = mw.labels; n = mw.n; thinLeft = mw.remaining;
    if (thinLeft) notes.push(`${thinLeft} px of pieces stay narrower than the minimum width (small nooks where pieces meet the image's edge).`);
  }
  // number from the middle out (also the placement order)
  const box0 = regionInfo(full, W, H, n);
  const order = box0.map((_, i) => i).sort((a, b) =>
    ((box0[a].sx / box0[a].count - W / 2) ** 2 + (box0[a].sy / box0[a].count - H / 2) ** 2) -
    ((box0[b].sx / box0[b].count - W / 2) ** 2 + (box0[b].sy / box0[b].count - H / 2) ** 2) || a - b);
  const rank = new Int32Array(n);
  order.forEach((L, k) => { rank[L] = k; });
  full = full.map((L) => rank[L]);
  // the work labels the search uses: the full labels read at each work pixel's center
  const labels = new Int32Array(w * h);
  const mid = Math.floor(f / 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) labels[y * w + x] = full[(y * f + mid) * W + x * f + mid];
  const info = regionInfo(labels, w, h, n);
  const boxes = regionInfo(full, W, H, n);
  lap('segment');

  onProgress('matching colors');
  const matchSrc = recolor(srcWork, tgtWork, s.colorMatch);
  const T = compareChannels(tgtWork.data, s.compare), Sc = compareChannels(matchSrc.data, s.compare);
  const C = T.C;
  const placer = new Placer(Sc.d, C, sw, sh);
  const T2 = placer.coarse ? blur2(T.d, C, w, h) : null;
  const L0 = placer.fftLevel();
  yield { type: 'init', S: L0.S, C, w: L0.w, h: L0.h };
  lap('prepare');

  const angs = angles(F.angleStep);
  const kerfPx = (s.kerf || 0) * mmPx;                    // output (and source) pixels
  const rWork = kerfPx / f + 1;                            // margin for the work-level search only
  const kernelsOf = (L) => {
    const ks = angs.map((th) => buildKernel(labels, w, h, T.d, C, L, info[L], th));
    return { ks, cks: placer.coarse ? angs.map((th) => buildKernel(labels, w, h, T2, C, L, info[L], th, 2)) : null };
  };
  const scale = s.compare === 'rgb' ? 255 : UNIT_LAB_DE;
  const placed = new Array(n).fill(null);   // {P, fp, K, ux, uy, score}
  let tried = 0;

  // the used maps: `keep` at full size (source taken, grown by the kerf), `usedW`
  // at work size (grown by the margin) for the search
  let keep = new Uint8Array(SW * SH), usedW = new Uint8Array(sw * sh);
  const R = Math.ceil(rWork), r2 = rWork * rWork;
  const mark = (pl) => {
    stamp(keep, SW, SH, pl.fp, kerfPx);
    const K = pl.K;
    for (let ky = 0; ky < K.kh; ky++) {
      for (let kx = 0; kx < K.kw; kx++) {
        if (!K.mask[ky * K.kw + kx]) continue;
        const x = pl.ux + kx - K.ox, y = pl.uy + ky - K.oy;
        for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < sw && yy < sh && dx * dx + dy * dy <= r2) usedW[yy * sw + xx] = 1;
        }
      }
    }
  };
  function* pushUsed() {
    placer.setUsed(usedW);
    yield { type: 'used', used: placer.fftUsed() };
  }
  /** Both maps from scratch, from the pieces placed now (after lifting some). */
  function* rebuild() {
    keep = new Uint8Array(SW * SH); usedW = new Uint8Array(sw * sh);
    for (const pl of placed) if (pl) mark(pl);
    yield* pushUsed();
  }

  /**
   * Candidates for piece L against the current used maps (refined to search
   * resolution). With SSIM, the FFT's SSD ranking only shortlists (twice as
   * many), and SSIM, computed directly, chooses: score becomes 1 - SSIM.
   */
  const ssim = s.metric === 'ssim';
  function* candidates(L, kk, keepN) {
    const want = ssim ? 2 * keepN : keepN;
    const fft = yield { type: 'search', kernels: placer.coarse ? kk.cks : kk.ks, keep: placer.fftKeep(want) };
    const cands = placer.refine(kk.ks, fft, want);
    if (!ssim) return cands;
    for (const c of cands) { c.ssd = c.score; c.score = pieceSSIMCost(Sc.d, C, sw, kk.ks[c.k], c.ux, c.uy); }
    return cands.sort((a, b) => a.score - b.score || a.k - b.k || a.uy - b.uy || a.ux - b.ux).slice(0, keepN);
  }

  /** The first candidate that passes the full-resolution check, or null. */
  function firstValid(L, kk, cands) {
    const r = info[L];
    for (const cand of cands) {
      const theta = kk.ks[cand.k].theta;
      const P = { theta, cx: f * r.cx, cy: f * r.cy, ux: f * (cand.ux + 0.5), uy: f * (cand.uy + 0.5) };
      tried++;
      const fp = footprint(full, W, H, L, boxes[L], P, SW, SH);
      if (!fp || fp.some((q) => keep[q])) continue;
      return { P, fp, K: kk.ks[cand.k], ux: cand.ux, uy: cand.uy, score: cand.score, count: kk.ks[cand.k].count };
    }
    return null;
  }

  /** Places piece L against the current maps (and updates them). */
  function* placeOne(L, kk = kernelsOf(L)) {
    for (const keepN of [24, 240]) {
      const cands = yield* candidates(L, kk, keepN);
      const pl = firstValid(L, kk, cands);
      if (pl) {
        placed[L] = pl;
        mark(pl);
        yield* pushUsed();
        return true;
      }
    }
    return false;
  }

  for (let L = 0; L < n; L++) {
    onProgress(`placing pieces ${L + 1}/${n}`);
    yield* placeOne(L);
  }
  lap('place');

  // ---- improve: lift the worst pieces into their best spots, and re-place what was in the way
  const cost = (pl) => pl.score * pl.count;
  const refineStats = { passes: F.refine || 0, tried: 0, accepted: 0, before: 0, after: 0 };
  refineStats.before = placed.reduce((a, pl) => a + (pl ? cost(pl) : 0), 0);
  for (let pass = 0; pass < (F.refine || 0); pass++) {
    const worst = placed.map((pl, L) => [pl ? pl.score : -1, L]).filter(([sc]) => sc >= 0)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, Math.max(1, Math.ceil(0.15 * n))).map(([, L]) => L);
    for (const Wp of worst) {
      onProgress(`improving: piece ${Wp + 1} (pass ${pass + 1})`);
      const old = placed[Wp];
      if (!old) continue;
      const kk = kernelsOf(Wp);
      // its best spots with nothing else in the way
      const saved = placed.slice();
      placed.fill(null);
      yield* rebuild();
      const ideal = (yield* candidates(Wp, kk, 6)).filter((c) => c.score * kk.ks[c.k].count < 0.95 * cost(old));
      placed.splice(0, n, ...saved);
      yield* rebuild();
      for (const cand of ideal.slice(0, 3)) {
        const r = info[Wp];
        const P = { theta: kk.ks[cand.k].theta, cx: f * r.cx, cy: f * r.cy, ux: f * (cand.ux + 0.5), uy: f * (cand.uy + 0.5) };
        const fp = footprint(full, W, H, Wp, boxes[Wp], P, SW, SH);
        if (!fp) continue;
        // who is in the way: pieces whose source (grown by the kerf) the new spot touches
        const blockers = new Set();
        const fpSet = new Set(fp);
        for (let L = 0; L < n; L++) {
          if (L === Wp || !placed[L]) continue;
          for (const q of placed[L].fp) { if (fpSet.has(q)) { blockers.add(L); break; } }
        }
        if (kerfPx > 0) {
          // also those within a kerf of it
          const near = new Uint8Array(SW * SH);
          stamp(near, SW, SH, fp, kerfPx);
          for (let L = 0; L < n; L++) {
            if (L === Wp || !placed[L] || blockers.has(L)) continue;
            for (const q of placed[L].fp) { if (near[q]) { blockers.add(L); break; } }
          }
        }
        if (blockers.size > 3) continue;
        refineStats.tried++;
        const before = cost(old) + [...blockers].reduce((a, L) => a + cost(placed[L]), 0);
        const backup = placed.slice();
        // lift them, put Wp in its spot, re-place the others
        placed[Wp] = null;
        for (const L of blockers) placed[L] = null;
        yield* rebuild();
        if (fp.some((q) => keep[q])) { placed.splice(0, n, ...backup); yield* rebuild(); continue; }
        placed[Wp] = { P, fp, K: kk.ks[cand.k], ux: cand.ux, uy: cand.uy, score: cand.score, count: kk.ks[cand.k].count };
        mark(placed[Wp]);
        yield* pushUsed();
        let ok = true;
        for (const L of [...blockers].sort((a, b) => a - b)) {
          if (!(yield* placeOne(L))) { ok = false; break; }
        }
        const after = ok ? cost(placed[Wp]) + [...blockers].reduce((a, L) => a + cost(placed[L]), 0) : Infinity;
        if (ok && after < before - 1e-9) { refineStats.accepted++; break; }
        placed.splice(0, n, ...backup);
        yield* rebuild();
      }
    }
  }
  refineStats.after = placed.reduce((a, pl) => a + (pl ? cost(pl) : 0), 0);
  lap('improve');

  onProgress('assembling');
  const owner = new Int32Array(SW * SH).fill(-1);
  const pieces = [];
  for (let L = 0; L < n; L++) {
    const pl = placed[L], b = boxes[L];
    const piece = {
      id: L, label: L + 1, placed: !!pl,
      c: [f * info[L].cx, f * info[L].cy], bbox: [b.x0, b.y0, b.x1, b.y1], area: b.count,
      u: null, theta: 0, turnDeg: 0, error: 0, cost: 0,
    };
    if (pl) {
      for (const q of pl.fp) owner[q] = L;
      Object.assign(piece, {
        u: [pl.P.ux, pl.P.uy], theta: pl.P.theta,
        turnDeg: Math.round((((pl.P.theta * 180) / Math.PI) % 360 + 360) % 360 * 1000) / 1000,
        cost: pl.score, error: ssim ? pl.score : Math.sqrt(pl.score / C) * scale,
      });
    }
    pieces.push(piece);
  }
  const result = makeRaster(W, H);
  const tmp = [0, 0, 0];
  for (const p of pieces) {
    if (!p.placed) continue;
    const co = Math.cos(p.theta), si = Math.sin(p.theta);
    const [bx0, by0, bx1, by1] = p.bbox;
    for (let Y = by0; Y <= by1; Y++) {
      for (let X = bx0; X <= bx1; X++) {
        if (full[Y * W + X] !== p.id) continue;
        const dx = X + 0.5 - p.c[0], dy = Y + 0.5 - p.c[1];
        sample(srcOut, p.u[0] + co * dx - si * dy, p.u[1] + si * dx + co * dy, tmp, 0);
        result.data.set(tmp, 3 * (Y * W + X));
      }
    }
  }
  lap('assemble');

  onProgress('tracing outlines');
  for (const p of pieces) {
    const box = { x0: p.bbox[0], y0: p.bbox[1], x1: p.bbox[2], y1: p.bbox[3] };
    const [edge, cutL] = outlines(full, W, H, p.id, box, [0, kerfPx / 2]);
    p.outline = edge;
    p.cut = cutL;
  }
  lap('outlines');

  const placedN = pieces.filter((p) => p.placed).length;
  let usedPx = 0;
  for (let q = 0; q < owner.length; q++) if (owner[q] >= 0) usedPx++;
  if (placedN < n) notes.push(`${n - placedN} of ${n} pieces did not fit in the source: use a larger source size, fewer pieces, or a smaller kerf.`);
  if (refineStats.passes) {
    const gain = refineStats.before > 0 ? 100 * (1 - refineStats.after / refineStats.before) : 0;
    notes.push(`Improving: ${refineStats.accepted} of ${refineStats.tried} moves kept, total difference ${gain.toFixed(1)}% lower.`);
  }
  return {
    mode: 'freeform',
    grid: { W, H, n, f, w, h },
    source: { W: SW, H: SH },
    settings: s,
    pieces,
    labels: full,
    owner,
    stats: {
      meanError: pieces.reduce((a, p) => a + p.error, 0) / Math.max(1, placedN),
      errorUnit: ssim ? '1−SSIM' : { rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[s.compare] || '/255',
      placed: placedN,
      turned: pieces.filter((p) => p.placed && p.turnDeg !== 0).length,
      sourceUsed: usedPx / (SW * SH),
      kerfPx,
      minWidthPx: minW,
      thinLeft,
      angles: angs.length,
      candidatesTried: tried,
      refine: refineStats,
      sourcePrintMm: (printMm * SW) / W,
    },
    images: {
      source: toRGBA(srcOut),
      target: toRGBA(tgtOut),
      result: toRGBA(result),
      recolored: matchSrc === srcWork ? null : toRGBA(matchSrc),
    },
    notes,
    timing,
  };
}

/** Runs the chain in this thread: every search answered by a local FFT search. */
export function runFreeform(srcRGBA, tgtRGBA, s, { onProgress = () => {} } = {}) {
  const it = freeformSteps(srcRGBA, tgtRGBA, s, onProgress);
  let local = null, step = it.next();
  while (!step.done) {
    const r = step.value;
    let reply;
    if (r.type === 'init') local = new SlabSearch(r.S, r.C, r.w, r.h);
    else if (r.type === 'used') local.setUsed(r.used);
    else reply = local.search(r.kernels, r.keep);
    step = it.next(reply);
  }
  return step.value;
}

/** The same chain, with the searches answered by `pool` (src/searchPool.js), angles split across its workers. */
export async function runFreeformAsync(srcRGBA, tgtRGBA, s, { onProgress = () => {}, pool }) {
  const it = freeformSteps(srcRGBA, tgtRGBA, s, onProgress);
  let step = it.next();
  while (!step.done) {
    const r = step.value;
    let reply;
    if (r.type === 'init') await pool.init(r.S, r.C, r.w, r.h);
    else if (r.type === 'used') await pool.setUsed(r.used);
    else reply = await pool.search(r.kernels, r.keep);
    step = it.next(reply);
  }
  return step.value;
}
