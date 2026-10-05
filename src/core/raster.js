// RGB rasters: {w, h, data} with data an interleaved Float32Array of sRGB
// triples in [0, 1], row-major. (HalftoneCuttable's shim/image.js is gray-only,
// so it is not reused here.)

export function makeRaster(w, h) {
  return { w, h, data: new Float32Array(w * h * 3) };
}

/** From ImageData-like {width, height, data: RGBA bytes}. Alpha is dropped. */
export function fromRGBA({ width, height, data }) {
  const out = makeRaster(width, height);
  for (let i = 0, p = 0; p < data.length; i += 3, p += 4) {
    out.data[i] = data[p] / 255; out.data[i + 1] = data[p + 1] / 255; out.data[i + 2] = data[p + 2] / 255;
  }
  return out;
}

/** To ImageData-like {width, height, data: RGBA bytes}, opaque. */
export function toRGBA(im) {
  const data = new Uint8ClampedArray(im.w * im.h * 4);
  for (let i = 0, p = 0; i < im.data.length; i += 3, p += 4) {
    data[p] = Math.round(im.data[i] * 255);
    data[p + 1] = Math.round(im.data[i + 1] * 255);
    data[p + 2] = Math.round(im.data[i + 2] * 255);
    data[p + 3] = 255;
  }
  return { width: im.w, height: im.h, data };
}

/** Turned a quarter counter-clockwise, as MATLAB's rot90. */
export function rotate90ccw(im) {
  const { w, h } = im;
  const out = makeRaster(h, w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = 3 * (y * w + x), d = 3 * ((w - 1 - x) * h + y);
      out.data[d] = im.data[s]; out.data[d + 1] = im.data[s + 1]; out.data[d + 2] = im.data[s + 2];
    }
  }
  return out;
}

/**
 * Per-output-sample source taps along one axis. Shrinking (a footprint of at
 * least one source pixel) averages the footprint by its exact fractional
 * coverage, so a grid of footprints that lands on pixel boundaries never mixes
 * across them: thumbnails rely on this to keep tiles apart. Enlarging
 * interpolates linearly between the two nearest pixel centers.
 */
function axisTaps(start, len, outN, srcN) {
  const scale = len / outN;
  const off = new Int32Array(outN + 1), idx = [], wt = [];
  for (let i = 0; i < outN; i++) {
    off[i] = idx.length;
    const a = start + i * scale, b = a + scale;
    if (scale >= 1) {
      let sum = 0;
      const first = idx.length;
      for (let s = Math.floor(a); s < Math.ceil(b - 1e-9); s++) {
        const o = Math.min(b, s + 1) - Math.max(a, s);
        if (o <= 0) continue;
        idx.push(Math.min(srcN - 1, Math.max(0, s))); wt.push(o); sum += o;
      }
      for (let k = first; k < idx.length; k++) wt[k] /= sum;
    } else {
      const c = (a + b) / 2 - 0.5, s0 = Math.floor(c), t = c - s0;
      idx.push(Math.min(srcN - 1, Math.max(0, s0))); wt.push(1 - t);
      idx.push(Math.min(srcN - 1, Math.max(0, s0 + 1))); wt.push(t);
    }
  }
  off[outN] = idx.length;
  return { off, idx: Int32Array.from(idx), wt: Float64Array.from(wt) };
}

/**
 * The rectangle {x, y, w, h} of `im` (fractional source pixels) resampled to
 * outW x outH. Separable: rows first, then columns.
 */
export function resampleRect(im, rect, outW, outH) {
  const tx = axisTaps(rect.x, rect.w, outW, im.w);
  const ty = axisTaps(rect.y, rect.h, outH, im.h);
  let y0 = im.h, y1 = -1;
  for (let k = 0; k < ty.idx.length; k++) { y0 = Math.min(y0, ty.idx[k]); y1 = Math.max(y1, ty.idx[k]); }
  const rows = y1 - y0 + 1;
  const mid = new Float64Array(rows * outW * 3);
  for (let r = 0; r < rows; r++) {
    const srow = (y0 + r) * im.w;
    for (let x = 0; x < outW; x++) {
      let R = 0, G = 0, B = 0;
      for (let k = tx.off[x]; k < tx.off[x + 1]; k++) {
        const s = 3 * (srow + tx.idx[k]), w = tx.wt[k];
        R += w * im.data[s]; G += w * im.data[s + 1]; B += w * im.data[s + 2];
      }
      const d = 3 * (r * outW + x);
      mid[d] = R; mid[d + 1] = G; mid[d + 2] = B;
    }
  }
  const out = makeRaster(outW, outH);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let R = 0, G = 0, B = 0;
      for (let k = ty.off[y]; k < ty.off[y + 1]; k++) {
        const s = 3 * ((ty.idx[k] - y0) * outW + x), w = ty.wt[k];
        R += w * mid[s]; G += w * mid[s + 1]; B += w * mid[s + 2];
      }
      const d = 3 * (y * outW + x);
      out.data[d] = R; out.data[d + 1] = G; out.data[d + 2] = B;
    }
  }
  return out;
}

export const resize = (im, outW, outH) => resampleRect(im, { x: 0, y: 0, w: im.w, h: im.h }, outW, outH);
