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

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const r3 = (v) => Math.round(v * 1000) / 1000;

function gridPath(g) {
  const parts = [];
  for (let c = 0; c <= g.cols; c++) parts.push(`M${c * g.tw} 0V${g.H}`);
  for (let r = 0; r <= g.rows; r++) parts.push(`M0 ${r * g.th}H${g.W}`);
  return parts.join('');
}

function sheet(g, widthMm, { href, opacity, labels, title }) {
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
  out.push(`<path d="${gridPath(g)}" fill="none" stroke="#000" stroke-width="${line}"/>`);
  out.push(`<g font-family="sans-serif" font-size="${r3(font)}" text-anchor="middle" dominant-baseline="central" ` +
    `fill="#000" stroke="#fff" stroke-width="${r3(font * 0.18)}" paint-order="stroke">`);
  const bar = (label) => r3(font * 0.3 * String(label).length);
  for (const [x, y, label, rot] of labels) {
    const t = rot ? ` transform="rotate(${-90 * rot} ${r3(x)} ${r3(y)})"` : '';
    out.push(`<g${t}><text x="${r3(x)}" y="${r3(y)}">${label}</text>` +
      `<path d="M${r3(x - bar(label))} ${r3(y + font * 0.6)}h${r3(2 * bar(label))}" stroke-width="${r3(font * 0.1)}" stroke="#000" paint-order="normal"/></g>`);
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
export function pieceMapSVGs(g, pieces, { widthMm = 200, sourceHref = null, layoutHref = null } = {}) {
  const at = (o) => [o.x + g.tw / 2, o.y + g.th / 2];
  return {
    source: sheet(g, widthMm, {
      href: sourceHref, opacity: 1, title: 'Source: cut along the lines',
      labels: pieces.map((p) => [...at(p.src), p.label, 0]),
    }),
    layout: sheet(g, widthMm, {
      href: layoutHref, opacity: 0.3, title: 'Layout: place each numbered piece here',
      labels: pieces.map((p) => [...at(p.dst), p.label, p.rot || 0]),
    }),
  };
}

/**
 * One row per piece: where it is cut, where it goes (1-based rows/columns), how
 * far it is turned counter-clockwise, and its match error (p.error).
 */
export function mappingCSV(pieces) {
  const rows = ['piece,src_col,src_row,dst_col,dst_row,turn_ccw_deg,error'];
  for (const p of pieces) {
    rows.push([p.label, p.src.c + 1, p.src.r + 1, p.dst.c + 1, p.dst.r + 1, 90 * (p.rot || 0),
      (p.error ?? 0).toFixed(3)].join(','));
  }
  return rows.join('\n') + '\n';
}
