import { section, check, num, pictureRGBA, noiseRGBA, makeRGBA } from './runner.js';
import { runPipeline } from '../src/pipeline.js';
import { footprint } from '../src/freeform.js';
import { regionInfo } from '../src/core/slab.js';
import { polyArea } from '../src/core/contour.js';
import { edt, components } from '../src/core/edt.js';
import { thinPixels } from '../src/core/segment.js';
import { freeformSVGs, freeformCSV } from '../src/core/svg.js';

/** Recomputes every placed piece's source footprint; returns them (null if any falls off the source). */
function footprints(out) {
  const { W, H, n } = out.grid, { W: SW, H: SH } = out.source;
  const boxes = regionInfo(out.labels, W, H, n);
  return out.pieces.map((p) => (p.placed ? footprint(out.labels, W, H, p.id, boxes[p.id],
    { theta: p.theta, cx: p.c[0], cy: p.c[1], ux: p.u[0], uy: p.u[1] }, SW, SH) : []));
}

/** Smallest pixel-center distance between footprints of different pieces (Infinity if < 2 pieces). */
function minGap(out, fps) {
  const { W: SW, H: SH } = out.source;
  let gap = Infinity;
  fps.forEach((fp, i) => {
    if (!fp || !fp.length) return;
    const m = new Uint8Array(SW * SH);
    for (const q of fp) m[q] = 1;
    const d = edt(m, SW, SH);
    fps.forEach((g, j) => { if (j !== i && g) for (const q of g) gap = Math.min(gap, d[q]); });
  });
  return gap;
}

