import { section, check, num, makeRGBA, noiseRGBA } from './runner.js';
import { fromRGBA, toRGBA, rotate90ccw, resampleRect, resize } from '../src/core/raster.js';

const mean = (im) => {
  const m = [0, 0, 0];
  for (let p = 0; p < im.data.length; p += 3) for (let c = 0; c < 3; c++) m[c] += im.data[p + c];
  return m.map((v) => v / (im.w * im.h));
};

export function run() {
  section('core.raster', 'Prediction: a flat image resamples flat; shrinking averages exact footprints, so the ' +
    'mean survives any factor; four quarter turns are the identity; bytes survive the round trip.');

  const flat = fromRGBA(makeRGBA(37, 23, () => [200, 40, 90]));
  let e = 0;
  for (const [w, h] of [[11, 5], [80, 61], [37, 23]]) {
    const r = resize(flat, w, h);
    for (let i = 0; i < r.data.length; i += 3) e = Math.max(e, Math.abs(r.data[i] - 200 / 255));
  }
  check('flat stays flat at any size', e < 1e-6, `max error ${e.toExponential(2)}`);

  const noise = fromRGBA(noiseRGBA(100, 60, 3));
  const m0 = mean(noise), m1 = mean(resize(noise, 37, 23));
  const dm = Math.max(...m0.map((v, i) => Math.abs(v - m1[i])));
  check('shrinking 100x60 -> 37x23 keeps the mean', dm < 1e-5, `difference ${dm.toExponential(2)}`);

  const half = resize(noise, 50, 30);
  const want = (x, y, c) => (noise.data[3 * ((2 * y) * 100 + 2 * x) + c] + noise.data[3 * ((2 * y) * 100 + 2 * x + 1) + c] +
    noise.data[3 * ((2 * y + 1) * 100 + 2 * x) + c] + noise.data[3 * ((2 * y + 1) * 100 + 2 * x + 1) + c]) / 4;
  let e2 = 0;
  for (let y = 0; y < 30; y++) for (let x = 0; x < 50; x++) for (let c = 0; c < 3; c++) {
    e2 = Math.max(e2, Math.abs(half.data[3 * (y * 50 + x) + c] - want(x, y, c)));
  }
  check('halving is the mean of each 2x2 block', e2 < 1e-6, `max error ${e2.toExponential(2)}`);

  const crop = resampleRect(noise, { x: 10, y: 20, w: 5, h: 4 }, 5, 4);
  let e3 = 0;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) {
    e3 = Math.max(e3, Math.abs(crop.data[3 * (y * 5 + x)] - noise.data[3 * ((20 + y) * 100 + 10 + x)]));
  }
  check('a crop at scale 1 is an exact copy', e3 < 1e-7, `max error ${e3.toExponential(2)}`);

  const r1 = rotate90ccw(noise);
  check('a quarter turn swaps width and height', r1.w === 60 && r1.h === 100, `${r1.w}x${r1.h}`);
  check('counter-clockwise: the top-right pixel lands top-left', r1.data[0] === noise.data[3 * 99]);
  const r4 = rotate90ccw(rotate90ccw(rotate90ccw(r1)));
  check('four quarter turns are the identity', r4.data.every((v, i) => v === noise.data[i]));

  const bytes = noiseRGBA(9, 7, 5);
  const back = toRGBA(fromRGBA(bytes));
  check('RGBA bytes survive fromRGBA -> toRGBA', back.data.every((v, i) => v === bytes.data[i]),
    `${num(back.data.length / 4, 0)} px`);
}
