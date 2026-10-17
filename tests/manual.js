import { section, check, num, pictureRGBA, mkRand } from './runner.js';
import { runPipeline } from '../src/pipeline.js';
import { placementCost, fineTune, Occupancy, renderPiece, pieceAtSource, pieceAtTarget } from '../src/manual.js';

export function run() {
  section('manual', 'Prediction: a placement scores what the automatic search scored; redrawing an untouched piece ' +
    'reproduces the result exactly; the automatic layout has no clashes, and moving a piece onto another is caught; ' +
    'fine-tuning a piece knocked off its spot brings it back (or better) without moving onto another piece; clicks ' +
    'find the right piece on either sheet.');

  const src = pictureRGBA(240, 180, 0.3), tgt = pictureRGBA(160, 100);
  const fixture = { layout: 'freeform', outWidth: 240, printMm: 240, kerf: 2, colorMatch: { mode: 'off' },
    freeform: { pieces: 14, searchWidth: 60, sourceScale: 6, angleStep: 30 } };
  const out = runPipeline(src, tgt, { ...fixture, compare: 'rgb' });
  const ctx = out.manual;
  // the automatic score is at integer search positions; the editor's reads the same samples
  // (turned pieces are sampled a little differently, so the two agree closely rather than exactly)
  const worstOf = (o) => {
    let w = 0;
    for (const p of o.pieces) {
      if (p.placed) w = Math.max(w, Math.abs(placementCost(o.manual, p, p.u[0], p.u[1], p.theta) - p.cost) / Math.max(1e-9, p.cost));
    }
    return w;
  };
  const worst = worstOf(out);
  check('a placement scores what the automatic search scored (within 1%, RGB)', worst < 0.01, `worst ${num(100 * worst, 3)}%`);
  const worstLab = worstOf(runPipeline(src, tgt, { ...fixture, compare: 'lab' }));
  check('... and comparing in Lab (within 2%)', worstLab < 0.02, `worst ${num(100 * worstLab, 3)}%`);

  const R = new Uint8ClampedArray(out.images.result.data);
  for (const p of out.pieces) renderPiece(out, R, out.images.source.data, p);
  let diff = 0;
  for (let i = 0; i < R.length; i++) diff = Math.max(diff, Math.abs(R[i] - out.images.result.data[i]));
  check('redrawing every untouched piece reproduces the result', diff <= 1, `max difference ${diff}`);

  const occ = new Occupancy(out);
  check('the automatic layout (kerf 2 px) has no clashes', occ.clashes().length === 0);
  // move piece 0 onto piece 1's spot: both clash
  const p0 = out.pieces[0], p1 = out.pieces[1], save = [...p0.u];
  p0.u = [...p1.u];
  occ.set(0);
  const cl = occ.clashes();
  check('moving a piece onto another: both flagged; the spot is not free', cl.includes(0) && cl.includes(1) && !occ.isFree(0, p1.u[0], p1.u[1], p0.theta),
    `clashing ${cl.join(', ')}`);
  p0.u = save; occ.set(0);
  check('moved back: no clashes', occ.clashes().length === 0);

  // knock pieces off their spots; fine-tuning brings each back near it, or to something no worse
  let back = 0, noWorse = 0, free = 0, tried = 0;
  for (const p of out.pieces.slice(0, 8)) {
    if (!p.placed) continue;
    tried++;
    const orig = { u: [...p.u], t: p.theta, c: p.cost };
    p.u = [p.u[0] + 1.6 * ctx.f, p.u[1] - 1.2 * ctx.f]; p.theta += (3 * Math.PI) / 180;
    occ.set(p.id);
    const r = fineTune(ctx, p, (x, y, t) => occ.isFree(p.id, x, y, t));
    if (r.cost <= placementCost(ctx, p, p.u[0], p.u[1], p.theta) + 1e-12 && r.cost <= orig.c * 1.02 + 1e-9) noWorse++;
    if (Math.hypot(r.ux - orig.u[0], r.uy - orig.u[1]) < 0.75 * ctx.f && Math.abs(r.theta - orig.t) < (1.5 * Math.PI) / 180) back++;
    p.u = [r.ux, r.uy]; p.theta = r.theta;
    occ.set(p.id);
    if (!occ.clashes().includes(p.id)) free++;
  }
  check('fine-tuning a piece knocked 2 search pixels and 3 degrees off: no worse than where it was, and clear of the others',
    noWorse === tried && free === tried, `${noWorse}/${tried} no worse, ${back}/${tried} back within 0.75 px and 1.5 degrees, ${free}/${tried} clear`);
  // a sharp best spot: noise pieces planted in a noise source; knocked off, fine-tuning finds each exactly
  {
    const w = 40, h = 30, sw = 120, sh = 90, rand = mkRand(4);
    const labelsW = new Int32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) labelsW[y * w + x] = (y < 15 ? 0 : 2) + (x < 20 ? 0 : 1);
    const T = Float32Array.from({ length: w * h }, () => rand());
    const S = Float32Array.from({ length: sw * sh }, () => rand());
    const offsets = [[30, 20], [60, 25], [35, 55], [70, 50]];
    const pieces = [0, 1, 2, 3].map((id) => {
      const [ox, oy] = offsets[id];
      let sx = 0, sy = 0, n = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (labelsW[y * w + x] !== id) continue;
        S[(y + oy) * sw + x + ox] = T[y * w + x];
        sx += x; sy += y; n++;
      }
      const c = [Math.round(sx / n) + 0.5, Math.round(sy / n) + 0.5];
      return { id, c, u: [c[0] + ox, c[1] + oy], theta: 0 };
    });
    const sctx = { T, S, C: 1, w, h, sw, sh, f: 1, labelsW, scale: 255 };
    let exact = 0;
    for (const p of pieces) {
      const truth = [...p.u];
      p.u = [p.u[0] + 1.6, p.u[1] - 1.2]; p.theta = (3 * Math.PI) / 180;
      const r = fineTune(sctx, p, () => true);
      if (Math.hypot(r.ux - truth[0], r.uy - truth[1]) < 0.1 && Math.abs(r.theta) < (0.2 * Math.PI) / 180 && r.cost < 1e-3 * r.before) exact++;
    }
    check('a sharp best spot (noise planted in noise): knocked 1.6 + 1.2 px and 3 degrees off, fine-tuning finds it',
      exact === pieces.length, `${exact}/${pieces.length} found to 0.1 px and 0.2 degrees`);
    // a piece that must move, where everything within 15 search pixels is taken: the widened search reaches past it
    const p = pieces[0];
    p.u = [p.c[0] + 30, p.c[1] + 20]; p.theta = 0;
    const blocked = (x, y) => Math.hypot(x - p.u[0], y - p.u[1]) <= 15;
    let r = null;
    for (const radius of [6, 12, 24]) { r = fineTune(sctx, p, (x, y) => !blocked(x, y), { radius, anyCost: true }); if (r.moved) break; }
    check('a clashing piece with everything within 15 px taken: the widened search finds a free spot beyond',
      r.moved && !blocked(r.ux, r.uy), r.moved ? `moved ${num(Math.hypot(r.ux - p.u[0], r.uy - p.u[1]), 1)} px` : 'not moved');
  }

  // a piece flush against the source's edge scores (as the layout's footprint allows it there)
  {
    const p = out.pieces.find((q) => q.placed && q.theta % (Math.PI / 2) !== 0) || out.pieces[0];
    const occ2 = new Occupancy(out);
    let x = p.u[0];
    while (occ2.footprintOf(p.id, x - 0.25, p.u[1], p.theta)) x -= 0.25;   // slide left until one more step leaves the source
    check('a turned piece flush against the source\'s edge has a finite score', Number.isFinite(placementCost(ctx, p, x, p.u[1], p.theta)),
      `${num((p.theta * 180) / Math.PI, 1)} degrees, center at x = ${num(x, 2)}`);
  }

  // big search sizes: a label map of 300k pixels does not overflow the argument list
  {
    const w = 640, h = 480, bigCtx = { T: new Float32Array(w * h), S: new Float32Array(w * h * 4), C: 1, w, h, sw: 2 * w, sh: 2 * h, f: 1,
      labelsW: new Int32Array(w * h), scale: 255 };
    let ok = true;
    try { placementCost(bigCtx, { id: 0, c: [w / 2, h / 2] }, w, h, 0); } catch { ok = false; }
    check('a 640 x 480 search (307,200 labels) scores without overflowing', ok);
  }

  // a piece dropped onto another clashes; fine-tuning it with anyCost (it must move) finds a free spot
  {
    const a = out.pieces[3], b = out.pieces[4];
    a.u = [b.u[0] + 2, b.u[1] + 2];
    occ.set(3);
    const before = occ.clashes().includes(3);
    let r = null;
    for (const radius of [6, 12, 24]) {
      r = fineTune(ctx, a, (x, y, t) => occ.isFree(3, x, y, t), { radius, anyCost: true });
      if (r.moved) break;
    }
    a.u = [r.ux, r.uy]; a.theta = r.theta;
    occ.set(3);
    check('dropped onto another piece, then fine-tuned: moved to a free spot, nothing clashes', before && r.moved && occ.clashes().length === 0,
      `moved ${num(Math.hypot(r.ux - b.u[0], r.uy - b.u[1]), 1)} px from the other's center`);
  }

  // clicks: a piece's source center finds it; its target center finds it
  const hits = out.pieces.filter((p) => p.placed && pieceAtSource(out, p.u[0], p.u[1]) === p.id && pieceAtTarget(out, p.c[0], p.c[1]) === p.id).length;
  check('a click on a piece\'s center finds it, on the source and on the result', hits >= out.stats.placed - 1, `${hits}/${out.stats.placed}`);

  // unplaced pieces draw black
  const q = out.pieces[2];
  q.placed = false;
  renderPiece(out, R, out.images.source.data, q);
  let black = true;
  for (let Y = q.bbox[1]; Y <= q.bbox[3]; Y++) for (let X = q.bbox[0]; X <= q.bbox[2]; X++) {
    if (out.labels[Y * out.grid.W + X] === q.id && R[4 * (Y * out.grid.W + X)] !== 0) black = false;
  }
  check('an unplaced piece draws black', black);
}
