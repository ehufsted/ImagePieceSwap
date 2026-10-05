// Freeform pieces cut from an oversized source (unevenPatchesWithRotation.m).
//
//   sizes     a work resolution for the search (target `searchWidth` px wide)
//             and f, the whole-number factor up to the output. The source is
//             `sourceScale` times the target's width at the SAME pixel scale,
//             so pieces are cut at the size they are placed.
//   segment   the target split into pieces (core/segment.js), numbered from the
//             middle out, which is also the order they are placed in
//   recolor   a copy of the source moved toward the target's colors, for the
//             search only (as in grid mode)
//   place     each piece in turn: the FFT search (core/slab.js; coarse to fine
//             when the source is large) ranks positions at every allowed angle,
//             off source already used; each candidate is
//             then checked at FULL resolution against a keep-out map (source
//             used, grown by the kerf), and the first that passes is taken
//   assemble  every output pixel read from the original source through its
//             piece's placement (bilinear; exact for unturned pieces)
//   outlines  each piece's outline traced at full size: as it sits in the target,
//             and grown by half the kerf for the cut sheet
//
// No piece's source is closer than the kerf to another's, by construction (the
// full-resolution check). tests/freeform.js checks it independently.

import { fromRGBA, toRGBA, resize, makeRaster } from './core/raster.js';
import { rgbToLab, toSpace, UNIT_LAB_DE } from './core/color.js';
import { recolor } from './core/paletteSwap.js';
import { segment, upsampleLabels } from './core/segment.js';
import { angles, regionInfo, buildKernel, Placer, blur2 } from './core/slab.js';
import { edt } from './core/edt.js';
import { traceLoops, simplifyLoop } from './core/contour.js';

export const FREEFORM_DEFAULTS = {
  pieces: 60,
  follow: 0.5,        // 0 compact, 1 follows the target's edges
  smooth: 1,          // outline smoothing, work pixels
  searchWidth: 120,   // work resolution of the search, target pixels across
  sourceScale: 2,     // source width / target width, at the same pixel scale
  angleStep: 15,      // degrees; 0 = no turning
  kerf: 0,            // mm, at the print width
};

