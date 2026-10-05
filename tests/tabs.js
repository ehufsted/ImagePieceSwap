import { section, check, pictureRGBA, noiseRGBA, mkRand } from './runner.js';
import { maskSet, eachPixel, fits, frameSides, turnSides, tabbedCuts, TOP, LEFT } from '../src/core/tabs.js';
import { turnPoint } from '../src/core/turn.js';
import { runPipeline } from '../src/pipeline.js';
import { mirrorSlot } from '../src/twosided.js';
import { buildCutSheet, buildBackSheet } from '../src/core/cutsheet.js';
import { cutSheetDXF, parseDXF } from '../src/core/dxf.js';

/** How many times each grid pixel is covered when piece `from[j]` sits in slot j turned q[j]; outside counts too. */
function coverage(masks, g, from, q) {
  const cov = new Uint16Array(g.W * g.H);
  let outside = 0;
  for (let j = 0; j < g.n; j++) {
    eachPixel(masks, g, from[j], j, q[j], (sx, sy, dx, dy) => {
      if (dx < 0 || dy < 0 || dx >= g.W || dy >= g.H) outside++; else cov[dy * g.W + dx]++;
    });
  }
  return { once: cov.every((v) => v === 1), outside, max: Math.max(...cov), min: Math.min(...cov) };
}

