import { section, check, num, randFloats } from './runner.js';
import { rgbToLab, labToRgb, toSpace, fromSpace, labToUnit } from '../src/core/color.js';

export function run() {
  section('core.color', 'Prediction: Lab round-trips to float precision; white is L* 100 with a*, b* 0; ' +
    'buffers round-trip within Float32 precision.');

  const R = randFloats(3000, 11);
  let eLab = 0;
  for (let p = 0; p < R.length; p += 3) {
    const [r, g, b] = [R[p], R[p + 1], R[p + 2]];
    const back = labToRgb(...rgbToLab(r, g, b));
    eLab = Math.max(eLab, Math.abs(back[0] - r), Math.abs(back[1] - g), Math.abs(back[2] - b));
  }
  check('RGB -> Lab -> RGB round trip within 1e-6', eLab < 1e-6, `max error ${eLab.toExponential(2)}`);

  const w = rgbToLab(1, 1, 1), k = rgbToLab(0, 0, 0);
  check('white is L* 100, a* = b* = 0', Math.abs(w[0] - 100) < 1e-9 && Math.abs(w[1]) < 1e-9 && Math.abs(w[2]) < 1e-9,
    `[${w.map((v) => num(v, 6)).join(', ')}]`);
  check('black is L* 0', Math.abs(k[0]) < 1e-9, `L* ${num(k[0], 9)}`);
  const red = rgbToLab(1, 0, 0);
  check('pure red is about L* 53.2, a* 80.1, b* 67.2 (published D65 values)',
    Math.abs(red[0] - 53.24) < 0.05 && Math.abs(red[1] - 80.09) < 0.05 && Math.abs(red[2] - 67.20) < 0.05,
    `[${red.map((v) => num(v, 2)).join(', ')}]`);

  const u = labToUnit(...rgbToLab(1, 1, 1)), z = labToUnit(...rgbToLab(0, 0, 0));
  check('unit Lab (lab2UnitLab.m): white L 0.745, black L 0.255', Math.abs(u[0] - 0.7451) < 1e-3 && Math.abs(z[0] - 0.2549) < 1e-3,
    `${num(u[0], 4)}, ${num(z[0], 4)}`);

  for (const sp of ['rgb', 'lab']) {
    const back = fromSpace(toSpace(R, sp), sp);
    let e = 0;
    for (let i = 0; i < R.length; i++) e = Math.max(e, Math.abs(back[i] - R[i]));
    check(`buffer round trip through '${sp}' within 2e-6`, e < 2e-6, `max error ${e.toExponential(2)}`);
  }
}