export function run() {
  section('freeform', 'Prediction: every piece is one region and is placed; no two pieces share source, and with a ' +
    'kerf they are more than the kerf apart; unturned and quarter-turned pieces copy source pixels exactly; ' +
    'too small a source leaves pieces out and says so; runs repeat.');

  const tgt = pictureRGBA(160, 100), src = noiseRGBA(200, 150, 7);
  const base = { layout: 'freeform', outWidth: 240, printMm: 240, colorMatch: { mode: 'off' },
    freeform: { pieces: 16, searchWidth: 60, sourceScale: 6.25, angleStep: 90, follow: 0.5, smooth: 1 }, kerf: 0 };
  const out = runPipeline(src, tgt, base);
  const { W, H, n, f } = out.grid;
  const areaRatio = (out.source.W * out.source.H) / (W * H);
  check('sizes: output = f x work; the source has 6.25x the target\'s area (within rounding), in its own shape',
    W === 60 * f && f === 4 && Math.abs(areaRatio / 6.25 - 1) < 0.02 && Math.abs(out.source.W / out.source.H - 4 / 3) < 0.02,
    `${W}x${H}, source ${out.source.W}x${out.source.H} (${areaRatio.toFixed(2)}x the area), f ${f}`);
  check('every piece placed', out.stats.placed === n, `${out.stats.placed}/${n}, ${out.stats.candidatesTried} candidates tried`);
  let oneRegion = true;
  for (let L = 0; L < n; L++) {
    const m = new Uint8Array(W * H);
    for (let q = 0; q < W * H; q++) if (out.labels[q] === L) m[q] = 1;
    if (components(m, W, H).sizes.length !== 1) oneRegion = false;
  }
  check('every piece is one connected region at full size', oneRegion);
  const fps = footprints(out);
  const seen = new Uint8Array(out.source.W * out.source.H);
  let overlap = 0;
  for (const fp of fps) for (const q of fp) { if (seen[q]) overlap++; seen[q] = 1; }
  check('no source pixel is used by two pieces (footprints recomputed independently)', overlap === 0 && fps.every(Boolean));
  check('the footprints match the run\'s own map of used source',
    fps.every((fp, i) => fp.every((q) => out.owner[q] === i)));

  // exactness: unturned or quarter-turned pieces copy source pixels
  let exact = true, checked = 0;
  const S = out.images.source, R = out.images.result;
  for (const p of out.pieces) {
    const co = Math.round(Math.cos(p.theta)), si = Math.round(Math.sin(p.theta));
    for (let Y = p.bbox[1]; Y <= p.bbox[3]; Y += 3) for (let X = p.bbox[0]; X <= p.bbox[2]; X += 3) {
      if (out.labels[Y * W + X] !== p.id) continue;
      const dx = X + 0.5 - p.c[0], dy = Y + 0.5 - p.c[1];
      const qx = Math.floor(p.u[0] + co * dx - si * dy), qy = Math.floor(p.u[1] + si * dx + co * dy);
      for (let c = 0; c < 3; c++) if (R.data[4 * (Y * W + X) + c] !== S.data[4 * (qy * out.source.W + qx) + c]) exact = false;
      checked++;
    }
  }
  check('pieces at 0/90/180/270° are exact copies of source pixels', exact, `${checked} pixels sampled, ${out.stats.turned} pieces turned`);

  const { source: sSvg, layout: lSvg } = freeformSVGs(out, { widthMm: 240 });
  const turnedLabels = (sSvg.match(/<g transform="rotate\(/g) || []).length;
  check('cut sheet: one cut path and one number per placed piece; turned pieces\' numbers turned with them',
    (sSvg.match(/<path d="M[^"]*Z"/g) || []).length === out.pieces.reduce((t, p) => t + (p.placed ? p.cut.length : 0), 0) &&
    (sSvg.match(/<text /g) || []).length === out.stats.placed &&
    turnedLabels === out.stats.turned, `${turnedLabels} turned numbers`);
  check('cut sheet printed at the same scale: source width / result width in mm = source px / result px',
    sSvg.includes(`width="${(240 * out.source.W) / W}mm"`) && lSvg.includes('width="240mm"'));
  check('layout: every piece outlined and numbered upright', (lSvg.match(/<text /g) || []).length === n && !/rotate\(/.test(lSvg));
  const csv = freeformCSV(out, 240).trim().split('\n');
  check('CSV: a row per piece with source position, turn and destination in mm', csv.length === n + 1 &&
    csv[0] === 'piece,placed,src_x_mm,src_y_mm,turn_ccw_deg,dst_x_mm,dst_y_mm,area_mm2,error' &&
    csv.slice(1).every((r) => r.split(',').length === 9));

  const again = runPipeline(src, tgt, base);
  check('two runs are identical', again.images.result.data.every((v, i) => v === out.images.result.data[i]));

  // kerf: 3 output pixels (printMm = W, so 1 mm = 1 px)
  const kerfRun = runPipeline(src, tgt, { ...base, kerf: 3, freeform: { ...base.freeform, angleStep: 30 } });
  const kfps = footprints(kerfRun);
  const gap = minGap(kerfRun, kfps);
  check('kerf 3 px at 30° steps: every two pieces\' source more than 3 px apart', kerfRun.stats.kerfPx === 3 && gap > 3,
    `closest ${num(gap, 2)} px, ${kerfRun.stats.placed}/${kerfRun.grid.n} placed, ${kerfRun.stats.turned} turned`);
  const p0 = kerfRun.pieces.find((p) => p.placed);
  const aEdge = Math.abs(p0.outline.reduce((a, l) => a + polyArea(l), 0));
  const aCut = Math.abs(p0.cut.reduce((a, l) => a + polyArea(l), 0));
  check('outline area matches the piece\'s pixel count (within 4%)', Math.abs(aEdge / p0.area - 1) < 0.04, `${num(aEdge, 0)} vs ${p0.area}`);
  check('the cut outline (grown by half the kerf) is larger', aCut > aEdge * 1.02, `${num(aCut, 0)} vs ${num(aEdge, 0)}`);

  // too small a source: pieces left out, and the app is told
  const tight = runPipeline(src, tgt, { ...base, kerf: 6, freeform: { ...base.freeform, sourceScale: 1.05, pieces: 30 } });
  const unplaced = tight.pieces.filter((p) => !p.placed);
  let black = true;
  for (const p of unplaced) {
    const [x0, y0, x1, y1] = p.bbox;
    for (let Y = y0; Y <= y1; Y++) for (let X = x0; X <= x1; X++) {
      if (tight.labels[Y * tight.grid.W + X] === p.id && tight.images.result.data[4 * (Y * tight.grid.W + X)] !== 0) black = false;
    }
  }
  check('source barely larger than the target, big kerf: some pieces left out, noted, and left black',
    unplaced.length > 0 && tight.notes.some((t) => /did not fit/.test(t)) && black, `${unplaced.length}/${tight.grid.n} left out`);

  // min width (mm at the print width; here 1 mm = 1 px) and improvement passes; kerf still holds afterwards
  const mw = runPipeline(src, tgt, { ...base, kerf: 2, freeform: { ...base.freeform, follow: 1, minWidth: 6, angleStep: 30, refine: 0 } });
  const thinLeft = thinPixels(mw.labels, mw.grid.W, mw.grid.H, mw.grid.n, 3).reduce((a, v) => a + v, 0);
  check('min width 6 mm: no part of any piece thinner than 6 px', thinLeft === 0 && mw.stats.thinLeft === 0,
    `${thinLeft} thin px, ${mw.grid.n} pieces`);
  const better = runPipeline(src, tgt, { ...base, kerf: 2, freeform: { ...base.freeform, follow: 1, minWidth: 6, angleStep: 30, refine: 2 } });
  const r = better.stats.refine;
  check('improve 2 passes: total difference never higher; every piece still placed', r.after <= r.before + 1e-9 &&
    better.stats.placed === better.grid.n, `${r.accepted}/${r.tried} moves kept, ${num(100 * (1 - r.after / r.before), 1)}% lower`);
  const bf = footprints(better), bseen = new Uint8Array(better.source.W * better.source.H);
  let bOverlap = 0;
  for (const fp of bf) for (const q of fp) { if (bseen[q]) bOverlap++; bseen[q] = 1; }
  check('after improving: still no shared source, and pieces still more than the kerf apart', bOverlap === 0 && minGap(better, bf) > 2,
    `closest ${num(minGap(better, bf), 2)} px`);

  const lum = runPipeline(src, tgt, { ...base, compare: 'lum', colorMatch: { mode: 'hist', lightnessOnly: true } });
  check('compare on lightness, with lightness color match: all placed', lum.stats.placed === lum.grid.n && lum.stats.errorUnit === 'ΔL');

  // a picture into itself (larger copy): pieces should come back near their own places, unturned mostly
  const pic = pictureRGBA(160, 100), big = makeRGBA(320, 200, (x, y) => {
    const p = 4 * (Math.floor(y / 2) * 160 + Math.floor(x / 2));
    return [pic.data[p], pic.data[p + 1], pic.data[p + 2]];
  });
  const self = runPipeline(big, pic, { ...base, freeform: { ...base.freeform, sourceScale: 4, angleStep: 0 } });
  check('no turning (step 0): no piece turned', self.stats.turned === 0 && self.stats.angles === 1);

  // started from the top left: piece 1 is the one nearest that corner, and it is placed first, so the layout changes
  const corner = runPipeline(src, tgt, { ...base, greedyCenter: { x: 0, y: 0 } });
  const cb = regionInfo(corner.labels, W, H, n), d2 = cb.map((b) => (b.sx / b.count) ** 2 + (b.sy / b.count) ** 2);
  const nearest = d2.indexOf(Math.min(...d2));
  const moved = corner.pieces.some((p, i) => p.c[0] !== out.pieces[i].c[0] || p.c[1] !== out.pieces[i].c[1]);
  check('start from the top left: piece 1 is the one nearest the corner, every piece placed, and the layout differs from the middle',
    nearest === 0 && corner.stats.placed === n && moved, `nearest piece ${nearest + 1}, ${corner.stats.placed}/${n} placed`);
}
