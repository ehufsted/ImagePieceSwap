import { section, check, num, pictureRGBA, mkRand } from './runner.js';
import { fromRGBA } from '../src/core/raster.js';
import { rgbToLab } from '../src/core/color.js';
import { segment, repair, upsampleLabels, thinPixels, enforceMinWidth } from '../src/core/segment.js';
import { components } from '../src/core/edt.js';

const labOf = (im) => {
  const lab = new Float32Array(im.data.length);
  for (let p = 0; p < lab.length; p += 3) lab.set(rgbToLab(im.data[p], im.data[p + 1], im.data[p + 2]), p);
  return lab;
};

/** How many 4-connected parts each label has. */
function partsPerLabel(labels, w, h, n) {
  const parts = new Int32Array(n);
  for (let L = 0; L < n; L++) {
    const m = new Uint8Array(w * h);
    let any = false;
    for (let q = 0; q < w * h; q++) if (labels[q] === L) { m[q] = 1; any = true; }
    parts[L] = any ? components(m, w, h).sizes.length : 0;
  }
  return parts;
}

export function run() {
  section('core.segment', 'Prediction: about the asked number of pieces, every one a single connected region ' +
    'covering the target; with "follow edges" high, no piece straddles a sharp edge; upsampling keeps each piece ' +
    'one region with f^2 its area.');

  const w = 80, h = 60;
  const pic = fromRGBA(pictureRGBA(w, h));
  const s = segment(labOf(pic), w, h, { n: 24, follow: 0.5, smooth: 1 });
  const parts = partsPerLabel(s.labels, w, h, s.n);
  check('about the number asked (24 +- 40%)', s.n >= 15 && s.n <= 34, `${s.n} pieces, ${s.iterations} iterations`);
  check('every pixel labelled 0..n-1', s.labels.every((L) => L >= 0 && L < s.n));
  check('every piece is ONE connected region', parts.every((c) => c === 1), `parts ${[...new Set(parts)].join(',')}`);
  const sizes = new Int32Array(s.n);
  for (const L of s.labels) sizes[L]++;
  check('no piece below a fifth of the average size', Math.min(...sizes) >= Math.floor((0.2 * w * h) / 24),
    `smallest ${Math.min(...sizes)}, average ${num((w * h) / s.n, 0)}`);
  const s2 = segment(labOf(pic), w, h, { n: 24, follow: 0.5, smooth: 1 });
  check('deterministic', s2.labels.every((v, i) => v === s.labels[i]));

  // a low-contrast vertical edge (11 dE) through noisy color: red left of x = 37, red-orange right
  const rand = mkRand(3);
  const edge = fromRGBA({ width: w, height: h, data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => {
    const q = i >> 2, c = i & 3, x = q % w;
    if (c === 3) return 255;
    const base = x < 37 ? [200, 50, 40] : [200, 75, 40];
    return base[c] + (rand() - 0.5) * 20;
  }) });
  const straddle = (seg) => {
    let bad = 0;
    for (let L = 0; L < seg.n; L++) {
      let l = 0, r = 0;
      for (let q = 0; q < w * h; q++) if (seg.labels[q] === L) { if (q % w < 37) l++; else r++; }
      if (Math.min(l, r) > 0.05 * (l + r)) bad++;
    }
    return bad;
  };
  const follow = segment(labOf(edge), w, h, { n: 24, follow: 1, smooth: 1 });
  const compact = segment(labOf(edge), w, h, { n: 24, follow: 0, smooth: 1 });
  const middle = segment(labOf(edge), w, h, { n: 24, follow: 0.5, smooth: 1 });
  check('a faint edge: compact pieces straddle it; with follow edges 0.5 or 1, none does (more than 5% each side)',
    straddle(compact) > 0 && straddle(middle) === 0 && straddle(follow) === 0,
    `straddling: follow 0 ${straddle(compact)}, 0.5 ${straddle(middle)}, 1 ${straddle(follow)}`);

  // repair: label 1 in two separate parts -> one region, the smaller part joins its neighbor
  const lab2 = new Int32Array(20 * 10);
  for (let q = 0; q < lab2.length; q++) { const x = q % 20; lab2[q] = x < 8 ? 0 : x < 12 ? 2 : 1; }
  for (let y = 0; y < 3; y++) for (let x = 2; x < 5; x++) lab2[y * 20 + x] = 1;   // stray part of 1 inside 0
  const rep = repair(lab2, 20, 10, 0);
  const rp = partsPerLabel(rep.labels, 20, 10, rep.n);
  check('repair: a label in two parts becomes one region; the stray part joins its neighbor',
    rep.n === 3 && rp.every((c) => c === 1) && rep.labels[22] === rep.labels[0]);

  // minimum width: a 2 px neck and a 2 px spike of piece 0, inside piece 1
  {
    const W2 = 60, H2 = 40, L = new Int32Array(W2 * H2).fill(1);
    for (let y = 5; y < 35; y++) for (let x = 2; x < 18; x++) L[y * W2 + x] = 0;        // lobe A
    for (let y = 5; y < 35; y++) for (let x = 42; x < 58; x++) L[y * W2 + x] = 0;       // lobe B
    for (let y = 19; y < 21; y++) for (let x = 18; x < 42; x++) L[y * W2 + x] = 0;      // 2 px neck joining them
    for (let y = 0; y < 5; y++) for (let x = 9; x < 11; x++) L[y * W2 + x] = 0;         // 2 px spike to the top edge
    const before = thinPixels(L, W2, H2, 2, 3).reduce((a, v) => a + v, 0);
    const fx = enforceMinWidth(L, W2, H2, 2, 6);
    const parts = partsPerLabel(fx.labels, W2, H2, fx.n);
    let neckCut = true;
    for (let x = 22; x < 38; x++) if (fx.labels[19 * W2 + x] === fx.labels[20 * W2 + 10]) neckCut = false;
    check('min width 6 px: a 2 px neck is cut (its middle goes to the piece around it), thin parts all but gone, every piece one region',
      before > 0 && neckCut && fx.remaining <= Math.max(4, 0.02 * before) && parts.every((c) => c === 1),
      `${before} thin px before, ${fx.remaining} after (a nook at the image's edge can flip back and forth); ${fx.n} pieces`);
  }

  const f = 4, up = upsampleLabels(s.labels, w, h, s.n, f);
  const up2 = partsPerLabel(up, w * f, h * f, s.n);
  const areas = new Float64Array(s.n);
  for (const L of up) areas[L]++;
  let worst = 0;
  for (let L = 0; L < s.n; L++) worst = Math.max(worst, Math.abs(areas[L] / (f * f * sizes[L]) - 1));
  check('upsampled x4: every piece still one region', up2.every((c) => c === 1));
  check('upsampled x4: each piece\'s area is 16x its work area (within 15%)', worst < 0.15, `worst ${num(100 * worst, 1)}%`);

  // min width on a real split that follows edges hard: thin parts before, none after
  const hard = upsampleLabels(follow.labels, w, h, follow.n, f);
  const thinBefore = thinPixels(hard, w * f, h * f, follow.n, 4).reduce((a, v) => a + v, 0);
  const mw = enforceMinWidth(hard, w * f, h * f, follow.n, 8);
  const mwParts = partsPerLabel(mw.labels, w * f, h * f, mw.n);
  check('min width 8 px on a full-size split: thin parts all but gone (under 0.1% of the image), every piece still one region',
    thinBefore > 0 && mw.remaining < 0.001 * w * f * h * f && mwParts.every((c) => c === 1), `${thinBefore} thin px before, ${mw.remaining} after, ${follow.n} -> ${mw.n} pieces`);
}
