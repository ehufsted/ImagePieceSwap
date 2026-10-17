// The grid both images are cut on, how the source is fitted to it, and the
// thumbnails pieces are compared by.
//
// Both images are resampled to the same W x H = cols*tw x rows*th, so every
// piece is the same size and any piece fits any slot. The grid's aspect follows
// the TARGET (it is what gets rebuilt). The source is turned a quarter if its
// orientation disagrees (photomosaicFn.m does the same), then a rectangle of the
// grid's aspect is cropped from it, so pieces are never stretched.
//
// Tiles are numbered row-major: i = r*cols + c.

import { resampleRect } from './raster.js';

/**
 * @param {number} tgtW,tgtH  target size in pixels
 * @param {{cols:number, rows?:number, square?:boolean, outWidth:number}} s
 *   square tiles take rows from the aspect; otherwise rows is free and the tile
 *   height is whatever keeps the target's aspect
 */
export function gridFor(tgtW, tgtH, s) {
  if (s.layout === 'quadtree') {
    // square base tiles, a multiple of 2^levels so every split lands on whole pixels
    const q = s.quad, unit = 2 ** q.levels, cols = Math.max(1, Math.round(q.cols));
    const tw = Math.max(unit, Math.round(s.outWidth / cols / unit) * unit);
    const rows = Math.max(1, Math.round((cols * tgtH) / tgtW));
    return { cols, rows, tw, th: tw, W: cols * tw, H: rows * tw, n: cols * rows, quad: true };
  }
  const cols = Math.max(1, Math.round(s.cols));
  const tw = Math.max(1, Math.round(s.outWidth / cols));
  let rows, th;
  if (s.square !== false || !s.rows) {
    th = tw;
    rows = Math.max(1, Math.round((cols * tgtH) / tgtW));
  } else {
    rows = Math.max(1, Math.round(s.rows));
    th = Math.max(1, Math.round((tw * cols * tgtH) / (tgtW * rows)));
  }
  return { cols, rows, tw, th, W: cols * tw, H: rows * th, n: cols * rows };
}

/**
 * Where the source is cut from: whether it is turned (counter-clockwise, before
 * cropping), its size once turned, and the crop rectangle in those coordinates.
 * The crop is the largest rectangle of `aspect` (W/H) that fits, divided by
 * `zoom` (>= 1), centered on (cx, cy) as fractions of the turned image, and
 * slid back inside it when it would hang over an edge.
 */
export function fitSource(srcW, srcH, aspect, { autoRotate = true, cx = 0.5, cy = 0.5, zoom = 1 } = {}) {
  let rotate = false, w = srcW, h = srcH;
  if (autoRotate && ((aspect > 1 && srcW < srcH) || (aspect < 1 && srcW > srcH))) {
    rotate = true; w = srcH; h = srcW;
  }
  let rw = w, rh = w / aspect;
  if (rh > h) { rh = h; rw = h * aspect; }
  const z = Math.max(1, zoom || 1);
  rw /= z; rh /= z;
  const x = Math.min(w - rw, Math.max(0, cx * w - rw / 2));
  const y = Math.min(h - rh, Math.max(0, cy * h - rh / 2));
  return { rotate, w, h, rect: { x, y, w: rw, h: rh } };
}

/** Top-left pixel of tile i. */
export const tileOrigin = (i, g) => ({ x: (i % g.cols) * g.tw, y: Math.floor(i / g.cols) * g.th });

/** Thumbnail size for compare size k: k across, the tile's aspect down, never finer than the tile. */
export function thumbSize(g, k) {
  const kx = Math.max(1, Math.min(g.tw, Math.round(k)));
  const ky = Math.max(1, Math.min(g.th, Math.round((kx * g.th) / g.tw)));
  return { kx, ky, d: kx * ky * 3 };
}

/**
 * Every tile's area-averaged kx x ky thumbnail, flattened: n rows of d values.
 * One resample of the whole raster to cols*kx x rows*ky; the footprints fall on
 * tile boundaries exactly, so no thumbnail sees its neighbors' pixels.
 */
export function thumbnails(im, g, k) {
  const { kx, ky, d } = thumbSize(g, k);
  const small = resampleRect(im, { x: 0, y: 0, w: g.W, h: g.H }, g.cols * kx, g.rows * ky);
  const out = new Float32Array(g.n * d);
  const SW = g.cols * kx;
  for (let i = 0; i < g.n; i++) {
    const c = i % g.cols, r = Math.floor(i / g.cols);
    let o = i * d;
    for (let y = 0; y < ky; y++) {
      for (let x = 0; x < kx; x++) {
        const s = 3 * ((r * ky + y) * SW + c * kx + x);
        out[o++] = small.data[s]; out[o++] = small.data[s + 1]; out[o++] = small.data[s + 2];
      }
    }
  }
  return { kx, ky, d, data: out };
}

/**
 * Slot indices nearest a starting point first (ties by index): the greedy fill
 * order. The point is given as fractions of the picture, (0.5, 0.5) being the
 * middle (photomosaicFn.m's pickFromMiddle).
 */
export function centerOrder(g, cx = 0.5, cy = 0.5) {
  const mx = g.W * cx, my = g.H * cy;
  const r2 = new Float64Array(g.n);
  for (let i = 0; i < g.n; i++) {
    const o = tileOrigin(i, g);
    r2[i] = (o.x + g.tw / 2 - mx) ** 2 + (o.y + g.th / 2 - my) ** 2;
  }
  return Int32Array.from({ length: g.n }, (_, i) => i).sort((a, b) => r2[a] - r2[b] || a - b);
}
