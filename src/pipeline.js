// The whole chain, DOM-free: the worker runs it, and so does the harness.
//
//   fit       source turned (if its orientation disagrees) and cropped to the
//             grid's aspect; both images resampled onto the grid
//   recolor   a COPY of the source moved toward the target's colors (paletteSwap),
//             for matching only
//   compare   thumbnails of every piece and slot, in RGB, Lab or lightness
//             (Lab's L alone); with rotation,
//             the pieces' thumbnails in every allowed orientation too
//   assign    greedy (middle out) or optimal, each piece at its best turn
//   assemble  the result, from the original source pixels
//
// Same-image mode: the target is the source itself (same crop), and no piece may
// stay in its own slot.

import { fromRGBA, toRGBA, rotate90ccw, resampleRect, makeRaster } from './core/raster.js';
import { gridFor, fitSource, thumbnails, centerOrder } from './core/grid.js';
import { toSpace, UNIT_LAB_DE } from './core/color.js';
import { recolor } from './core/paletteSwap.js';
import { solveGreedy, solveOptimal } from './core/assign.js';
import { buildPieces } from './core/pieces.js';
import { allowedTurns, turnThumbs } from './core/turn.js';
import { runFreeform, runFreeformAsync, FREEFORM_DEFAULTS } from './freeform.js';
import { quadSplit, matchQuadtree, QUAD_DEFAULTS } from './quadtree.js';
import { finishTwoSided, TWOSIDED_DEFAULTS } from './twosided.js';
import { maskSet, eachPixel, fits, tabTurns } from './core/tabs.js';
import { metricFor } from './core/metric.js';
import { assemble } from './core/assemble.js';

export const DEFAULTS = {
  layout: 'grid',        // 'grid' | 'quadtree' | 'freeform' (cut from an oversized source) | 'twosided'
  freeform: { ...FREEFORM_DEFAULTS },
  quad: { ...QUAD_DEFAULTS },
  twoSided: { ...TWOSIDED_DEFAULTS },
  printMm: 200,          // print width of the result, for the SVGs and the kerf
  kerf: 0,               // mm: the cutting beam's width (0 for scissors or a blade)
  labels: true,          // numbers engraved on the cut sheet
  cols: 24,
  rows: 24,
  square: true,
  outWidth: 720,
  autoRotate: true,
  crop: { cx: 0.5, cy: 0.5, zoom: 1 },
  method: 'optimal',     // 'greedy' | 'optimal'
  k: 4,                  // thumbnail size compared, across
  compare: 'rgb',        // 'rgb' | 'lab' | 'lum' (L alone)
  metric: 'ssd',         // 'ssd' (summed squared difference) | 'ssim' (structural similarity)
  // photomosaicFn's default paletteSwapParams = {2, 'rgb'}; mode 'off' | 'meanstd' | 'hist' | 'mkl' | 'palette'
  colorMatch: { mode: 'hist', space: 'rgb', lightnessOnly: false, strength: 1 },
  tabs: { style: 'off', size: 1 },  // jigsaw tabs on grid and two-sided pieces: 'off' | 'classic' | 'twin'
  rotation: 'none',      // 'none' | '180' | '90' (quarter turns: square pieces only)
  sameImage: false,
};

/**
 * Above this many pieces the optimal solver gets slow (O(n^3)); the app warns.
 * Measured in Chrome: 456 pieces 0.12 s, 2880 pieces 8.5 s.
 */
export const OPTIMAL_WARN = 2000;

/** Every third value (L) of a unit-Lab buffer. */
function lightness(data) {
  const out = new Float32Array(data.length / 3);
  for (let i = 0; i < out.length; i++) out[i] = data[3 * i];
  return out;
}

/** Normalized settings: DEFAULTS under whatever is given, nested objects included. */
export function withDefaults(settings = {}) {
  return { ...DEFAULTS, ...settings, crop: { ...DEFAULTS.crop, ...(settings.crop || {}) },
    colorMatch: { ...DEFAULTS.colorMatch, ...(settings.colorMatch || {}) },
    freeform: { ...DEFAULTS.freeform, ...(settings.freeform || {}) },
    quad: { ...DEFAULTS.quad, ...(settings.quad || {}) },
    twoSided: { ...DEFAULTS.twoSided, ...(settings.twoSided || {}) },
    tabs: { ...DEFAULTS.tabs, ...(settings.tabs || {}) } };
}

/**
 * The grid and the source's fit, from the image sizes alone (the app draws its
 * crop overlay from this, so it always agrees with the run). In same-image mode
 * the grid follows the source's own crop, unturned, so source and target agree.
 */
