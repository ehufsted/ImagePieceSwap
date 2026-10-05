// Quarter turns, counter-clockwise (MATLAB's rot90(x, q)), as one mapping that
// everything shares: thumbnails, assembly, the animation and the tests.
//
// A w x h block turned q times is w x h for even q and h x w for odd q. The
// pixel at (x, y) lands at turnPoint(q, x, y, w, h).

export const TURN_NAMES = ['identity', 'rot90', 'rot180', 'rot270'];

export function turnPoint(q, x, y, w, h) {
  switch (q & 3) {
    case 0: return [x, y];
    case 1: return [y, w - 1 - x];
    case 2: return [w - 1 - x, h - 1 - y];
    default: return [h - 1 - y, x];
  }
}

/** Size of a w x h block after q quarter turns. */
export const turnedSize = (q, w, h) => ((q & 1) ? [h, w] : [w, h]);

/**
 * The quarter turns a piece may take. A quarter turn changes a rectangle's
 * shape, so non-square pieces get at most a half turn.
 * @param {'none'|'180'|'90'} rotation
 * @returns {{turns:number[], limited:boolean}} limited: 90 was asked but the pieces are not square
 */
export function allowedTurns(rotation, tw, th) {
  if (rotation === '90' && tw === th) return { turns: [0, 1, 2, 3], limited: false };
  if (rotation === '90' || rotation === '180') return { turns: [0, 2], limited: rotation === '90' };
  return { turns: [0], limited: false };
}

/** Interleaved RGB block (w x h) turned q times, as a new Float32Array. */
export function turnBlock(src, w, h, q) {
  const out = new Float32Array(src.length);
  const [W] = turnedSize(q, w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [X, Y] = turnPoint(q, x, y, w, h);
      const s = 3 * (y * w + x), d = 3 * (Y * W + X);
      out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2];
    }
  }
  return out;
}

/**
 * Every thumbnail (n rows of kx*ky*3 values) turned q times. Odd q needs square
 * thumbnails, which square pieces give (thumbSize keeps the tile's aspect).
 */
export function turnThumbs(data, n, kx, ky, q) {
  if ((q & 3) === 0) return data;
  if ((q & 1) && kx !== ky) throw new Error('a quarter turn needs square thumbnails');
  const d = kx * ky * 3, out = new Float32Array(data.length);
  for (let i = 0; i < n; i++) out.set(turnBlock(data.subarray(i * d, (i + 1) * d), kx, ky, q), i * d);
  return out;
}
