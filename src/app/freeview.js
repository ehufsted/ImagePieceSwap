// Drawing freeform results: outlines and numbers over the views, the
// side-by-side view, and the animation (each piece lifted out of the slab,
// turned and flown into the target). Canvas only; the app owns the canvas.

const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);
const MOVE = 0.35;

/** Maps target coordinates to where piece p sits in the source. */
export function toSource(p) {
  const co = Math.cos(p.theta), si = Math.sin(p.theta);
  return (x, y) => {
    const dx = x - p.c[0], dy = y - p.c[1];
    return [p.u[0] + co * dx - si * dy, p.u[1] + si * dx + co * dy];
  };
}

/** Every piece's loops (key 'outline' or 'cut'), mapped by map(p) (or as they are). */
export function drawOutlines(ctx, pieces, key, scale, map = null, color = '#fff') {
  ctx.save();
  ctx.beginPath();
  for (const p of pieces) {
    if (map && !p.placed) continue;
    const m = map ? map(p) : null;
    for (const l of p[key]) {
      l.xs.forEach((x, i) => {
        const [X, Y] = m ? m(x, l.ys[i]) : [x, l.ys[i]];
        if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
      });
      ctx.closePath();
    }
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#000c'; ctx.lineWidth = 2.2 / scale; ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 1 / scale; ctx.stroke();
  ctx.restore();
}

/** Numbers at each piece's center; in the source ('src'), at its cut position and turned with it. */
export function drawNumbers(ctx, out, where, scale) {
  const { W, H, n } = out.grid;
  const size = 0.3 * Math.sqrt((W * H) / Math.max(1, n));
  if (size * scale < 9) return;
  ctx.save();
  ctx.font = `600 ${size}px system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = size * 0.25; ctx.strokeStyle = '#fff'; ctx.fillStyle = '#000'; ctx.lineJoin = 'round';
  for (const p of out.pieces) {
    if (where === 'src' && !p.placed) continue;
    ctx.save();
    if (where === 'src') { ctx.translate(p.u[0], p.u[1]); ctx.rotate(p.theta); } else ctx.translate(p.c[0], p.c[1]);
    const half = 0.3 * size * String(p.label).length;
    ctx.strokeText(p.label, 0, 0); ctx.strokeRect(-half, 0.6 * size, 2 * half, 0.1 * size);
    ctx.fillText(p.label, 0, 0); ctx.fillRect(-half, 0.6 * size, 2 * half, 0.1 * size);
    ctx.restore();
  }
  ctx.restore();
}

/** One canvas per piece: its pixels from the result, transparent outside it. */
export function buildSprites(out, resultCanvas) {
  const { W } = out.grid;
  const full = resultCanvas.getContext('2d').getImageData(0, 0, resultCanvas.width, resultCanvas.height).data;
  return out.pieces.map((p) => {
    if (!p.placed) return null;
    const [x0, y0, x1, y1] = p.bbox, bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const c = document.createElement('canvas');
    c.width = bw; c.height = bh;
    const img = new ImageData(bw, bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const q = (y + y0) * W + x + x0;
      if (out.labels[q] !== p.id) continue;
      const s = 4 * q, d = 4 * (y * bw + x);
      img.data[d] = full[s]; img.data[d + 1] = full[s + 1]; img.data[d + 2] = full[s + 2]; img.data[d + 3] = 255;
    }
    c.getContext('2d').putImageData(img, 0, 0);
    return c;
  });
}

/** Where the slab and the target frame sit in the animation's scene, side by side or stacked. */
export function sceneLayout(out, aw, ah) {
  const { W, H } = out.grid, { W: SW, H: SH } = out.source;
  const gap = Math.round(0.04 * Math.max(W, H));
  const hz = { w: SW + gap + W, h: Math.max(SH, H), src: [0, Math.max(0, (H - SH) / 2)], tgt: [SW + gap, Math.max(0, (SH - H) / 2)] };
  const vt = { w: Math.max(SW, W), h: SH + gap + H, src: [Math.max(0, (W - SW) / 2), 0], tgt: [Math.max(0, (SW - W) / 2), SH + gap] };
  return Math.min(aw / hz.w, ah / hz.h) >= Math.min(aw / vt.w, ah / vt.h) ? hz : vt;
}

/** The animation at t (0..1): pieces leave the slab in placement order, turning back upright as they fly. */
export function drawFrame(ctx, out, scene, C, sprites, t) {
  const { W, H } = out.grid, { W: SW, H: SH } = out.source;
  const n = out.pieces.length;
  ctx.fillStyle = '#222';
  ctx.fillRect(0, 0, scene.w, scene.h);
  ctx.globalAlpha = 0.45;
  ctx.drawImage(C.source, scene.src[0], scene.src[1], SW, SH);
  ctx.globalAlpha = 0.15;
  ctx.drawImage(C.target, scene.tgt[0], scene.tgt[1], W, H);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = '#ababff'; ctx.lineWidth = Math.max(1, W / 400);
  ctx.strokeRect(scene.tgt[0], scene.tgt[1], W, H);
  const flying = [];
  out.pieces.forEach((p, i) => {
    if (!p.placed) return;
    const start = n > 1 ? ((1 - MOVE) * i) / (n - 1) : 0;
    const u = Math.min(1, Math.max(0, (t - start) / MOVE));
    if (u > 0 && u < 1) flying.push([p, ease(u)]);
    else draw(p, u >= 1 ? 1 : 0, 1);
  });
  for (const [p, e] of flying) draw(p, e, 1 + 0.12 * Math.sin(Math.PI * e));

  function draw(p, e, s) {
    const sp = sprites[p.id];
    if (!sp) return;
    // the shorter way back to upright
    let th = p.theta;
    if (th > Math.PI) th -= 2 * Math.PI;
    const x = (1 - e) * (scene.src[0] + p.u[0]) + e * (scene.tgt[0] + p.c[0]);
    const y = (1 - e) * (scene.src[1] + p.u[1]) + e * (scene.tgt[1] + p.c[1]);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((1 - e) * th);
    ctx.scale(s, s);
    if (s !== 1) { ctx.shadowColor = '#000a'; ctx.shadowBlur = 8; }
    ctx.drawImage(sp, p.bbox[0] - p.c[0], p.bbox[1] - p.c[1]);
    ctx.restore();
  }
}