export function planFit(srcW, srcH, tgtW, tgtH, settings) {
  const s = withDefaults(settings);
  if (s.sameImage) {
    const fit0 = fitSource(srcW, srcH, srcW / srcH, { ...s.crop, autoRotate: false });
    const g = gridFor(fit0.rect.w, fit0.rect.h, s);
    return { g, fit: fitSource(srcW, srcH, g.W / g.H, { ...s.crop, autoRotate: false }) };
  }
  const g = gridFor(tgtW, tgtH, s);
  return { g, fit: fitSource(srcW, srcH, g.W / g.H, { ...s.crop, autoRotate: s.autoRotate }) };
}

/**
 * runPipeline, with freeform's searches spread over `pool` (src/searchPool.js)
 * when one is given. The worker uses this; the result is the same.
 */
export async function runPipelineAsync(srcRGBA, tgtRGBA, settings = {}, { onProgress = () => {}, pool = null } = {}) {
  if (settings.layout === 'freeform' && pool) {
    return runFreeformAsync(srcRGBA, tgtRGBA || srcRGBA, withDefaults({ ...settings, sameImage: false }), { onProgress, pool });
  }
  return runPipeline(srcRGBA, tgtRGBA, settings, { onProgress });
}

/**
 * @param {{width,height,data}} srcRGBA  pieces come from here
 * @param {{width,height,data}|null} tgtRGBA  rebuilt; ignored in same-image mode
 * @param {object} settings  see DEFAULTS
 * @param {{onProgress?:(stage:string)=>void}} hooks
 */
