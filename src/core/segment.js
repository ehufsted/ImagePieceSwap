// Splitting the target into freeform pieces (unevenPatchesWithRotation.m).
//
//   cluster   k-means on (x, y, L*, a*, b*) from a grid of seeds (SLIC), so a
//             piece is compact but its border runs along the image's edges.
//             D^2 = dE^2 + m^2 (ds / S)^2, with S the seed spacing and the
//             compactness m set by "follow edges" (m 45 at 0, 8 at 1; much
//             below that, pixel noise outweighs position and pieces fragment)
//   smooth    every piece's indicator blurred, then each pixel takes the
//             largest (the reference's rSimplify pass): rounds off ragged borders
//   repair    each piece kept as its one largest 4-connected part, and pieces
//             under a minimum size merged away; stray parts go to the neighbor
//             they share the most border with. A piece is something cut out of
//             a sheet, so it must be ONE region.
//   upsample  the labels to full resolution by the same blurred indicators,
//             read bilinearly, so the outlines are smooth at full size rather
//             than staircases of work pixels
//
// No randomness: seeds are a grid.

import { dilate, erode, edt } from './edt.js';

/** Compactness m from "follow edges" in [0, 1]. */
export const compactness = (follow) => 37 * (1 - Math.min(1, Math.max(0, follow))) ** 2 + 8;

/**
 * @param {Float32Array} lab  w*h*3, CIE L*a*b* (raw dE units)
 * @param {{n:number, follow?:number, smooth?:number, minFrac?:number}} opts
 * @returns {{labels:Int32Array, n:number, iterations:number}}
 */
export function segment(lab, w, h, { n, follow = 0.5, smooth = 1, minFrac = 0.2 } = {}) {
  const S = Math.sqrt((w * h) / Math.max(1, n));
  const nx = Math.max(1, Math.round(w / S)), ny = Math.max(1, Math.round(h / S));
  const k = nx * ny;
  const cen = new Float64Array(k * 5);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = Math.min(w - 1, Math.floor(((i + 0.5) * w) / nx)), y = Math.min(h - 1, Math.floor(((j + 0.5) * h) / ny));
      const c = 5 * (j * nx + i), p = 3 * (y * w + x);
      cen[c] = x + 0.5; cen[c + 1] = y + 0.5; cen[c + 2] = lab[p]; cen[c + 3] = lab[p + 1]; cen[c + 4] = lab[p + 2];
    }
  }
  const m = compactness(follow), pw = (m / S) ** 2;
  let labels = new Int32Array(w * h).fill(-1);
  const acc = new Float64Array(k * 6);
  let it = 0;
  for (; it < 20; it++) {
    let changed = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = y * w + x, p = 3 * q;
        let best = 0, bd = Infinity;
        for (let c = 0; c < k; c++) {
          const o = 5 * c;
          const dx = x + 0.5 - cen[o], dy = y + 0.5 - cen[o + 1];
          const ds = (dx * dx + dy * dy) * pw;
          if (ds >= bd) continue;
          const d = ds + (lab[p] - cen[o + 2]) ** 2 + (lab[p + 1] - cen[o + 3]) ** 2 + (lab[p + 2] - cen[o + 4]) ** 2;
          if (d < bd) { bd = d; best = c; }
        }
        if (labels[q] !== best) { labels[q] = best; changed++; }
      }
    }
    if (changed === 0) break;
    acc.fill(0);
    for (let q = 0; q < w * h; q++) {
      const o = 6 * labels[q], p = 3 * q;
      acc[o] += (q % w) + 0.5; acc[o + 1] += Math.floor(q / w) + 0.5;
      acc[o + 2] += lab[p]; acc[o + 3] += lab[p + 1]; acc[o + 4] += lab[p + 2]; acc[o + 5]++;
    }
    for (let c = 0; c < k; c++) {
      const o = 6 * c;
      if (acc[o + 5] > 0) for (let t = 0; t < 5; t++) cen[5 * c + t] = acc[o + t] / acc[o + 5];
    }
  }
  if (smooth > 0) labels = argmaxLabels(blurIndicators(labels, w, h, k, smooth), labels, w, h, k);
  const minSize = Math.floor(minFrac * (w * h) / k);
  const fixed = repair(labels, w, h, minSize);
  return { labels: fixed.labels, n: fixed.n, iterations: it };
}

