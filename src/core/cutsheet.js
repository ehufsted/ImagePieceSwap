// The cut sheet as one model, which svg.js and dxf.js both draw, so the two
// cannot disagree: what is printed, what is cut, what is engraved.
//
// Coordinates are in result pixels, y down; pxPerMm converts. Three layers:
//   print    the source image, placed (and clipped) as the sheet needs it
//   cut      the cut paths: closed loops, and straight lines that run through
//   engrave  the numbers, each with an underline that marks its bottom (left out
//            when `labels` is off)
//
// THE KERF (k, in pixels). A beam k wide removes k of material along every cut.
//   grid      the pieces are spaced k apart on the sheet, each printed with k/2
//             of its real neighboring source as bleed, and the cuts run down the
//             middle of every gap, as straight lines through the whole sheet: the
//             beam removes exactly the gap, so every piece comes out exactly its
//             size, and one cut serves the pieces on both sides
//   quadtree  the same spacing on the grid of the smallest square; each square's
//             cut is its own rectangle k/2 outside it (gaps are k or more, so no
//             beam reaches a neighbor)
//   freeform  the source is a slab: pieces are already kept a kerf apart there,
//             and their cut loops are already k/2 outside them (freeform.js)
// With k = 0 the grid and quadtree sheets are the source as it is, cut on the
// pieces' own edges.
//
// TABS (core/tabs.js). Tabbed pieces interlock, so they cannot be spaced apart:
// the sheet is the source as it is, cut along each inner edge's curve (open
// polylines, `paths`) and the frame. The kerf then makes the pieces a little
// loose, as on any laser-cut puzzle.

import { tabbedCuts } from './tabs.js';

/** @returns {{W, H, pxPerMm, images, lines, loops, paths, labels}} */
export function buildCutSheet(out, { widthMm = 200, kerfMm = 0, labels = true, tabs = null } = {}) {
  const pxPerMm = out.grid.W / widthMm;
  if (out.mode === 'freeform') return { paths: [], ...freeformSheet(out, pxPerMm, labels) };
  const k = Math.max(0, kerfMm) * pxPerMm;
  if (out.mode === 'quadtree') return { paths: [], ...quadSheet(out, pxPerMm, k, labels) };
  const t = tabs || (out.settings && out.settings.tabs);
  if (t && t.style && t.style !== 'off') return tabbedSheet(out, pxPerMm, t, labels, false);
  return { paths: [], ...gridSheet(out, pxPerMm, k, labels) };
}

/** A tabbed grid: the image as it is, cut on each inner edge's curve and the frame. */
function tabbedSheet(out, pxPerMm, tabs, withLabels, mirror) {
  const g = out.grid;
  const paths = tabbedCuts(tabs.style, g, tabs.size || 1, mirror);
  const frame = { xs: [0, g.W, g.W, 0], ys: [0, 0, g.H, g.H] };
  const size = 0.32 * Math.min(g.tw, g.th);
  const labels = withLabels ? out.pieces.map((p) => label(p.src.x + g.tw / 2, p.src.y + g.th / 2, p.label, size)) : [];
  return { W: g.W, H: g.H, pxPerMm, images: [{ dx: 0, dy: 0, clip: null }], lines: [], loops: [frame], paths, labels };
}

const label = (x, y, text, size, deg = 0) => ({ x, y, text: String(text), size, deg });

