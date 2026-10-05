// Jigsaw tabs for grid pieces -- shaped so the pieces stay INTERCHANGEABLE.
//
// Ordinary jigsaw tabs (each edge's knob pointing either way at random) make
// every piece fit only its own slot. Here every piece is cut to one of a few
// shapes, the same for every slot of its kind:
//
//   classic  one knob per inner edge, always pointing right or down (a socket on
//            the left and top). All inner pieces are one shape, by translation;
//            they cannot turn (turned, the knobs would point the wrong way).
//   twin     every inner edge has a knob on one half and a socket on the other,
//            point-symmetric about the edge's middle. The same curve on all four
//            edges makes a shape that tiles by translation AND is unchanged by a
//            quarter turn (Escher's construction): pieces may turn.
//
// The frame stays straight, so pieces on the border differ by WHICH sides are
// flat (a bitmask, `frameSides`). A piece fits a slot, turned q, exactly when
// its flat sides turned q are the slot's flat sides (`fits`); the solvers take
// that as a hard constraint.
//
// Geometry: a piece's local frame is its tile [0,w] x [0,h], pixel centers at
// +0.5. Its outline runs clockwise on screen (top left to right, then down the
// right side, ...), and the outward normal of a step d is (d.y, -d.x). A tab is
// a curve in edge coordinates (t along the edge in px, v outward in px). Two
// neighbors traverse their shared edge in opposite directions with opposite
// normals, so a socket is a knob seen as (L - t, -v), points reversed; the twin
// curve is its own reflection, which is why every edge can carry it.

import { turnPoint } from './turn.js';

export const TAB_STYLES = ['off', 'classic', 'twin'];
export const TOP = 1, RIGHT = 2, BOTTOM = 4, LEFT = 8;

/** Which sides of slot i lie on the frame (bitmask). */
export function frameSides(i, g) {
  const c = i % g.cols, r = Math.floor(i / g.cols);
  return (r === 0 ? TOP : 0) | (c === g.cols - 1 ? RIGHT : 0) | (r === g.rows - 1 ? BOTTOM : 0) | (c === 0 ? LEFT : 0);
}

/** Sides turned q quarter turns counter-clockwise: right -> top -> left -> bottom -> right. */
export function turnSides(m, q) {
  for (let k = 0; k < (q & 3); k++) {
    m = (m & RIGHT ? TOP : 0) | (m & TOP ? LEFT : 0) | (m & LEFT ? BOTTOM : 0) | (m & BOTTOM ? RIGHT : 0);
  }
  return m;
}

/** Can the piece cut from slot i sit in slot j, turned q? */
export const fits = (i, j, q, g) => turnSides(frameSides(i, g), q) === frameSides(j, g);

/** Turns allowed for a tab style (classic pieces cannot turn). */
export const tabTurns = (style, turns) => (style === 'classic' ? [0] : turns);

/**
 * A knob centered at t = c, in edge coordinates: a neck of half-width nw rising to
 * a round head of radius hr (wider than the neck, so pieces lock), center at
 * height hc. All in px.
 */
function knob(c, nw, hr, hc, steps = 24) {
  const sq = Math.sqrt(hr * hr - nw * nw);
  const pts = [[c - nw, 0], [c - nw, hc - sq]];
  // around the head, over the top: from the left neck joint to the right one
  const a0 = Math.atan2(-sq, -nw) + 2 * Math.PI, a1 = Math.atan2(-sq, nw);
  for (let k = 1; k < steps; k++) {
    const a = a0 + ((a1 - a0) * k) / steps;
    pts.push([c + hr * Math.cos(a), hc + hr * Math.sin(a)]);
  }
  pts.push([c + nw, hc - sq], [c + nw, 0]);
  return pts;
}

/**
 * The curve along one inner edge of length L, from its start to its end, for a
 * style: 'knob' (out), 'socket' (in, a neighbor's knob), or 'twin'. s is the
 * piece's shorter side, which sets the tab's size (`size` scales it).
 */
export function edgeCurve(kind, L, s, size = 1) {
  const k = s * size;
  if (kind === 'twin') {
    const half = [[0, 0], ...knob(L / 4, 0.055 * k, 0.085 * k, 0.13 * k), [L / 2, 0]];
    // the second half is the first, reflected through the edge's middle
    const second = half.slice(0, -1).reverse().map(([t, v]) => [L - t, -v]);
    return [...half, ...second];
  }
  const out = [[0, 0], ...knob(L / 2, 0.08 * k, 0.12 * k, 0.18 * k), [L, 0]];
  return kind === 'knob' ? out : out.slice().reverse().map(([t, v]) => [L - t, -v]);
}

/** How far a tab reaches past its tile's edge, in px. */
export const tabReach = (s, size = 1) => s * size * 0.31;