/** Gaussian blur of every label's indicator: Float32Array of n planes, w*h each. */
export function blurIndicators(labels, w, h, n, sigma) {
  const r = Math.max(1, Math.ceil(3 * sigma));
  const ker = Float64Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const ks = ker.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ker.length; i++) ker[i] /= ks;
  const g = new Float32Array(n * w * h);
  const box = Array.from({ length: n }, () => [w, h, -1, -1]);
  for (let q = 0; q < w * h; q++) {
    const b = box[labels[q]], x = q % w, y = Math.floor(q / w);
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }
  const tmp = new Float64Array(w * h);
  for (let L = 0; L < n; L++) {
    const [bx0, by0, bx1, by1] = box[L];
    if (bx1 < 0) continue;
    const x0 = Math.max(0, bx0 - r), x1 = Math.min(w - 1, bx1 + r), y0 = Math.max(0, by0 - r), y1 = Math.min(h - 1, by1 + r);
    const plane = L * w * h;
    for (let y = y0; y <= y1; y++) {        // rows (edge pixels repeat: 'replicate')
      for (let x = x0; x <= x1; x++) {
        let s = 0;
        for (let t = -r; t <= r; t++) {
          const xx = Math.min(w - 1, Math.max(0, x + t));
          if (labels[y * w + xx] === L) s += ker[t + r];
        }
        tmp[y * w + x] = s;
      }
    }
    for (let y = y0; y <= y1; y++) {        // columns
      for (let x = x0; x <= x1; x++) {
        let s = 0;
        for (let t = -r; t <= r; t++) {
          const yy = Math.min(h - 1, Math.max(0, y + t));
          if (yy >= y0 && yy <= y1) s += ker[t + r] * tmp[yy * w + x];
        }
        g[plane + y * w + x] = s;
      }
    }
  }
  return g;
}

/** Each pixel's label becomes the one with the largest blurred indicator among itself and its 8 neighbors' labels. */
function argmaxLabels(g, labels, w, h, n) {
  const out = new Int32Array(w * h);
  const plane = w * h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const q = y * w + x;
      let best = labels[q], bv = g[best * plane + q];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const L = labels[yy * w + xx], v = g[L * plane + q];
          if (v > bv) { bv = v; best = L; }
        }
      }
      out[q] = best;
    }
  }
  return out;
}

/**
 * Every label made one 4-connected region of at least minSize pixels (when more
 * than one label exists), then (if `renumber`) renumbered 0..n-1. Stray parts and
 * small labels join the neighbor they share the most border with.
 */
