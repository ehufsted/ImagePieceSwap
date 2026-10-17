import { section, check, measure, num, pictureRGBA, noiseRGBA } from './runner.js';
import { runPipeline } from '../src/pipeline.js';
import { tileOrigin } from '../src/core/grid.js';
import { turnPoint } from '../src/core/turn.js';
import { rgbToLab, labToRgb } from '../src/core/color.js';

/** The same image with a* and b* negated: tones kept, colors opposite. */
function oppositeColors(rgba) {
  const out = { width: rgba.width, height: rgba.height, data: new Uint8ClampedArray(rgba.data) };
  for (let p = 0; p < out.data.length; p += 4) {
    const [L, a, b] = rgbToLab(rgba.data[p] / 255, rgba.data[p + 1] / 255, rgba.data[p + 2] / 255);
    const c = labToRgb(L, -a, -b);
    for (let k = 0; k < 3; k++) out.data[p + k] = Math.round(255 * Math.min(1, Math.max(0, c[k])));
  }
  return out;
}

/** Every slot of `result` holds the pixels of source tile slotPiece[j], unchanged. */
function isTilePermutation(out, g) {
  const { source, result } = out.images;
  for (let j = 0; j < g.n; j++) {
    const a = tileOrigin(j, g), b = tileOrigin(out.slotPiece[j], g);
    for (let y = 0; y < g.th; y++) {
      for (let x = 0; x < 4 * g.tw; x++) {
        if (result.data[4 * ((a.y + y) * g.W + a.x) + x] !== source.data[4 * ((b.y + y) * g.W + b.x) + x]) return false;
      }
    }
  }
  return true;
}

const sum = (pieces) => pieces.reduce((a, p) => a + p.cost, 0);

/** Every slot holds its piece's source pixels, turned by the piece's own rot. */
function isTurnedTilePermutation(out) {
  const g = out.grid, { source, result } = out.images;
  for (const p of out.pieces) {
    for (let y = 0; y < g.th; y++) {
      for (let x = 0; x < g.tw; x++) {
        const [X, Y] = turnPoint(p.rot, x, y, g.tw, g.th);
        const s = 4 * ((p.src.y + y) * g.W + p.src.x + x), d = 4 * ((p.dst.y + Y) * g.W + p.dst.x + X);
        for (let c = 0; c < 4; c++) if (result.data[d + c] !== source.data[s + c]) return false;
      }
    }
  }
  return true;
}

