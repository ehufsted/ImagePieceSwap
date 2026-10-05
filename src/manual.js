// Editing a freeform layout by hand: what a piece's placement costs, fine-tuning
// it close to where it sits, keeping track of which source each piece takes,
// and redrawing it. No DOM: the app drives it, the harness tests it.
//
// A piece's placement is its source center u (output pixels on the source) and
// its angle theta, continuous: target point p maps to source point
// u + R(theta)(p - c), c the piece's center (as freeform.js). The cost is the
// automatic search's own: at the search resolution, against the same recolored
// source and compare channels (`out.manual`), the summed squared difference per
// piece pixel -- read bilinearly, so any position and angle can be scored.

import { footprint } from './freeform.js';
import { regionInfo } from './core/slab.js';

/** Work-resolution pixels of each piece, with their target values: [{xs, ys, vals}] by id. */
function samplesOf(ctx) {
  if (ctx._samples) return ctx._samples;
  const { labelsW, w, h, T, C } = ctx;
  let n = 0;
  for (let i = 0; i < labelsW.length; i++) if (labelsW[i] >= n) n = labelsW[i] + 1;   // not Math.max(...): too many arguments on big sizes
  const xs = Array.from({ length: n }, () => []), ys = Array.from({ length: n }, () => []), vals = Array.from({ length: n }, () => []);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const L = labelsW[y * w + x];
      xs[L].push(x + 0.5); ys[L].push(y + 0.5);
      for (let c = 0; c < C; c++) vals[L].push(T[C * (y * w + x) + c]);
    }
  }
  ctx._samples = xs.map((_, L) => ({ xs: Float64Array.from(xs[L]), ys: Float64Array.from(ys[L]), vals: Float64Array.from(vals[L]) }));
  return ctx._samples;
}

/**
 * The cost of piece p placed with its center at source point (ux, uy) (output
 * pixels) turned theta: summed squared difference per piece pixel, the automatic
 * search's score. Infinity if any of it falls off the source.
 */
export function placementCost(ctx, p, ux, uy, theta) {
  const { S, C, sw, sh, f } = ctx, sm = samplesOf(ctx)[p.id];
  if (!sm || !sm.xs.length) return Infinity;
  const co = Math.cos(theta), si = Math.sin(theta);
  const cx = p.c[0] / f, cy = p.c[1] / f, qx0 = ux / f, qy0 = uy / f;
  let sum = 0;
  for (let k = 0; k < sm.xs.length; k++) {
    const dx = sm.xs[k] - cx, dy = sm.ys[k] - cy;
    const fx = qx0 + co * dx - si * dy - 0.5, fy = qy0 + si * dx + co * dy - 0.5;
    // off the source only beyond its outer pixels' edges (as the layout's footprint counts it);
    // within half a pixel of the edge, the edge pixel is read
    if (fx < -0.5 || fy < -0.5 || fx > sw - 0.5 || fy > sh - 0.5) return Infinity;
    const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
    const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
    const tx = Math.min(1, Math.max(0, fx - x0)), ty = Math.min(1, Math.max(0, fy - y0));
    for (let c = 0; c < C; c++) {
      const a = S[C * (y0 * sw + x0) + c], b = S[C * (y0 * sw + x1) + c], d = S[C * (y1 * sw + x0) + c], e = S[C * (y1 * sw + x1) + c];
      const v = (1 - ty) * ((1 - tx) * a + tx * b) + ty * ((1 - tx) * d + tx * e) - sm.vals[k * C + c];
      sum += v * v;
    }
  }
  return sum / sm.xs.length;
}

/**
 * Fine-tune piece p near where it sits: a coarse grid of nearby positions and
 * angles, then a pattern search (shrinking steps) from the best few. Among the
 * results, best first, the first that `isFree(ux, uy, theta)` accepts and that
 * costs no more than where it is now is taken -- or, with `anyCost` (the piece
 * clashes where it is, so must move), the first that is free at all.
 * @returns {{ux, uy, theta, cost, before, moved:boolean}}
 */