/** Work and output sizes. */
export function freeformSizes(tgtW, tgtH, srcW, srcH, s) {
  const F = { ...FREEFORM_DEFAULTS, ...(s.freeform || {}) };
  const f = Math.max(1, Math.round(s.outWidth / F.searchWidth));
  const w = Math.max(8, Math.round(s.outWidth / f)), h = Math.max(8, Math.round((w * tgtH) / tgtW));
  const sw = Math.max(w + 2, Math.round(F.sourceScale * w)), sh = Math.max(8, Math.round((sw * srcH) / srcW));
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

export function runFreeform(srcRGBA, tgtRGBA, s, { onProgress = () => {} } = {}) {
  const timing = {};
  let t0 = performance.now();
  const lap = (name) => { const t = performance.now(); timing[name] = t - t0; t0 = t; };
  onProgress('fitting');
  const src = fromRGBA(srcRGBA), tgt = fromRGBA(tgtRGBA);
  const Z = freeformSizes(tgt.w, tgt.h, src.w, src.h, s);
  const { F, f, w, h, W, H, sw, sh, SW, SH } = Z;
  const tgtWork = resize(tgt, w, h), tgtOut = resize(tgt, W, H);
  const srcWork = resize(src, sw, sh), srcOut = resize(src, SW, SH);
  lap('fit');

  onProgress('splitting the target');
  const lab = new Float32Array(w * h * 3);
  for (let p = 0; p < lab.length; p += 3) lab.set(rgbToLab(tgtWork.data[p], tgtWork.data[p + 1], tgtWork.data[p + 2]), p);
  const seg = segment(lab, w, h, { n: F.pieces, follow: F.follow, smooth: F.smooth });
  // number from the middle out
  const info0 = regionInfo(seg.labels, w, h, seg.n);
  const order = info0.map((_, i) => i).sort((a, b) =>
    ((info0[a].cx - w / 2) ** 2 + (info0[a].cy - h / 2) ** 2) - ((info0[b].cx - w / 2) ** 2 + (info0[b].cy - h / 2) ** 2) || a - b);
  const rank = new Int32Array(seg.n);
  order.forEach((L, k) => { rank[L] = k; });
  const labels = seg.labels.map((L) => rank[L]);
  const n = seg.n;
  const info = regionInfo(labels, w, h, n);
  const full = upsampleLabels(labels, w, h, n, f);
  const boxes = regionInfo(full, W, H, n);
  lap('segment');

  onProgress('matching colors');
  const matchSrc = recolor(srcWork, tgtWork, s.colorMatch);
  const T = compareChannels(tgtWork.data, s.compare), Sc = compareChannels(matchSrc.data, s.compare);
  const C = T.C;
  const placer = new Placer(Sc.d, C, sw, sh);
  const T2 = placer.coarse ? blur2(T.d, C, w, h) : null;
  lap('prepare');

  const angs = angles(F.angleStep);
  const kerfPx = (F.kerf || 0) * W / (s.printMm || 200);   // output (and source) pixels
  const rWork = kerfPx / f + 1;                            // margin for the work-level search only
  const usedW = new Uint8Array(sw * sh), keep = new Uint8Array(SW * SH);
  const owner = new Int32Array(SW * SH).fill(-1);
  const pieces = [];
  const scale = s.compare === 'rgb' ? 255 : UNIT_LAB_DE;
  let tried = 0;
  for (let L = 0; L < n; L++) {
    onProgress(`placing pieces ${L + 1}/${n}`);
    const kernels = angs.map((th) => buildKernel(labels, w, h, T.d, C, L, info[L], th));
    const coarseK = placer.coarse ? angs.map((th) => buildKernel(labels, w, h, T2, C, L, info[L], th, 2)) : null;
    const r = info[L];
    let placed = null;
    for (const keepN of [24, 240]) {
      const cands = placer.search(kernels, coarseK, keepN);
      for (const cand of cands) {
        const theta = kernels[cand.k].theta;
        const P = { theta, cx: f * r.cx, cy: f * r.cy, ux: f * (cand.ux + 0.5), uy: f * (cand.uy + 0.5) };
        tried++;
        const fp = footprint(full, W, H, L, boxes[L], P, SW, SH);
        if (!fp || fp.some((q) => keep[q])) continue;
        placed = { P, fp, cand, K: kernels[cand.k] };
        break;
      }
      if (placed) break;
    }
    const piece = {
      id: L, label: L + 1, placed: !!placed,
      c: [f * r.cx, f * r.cy], bbox: [boxes[L].x0, boxes[L].y0, boxes[L].x1, boxes[L].y1], area: boxes[L].count,
      u: null, theta: 0, turnDeg: 0, error: 0, cost: 0,
    };
    if (placed) {
      const { P, fp, cand, K } = placed;
      for (const q of fp) owner[q] = L;
      stamp(keep, SW, SH, fp, kerfPx);
      // the work-level used map: the kernel's cells at u, grown by the margin
      const R = Math.ceil(rWork), r2 = rWork * rWork;
      for (let ky = 0; ky < K.kh; ky++) {
        for (let kx = 0; kx < K.kw; kx++) {
          if (!K.mask[ky * K.kw + kx]) continue;
          const x = cand.ux + kx - K.ox, y = cand.uy + ky - K.oy;
          for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < sw && yy < sh && dx * dx + dy * dy <= r2) usedW[yy * sw + xx] = 1;
          }
        }
      }
      placer.setUsed(usedW);
      Object.assign(piece, {
        u: [P.ux, P.uy], theta: P.theta,
        turnDeg: Math.round((((P.theta * 180) / Math.PI) % 360 + 360) % 360 * 1000) / 1000,
        cost: cand.score, error: Math.sqrt(cand.score / C) * scale,
      });
    }
    pieces.push(piece);
  }
  lap('place');

  onProgress('assembling');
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
    const [edge, cut] = outlines(full, W, H, p.id, box, [0, kerfPx / 2]);
    p.outline = edge;
    p.cut = cut;
  }
  lap('outlines');

  const placedN = pieces.filter((p) => p.placed).length;
  let usedPx = 0;
  for (let q = 0; q < owner.length; q++) if (owner[q] >= 0) usedPx++;
  const notes = [];
  if (placedN < n) notes.push(`${n - placedN} of ${n} pieces did not fit in the source: use a larger source size, fewer pieces, or a smaller kerf.`);
  const printMm = s.printMm || 200;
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
      errorUnit: { rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[s.compare] || '/255',
      placed: placedN,
      turned: pieces.filter((p) => p.placed && p.turnDeg !== 0).length,
      sourceUsed: usedPx / (SW * SH),
      kerfPx,
      angles: angs.length,
      candidatesTried: tried,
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
