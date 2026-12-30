// The piece map, for doing it by hand: print, cut, rearrange.
//
//   source sheet  the cropped source as printed, with the cut lines and every
//                 piece's number
//   layout sheet  the target's grid with each number where its piece goes,
//                 over a faint copy of the result to place by
//
// Both are drawn in grid pixels (the viewBox) and sized in mm. Image hrefs are
// passed in (the app encodes PNG data URLs; this module has no DOM). The
// mapping is also offered as CSV.
//
// Every number is underlined, which tells its bottom (and a 6 from a 9). On
// the layout, a turned piece's number is drawn turned with it: place the piece
// so its number sits the way the layout shows.

import { buildCutSheet } from './cutsheet.js';
import { tabbedCuts } from './tabs.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const r3 = (v) => Math.round(v * 1000) / 1000;

function gridPath(g) {
  const parts = [];
  for (let c = 0; c <= g.cols; c++) parts.push(`M${c * g.tw} 0V${g.H}`);
  for (let r = 0; r <= g.rows; r++) parts.push(`M0 ${r * g.th}H${g.W}`);
  return parts.join('');
}

function sheet(g, widthMm, { href, opacity, labels, title, rects = null, curves = null }) {
  const heightMm = (widthMm * g.H) / g.W;
  const pxPerMm = g.W / widthMm;
  const font = Math.max(1, 0.32 * Math.min(g.tw, g.th));
  const line = r3(0.2 * pxPerMm);
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${r3(widthMm)}mm" height="${r3(heightMm)}mm" viewBox="0 0 ${g.W} ${g.H}">`,
    `<title>${esc(title)}</title>`,
    `<rect width="${g.W}" height="${g.H}" fill="#fff"/>`,
  ];
  if (href) {
    out.push(`<image x="0" y="0" width="${g.W}" height="${g.H}" preserveAspectRatio="none" ` +
      `opacity="${opacity}" href="${esc(href)}" xlink:href="${esc(href)}"/>`);
  }
  const cut = curves
    ? `M0 0H${g.W}V${g.H}H0Z` + curves.map((l) => `M${l.xs.map((x, i) => `${r3(x)} ${r3(l.ys[i])}`).join('L')}`).join('')
    : rects ? rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}Z`).join('') : gridPath(g);
  out.push(`<path d="${cut}" fill="none" stroke="#000" stroke-width="${line}"/>`);
  out.push(`<g font-family="sans-serif" font-size="${r3(font)}" text-anchor="middle" dominant-baseline="central" ` +
    `fill="#000" stroke="#fff" stroke-width="${r3(font * 0.18)}" paint-order="stroke">`);
  for (const [x, y, label, rot, size] of labels) {
    // quadtree pieces carry their own size; grid pieces share the sheet's font
    const f = size ? Math.max(1, 0.32 * size) : font;
    const t = rot ? ` transform="rotate(${-90 * rot} ${r3(x)} ${r3(y)})"` : '';
    const fs = size ? ` font-size="${r3(f)}" stroke-width="${r3(f * 0.18)}"` : '';
    const b = r3(f * 0.3 * String(label).length);
    out.push(`<g${t}${fs}><text x="${r3(x)}" y="${r3(y)}">${label}</text>` +
      `<path d="M${r3(x - b)} ${r3(y + f * 0.6)}h${r3(2 * b)}" stroke-width="${r3(f * 0.1)}" stroke="#000" paint-order="normal"/></g>`);
  }
  out.push('</g></svg>');
  return out.join('\n');
}

/**
 * @param {object} g       grid
 * @param {object[]} pieces  pieces.buildPieces
 * @param {{widthMm?:number, sourceHref?:string, layoutHref?:string}} opts
 * @returns {{source:string, layout:string}}
 */
export function pieceMapSVGs(g, pieces, { widthMm = 200, sourceHref = null, layoutHref = null, kerfMm = 0, labels = true,
  tabs = null, mirrorLayout = false } = {}) {
  // grid pieces share one size; quadtree pieces each have their own
  const at = (o, p) => [o.x + p.w / 2, o.y + p.h / 2];
  const own = g.quad ? (p) => p.w : () => 0;
  const rects = (key) => (g.quad ? pieces.map((p) => [p[key].x, p[key].y, p.w, p.h]) : null);
  const out = { mode: g.quad ? 'quadtree' : 'grid', grid: g, pieces };
  // each sheet is made only when read: a download needs one of them
  return {
    get source() { return cutSheetSVG(buildCutSheet(out, { widthMm, kerfMm, labels, tabs }), sourceHref, g.W, g.H); },
    get layout() {
      return sheet(g, widthMm, {
        href: layoutHref, opacity: 0.3, title: 'Layout: place each numbered piece here', rects: rects('dst'),
        curves: tabs && tabs.style !== 'off' ? tabbedCuts(tabs.style, g, tabs.size || 1, mirrorLayout) : null,
        labels: pieces.map((p) => [...at(p.dst, p), p.label, p.rot || 0, own(p)]),
      });
    },
  };
}

/**
 * One row per piece: where it is cut, where it goes (1-based rows/columns), how
 * far it is turned counter-clockwise, and its match error (p.error).
 */
export function mappingCSV(pieces) {
  if (pieces.length && pieces[0].level !== undefined) {   // quadtree: sizes vary, so positions in pixels
    const q = ['piece,size_px,src_x_px,src_y_px,dst_x_px,dst_y_px,turn_ccw_deg,error'];
    for (const p of pieces) {
      q.push([p.label, p.w, p.src.x, p.src.y, p.dst.x, p.dst.y, 90 * (p.rot || 0), (p.error ?? 0).toFixed(3)].join(','));
    }
    return q.join('\n') + '\n';
  }
  const rows = ['piece,src_col,src_row,dst_col,dst_row,turn_ccw_deg,error'];
  for (const p of pieces) {
    rows.push([p.label, p.src.c + 1, p.src.r + 1, p.dst.c + 1, p.dst.r + 1, 90 * (p.rot || 0),
      (p.error ?? 0).toFixed(3)].join(','));
  }
  return rows.join('\n') + '\n';
}

// ---------- freeform pieces ----------
//
// The same two sheets for pieces cut from an oversized source, at one scale
// (the result printed `printMm` wide; the source sheet larger by the same
// pixels-per-mm):
//   source sheet  the source with each piece's CUT path (its outline grown by
//                 half the kerf, so the finished piece is exactly its size),
//                 turned and placed where it is cut, numbered; the number is
//                 turned with the piece, so it reads upright once the piece is
//                 turned into place
//   layout sheet  the target's outlines, numbered upright, over a faint result

const loopPath = (loops, map) => loops.map((l) => {
  const pts = l.xs.map((x, i) => map(x, l.ys[i]));
  return `M${pts.map(([x, y]) => `${r3(x)} ${r3(y)}`).join('L')}Z`;
}).join('');

function freeSheet(W, H, widthMm, { href, opacity, title, paths, labels, font }) {
  const heightMm = (widthMm * H) / W, pxPerMm = W / widthMm;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${r3(widthMm)}mm" height="${r3(heightMm)}mm" viewBox="0 0 ${W} ${H}">`,
    `<title>${esc(title)}</title>`,
    `<rect width="${W}" height="${H}" fill="#fff"/>`,
  ];
  if (href) {
    out.push(`<image x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none" ` +
      `opacity="${opacity}" href="${esc(href)}" xlink:href="${esc(href)}"/>`);
  }
  out.push(`<g fill="none" stroke="#000" stroke-width="${r3(0.2 * pxPerMm)}" stroke-linejoin="round">`);
  for (const d of paths) out.push(`<path d="${d}"/>`);
  out.push('</g>');
  out.push(`<g font-family="sans-serif" font-size="${r3(font)}" text-anchor="middle" dominant-baseline="central" ` +
    `fill="#000" stroke="#fff" stroke-width="${r3(font * 0.18)}" paint-order="stroke">`);
  for (const [x, y, label, deg] of labels) {
    const t = deg ? ` transform="rotate(${r3(deg)} ${r3(x)} ${r3(y)})"` : '';
    const bar = r3(font * 0.3 * String(label).length);
    out.push(`<g${t}><text x="${r3(x)}" y="${r3(y)}">${label}</text>` +
      `<path d="M${r3(x - bar)} ${r3(y + font * 0.6)}h${r3(2 * bar)}" stroke-width="${r3(font * 0.1)}" stroke="#000" paint-order="normal"/></g>`);
  }
  out.push('</g></svg>');
  return out.join('\n');
}

