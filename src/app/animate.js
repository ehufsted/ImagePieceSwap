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
  // from greedy's starting point when greedy chose the pieces (so they arrive in the order chosen), else the middle
  const s = out.settings || {}, c = s.method === 'greedy' && s.greedyCenter ? s.greedyCenter : { x: 0.5, y: 0.5 };
  const mx = g.W * c.x, my = g.H * c.y;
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

// ---------- two-sided puzzles ----------
//
// The puzzle's story, in five acts on one timeline:
//   A          the fronts, as printed
//   turn over  the whole board turns over (left to right): A'
//   rearrange  each piece, back up, moves from where it is seen in A' to its slot
//              in B, turning upright as it goes (seen from behind, a piece whose
//              back was printed turned q comes upright turned q the other way)
//   B          the backs, rearranged
//   turn over  the board again: B', the fronts

const ACTS = [
  [0, 0.07, 'A'], [0.07, 0.2, 'turning over'], [0.2, 0.26, 'A′ (the backs)'],
  [0.26, 0.76, 'rearranging, back up'], [0.76, 0.82, 'B (the backs)'], [0.82, 0.95, 'turning over'], [0.95, 1.01, 'B′ (the fronts)'],
];

/** When each piece leaves in the rearranging act (0..1 of that act): middle of B first. */
export function twoSidedSchedule(out) {
  const g = out.grid, mx = g.W / 2, my = g.H / 2;
  const r2 = out.pieces.map((p) => (p.dst.x + g.tw / 2 - mx) ** 2 + (p.dst.y + g.th / 2 - my) ** 2);
  const order = out.pieces.map((_, i) => i).sort((a, b) => r2[a] - r2[b] || a - b);
  const start = new Float64Array(out.pieces.length);
  // the last piece lands at 0.95 of the act, so B stands complete before it ends
  order.forEach((i, rank) => { start[i] = g.n > 1 ? ((0.95 - MOVE) * rank) / (g.n - 1) : 0; });
  return start;
}

/**
 * Each piece's back as seen from behind, from A' (where it is seen in
 * arrangement 1): {canvas, M}. With tabs, `masks` gives the shapes; seen from
 * behind a piece's shape is mirrored.
 */
export function backSprites(out, aPrimeCanvas, masks = null, sidesOf = null) {
  const g = out.grid, W = g.W;
  const M = masks ? masks.M : 0, W2 = g.tw + 2 * M, H2 = g.th + 2 * M;
  const img = aPrimeCanvas.getContext('2d').getImageData(0, 0, W, g.H).data;
  return out.pieces.map((p) => {
    const m = masks ? masks.get(sidesOf(p.id)) : null;
    const c = document.createElement('canvas');
    c.width = W2; c.height = H2;
    const d = new ImageData(W2, H2);
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
      if (m && !m[y * W2 + (W2 - 1 - x)]) continue;          // mirrored shape
      const X = p.aBack.x + x - M, Y = p.aBack.y + y - M;
      if (X < 0 || Y < 0 || X >= W || Y >= g.H) continue;
      const s = 4 * (Y * W + X), o = 4 * (y * W2 + x);
      d.data[o] = img[s]; d.data[o + 1] = img[s + 1]; d.data[o + 2] = img[s + 2]; d.data[o + 3] = 255;
    }
    c.getContext('2d').putImageData(d, 0, 0);
    return { canvas: c, M };
  });
}

/** One board turning over: `front` shrinking to its edge, then `back` opening out. */
function flip(ctx, g, front, back, u) {
  const s = Math.cos(Math.PI * u), im = s >= 0 ? front : back, k = Math.max(0.002, Math.abs(s));
  ctx.save();
  ctx.translate(g.W / 2, 0);
  ctx.scale(k, 1);
  ctx.drawImage(im, -g.W / 2, 0);
  ctx.restore();
}

/** The story at t (0..1). C: {source (A), result (A'), target (B), bprime (B')}. */
export function drawTwoSidedFrame(ctx, out, C, sprites, start, t) {
  const g = out.grid;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, g.W, g.H);
  const act = ACTS.findIndex(([a, b]) => t >= a && t < b);
  const [a0, a1, caption] = ACTS[act < 0 ? ACTS.length - 1 : act];
  const u = Math.min(1, Math.max(0, (t - a0) / (a1 - a0)));
  if (act === 0) ctx.drawImage(C.source, 0, 0);
  else if (act === 1) flip(ctx, g, C.source, C.result, ease(u));
  else if (act === 2) ctx.drawImage(C.result, 0, 0);
  else if (act === 3) {
    ctx.globalAlpha = 0.18;
    ctx.drawImage(C.target, 0, 0);
    ctx.globalAlpha = 1;
    const flying = [], landed = [];
    for (const p of out.pieces) {
      const v = Math.min(1, Math.max(0, (u - start[p.id]) / MOVE));
      if (v >= 1) landed.push(p);
      else if (v > 0) flying.push([p, ease(v)]);
      else drawBack(p, p.aBack.x, p.aBack.y, 0, 1);
    }
    for (const p of landed) drawBack(p, p.dst.x, p.dst.y, upright(p), 1);
    for (const [p, e] of flying) {
      drawBack(p, p.aBack.x + (p.dst.x - p.aBack.x) * e, p.aBack.y + (p.dst.y - p.aBack.y) * e, upright(p) * e, 1 + 0.12 * Math.sin(Math.PI * e));
    }
  } else if (act === 4) ctx.drawImage(C.target, 0, 0);
  else if (act === 5) flip(ctx, g, C.target, C.bprime, ease(u));
  else ctx.drawImage(C.bprime, 0, 0);
  // the caption
  const fs = Math.max(12, g.H / 22);
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.lineWidth = fs / 5; ctx.strokeStyle = '#000c'; ctx.fillStyle = '#fff';
  ctx.strokeText(caption, fs / 2, fs / 2); ctx.fillText(caption, fs / 2, fs / 2);

  // seen from behind, a back printed turned q comes upright turned q clockwise (the short way)
  function upright(p) { return [0, Math.PI / 2, Math.PI, -Math.PI / 2][p.rot & 3]; }
  function drawBack(p, x, y, angle, s) {
    const sp = sprites[p.id];
    ctx.save();
    ctx.translate(x + g.tw / 2, y + g.th / 2);
    ctx.rotate(angle);
    ctx.scale(s, s);
    if (s !== 1) { ctx.shadowColor = '#000a'; ctx.shadowBlur = 8; }
    ctx.drawImage(sp.canvas, -g.tw / 2 - sp.M, -g.th / 2 - sp.M);
    ctx.restore();
  }
}