/** A random arrangement where every piece fits its slot: within each kind (corner, edge, inner), with the turn that fits. */
function randomFit(g, seed, turnsAllowed) {
  const rand = mkRand(seed), from = new Int32Array(g.n), q = new Int32Array(g.n);
  const kinds = new Map();
  for (let i = 0; i < g.n; i++) {
    // pieces that can trade: the same flat sides up to an allowed turn
    const key = turnsAllowed.map((t) => turnSides(frameSides(i, g), t)).sort((a, b) => a - b).join(',');
    if (!kinds.has(key)) kinds.set(key, []);
    kinds.get(key).push(i);
  }
  for (const list of kinds.values()) {
    const perm = list.slice();
    for (let k = perm.length - 1; k > 0; k--) { const r = Math.floor(rand() * (k + 1)); [perm[k], perm[r]] = [perm[r], perm[k]]; }
    list.forEach((slot, k) => {
      from[slot] = perm[k];
      const ok = turnsAllowed.filter((t) => fits(perm[k], slot, t, g));
      q[slot] = ok[Math.floor(rand() * ok.length)];
    });
  }
  return { from, q };
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function run() {
  section('tabs', 'Prediction: tabbed pieces tile the picture, every pixel covered exactly once, in their own places ' +
    'and shuffled within their kinds; twin pieces are unchanged by a quarter turn, classic ones are not; tabbed results ' +
    'are the source\'s pixels under each piece\'s true shape, a shuffled copy is rebuilt exactly, and a two-sided tabbed ' +
    'puzzle, simulated from its printed sheets, shows B exactly.');

  const g = { cols: 6, rows: 4, tw: 30, th: 30, W: 180, H: 120, n: 24 };
  for (const style of ['classic', 'twin']) {
    const masks = maskSet(style, g);
    const own = coverage(masks, g, Int32Array.from({ length: g.n }, (_, i) => i), new Int32Array(g.n));
    check(`${style}: pieces in their own places cover every pixel exactly once, nothing outside the picture`,
      own.once && own.outside === 0, `min ${own.min}, max ${own.max}, outside ${own.outside}`);
    const turns = style === 'twin' ? [0, 1, 2, 3] : [0];
    let allOnce = true;
    for (let seed = 1; seed <= 5; seed++) {
      const { from, q } = randomFit(g, seed, turns);
      const c = coverage(masks, g, from, q);
      if (!c.once || c.outside) allOnce = false;
    }
    check(`${style}: shuffled within their kinds${style === 'twin' ? ' and turned' : ''}, they still cover every pixel exactly once (5 shuffles)`, allOnce);
  }
  const tw = maskSet('twin', g).get(0), cl = maskSet('classic', g).get(0), ms = maskSet('twin', g);
  const turned = (m, q) => {
    const o = new Uint8Array(m.length);
    for (let y = 0; y < ms.H2; y++) for (let x = 0; x < ms.W2; x++) { const [X, Y] = turnPoint(q, x, y, ms.W2, ms.H2); o[Y * ms.W2 + X] = m[y * ms.W2 + x]; }
    return o;
  };
  check('twin: an inner piece is unchanged by a quarter turn; classic: it is not', [1, 2, 3].every((q) => same(turned(tw, q), tw)) && !same(turned(cl, 1), cl));
  check('a corner piece fits another corner only turned to match; classic pieces only unturned',
    fits(0, g.cols - 1, 3, g) && !fits(0, g.cols - 1, 0, g) && frameSides(0, g) === (TOP | LEFT) && !fits(0, 1, 0, g));

  // the grid pipeline with tabs
  const src = noiseRGBA(180, 120, 5), tgt = pictureRGBA(180, 120);
  const base = { cols: 6, outWidth: 180, k: 3, colorMatch: { mode: 'off' }, autoRotate: false };
  const out = runPipeline(src, tgt, { ...base, rotation: '90', tabs: { style: 'twin', size: 1 } });
  const og = out.grid, om = maskSet('twin', og);
  const fitsAll = out.pieces.every((p) => fits(p.id, p.dst.r * og.cols + p.dst.c, p.rot, og));
  let exact = true;
  const cov = new Uint16Array(og.W * og.H);
  for (const p of out.pieces) {
    eachPixel(om, og, p.id, p.dst.r * og.cols + p.dst.c, p.rot, (sx, sy, dx, dy) => {
      cov[dy * og.W + dx]++;
      for (let c = 0; c < 3; c++) if (out.images.result.data[4 * (dy * og.W + dx) + c] !== out.images.source.data[4 * (sy * og.W + sx) + c]) exact = false;
    });
  }
  check('grid, twin tabs, quarter turns: every piece where its shape fits; every result pixel from exactly one piece, the source\'s pixel under it',
    fitsAll && exact && cov.every((v) => v === 1), `${out.stats.turned} turned`);
  const cls = runPipeline(src, tgt, { ...base, rotation: '90', tabs: { style: 'classic', size: 1 } });
  check('classic tabs: no piece turns, and the app says why', cls.stats.turned === 0 && cls.notes.some((t) => /Classic/.test(t)));

  // scramble: a target made of the source's own tabbed pieces, shuffled within kinds and turned, rebuilt exactly
  {
    const S = out.images.source, { from, q } = randomFit(og, 9, [0, 1, 2, 3]);
    const T = { width: og.W, height: og.H, data: new Uint8ClampedArray(og.W * og.H * 4) };
    for (let j = 0; j < og.n; j++) {
      eachPixel(om, og, from[j], j, q[j], (sx, sy, dx, dy) => {
        for (let c = 0; c < 4; c++) T.data[4 * (dy * og.W + dx) + c] = S.data[4 * (sy * og.W + sx) + c];
      });
    }
    const rb = runPipeline(S, T, { ...base, rotation: '90', k: 30, tabs: { style: 'twin', size: 1 } });
    check('a copy of the source shuffled and turned as tabbed pieces is rebuilt exactly', same(rb.images.result.data, T.data));
  }

  // two-sided with tabs: simulate the physical puzzle from the two printed sheets, with the true shapes
  for (const style of ['twin', 'classic']) {
    const two = runPipeline(src, tgt, { ...base, layout: 'twosided', rotation: '90', tabs: { style, size: 1 } });
    const tg = two.grid, tm = maskSet(style, tg), A = two.images.source, Ap = two.images.result, B = two.images.target, Bp = two.images.bprime;
    const W = tg.W;
    const backCov = new Uint16Array(W * tg.H), frontCov = new Uint16Array(W * tg.H);
    let bOk = true, bpOk = true;
    for (const p of two.pieces) {
      const slotB = p.dst.r * tg.cols + p.dst.c;
      // arrangement 2, seen from the front: the piece in slot m(b) turned q
      eachPixel(tm, tg, p.id, mirrorSlot(slotB, tg), p.rot, (sx, sy, dx, dy) => {
        // its front (cut from A at sx, sy) shows there; its back is seen from behind at the mirror
        frontCov[dy * W + dx]++;
        const backPrinted = 4 * (sy * W + (W - 1 - sx));   // the back print, read from behind, under this point of the piece
        const viewB = 4 * (dy * W + (W - 1 - dx));
        backCov[dy * W + (W - 1 - dx)]++;
        for (let c = 0; c < 3; c++) {
          if (Ap.data[backPrinted + c] !== B.data[viewB + c]) bOk = false;
          if (A.data[4 * (sy * W + sx) + c] !== Bp.data[4 * (dy * W + dx) + c]) bpOk = false;
        }
      });
    }
    check(`two-sided, ${style} tabs: from the printed sheets, rearranged back up the backs show B exactly, every pixel once; the fronts show B' exactly`,
      bOk && bpOk && backCov.every((v) => v === 1) && frontCov.every((v) => v === 1), `${two.stats.turned} turned`);
  }

  // cut sheets: open curves, one per inner edge, plus the frame; DXF open polylines; the layout's curves mirrored for the back
  const sheet = buildCutSheet(out, { widthMm: 180 });
  const inner = (og.cols - 1) * og.rows + (og.rows - 1) * og.cols;
  const dxf = parseDXF(cutSheetDXF(sheet));
  const open = dxf.entities.filter((e) => e.type === 'POLYLINE' && e.codes.some((c) => c[0] === 70 && c[1] === '0'));
  const ends = sheet.paths.every((l) => {
    const [x0, y0, x1, y1] = [l.xs[0], l.ys[0], l.xs.at(-1), l.ys.at(-1)];
    return [x0, x1].every((x) => Math.abs(x / og.tw - Math.round(x / og.tw)) < 1e-9) && [y0, y1].every((y) => Math.abs(y / og.th - Math.round(y / og.th)) < 1e-9);
  });
  check('tabbed cut sheet: one curve per inner edge, ending on grid corners, plus the frame; no spacing for the kerf',
    sheet.paths.length === inner && sheet.loops.length === 1 && ends && sheet.W === og.W && open.length === inner,
    `${sheet.paths.length} curves`);
  const back = buildBackSheet(out, { widthMm: 180, kerfMm: 2 });
  check('tabbed back print: the picture as it is (not spaced), nothing cut', back.W === og.W && back.paths.length === 0 && back.loops.length === 0);
  const fwd = tabbedCuts('twin', og), mir = tabbedCuts('twin', og, 1, true);
  check('the curves seen from behind are the mirror image', fwd.every((l, i) => l.xs.every((x, k) => Math.abs(mir[i].xs[k] - (og.W - x)) < 1e-9)));
}
