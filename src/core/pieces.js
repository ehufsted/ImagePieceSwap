// The piece model: what is cut from the source, and where it goes.
//
// A piece is cut at `src`, turned `rot` quarter turns counter-clockwise (0-3),
// and placed at `dst`. Every cut is a grid rectangle for now; the outline is
// here so other shapes can come later without changing what the renderer, the
// animation or the export read:
//   outline   the cut, as a polygon in source pixels, relative to its origin
//   rot       quarter turns counter-clockwise; odd only for square pieces
//   transform the same as a name: 'identity', 'rot90', 'rot180', 'rot270'
//
// Pieces are indexed by their SOURCE tile, and labelled 1..n in that order, row
// by row, which is how they would be numbered on the printed source sheet.

import { tileOrigin } from './grid.js';
import { TURN_NAMES } from './turn.js';

/**
 * @param {object} g          grid (grid.gridFor)
 * @param {Int32Array} slotPiece  slotPiece[j] = source tile that fills slot j
 * @param {Float64Array} [slotCost]  matching error per slot
 * @param {Uint8Array} [slotRot]  quarter turns counter-clockwise per slot
 */
export function buildPieces(g, slotPiece, slotCost = null, slotRot = null) {
  const pieces = new Array(g.n);
  for (let j = 0; j < g.n; j++) {
    const i = slotPiece[j];
    const s = tileOrigin(i, g), d = tileOrigin(j, g);
    const rot = slotRot ? slotRot[j] & 3 : 0;
    if ((rot & 1) && g.tw !== g.th) throw new Error('a quarter turn needs square pieces');
    pieces[i] = {
      id: i,
      label: i + 1,
      src: { c: i % g.cols, r: Math.floor(i / g.cols), x: s.x, y: s.y },
      dst: { c: j % g.cols, r: Math.floor(j / g.cols), x: d.x, y: d.y },
      w: g.tw,
      h: g.th,
      outline: [[0, 0], [g.tw, 0], [g.tw, g.th], [0, g.th]],
      rot,
      transform: TURN_NAMES[rot],
      cost: slotCost ? slotCost[j] : 0,
    };
  }
  return pieces;
}

/** True when slotPiece is a permutation of 0..n-1. */
export function isPermutation(slotPiece, n) {
  if (slotPiece.length !== n) return false;
  const seen = new Uint8Array(n);
  for (const i of slotPiece) {
    if (i < 0 || i >= n || seen[i]) return false;
    seen[i] = 1;
  }
  return true;
}