export function fineTune(ctx, p, isFree, { radius = 3, degrees = 4, anyCost = false } = {}) {
  const f = ctx.f, step0 = f;                 // one search pixel, in output pixels
  const before = placementCost(ctx, p, p.u[0], p.u[1], p.theta);
  const cost = (x, y, t) => placementCost(ctx, p, x, y, t);
  const pts = [];
  const rad = (d) => (d * Math.PI) / 180;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (const da of [-degrees, -degrees / 2, 0, degrees / 2, degrees]) {
        const x = p.u[0] + dx * step0, y = p.u[1] + dy * step0, t = p.theta + rad(da);
        pts.push({ x, y, t, c: cost(x, y, t) });
      }
    }
  }
  pts.sort((a, b) => a.c - b.c);
  const refined = pts.slice(0, 6).filter((q) => q.c < Infinity).map((q) => {
    let { x, y, t, c } = q, sp = step0 / 2, sa = rad(1);
    for (let it = 0; it < 200 && (sp > 0.05 * step0 || sa > rad(0.05)); it++) {
      let improved = false;
      for (const [ax, ay, at] of [[sp, 0, 0], [-sp, 0, 0], [0, sp, 0], [0, -sp, 0], [0, 0, sa], [0, 0, -sa]]) {
        const cc = cost(x + ax, y + ay, t + at);
        if (cc < c) { x += ax; y += ay; t += at; c = cc; improved = true; break; }
      }
      if (!improved) { sp /= 2; sa /= 2; }
    }
    return { x, y, t, c };
  });
  if (anyCost) {
    // the piece must move, and the best spots cluster round where it is blocked: try the best
    // spot of every 2 x 2 search-pixel cell instead, so the whole area gets a look
    const cells = new Map();
    for (const q of pts) {
      const key = `${Math.round((q.x - p.u[0]) / (2 * step0))},${Math.round((q.y - p.u[1]) / (2 * step0))}`;
      if (!cells.has(key)) cells.set(key, q);   // pts is sorted: the first is the cell's best
    }
    refined.push(...cells.values());
  } else {
    refined.push(...pts.slice(6, 40));
  }
  refined.sort((a, b) => a.c - b.c);
  for (const q of refined) {
    if (!anyCost && q.c > before + 1e-12) break;
    if (q.c === Infinity) break;
    if (isFree(q.x, q.y, q.t)) {
      const moved = Math.hypot(q.x - p.u[0], q.y - p.u[1]) > 1e-9 || Math.abs(q.t - p.theta) > 1e-12;
      return { ux: q.x, uy: q.y, theta: q.t, cost: q.c, before, moved };
    }
  }
  return { ux: p.u[0], uy: p.u[1], theta: p.theta, cost: before, before, moved: false };
}

/**
 * Which source each piece takes, at full size, grown by the kerf: two pieces
 * clash when either's source touches the other's grown zone (closer than the
 * kerf, or overlapping). Updated piece by piece, so dragging stays cheap.
 */
export class Occupancy {
  constructor(out) {
    this.out = out;
    const { W: SW, H: SH } = out.source;
    Object.assign(this, { SW, SH, kerf: (out.manual && out.manual.kerfPx) || 0 });
    this.zone = new Uint16Array(SW * SH);
    this.fp = new Array(out.pieces.length).fill(null);
    this.grown = new Array(out.pieces.length).fill(null);
    this.boxes = regionInfo(out.labels, out.grid.W, out.grid.H, out.grid.n);
    for (const p of out.pieces) if (p.placed) this.set(p.id);
  }

  /** The source a placement of piece id would take (null if it leaves the source). */
  footprintOf(id, ux, uy, theta) {
    const p = this.out.pieces[id], g = this.out.grid;
    return footprint(this.out.labels, g.W, g.H, id, this.boxes[id], { theta, cx: p.c[0], cy: p.c[1], ux, uy }, this.SW, this.SH);
  }