/**
 * @param {object} out  a freeform pipeline result
 * @param {{widthMm?:number, sourceHref?:string, layoutHref?:string}} opts
 * @returns {{source:string, layout:string}}
 */
export function freeformSVGs(out, { widthMm = 200, sourceHref = null, layoutHref = null, labels = true } = {}) {
  const { W, H, n } = out.grid;
  const font = Math.max(2, 0.35 * Math.sqrt((W * H) / Math.max(1, n)) * 0.6);
  // each sheet is made only when read, as in pieceMapSVGs
  return {
    get source() { return cutSheetSVG(buildCutSheet(out, { widthMm, labels }), sourceHref, out.source.W, out.source.H); },
    get layout() {
      return freeSheet(W, H, widthMm, {
        href: layoutHref, opacity: 0.3, title: 'Layout: place each numbered piece here, its number upright', font,
        paths: out.pieces.map((p) => loopPath(p.outline, (x, y) => [x, y])),
        labels: out.pieces.map((p) => [p.c[0], p.c[1], p.label, 0]),
      });
    },
  };
}

/** One row per freeform piece, in mm at the print scale: where its center is cut and placed, and the turn. */
export function freeformCSV(out, widthMm = 200) {
  const mm = widthMm / out.grid.W;
  const rows = ['piece,placed,src_x_mm,src_y_mm,turn_ccw_deg,dst_x_mm,dst_y_mm,area_mm2,error'];
  for (const p of out.pieces) {
    rows.push([p.label, p.placed ? 1 : 0,
      p.placed ? (p.u[0] * mm).toFixed(2) : '', p.placed ? (p.u[1] * mm).toFixed(2) : '',
      p.placed ? p.turnDeg : '', (p.c[0] * mm).toFixed(2), (p.c[1] * mm).toFixed(2),
      (p.area * mm * mm).toFixed(1), (p.error ?? 0).toFixed(3)].join(','));
  }
  return rows.join('\n') + '\n';
}

