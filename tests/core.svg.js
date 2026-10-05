import { section, check, randPerm } from './runner.js';
import { buildPieces } from '../src/core/pieces.js';
import { pieceMapSVGs, mappingCSV } from '../src/core/svg.js';

export function run() {
  section('core.svg', 'Prediction: each sheet carries every number 1..n exactly once, at the printed size asked; ' +
    'the layout puts piece p where slot p\'s map says; the CSV has a row per piece.');

  const g = { cols: 6, rows: 4, tw: 30, th: 20, W: 180, H: 80, n: 24 };
  const slotPiece = randPerm(g.n, 3);
  const pieces = buildPieces(g, slotPiece);
  pieces.forEach((p, i) => { p.error = i / 10; });
  const { source, layout } = pieceMapSVGs(g, pieces, { widthMm: 180, sourceHref: 'data:image/png;base64,AAAA' });

  for (const [name, svg] of [['source', source], ['layout', layout]]) {
    const labels = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)">(\d+)<\/text>/g)];
    const nums = labels.map((m) => +m[3]).sort((a, b) => a - b);
    check(`${name} sheet: numbers 1..${g.n}, each once`, nums.length === g.n && nums.every((v, i) => v === i + 1),
      `${nums.length} labels`);
    check(`${name} sheet: 180 mm x 80 mm`, svg.includes('width="180mm"') && svg.includes('height="80mm"'));
  }
  check('source sheet embeds the image; the layout has none when not given',
    source.includes('<image') && !layout.includes('<image'));

  // piece 1 in the layout sits at the center of the slot that holds it
  const slotOf1 = [...slotPiece].indexOf(0);
  const cx = (slotOf1 % g.cols) * g.tw + g.tw / 2, cy = Math.floor(slotOf1 / g.cols) * g.th + g.th / 2;
  check('layout: piece 1 is drawn in the slot it fills', layout.includes(`<text x="${cx}" y="${cy}">1</text>`), `slot ${slotOf1}`);
  check('source: piece 1 is drawn at the top-left tile', source.includes(`<text x="${g.tw / 2}" y="${g.th / 2}">1</text>`));

  // quarter turns need square pieces
  const gq = { cols: 6, rows: 4, tw: 20, th: 20, W: 120, H: 80, n: 24 };
  const turned = buildPieces(gq, slotPiece, null, Uint8Array.from({ length: gq.n }, (_, j) => j % 4));
  const tl = pieceMapSVGs(gq, turned, { widthMm: 180 }).layout;
  const nRot = (tl.match(/<g transform="rotate\(-(90|180|270) /g) || []).length;
  check('layout: a turned piece\'s number is drawn turned with it (CCW), the rest upright',
    nRot === g.n - g.n / 4 && (tl.match(/<text /g) || []).length === g.n, `${nRot} turned labels`);
  const tsrc = pieceMapSVGs(gq, turned, { widthMm: 180 }).source;
  let refused = false;
  try { buildPieces(g, slotPiece, null, new Uint8Array(g.n).fill(1)); } catch { refused = true; }
  check('a quarter turn of a non-square piece is refused', refused);
  check('source sheet: every number upright', !/rotate\(/.test(tsrc));
  check('every number is underlined (its bottom; 6 vs 9)', (tl.match(/<path d="M[^"]*h/g) || []).length === g.n);
  const tcsv = mappingCSV(turned).trim().split('\n');
  check('CSV: the turn column reads 0/90/180/270 degrees', tcsv[0].includes('turn_ccw_deg') &&
    new Set(tcsv.slice(1).map((r) => r.split(',')[5])).size === 4);

  const csv = mappingCSV(pieces).trim().split('\n');
  check('CSV: header plus one row per piece', csv.length === g.n + 1 && csv[0].startsWith('piece,'), `${csv.length} lines`);
  const row1 = csv[1].split(',');
  check('CSV: piece 1 is cut at column 1, row 1 and placed where the map says',
    row1[1] === '1' && row1[2] === '1' && +row1[3] === (slotOf1 % g.cols) + 1 && +row1[4] === Math.floor(slotOf1 / g.cols) + 1,
    csv[1]);
}