/** The kind of curve on each side (top, right, bottom, left) of a piece with flat sides `flat`. */
function sideKinds(style, flat) {
  const pick = (bit, out) => (flat & bit ? 'flat' : style === 'twin' ? 'twin' : out ? 'knob' : 'socket');
  return [pick(TOP, false), pick(RIGHT, true), pick(BOTTOM, true), pick(LEFT, false)];
}

/** The outline of a piece in its local frame: a closed polygon {xs, ys}, clockwise on screen. */
export function pieceOutline(style, flat, w, h, size = 1) {
  const s = Math.min(w, h), xs = [], ys = [];
  const corners = [[0, 0], [w, 0], [w, h], [0, h]];
  const kinds = sideKinds(style, flat);
  for (let e = 0; e < 4; e++) {
    const [ax, ay] = corners[e], [bx, by] = corners[(e + 1) % 4];
    const L = Math.hypot(bx - ax, by - ay), dx = (bx - ax) / L, dy = (by - ay) / L, nx = dy, ny = -dx;
    const pts = kinds[e] === 'flat' ? [[0, 0]] : edgeCurve(kinds[e], L, s, size).slice(0, -1);
    for (const [t, v] of pts) { xs.push(ax + t * dx + v * nx); ys.push(ay + t * dy + v * ny); }
  }
  return { xs, ys };
}

/** Even-odd point in polygon. */
function inside(P, x, y) {
  let c = false;
  for (let i = 0, j = P.xs.length - 1; i < P.xs.length; j = i++) {
    if ((P.ys[i] > y) !== (P.ys[j] > y) && x < ((P.xs[j] - P.xs[i]) * (y - P.ys[i])) / (P.ys[j] - P.ys[i]) + P.xs[i]) c = !c;
  }
  return c;
}

/**
 * Pixel masks of the piece shapes, by flat sides, cached: each in a frame of the
 * tile grown by a margin M on every side, so that a pixel at mask (x', y') is the
 * tile's local pixel (x' - M, y' - M).
 */
export function maskSet(style, g, size = 1) {
  const s = Math.min(g.tw, g.th), M = Math.ceil(tabReach(s, size)) + 1;
  const W2 = g.tw + 2 * M, H2 = g.th + 2 * M, cache = new Map();
  const get = (flat) => {
    let m = cache.get(flat);
    if (m) return m;
    const P = pieceOutline(style, flat, g.tw, g.th, size);
    m = new Uint8Array(W2 * H2);
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) if (inside(P, x - M + 0.5, y - M + 0.5)) m[y * W2 + x] = 1;
    cache.set(flat, m);
    return m;
  };
  return { M, W2, H2, get };
}

/**
 * Calls fn(sx, sy, dx, dy) for every pixel of piece `from` (cut from slot `from`,
 * with its own shape), placed in slot `to` turned q: s* is where it was cut,
 * d* where it lands, both in grid pixels.
 */
export function eachPixel(masks, g, from, to, q, fn) {
  const { M, W2, H2 } = masks, m = masks.get(frameSides(from, g));
  const fx = (from % g.cols) * g.tw, fy = Math.floor(from / g.cols) * g.th;
  const tx = (to % g.cols) * g.tw, ty = Math.floor(to / g.cols) * g.th;
  for (let y = 0; y < H2; y++) {
    for (let x = 0; x < W2; x++) {
      if (!m[y * W2 + x]) continue;
      const [X, Y] = turnPoint(q, x, y, W2, H2);
      fn(fx + x - M, fy + y - M, tx + X - M, ty + Y - M);
    }
  }
}

/**
 * The cut lines of a tabbed grid, as open polylines in grid pixels: one per inner
 * edge, plus the frame. They are the same for every arrangement of the pieces
 * (each inner edge's curve depends only on where it is), so the cut sheet and the
 * layout share them. `mirror` draws them as seen from behind.
 */
export function tabbedCuts(style, g, size = 1, mirror = false) {
  const s = Math.min(g.tw, g.th), paths = [];
  const mx = (x) => (mirror ? g.W - x : x);
  // vertical inner edges: the right side of the piece on the left, top to bottom
  for (let c = 1; c < g.cols; c++) {
    for (let r = 0; r < g.rows; r++) {
      const x0 = c * g.tw, y0 = r * g.th;
      const pts = edgeCurve(style === 'twin' ? 'twin' : 'knob', g.th, s, size);
      paths.push({ xs: pts.map(([t, v]) => mx(x0 + v)), ys: pts.map(([t]) => y0 + t) });
    }
  }
  // horizontal inner edges: the bottom side of the piece above, right to left
  for (let r = 1; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      const x1 = (c + 1) * g.tw, y0 = r * g.th;
      const pts = edgeCurve(style === 'twin' ? 'twin' : 'knob', g.tw, s, size);
      paths.push({ xs: pts.map(([t]) => mx(x1 - t)), ys: pts.map(([, v]) => y0 + v) });
    }
  }
  return paths;
}