export function repair(labels, w, h, minSize = 0, renumber = true) {
  labels = Int32Array.from(labels);
  const N = w * h;
  const comp = new Int32Array(N), stack = new Int32Array(N);
  for (let pass = 0; pass < 1000; pass++) {
    comp.fill(-1);
    const cLabel = [], cSize = [];
    for (let s = 0; s < N; s++) {
      if (comp[s] >= 0) continue;
      const c = cLabel.length, L = labels[s];
      let top = 0, size = 0;
      stack[top++] = s; comp[s] = c;
      while (top) {
        const q = stack[--top]; size++;
        const x = q % w;
        if (x > 0 && comp[q - 1] < 0 && labels[q - 1] === L) { comp[q - 1] = c; stack[top++] = q - 1; }
        if (x < w - 1 && comp[q + 1] < 0 && labels[q + 1] === L) { comp[q + 1] = c; stack[top++] = q + 1; }
        if (q >= w && comp[q - w] < 0 && labels[q - w] === L) { comp[q - w] = c; stack[top++] = q - w; }
        if (q + w < N && comp[q + w] < 0 && labels[q + w] === L) { comp[q + w] = c; stack[top++] = q + w; }
      }
      cLabel.push(L); cSize.push(size);
    }
    const largest = new Map();
    cLabel.forEach((L, c) => { const b = largest.get(L); if (b === undefined || cSize[c] > cSize[b]) largest.set(L, c); });
    const many = largest.size > 1;
    // the smallest label goes first, one per pass, so two small neighbors do not swap into each other
    let small = -1;
    for (const [, c] of largest) if (many && cSize[c] < minSize && (small < 0 || cSize[c] < cSize[small])) small = c;
    const frag = cLabel.map((L, c) => largest.get(L) !== c || c === small);
    if (!frag.some(Boolean)) break;
    // border counts from each fragment to neighboring components that stay
    const votes = new Map();
    for (let q = 0; q < N; q++) {
      const c = comp[q];
      if (!frag[c]) continue;
      const x = q % w;
      const nb = [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, q >= w ? q - w : -1, q + w < N ? q + w : -1];
      for (const r of nb) {
        if (r < 0 || comp[r] === c) continue;
        const L = labels[r], key = c * 1e6 + L;
        votes.set(key, (votes.get(key) || 0) + (frag[comp[r]] ? 1 : 1000));
      }
    }
    const target = new Map();
    for (const [key, v] of votes) {
      const c = Math.floor(key / 1e6), L = key - c * 1e6;
      if (L === cLabel[c]) continue;
      const t = target.get(c);
      if (!t || v > t[1]) target.set(c, [L, v]);
    }
    let moved = 0;
    for (let q = 0; q < N; q++) {
      const t = target.get(comp[q]);
      if (t) { labels[q] = t[0]; moved++; }
    }
    if (!moved) break;
  }
  if (!renumber) return { labels, n: new Set(labels).size };
  const remap = new Map();
  for (let q = 0; q < N; q++) {
    let r = remap.get(labels[q]);
    if (r === undefined) { r = remap.size; remap.set(labels[q], r); }
    labels[q] = r;
  }
  return { labels, n: remap.size };
}

/**
 * Labels at f times the resolution: each output pixel takes, among the labels
 * of the four work pixels around it, the one whose blurred indicator is
 * largest there (read bilinearly). Then repaired, so every piece is still one
 * region; the label numbers are kept.
 */
export function upsampleLabels(labels, w, h, n, f, sigma = 0.7) {
  const g = blurIndicators(labels, w, h, n, sigma);
  const W = w * f, H = h * f, plane = w * h;
  const out = new Int32Array(W * H);
  for (let Y = 0; Y < H; Y++) {
    const y = (Y + 0.5) / f - 0.5, y0 = Math.max(0, Math.min(h - 1, Math.floor(y))), y1 = Math.min(h - 1, y0 + 1);
    const ty = Math.min(1, Math.max(0, y - y0));
    for (let X = 0; X < W; X++) {
      const x = (X + 0.5) / f - 0.5, x0 = Math.max(0, Math.min(w - 1, Math.floor(x))), x1 = Math.min(w - 1, x0 + 1);
      const tx = Math.min(1, Math.max(0, x - x0));
      const q00 = y0 * w + x0, q10 = y0 * w + x1, q01 = y1 * w + x0, q11 = y1 * w + x1;
      let best = labels[q00], bv = -1;
      for (const L of [labels[q00], labels[q10], labels[q01], labels[q11]]) {
        const o = L * plane;
        const v = (1 - ty) * ((1 - tx) * g[o + q00] + tx * g[o + q10]) + ty * ((1 - tx) * g[o + q01] + tx * g[o + q11]);
        if (v > bv) { bv = v; best = L; }
      }
      out[Y * W + X] = best;
    }
  }
  return repair(out, W, H, 0, false).labels;
}

