// The cut sheet as DXF: AutoCAD R12 (AC1009), the version laser and CAM software
// imports most reliably. Drawn from the same model as the SVG (cutsheet.js).
//
//   layer CUT      (color 1, red)    the cut paths: closed POLYLINEs and LINEs
//   layer ENGRAVE  (color 5, blue)   the numbers as TEXT, and their underlines
//
// The image is not in the DXF: print it from the SVG, or engrave without it.
//
// TWO TRAPS (the second one carried over from HalftoneCuttable's DXF writer):
//   - DXF's y axis runs UP. Written as-is every sheet would come out mirrored,
//     so y becomes height - y.
//   - The same flip reverses rotations: a label turned clockwise on the sheet
//     (SVG's rotate(+deg)) is written with DXF's counter-clockwise angle, -deg.
// Units: millimeters. R12 has no units field; $INSUNITS = 4 is a hint.

const f = (v) => (isFinite(v) ? (Math.abs(v) < 5e-5 ? 0 : v).toFixed(4) : '0.0000');
const pair = (code, value) => `${code}\n${value}\n`;

/** @param {object} sheet  cutsheet.buildCutSheet */
export function cutSheetDXF(sheet) {
  const mm = 1 / sheet.pxPerMm, Hmm = sheet.H * mm;
  const X = (x) => x * mm, Y = (y) => Hmm - y * mm;
  let s = '';
  s += pair(0, 'SECTION') + pair(2, 'HEADER');
  s += pair(9, '$ACADVER') + pair(1, 'AC1009');
  s += pair(9, '$INSUNITS') + pair(70, 4);
  s += pair(9, '$MEASUREMENT') + pair(70, 1);
  s += pair(9, '$EXTMIN') + pair(10, f(0)) + pair(20, f(0));
  s += pair(9, '$EXTMAX') + pair(10, f(sheet.W * mm)) + pair(20, f(Hmm));
  s += pair(0, 'ENDSEC');
  s += pair(0, 'SECTION') + pair(2, 'TABLES');
  s += pair(0, 'TABLE') + pair(2, 'LTYPE') + pair(70, 1);
  s += pair(0, 'LTYPE') + pair(2, 'CONTINUOUS') + pair(70, 0) + pair(3, 'Solid line') +
    pair(72, 65) + pair(73, 0) + pair(40, f(0));
  s += pair(0, 'ENDTAB');
  s += pair(0, 'TABLE') + pair(2, 'LAYER') + pair(70, 2);
  s += pair(0, 'LAYER') + pair(2, 'CUT') + pair(70, 0) + pair(62, 1) + pair(6, 'CONTINUOUS');
  s += pair(0, 'LAYER') + pair(2, 'ENGRAVE') + pair(70, 0) + pair(62, 5) + pair(6, 'CONTINUOUS');
  s += pair(0, 'ENDTAB');
  s += pair(0, 'ENDSEC');
  s += pair(0, 'SECTION') + pair(2, 'ENTITIES');
  const line = (layer, x1, y1, x2, y2) => pair(0, 'LINE') + pair(8, layer) +
    pair(10, f(X(x1))) + pair(20, f(Y(y1))) + pair(30, f(0)) + pair(11, f(X(x2))) + pair(21, f(Y(y2))) + pair(31, f(0));
  // engraving first, so a cutter run in file order engraves before the pieces drop
  for (const L of sheet.labels) {
    const h = 0.7 * L.size, rad = (L.deg * Math.PI) / 180, co = Math.cos(rad), si = Math.sin(rad);
    const at = (dx, dy) => [L.x + co * dx - si * dy, L.y + si * dx + co * dy];   // sheet coords, y down
    s += pair(0, 'TEXT') + pair(8, 'ENGRAVE') + pair(10, f(X(L.x))) + pair(20, f(Y(L.y))) + pair(30, f(0)) +
      pair(40, f(h * mm)) + pair(1, L.text) + pair(50, f(-L.deg)) + pair(72, 1) + pair(73, 2) +
      pair(11, f(X(L.x))) + pair(21, f(Y(L.y))) + pair(31, f(0));
    const half = 0.3 * L.size * L.text.length;
    const [ax, ay] = at(-half, 0.6 * L.size), [bx, by] = at(half, 0.6 * L.size);
    s += line('ENGRAVE', ax, ay, bx, by);
  }
  for (const [x1, y1, x2, y2] of sheet.lines) s += line('CUT', x1, y1, x2, y2);
  const poly = (l, closed) => {
    s += pair(0, 'POLYLINE') + pair(8, 'CUT') + pair(66, 1) + pair(70, closed ? 1 : 0) + pair(10, f(0)) + pair(20, f(0)) + pair(30, f(0));
    l.xs.forEach((x, i) => { s += pair(0, 'VERTEX') + pair(8, 'CUT') + pair(10, f(X(x))) + pair(20, f(Y(l.ys[i]))) + pair(30, f(0)); });
    s += pair(0, 'SEQEND') + pair(8, 'CUT');
  };
  for (const l of sheet.loops) poly(l, true);
  for (const l of sheet.paths || []) poly(l, false);   // tab curves: open, one per inner edge
  s += pair(0, 'ENDSEC') + pair(0, 'EOF');
  return s;
}

/** Reads a DXF back into {entities: [{type, layer, codes: [[code, value]...]}]}, for the harness. */
export function parseDXF(text) {
  const lines = text.split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([+lines[i], lines[i + 1]]);
  const entities = [];
  let inEnt = false, cur = null;
  for (const [c, v] of pairs) {
    if (c === 2 && v === 'ENTITIES') { inEnt = true; continue; }
    if (!inEnt) continue;
    if (c === 0) {
      if (cur) entities.push(cur);
      if (v === 'ENDSEC') { cur = null; inEnt = false; continue; }
      cur = { type: v, layer: '', codes: [] };
    } else if (cur) {
      if (c === 8) cur.layer = v;
      cur.codes.push([c, v]);
    }
  }
  return { entities };
}