  /** Every pixel within the kerf of a footprint (the footprint included). */
  grow(fp) {
    if (!(this.kerf > 0)) return fp;
    const { SW, SH } = this, r = this.kerf, R = Math.ceil(r), r2 = r * r, mark = new Set(fp);
    for (const q of fp) {
      if (mark.has(q - 1) && mark.has(q + 1) && mark.has(q - SW) && mark.has(q + SW)) continue;   // only the edge needs the disc
      const x = q % SW, y = Math.floor(q / SW);
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < SW && yy < SH && dx * dx + dy * dy <= r2) mark.add(yy * SW + xx);
      }
    }
    return [...mark];
  }

  /** Records piece id where it is now (or nowhere, if unplaced). */
  set(id) {
    if (this.grown[id]) for (const q of this.grown[id]) this.zone[q]--;
    this.fp[id] = null; this.grown[id] = null;
    const p = this.out.pieces[id];
    if (!p.placed) return;
    const fp = this.footprintOf(id, p.u[0], p.u[1], p.theta);
    if (!fp) { this.fp[id] = []; this.grown[id] = []; this.offSource = (this.offSource || new Set()).add(id); return; }
    if (this.offSource) this.offSource.delete(id);
    this.fp[id] = fp; this.grown[id] = this.grow(fp);
    for (const q of this.grown[id]) this.zone[q]++;
  }

  /**
   * Would piece id, placed so, be clear of every other piece (and on the source)?
   * Clear means none of its source lies in another's zone (that piece's source
   * grown by the kerf): more than the kerf from every other piece's source.
   */
  isFree(id, ux, uy, theta) {
    const fp = this.footprintOf(id, ux, uy, theta);
    if (!fp) return false;
    const own = new Set(this.grown[id] || []);
    for (const q of fp) if (this.zone[q] - (own.has(q) ? 1 : 0) > 0) return false;
    return true;
  }

  /** Ids of pieces that clash with another (or hang off the source). */
  clashes() {
    const out = [];
    for (let id = 0; id < this.fp.length; id++) {
      const fp = this.fp[id];
      if (!fp) continue;
      if (this.offSource && this.offSource.has(id)) { out.push(id); continue; }
      if (fp.some((q) => this.zone[q] > 1)) out.push(id);
    }
    return out;
  }
}

/**
 * Redraws piece p into the result (RGBA, output size) from the source (RGBA,
 * source size): bilinear, as freeform.js assembles; black if it is unplaced.
 */
export function renderPiece(out, result, source, p) {
  const { W } = out.grid, { W: SW, H: SH } = out.source, labels = out.labels;
  const co = Math.cos(p.theta), si = Math.sin(p.theta);
  const [bx0, by0, bx1, by1] = p.bbox;
  for (let Y = by0; Y <= by1; Y++) {
    for (let X = bx0; X <= bx1; X++) {
      if (labels[Y * W + X] !== p.id) continue;
      const o = 4 * (Y * W + X);
      if (!p.placed) { result[o] = result[o + 1] = result[o + 2] = 0; result[o + 3] = 255; continue; }
      const dx = X + 0.5 - p.c[0], dy = Y + 0.5 - p.c[1];
      const fx = p.u[0] + co * dx - si * dy - 0.5, fy = p.u[1] + si * dx + co * dy - 0.5;
      const x0 = Math.max(0, Math.min(SW - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(SH - 1, Math.floor(fy)));
      const x1 = Math.min(SW - 1, x0 + 1), y1 = Math.min(SH - 1, y0 + 1);
      const tx = Math.min(1, Math.max(0, fx - x0)), ty = Math.min(1, Math.max(0, fy - y0));
      for (let c = 0; c < 3; c++) {
        const a = source[4 * (y0 * SW + x0) + c], b = source[4 * (y0 * SW + x1) + c];
        const d = source[4 * (y1 * SW + x0) + c], e = source[4 * (y1 * SW + x1) + c];
        result[o + c] = Math.round((1 - ty) * ((1 - tx) * a + tx * b) + ty * ((1 - tx) * d + tx * e));
      }
      result[o + 3] = 255;
    }
  }
}

/** Piece p's error for the footer, as freeform.js reports it. */
export function errorOf(ctx, cost) {
  return Math.sqrt(cost / ctx.C) * ctx.scale;
}

/** Which piece covers output pixel (x, y), or -1. */
export function pieceAtTarget(out, x, y) {
  const { W, H } = out.grid;
  const X = Math.floor(x), Y = Math.floor(y);
  return X >= 0 && Y >= 0 && X < W && Y < H ? out.labels[Y * W + X] : -1;
}

/** Which placed piece's source covers source point (x, y), or -1 (the last drawn wins). */
export function pieceAtSource(out, x, y) {
  const { W, H } = out.grid;
  for (let i = out.pieces.length - 1; i >= 0; i--) {
    const p = out.pieces[i];
    if (!p.placed) continue;
    const co = Math.cos(p.theta), si = Math.sin(p.theta);
    const dx = x - p.u[0], dy = y - p.u[1];
    const X = Math.floor(p.c[0] + co * dx + si * dy), Y = Math.floor(p.c[1] - si * dx + co * dy);
    if (X >= 0 && Y >= 0 && X < W && Y < H && out.labels[Y * W + X] === p.id) return p.id;
  }
  return -1;
}