export function run() {
  section('pipeline', 'Prediction: runs are repeatable; the result is always the original source\'s tiles, even ' +
    'when matching used a recolored copy; the grid follows whichever image is the target; a portrait source is ' +
    'turned for a landscape target; same-image mode moves every piece; optimal never costs more than greedy.');

  const land = pictureRGBA(160, 100), port = pictureRGBA(90, 140, 0.5);
  const base = { cols: 16, outWidth: 320, k: 3, rotation: 'none' };   // unturned unless a check asks

  const a = runPipeline(port, land, base), b = runPipeline(port, land, base);
  check('two runs are identical', a.slotPiece.every((v, i) => v === b.slotPiece[i]) &&
    a.images.result.data.every((v, i) => v === b.images.result.data[i]));
  check('grid follows the landscape target', a.grid.W > a.grid.H, `${a.grid.cols}x${a.grid.rows}, ${a.grid.W}x${a.grid.H}`);
  check('the portrait source is turned, and the app is told', a.fit.rotate && a.notes.some((n) => /turned/.test(n)));
  check('the result is a tile permutation of the cropped source', isTilePermutation(a, a.grid));

  const sw = runPipeline(land, port, base);
  check('swapped: the grid follows the portrait target', sw.grid.H > sw.grid.W, `${sw.grid.cols}x${sw.grid.rows}`);

  for (const mode of ['meanstd', 'hist', 'palette']) {
    const r = runPipeline(port, land, { ...base, colorMatch: { mode, space: 'lab' } });
    const differs = r.images.recolored && r.images.recolored.data.some((v, i) => v !== r.images.source.data[i]);
    check(`color match ${mode}/lab: matching used a recolored copy, the result uses the original pixels`,
      differs && isTilePermutation(r, r.grid));
  }

  const same = runPipeline(land, null, { ...base, sameImage: true });
  check('same-image: target is the source; every piece moved', same.stats.moved === same.grid.n &&
    same.images.target.data.every((v, i) => v === same.images.source.data[i]), `${same.stats.moved}/${same.grid.n} moved`);

  const free = runPipeline(port, land, { ...base, square: false, rows: 5 });
  check('free rows: rectangles, rows as asked', free.grid.rows === 5 && free.grid.tw !== free.grid.th,
    `tile ${free.grid.tw}x${free.grid.th}`);

  const src = noiseRGBA(120, 80, 4);
  for (const compare of ['rgb', 'lab']) {
    const o = runPipeline(src, land, { ...base, compare, method: 'optimal' });
    const gr = runPipeline(src, land, { ...base, compare, method: 'greedy' });
    check(`${compare}: optimal total error <= greedy`, sum(o.pieces) <= sum(gr.pieces) + 1e-6,
      `mean error ${num(o.stats.meanError, 2)} vs ${num(gr.stats.meanError, 2)} ${o.stats.errorUnit}`);
  }

  // rotation: a superset of placements, so the optimum can only improve
  const sq = { ...base, method: 'optimal' };
  const r0 = runPipeline(src, land, { ...sq, rotation: 'none' });
  const r90 = runPipeline(src, land, { ...sq, rotation: '90' });
  const r180 = runPipeline(src, land, { ...sq, rotation: '180' });
  check('rotation off: no piece turned', r0.stats.turned === 0 && r0.pieces.every((p) => p.rot === 0));
  check('90° steps: total error <= without rotation, and pieces do turn', sum(r90.pieces) <= sum(r0.pieces) + 1e-6 && r90.stats.turned > 0,
    `mean error ${num(r90.stats.meanError, 2)} vs ${num(r0.stats.meanError, 2)}; ${r90.stats.turned}/${r90.grid.n} turned`);
  check('90° steps uses all four turns', new Set(r90.pieces.map((p) => p.rot)).size === 4);
  check('180° only: only half turns, error between the two',
    r180.pieces.every((p) => p.rot === 0 || p.rot === 2) && sum(r180.pieces) <= sum(r0.pieces) + 1e-6 && sum(r90.pieces) <= sum(r180.pieces) + 1e-6);
  const rr = runPipeline(src, land, { ...sq, rotation: '90', square: false, rows: 5 });
  check('rectangles with 90° steps: half turns only, and the app is told',
    rr.pieces.every((p) => p.rot === 0 || p.rot === 2) && rr.notes.some((n) => /half turns/.test(n)));
  check('with turns, the result is still the source\'s pixels, each tile turned', isTurnedTilePermutation(r90));
  const gr90 = runPipeline(src, land, { ...sq, rotation: '90', method: 'greedy' });
  check('greedy with turns: optimal <= greedy', sum(r90.pieces) <= sum(gr90.pieces) + 1e-6);
  const sameRot = runPipeline(land, null, { ...base, sameImage: true, rotation: '90' });
  check('same-image with turns: still every piece moved', sameRot.stats.moved === sameRot.grid.n);

  // lightness compare: a target with the source's tones but opposite colors (a, b negated in Lab).
  // Compared on L alone, pieces should mostly go home; compared in RGB, the colors pull them away.
  const home = (o) => o.pieces.filter((p) => p.src.x === p.dst.x && p.src.y === p.dst.y).length;
  const opp = oppositeColors(pictureRGBA(160, 100));
  const pc = { ...base, colorMatch: { mode: 'off' }, autoRotate: false };
  const byL = runPipeline(pictureRGBA(160, 100), opp, { ...pc, compare: 'lum' });
  const byRGB = runPipeline(pictureRGBA(160, 100), opp, { ...pc, compare: 'rgb' });
  check('compare on lightness: opposite colors, same tones -> more pieces stay home than comparing RGB',
    home(byL) > home(byRGB) && byL.stats.errorUnit === 'ΔL', `${home(byL)} vs ${home(byRGB)} of ${byL.grid.n} at home`);
  const lumRot = runPipeline(src, land, { ...base, compare: 'lum', rotation: '90' });
  check('compare on lightness works with turns', lumRot.stats.turned > 0 && isTurnedTilePermutation(lumRot));
  for (const cm of [{ mode: 'mkl', space: 'rgb' }, { mode: 'mkl', space: 'lab' }, { mode: 'hist', lightnessOnly: true },
    { mode: 'meanstd', lightnessOnly: true, strength: 0.5 }]) {
    const r = runPipeline(port, land, { ...base, colorMatch: cm });
    check(`color match ${JSON.stringify(cm)}: recolored copy differs, result is the original pixels`,
      r.images.recolored && r.images.recolored.data.some((v, i) => v !== r.images.source.data[i]) && isTilePermutation(r, r.grid));
  }

  // greedy's starting point: it changes greedy's choices, and nothing about optimal
  const gA = runPipeline(src, land, { ...base, method: 'greedy', greedyCenter: { x: 0.5, y: 0.5 } });
  const gB = runPipeline(src, land, { ...base, method: 'greedy', greedyCenter: { x: 0, y: 0 } });
  const oA = runPipeline(src, land, { ...base, method: 'optimal', greedyCenter: { x: 0.5, y: 0.5 } });
  const oB = runPipeline(src, land, { ...base, method: 'optimal', greedyCenter: { x: 0, y: 0 } });
  // the slot greedy fills first gets the best piece for it: started at the top-left corner, that is slot 0
  const firstPick = (o) => { const p = o.pieces.find((q) => q.dst.x === 0 && q.dst.y === 0); return p.cost; };
  check('greedy from the top-left corner chooses differently from greedy from the middle; optimal ignores the point',
    gA.slotPiece.some((v, i) => v !== gB.slotPiece[i]) && oA.slotPiece.every((v, i) => v === oB.slotPiece[i]));
  check('started at the top-left corner, that slot gets a better (or equal) piece than when greedy starts in the middle',
    firstPick(gB) <= firstPick(gA) + 1e-9, `corner slot error ${num(Math.sqrt(firstPick(gB)), 3)} vs ${num(Math.sqrt(firstPick(gA)), 3)}`);

  const big = runPipeline(pictureRGBA(400, 300), pictureRGBA(400, 300, 0.4), { cols: 40, outWidth: 800, k: 4 });
  measure(`${big.grid.n} pieces, optimal, 4x4 compare`, Object.entries(big.timing).map(([k, v]) => `${k} ${num(v / 1000, 2)} s`).join(', '));
}