// ---------- minimum width ----------
//
// A part of a piece narrower than the cutter can manage (a neck, a sliver, a
// thin spike) is found by OPENING the piece with a disc of radius minWidth/2:
// what the opening removes, by more than r/2, is too thin. (Every sharp corner
// loses a sliver to an opening too -- a square's corner by 0.41 r, which a cutter
// manages fine -- so only what lies more than r/2 beyond the opened shape counts:
// necks, spikes, and corners sharper than about 70 degrees.) Those pixels go to the neighboring
// piece they touch (spreading through the thin part from its edge), which
// fills a spike's sides or cuts a neck. Then the pieces are repaired (a cut
// neck leaves a lobe, which joins a neighbor), and it repeats, since a merge
// can leave something new that is thin.

/** Pixels of each piece more than r/2 outside its opening by a disc of radius r (1 = too thin). */
export function thinPixels(labels, W, H, n, r) {
  const thin = new Uint8Array(W * H);
  if (!(r > 0)) return thin;
  const box = Array.from({ length: n }, () => [W, H, -1, -1]);
  for (let q = 0; q < W * H; q++) {
    const b = box[labels[q]], x = q % W, y = Math.floor(q / W);
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }
  const pad = Math.ceil(r) + 2;
  for (let L = 0; L < n; L++) {
    const [bx0, by0, bx1, by1] = box[L];
    if (bx1 < 0) continue;
    const x0 = bx0 - pad, y0 = by0 - pad, bw = bx1 - bx0 + 1 + 2 * pad, bh = by1 - by0 + 1 + 2 * pad;
    const m = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const X = x + x0, Y = y + y0;
      if (X >= 0 && Y >= 0 && X < W && Y < H && labels[Y * W + X] === L) m[y * bw + x] = 1;
    }
    const opened = dilate(erode(m, bw, bh, r), bw, bh, r);
    const d = edt(opened, bw, bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const i = y * bw + x;
      if (m[i] && !opened[i] && d[i] > r / 2) thin[(y + y0) * W + x + x0] = 1;
    }
  }
  return thin;
}

/**
 * Pieces made at least minWidth (pixels) wide everywhere they can be. Returns
 * {labels, n, remaining}: remaining counts thin pixels with no other piece to
 * give them to (say, a spike along the image's edge).
 */
export function enforceMinWidth(labels, W, H, n, minWidth, minSize = 0) {
  const r = minWidth / 2;
  let cur = Int32Array.from(labels), N = n, remaining;
  if (!(r > 0)) return { labels: cur, n, remaining: 0 };
  // usually 1-3 passes; a step at the image's edge can take a few more, a nook at a time
  for (let pass = 0; pass < 30; pass++) {
    const thin = thinPixels(cur, W, H, N, r);
    let any = false;
    for (let q = 0; q < W * H; q++) if (thin[q]) { any = true; break; }
    if (!any) break;
    // spread other pieces' labels into the thin pixels, from their edges inward
    const next = Int32Array.from(cur), done = new Uint8Array(W * H);
    let queue = [];
    const nb = (q) => { const x = q % W; return [x > 0 ? q - 1 : -1, x < W - 1 ? q + 1 : -1, q >= W ? q - W : -1, q + W < W * H ? q + W : -1]; };
    for (let q = 0; q < W * H; q++) {
      if (!thin[q]) continue;
      for (const p of nb(q)) {
        if (p >= 0 && !thin[p] && cur[p] !== cur[q]) { next[q] = cur[p]; done[q] = 1; queue.push(q); break; }
      }
    }
    while (queue.length) {
      const nextQ = [];
      for (const q of queue) {
        for (const p of nb(q)) {
          if (p >= 0 && thin[p] && !done[p] && cur[p] !== next[q]) { next[p] = next[q]; done[p] = 1; nextQ.push(p); }
        }
      }
      queue = nextQ;
    }
    let moved = 0;
    for (let q = 0; q < W * H; q++) if (done[q]) moved++;
    if (!moved) break;            // only thin parts with no other piece to give them to are left
    const fixed = repair(next, W, H, minSize);
    cur = fixed.labels; N = fixed.n;
  }
  const t = thinPixels(cur, W, H, N, r);
  remaining = 0;
  for (let q = 0; q < W * H; q++) if (t[q]) remaining++;
  return { labels: cur, n: N, remaining };
}
