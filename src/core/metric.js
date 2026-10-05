// How a piece is compared with a slot: summed squared difference (SSD) of their
// thumbnails, or SSIM (structural similarity, Wang et al. 2004).
//
// SSIM compares two windows by luminance, contrast and structure:
//   SSIM(x, y) = (2 mx my + C1)(2 sxy + C2) / ((mx^2 + my^2 + C1)(sx^2 + sy^2 + C2))
// with C1 = (0.01 L)^2, C2 = (0.03 L)^2 and L = 1 (the values are in [0, 1]).
// A thumbnail is split into windows of up to 4 x 4 (fewer at a small compare
// detail; at 1 x 1 only the luminance term is left), SSIM is taken per window
// and per channel and averaged. The cost is 1 - SSIM: 0 for identical pieces,
// additive over pieces, so the assignment solvers minimize it as they do SSD.
//
// Per window, the means and variances depend on one thumbnail only, so they are
// computed once (prep); a pair needs only the covariances, one dot product per
// window -- the same order of work as SSD.

const C1 = 0.01 ** 2, C2 = 0.03 ** 2;

/** Windows tiling a kx x ky thumbnail: [x0, y0, w, h] each, up to 4 x 4. */
function windowsOf(kx, ky) {
  const wx = Math.min(4, kx), wy = Math.min(4, ky), out = [];
  for (let y = 0; y < ky; y += wy) for (let x = 0; x < kx; x += wx) out.push([x, y, Math.min(wx, kx - x), Math.min(wy, ky - y)]);
  return out;
}

/**
 * Thumbnails (n rows of kx*ky*C values) with each window's per-channel mean and
 * variance alongside, for ssimCost.
 */
export function ssimPrep(data, n, kx, ky, C) {
  const wins = windowsOf(kx, ky), d = kx * ky * C, nw = wins.length;
  const mean = new Float64Array(n * nw * C), vari = new Float64Array(n * nw * C);
  for (let i = 0; i < n; i++) {
    wins.forEach(([x0, y0, w, h], k) => {
      for (let c = 0; c < C; c++) {
        let s = 0, s2 = 0;
        for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
          const v = data[i * d + (y * kx + x) * C + c];
          s += v; s2 += v * v;
        }
        const m = s / (w * h), o = (i * nw + k) * C + c;
        mean[o] = m; vari[o] = Math.max(0, s2 / (w * h) - m * m);
      }
    });
  }
  return { data, n, kx, ky, C, d, wins, mean, vari };
}

/** 1 - mean SSIM between row i of P and row j of Q (both from ssimPrep, same layout). */
export function ssimCost(P, i, Q, j) {
  const { kx, C, d, wins, mean, vari } = P, nw = wins.length;
  let total = 0;
  for (let k = 0; k < nw; k++) {
    const [x0, y0, w, h] = wins[k], cnt = w * h;
    for (let c = 0; c < C; c++) {
      let sxy = 0;
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
        const q = (y * kx + x) * C + c;
        sxy += P.data[i * d + q] * Q.data[j * d + q];
      }
      const op = (i * nw + k) * C + c, oq = (j * nw + k) * C + c;
      const mx = mean[op], my = Q.mean[oq];
      const cov = sxy / cnt - mx * my;
      total += ((2 * mx * my + C1) * (2 * cov + C2)) / ((mx * mx + my * my + C1) * (vari[op] + Q.vari[oq] + C2));
    }
  }
  return 1 - total / (nw * C);
}

/**
 * The measure, as the solvers use it: prep(data) once per set of thumbnails,
 * cost(a, i, b, j) per pair, error(cost) for the footer (RMS per value in the
 * compare space's units for SSD; 1 - SSIM for SSIM).
 */
export function metricFor(kind, { kx, ky, C, d, scale }) {
  if (kind === 'ssim') {
    return {
      kind, unit: '1−SSIM',
      prep: (data) => ssimPrep(data, data.length / (kx * ky * C), kx, ky, C),
      cost: ssimCost,
      error: (c) => c,
    };
  }
  return {
    kind: 'ssd', unit: null,
    prep: (data) => data,
    cost: (a, i, b, j) => { let s = 0; const o = i * d, p = j * d; for (let k = 0; k < d; k++) { const t = a[o + k] - b[p + k]; s += t * t; } return s; },
    error: (c) => Math.sqrt(c / d) * scale,
  };
}

/**
 * SSIM of a piece (kernel cells, C channels) against the source at offset u, for
 * freeform's choice among SSD candidates: windows of 8 x 8 kernel cells (those
 * with at least 16 cells of the piece), per channel, averaged. Returns 1 - SSIM.
 */
export function pieceSSIMCost(S, C, sw, K, ux, uy) {
  const W = 8, gw = Math.ceil(K.kw / W), gh = Math.ceil(K.kh / W);
  const acc = new Float64Array(gw * gh * C * 6);   // n, sx, sy, sxx, syy, sxy per window and channel
  for (let ky = 0; ky < K.kh; ky++) {
    for (let kx = 0; kx < K.kw; kx++) {
      const k = ky * K.kw + kx;
      if (!K.mask[k]) continue;
      const q = (uy + ky - K.oy) * sw + (ux + kx - K.ox), win = Math.floor(ky / W) * gw + Math.floor(kx / W);
      for (let c = 0; c < C; c++) {
        const x = K.vals[k * C + c], y = S[C * q + c], o = (win * C + c) * 6;
        acc[o]++; acc[o + 1] += x; acc[o + 2] += y; acc[o + 3] += x * x; acc[o + 4] += y * y; acc[o + 5] += x * y;
      }
    }
  }
  let total = 0, used = 0;
  for (let o = 0; o < acc.length; o += 6) {
    const n = acc[o];
    if (n < 16) continue;
    const mx = acc[o + 1] / n, my = acc[o + 2] / n;
    const vx = Math.max(0, acc[o + 3] / n - mx * mx), vy = Math.max(0, acc[o + 4] / n - my * my), cov = acc[o + 5] / n - mx * my;
    total += ((2 * mx * my + C1) * (2 * cov + C2)) / ((mx * mx + my * my + C1) * (vx + vy + C2));
    used++;
  }
  return used ? 1 - total / used : 1;
}
