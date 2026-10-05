// The Animate view: every piece flies from where it was cut to where it goes.
//
// Pieces leave in the greedy solver's order, middle of the target first, each
// taking MOVE of the timeline with an ease-in-out, so the picture builds from
// the center outward. A turned piece spins as it flies, the short way round
// (three quarter turns counter-clockwise is one clockwise). Drawn in layers:
// pieces still waiting, then landed ones, then the ones in flight.

const MOVE = 0.4;

const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

/** The piece's whole turn in canvas radians (canvas angles run clockwise), the short way round. */
const turnAngle = (rot) => [0, -Math.PI / 2, Math.PI, Math.PI / 2][rot & 3];

/** Piece p drawn with its top-left at (x, y) when unturned, scaled by s and turned by a about its center. */
function drawPiece(ctx, srcCanvas, p, x, y, s, a, sprite = null) {
  if (!sprite && !a && s === 1) { ctx.drawImage(srcCanvas, p.src.x, p.src.y, p.w, p.h, x, y, p.w, p.h); return; }
  ctx.save();
  ctx.translate(x + p.w / 2, y + p.h / 2);
  ctx.rotate(a);
  ctx.scale(s, s);
  if (sprite) {
    // a tabbed piece: its own shape, a margin M round its tile
    ctx.drawImage(sprite.canvas, -p.w / 2 - sprite.M, -p.h / 2 - sprite.M);
  } else {
    ctx.drawImage(srcCanvas, p.src.x, p.src.y, p.w, p.h, -p.w / 2, -p.h / 2, p.w, p.h);
    if (s !== 1) ctx.strokeRect(-p.w / 2, -p.h / 2, p.w, p.h);
  }
  ctx.restore();
}

/** Per piece, when it leaves (0..1-MOVE). Computed once per result. */
export function schedule(out) {
  const g = out.grid;
  const mx = g.W / 2, my = g.H / 2;
  const r2 = out.pieces.map((p) => (p.dst.x + p.w / 2 - mx) ** 2 + (p.dst.y + p.h / 2 - my) ** 2);
  const order = out.pieces.map((_, i) => i).sort((a, b) => r2[a] - r2[b] || a - b);
  const start = new Float64Array(out.pieces.length);
  order.forEach((i, rank) => { start[i] = g.n > 1 ? ((1 - MOVE) * rank) / (g.n - 1) : 0; });
  return start;
}

/**
 * Draws frame t (0..1) in grid pixels; the caller sets ctx's transform.
 * @param {HTMLCanvasElement} srcCanvas  the cropped source, at grid size
 * @param {HTMLCanvasElement} tgtCanvas  the target, shown faintly underneath
 */
export function drawFrame(ctx, out, start, srcCanvas, tgtCanvas, t, sprites = null) {
  const g = out.grid;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, g.W, g.H);
  ctx.globalAlpha = 0.18;
  ctx.drawImage(tgtCanvas, 0, 0);
  ctx.globalAlpha = 1;
  // waiting pieces first, so a landed piece covers whatever has yet to leave its slot
  const flying = [], landed = [];
  for (const p of out.pieces) {
    const u = Math.min(1, Math.max(0, (t - start[p.id]) / MOVE));
    if (u >= 1) landed.push(p);
    else if (u > 0) flying.push([p, ease(u)]);
    else drawPiece(ctx, srcCanvas, p, p.src.x, p.src.y, 1, 0, sprites && sprites[p.id]);
  }
  for (const p of landed) drawPiece(ctx, srcCanvas, p, p.dst.x, p.dst.y, 1, turnAngle(p.rot), sprites && sprites[p.id]);
  ctx.strokeStyle = '#000a';
  for (const [p, e] of flying) {
    const x = p.src.x + (p.dst.x - p.src.x) * e, y = p.src.y + (p.dst.y - p.src.y) * e;
    // a slight lift mid-flight, so moving pieces read as above the others
    const s = 1 + 0.15 * Math.sin(Math.PI * e);
    ctx.lineWidth = Math.max(0.5, Math.min(g.tw, g.th) / 20) / s;
    drawPiece(ctx, srcCanvas, p, x, y, s, turnAngle(p.rot) * e, sprites && sprites[p.id]);
  }
}