export function runPipeline(srcRGBA, tgtRGBA, settings = {}, { onProgress = () => {} } = {}) {
  if (settings.layout === 'freeform') {
    // same-image mode does not apply: the source must be larger than the target
    return runFreeform(srcRGBA, tgtRGBA || srcRGBA, withDefaults({ ...settings, sameImage: false }), { onProgress });
  }
  // a two-sided puzzle needs two images
  const same = settings.layout !== 'twosided' && (!!settings.sameImage || !tgtRGBA);
  const s = withDefaults({ ...settings, sameImage: same });
  const timing = {};
  let t0 = performance.now();
  const lap = (name) => { const t = performance.now(); timing[name] = t - t0; t0 = t; };

  onProgress('fitting');
  const src = fromRGBA(srcRGBA);
  const tgt = same ? src : fromRGBA(tgtRGBA);
  const { g, fit } = planFit(src.w, src.h, tgt.w, tgt.h, s);
  const srcWork = resampleRect(fit.rotate ? rotate90ccw(src) : src, fit.rect, g.W, g.H);
  const tgtWork = same ? srcWork : resampleRect(tgt, { x: 0, y: 0, w: tgt.w, h: tgt.h }, g.W, g.H);
  lap('fit');

  onProgress('matching colors');
  const matchSrc = recolor(srcWork, tgtWork, s.colorMatch);
  lap('recolor');

  onProgress('comparing');
  const A = thumbnails(matchSrc, g, s.k), B = thumbnails(tgtWork, g, s.k);
  if (s.layout === 'twosided') return finishTwoSided(srcWork, tgtWork, matchSrc, g, fit, s, timing, lap, onProgress);
  if (s.layout === 'quadtree') return finishQuadtree(srcWork, tgtWork, matchSrc, g, fit, s, timing, lap, onProgress);
  const lum = s.compare === 'lum';
  const Ad = s.compare === 'rgb' ? A.data : toSpace(A.data, 'lab');
  const Bd = s.compare === 'rgb' ? B.data : toSpace(B.data, 'lab');
  const allowedT = allowedTurns(s.rotation, g.tw, g.th), limited = allowedT.limited;
  const tabbed = s.tabs.style !== 'off';
  const turns = tabbed ? tabTurns(s.tabs.style, allowedT.turns) : allowedT.turns;
  // turned as triples, then (for lightness) reduced to L
  const keep = (data) => (lum ? lightness(data) : data);
  const d = lum ? A.d / 3 : A.d;
  const metric = metricFor(s.metric, { kx: A.kx, ky: A.ky, C: lum ? 1 : 3, d, scale: s.compare === 'rgb' ? 255 : UNIT_LAB_DE });
  const As = turns.map((q) => ({ q, data: metric.prep(keep(turnThumbs(Ad, g.n, A.kx, A.ky, q))) }));
  const Bk = metric.prep(keep(Bd));
  lap('thumbnails');

  const progress = (done, n) => onProgress(`placing pieces ${done}/${n}`);
  // tabbed pieces only go where their shape fits (a border piece needs a slot with the same flat sides)
  const opts = { forbidSame: same, onProgress: progress, allowed: tabbed ? (i, j, q) => fits(i, j, q, g) : null,
    cost: metric.kind === 'ssd' ? null : metric.cost };
  const { slotPiece, slotCost, slotRot } = s.method === 'greedy'
    ? solveGreedy(As, Bk, g.n, d, centerOrder(g), opts)
    : solveOptimal(As, Bk, g.n, d, opts);
  lap('assign');

  onProgress('assembling');
  const pieces = buildPieces(g, slotPiece, slotCost, slotRot);
  // error per piece: RMS difference per thumbnail value, in 0-255 (RGB) or ΔE (Lab)
  let total = 0, moved = 0, turned = 0;
  for (const p of pieces) {
    p.error = metric.error(p.cost);
    total += p.cost;
    if (p.src.x !== p.dst.x || p.src.y !== p.dst.y) moved++;
    if (p.rot) turned++;
  }
  let result;
  if (tabbed) {
    // every piece with its own shape: its knobs carry the source beyond its square
    result = makeRaster(g.W, g.H);
    const masks = maskSet(s.tabs.style, g, s.tabs.size);
    for (const p of pieces) {
      const from = p.id, to = p.dst.r * g.cols + p.dst.c;
      eachPixel(masks, g, from, to, p.rot, (sx, sy, dx, dy) => {
        const si = 3 * (sy * g.W + sx), di = 3 * (dy * g.W + dx);
        result.data[di] = srcWork.data[si]; result.data[di + 1] = srcWork.data[si + 1]; result.data[di + 2] = srcWork.data[si + 2];
      });
    }
  } else {
    result = assemble(srcWork, g, pieces);
  }
  lap('assemble');

  const notes = [];
  if (tabbed && s.tabs.style === 'classic' && allowedT.turns.length > 1) notes.push('Classic tabs only fit one way round, so pieces do not turn.');
  if (fit.rotate) notes.push('Source turned a quarter to match the target\'s orientation.');
  if (limited) notes.push('Pieces are not square, so they turn by half turns only.');
  return {
    mode: 'grid',
    grid: g,
    fit,
    settings: s,
    slotPiece,
    pieces,
    stats: {
      totalCost: total,
      meanError: pieces.reduce((a, p) => a + p.error, 0) / g.n,
      errorUnit: metric.unit || { rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[s.compare] || '/255',
      moved,
      turned,
      turns,
      thumb: { kx: A.kx, ky: A.ky },
    },
    images: {
      source: toRGBA(srcWork),
      target: toRGBA(tgtWork),
      result: toRGBA(result),
      recolored: matchSrc === srcWork ? null : toRGBA(matchSrc),
    },
    notes,
    timing,
  };
}

/** The quadtree layout's matching and assembly, after the shared fit and recolor. */
function finishQuadtree(srcWork, tgtWork, matchSrc, g, fit, s, timing, lap, onProgress) {
  onProgress('splitting');
  const lab = toSpace(tgtWork.data, 'lab');
  const rects = quadSplit(lab, g.W, g.H, { tile: g.tw, cols: g.cols, rows: g.rows, levels: s.quad.levels, pieces: s.quad.pieces });
  lap('split');
  const { pieces, classes } = matchQuadtree(matchSrc, tgtWork, rects, g.W, g.H, s, { onProgress });
  lap('assign');
  onProgress('assembling');
  let moved = 0, turned = 0;
  for (const p of pieces) {
    if (p.src.x !== p.dst.x || p.src.y !== p.dst.y) moved++;
    if (p.rot) turned++;
  }
  const result = assemble(srcWork, g, pieces);
  lap('assemble');
  const notes = [];
  if (fit.rotate) notes.push('Source turned a quarter to match the target\'s orientation.');
  notes.push(`Sizes: ${classes.map((c) => `${c.count} × ${c.size} px`).join(', ')}.`);
  return {
    mode: 'quadtree',
    grid: { ...g, n: pieces.length, tw: Math.min(...classes.map((c) => c.size)), th: Math.min(...classes.map((c) => c.size)), base: g.tw },
    fit,
    settings: s,
    pieces,
    classes,
    stats: {
      meanError: pieces.reduce((a, p) => a + p.error, 0) / pieces.length,
      errorUnit: s.metric === 'ssim' ? '1−SSIM' : { rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[s.compare] || '/255',
      moved, turned,
      turns: allowedTurns(s.rotation, 2, 2).turns,
    },
    images: {
      source: toRGBA(srcWork),
      target: toRGBA(tgtWork),
      result: toRGBA(result),
      recolored: matchSrc === srcWork ? null : toRGBA(matchSrc),
    },
    notes,
    timing,
  };
}