function gridSheet(out, pxPerMm, k, withLabels) {
  const g = out.grid, m = k;                      // a kerf of margin all round, for the outer cut
  const W = g.W + (g.cols - 1) * k + 2 * m, H = g.H + (g.rows - 1) * k + 2 * m;
  const ox = (c) => m + c * (g.tw + k), oy = (r) => m + r * (g.th + k);
  const images = [];
  if (k === 0) images.push({ dx: 0, dy: 0, clip: null });
  else {
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols; c++) {
        // this tile with k/2 of bleed, moved to its spaced place
        images.push({ dx: ox(c) - c * g.tw, dy: oy(r) - r * g.th,
          clip: { x: c * g.tw - k / 2, y: r * g.th - k / 2, w: g.tw + k, h: g.th + k } });
      }
    }
  }
  const lines = [];
  for (let c = 0; c <= g.cols; c++) {
    const x = c === 0 ? m - k / 2 : ox(c) - k / 2;
    lines.push([x, m - k / 2, x, H - m + k / 2]);
  }
  for (let r = 0; r <= g.rows; r++) {
    const y = r === 0 ? m - k / 2 : oy(r) - k / 2;
    lines.push([m - k / 2, y, W - m + k / 2, y]);
  }
  const size = 0.32 * Math.min(g.tw, g.th);
  const labels = withLabels ? out.pieces.map((p) => label(ox(p.src.c) + g.tw / 2, oy(p.src.r) + g.th / 2, p.label, size)) : [];
  return { W, H, pxPerMm, images, lines, loops: [], labels };
}

function quadSheet(out, pxPerMm, k, withLabels) {
  const g = out.grid, unit = Math.min(...out.pieces.map((p) => p.w)), m = k;
  const shift = (v) => m + (v / unit) * k;
  const W = g.W + (g.W / unit - 1) * k + 2 * m, H = g.H + (g.H / unit - 1) * k + 2 * m;
  const images = k === 0 ? [{ dx: 0, dy: 0, clip: null }] : out.pieces.map((p) => ({
    dx: shift(p.src.x), dy: shift(p.src.y),
    clip: { x: p.src.x - k / 2, y: p.src.y - k / 2, w: p.w + k, h: p.h + k },
  }));
  const loops = out.pieces.map((p) => {
    const x0 = p.src.x + shift(p.src.x) - k / 2, y0 = p.src.y + shift(p.src.y) - k / 2, s = p.w + k;
    return { xs: [x0, x0 + s, x0 + s, x0], ys: [y0, y0, y0 + s, y0 + s] };
  });
  const labels = withLabels ? out.pieces.map((p) =>
    label(p.src.x + shift(p.src.x) + p.w / 2, p.src.y + shift(p.src.y) + p.h / 2, p.label, 0.32 * p.w)) : [];
  return { W, H, pxPerMm, images, lines: [], loops, labels };
}

function freeformSheet(out, pxPerMm, withLabels) {
  const { W, H, n } = out.grid, placed = out.pieces.filter((p) => p.placed);
  const toSrc = (p) => {
    const co = Math.cos(p.theta), si = Math.sin(p.theta);
    return (x, y) => [p.u[0] + co * (x - p.c[0]) - si * (y - p.c[1]), p.u[1] + si * (x - p.c[0]) + co * (y - p.c[1])];
  };
  const loops = [];
  for (const p of placed) {
    const m = toSrc(p);
    for (const l of p.cut) {
      const pts = l.xs.map((x, i) => m(x, l.ys[i]));
      loops.push({ xs: pts.map((q) => q[0]), ys: pts.map((q) => q[1]) });
    }
  }
  const size = Math.max(2, 0.21 * Math.sqrt((W * H) / Math.max(1, n)));
  const labels = withLabels ? placed.map((p) => label(p.u[0], p.u[1], p.label, size, (p.theta * 180) / Math.PI)) : [];
  return { W: out.source.W, H: out.source.H, pxPerMm, images: [{ dx: 0, dy: 0, clip: null }], lines: [], loops, labels };
}

/**
 * Two-sided puzzles: the BACK print, A' with the same spacing as the front's cut
 * sheet and nothing to cut or engrave. The grid's spacing is the same from either
 * side (column c from the left sits where column cols-1-c does from the right),
 * so A' laid out like this, printed on the reverse and turned over left to right,
 * puts every piece's back exactly behind its front.
 */
export function buildBackSheet(out, { widthMm = 200, kerfMm = 0, tabs = null } = {}) {
  const pxPerMm = out.grid.W / widthMm;
  const t = tabs || (out.settings && out.settings.tabs);
  const k = t && t.style && t.style !== 'off' ? 0 : Math.max(0, kerfMm) * pxPerMm;   // tabbed pieces are not spaced
  const sheet = gridSheet(out, pxPerMm, k, false);
  return { ...sheet, lines: [], loops: [], paths: [] };
}
