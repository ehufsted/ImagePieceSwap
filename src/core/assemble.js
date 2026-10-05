// The result: every piece of the (original, never recolored) source moved to its
// slot and turned. An unturned piece is a block copy of rows; a turned one goes
// pixel by pixel through turn.turnPoint.

import { makeRaster } from './raster.js';
import { turnPoint } from './turn.js';

export function assemble(src, g, pieces) {
  const out = makeRaster(g.W, g.H);
  for (const p of pieces) {
    if (!p.rot) {
      for (let y = 0; y < p.h; y++) {
        const s = 3 * ((p.src.y + y) * g.W + p.src.x);
        out.data.set(src.data.subarray(s, s + 3 * p.w), 3 * ((p.dst.y + y) * g.W + p.dst.x));
      }
      continue;
    }
    for (let y = 0; y < p.h; y++) {
      for (let x = 0; x < p.w; x++) {
        const [X, Y] = turnPoint(p.rot, x, y, p.w, p.h);
        const s = 3 * ((p.src.y + y) * g.W + p.src.x + x), d = 3 * ((p.dst.y + Y) * g.W + p.dst.x + X);
        out.data[d] = src.data[s]; out.data[d + 1] = src.data[s + 1]; out.data[d + 2] = src.data[s + 2];
      }
    }
  }
  return out;
}