/** Two-sided puzzles: a row per piece -- its front (A) tile, its back (B) tile, the turn, and both sides' errors. */
export function twoSidedCSV(out) {
  const rows = ['piece,front_col,front_row,back_col,back_row,turn_ccw_deg,error_a_prime,error_b_prime'];
  for (const p of out.pieces) {
    rows.push([p.label, p.src.c + 1, p.src.r + 1, p.dst.c + 1, p.dst.r + 1, 90 * p.rot, p.errorA.toFixed(3), p.errorB.toFixed(3)].join(','));
  }
  return rows.join('\n') + '\n';
}

// ---------- the cut sheet (all layouts) ----------

/**
 * The cut sheet (cutsheet.buildCutSheet) as SVG, in three groups that laser
 * software reads as layers by color: `print` (the source image, placed and
 * clipped as the sheet needs), `cut` (red hairlines) and `engrave` (black
 * numbers and their underlines). The image is the source at imgW x imgH pixels.
 */
export function cutSheetSVG(sheet, href, imgW, imgH, title = 'Source: cut along the red lines, engrave the numbers') {
  const { W, H, pxPerMm } = sheet;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${r3(W / pxPerMm)}mm" height="${r3(H / pxPerMm)}mm" viewBox="0 0 ${r3(W)} ${r3(H)}">`,
    `<title>${esc(title)}</title>`,
    `<rect width="${r3(W)}" height="${r3(H)}" fill="#fff"/>`,
  ];
  if (href) {
    out.push('<defs>');
    out.push(`<image id="src" x="0" y="0" width="${imgW}" height="${imgH}" preserveAspectRatio="none" ` +
      `href="${esc(href)}" xlink:href="${esc(href)}"/>`);
    sheet.images.forEach((im, i) => {
      if (im.clip) out.push(`<clipPath id="c${i}"><rect x="${r3(im.clip.x)}" y="${r3(im.clip.y)}" width="${r3(im.clip.w)}" height="${r3(im.clip.h)}"/></clipPath>`);
    });
    out.push('</defs>');
    out.push('<g id="print">');
    sheet.images.forEach((im, i) => {
      const t = im.dx || im.dy ? ` transform="translate(${r3(im.dx)} ${r3(im.dy)})"` : '';
      out.push(`<g${t}><use href="#src" xlink:href="#src"${im.clip ? ` clip-path="url(#c${i})"` : ''}/></g>`);
    });
    out.push('</g>');
  }
  out.push(`<g id="cut" fill="none" stroke="#ff0000" stroke-width="${r3(0.1 * pxPerMm)}" stroke-linejoin="round">`);
  for (const [x1, y1, x2, y2] of sheet.lines) out.push(`<path d="M${r3(x1)} ${r3(y1)}L${r3(x2)} ${r3(y2)}"/>`);
  for (const l of sheet.loops) out.push(`<path d="M${l.xs.map((x, i) => `${r3(x)} ${r3(l.ys[i])}`).join('L')}Z"/>`);
  for (const l of sheet.paths || []) out.push(`<path d="M${l.xs.map((x, i) => `${r3(x)} ${r3(l.ys[i])}`).join('L')}"/>`);
  out.push('</g>');
  if (sheet.labels.length) {
    out.push('<g id="engrave" font-family="sans-serif" text-anchor="middle" dominant-baseline="central" fill="#000">');
    for (const L of sheet.labels) {
      const t = L.deg ? ` transform="rotate(${r3(L.deg)} ${r3(L.x)} ${r3(L.y)})"` : '';
      const b = r3(L.size * 0.3 * L.text.length);
      out.push(`<g${t} font-size="${r3(L.size)}"><text x="${r3(L.x)}" y="${r3(L.y)}">${esc(L.text)}</text>` +
        `<path d="M${r3(L.x - b)} ${r3(L.y + L.size * 0.6)}h${r3(2 * b)}" stroke="#000" stroke-width="${r3(L.size * 0.1)}"/></g>`);
    }
    out.push('</g>');
  }
  out.push('</svg>');
  return out.join('\n');
}
