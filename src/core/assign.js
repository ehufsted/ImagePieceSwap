// Which piece goes in which slot.
//
// Pieces and slots are compared by the summed squared difference of their
// thumbnails (photomosaicFn.m's "local error"). Two solvers, both returning
// slotPiece[j] = the piece that fills slot j, a permutation:
//
//   greedy   photomosaicFn.m's pickFromMiddle: slots are filled from the middle
//            out, each with the best piece still unused. Fast (n^2 d / 2, no
//            matrix), and good where it starts, worse toward the edges, where
//            the good pieces are gone.
//   optimal  the assignment with the least total error (the reference's munkres
//            step): a dense cost matrix and the shortest-augmenting-path
//            Hungarian algorithm with potentials, O(n^3). Exact; the harness
//            checks it against brute force.
//
// forbidSame keeps every piece out of its own slot (useSameImage: rearranging
// an image into itself, where the identity would be a perfect, pointless match),
// in any orientation.
//
// Rotation (photomosaicFn.m's useRotation): the pieces' thumbnails may come in
// several orientations, `[{q, data}]` with q the quarter turns counter-clockwise
// each was turned by. A piece costs its best orientation in each slot, and the
// solvers report that orientation per slot (slotRot). A plain Float32Array is
// one orientation, q = 0.
//
// `allowed(i, j, q)`, when given, is a hard constraint: piece i may sit in slot j
// turned q only if it returns true (tabbed pieces: a border piece only fits a
// slot with the same flat sides). A pair with no allowed turn costs more than any
// whole assignment, like forbidSame.
//
// `cost(a, i, b, j)`, when given, replaces the SSD (core/metric.js: SSIM); the
// thumbnails are then whatever that measure prepared.

/** Squared distance between row i of A and row j of B (rows of d values). */
export function ssd(A, i, B, j, d) {
  let s = 0;
  const a = i * d, b = j * d;
  for (let k = 0; k < d; k++) { const t = A[a + k] - B[b + k]; s += t * t; }
  return s;
}

const orientations = (A) => (ArrayBuffer.isView(A) || (A && A.mean) ? [{ q: 0, data: A }] : A);

/** Piece i in slot j at its best allowed orientation: [cost, q] ([Infinity, 0] if none). Ties keep the earlier orientation. */
function best(As, i, B, j, d, allowed = null, cost = null) {
  let c = Infinity, q = 0;
  for (const o of As) {
    if (allowed && !allowed(i, j, o.q)) continue;
    const e = cost ? cost(o.data, i, B, j) : ssd(o.data, i, B, j, d);
    if (e < c) { c = e; q = o.q; }
  }
  return [c, q];
}

/** C[i*n + j]: piece i in slot j, at its best orientation. Forbidden entries cost more than any whole assignment. */
export function costMatrix(A, B, n, d, { forbidSame = false, allowed = null, cost = null } = {}) {
  const As = orientations(A);
  const C = new Float32Array(n * n);
  let max = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const c = best(As, i, B, j, d, allowed, cost)[0];
      C[i * n + j] = c;
      if (c > max && c < Infinity) max = c;
    }
  }
  const big = (max + 1) * (n + 1);
  for (let k = 0; k < n * n; k++) if (C[k] === Infinity) C[k] = big;
  if (forbidSame && n > 1) {
    for (let i = 0; i < n; i++) C[i * n + i] = big;
  }
  return C;
}

/**
 * Minimum-cost perfect assignment of rows to columns of the n x n matrix C.
 * Returns colRow: colRow[j] = the row assigned to column j.
 * (Shortest augmenting paths with row/column potentials; one row is added per
 * outer pass, so onProgress(done, n) can report steadily.)
 */
export function hungarian(C, n, onProgress = null) {
  const u = new Float64Array(n + 1), v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1), way = new Int32Array(n + 1);
  const minv = new Float64Array(n + 1), used = new Uint8Array(n + 1);
  const step = Math.max(1, Math.floor(n / 50));
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    minv.fill(Infinity); used.fill(0);
    do {
      used[j0] = 1;
      const i0 = p[j0], row = (i0 - 1) * n, ui = u[i0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = C[row + j - 1] - ui - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    if (onProgress && (i % step === 0 || i === n)) onProgress(i, n);
  }
  const colRow = new Int32Array(n);
  for (let j = 1; j <= n; j++) colRow[j - 1] = p[j] - 1;
  return colRow;
}

/** The least-total-error assignment. Returns {slotPiece, slotCost, slotRot}. */
export function solveOptimal(A, B, n, d, { forbidSame = false, onProgress = null, allowed = null, cost = null } = {}) {
  const As = orientations(A);
  const C = costMatrix(As, B, n, d, { forbidSame, allowed, cost });
  const slotPiece = hungarian(C, n, onProgress);
  const slotCost = new Float64Array(n), slotRot = new Uint8Array(n);
  for (let j = 0; j < n; j++) [slotCost[j], slotRot[j]] = best(As, slotPiece[j], B, j, d, allowed, cost);
  return { slotPiece, slotCost, slotRot };
}

/** Slots in `order`, each taking the best unused piece. Returns {slotPiece, slotCost, slotRot}. */
export function solveGreedy(A, B, n, d, order, { forbidSame = false, onProgress = null, allowed = null, cost = null } = {}) {
  const As = orientations(A);
  const slotPiece = new Int32Array(n).fill(-1);
  const slotCost = new Float64Array(n), slotRot = new Uint8Array(n);
  const free = Int32Array.from({ length: n }, (_, i) => i);
  let nFree = n;
  const step = Math.max(1, Math.floor(n / 50));
  for (let t = 0; t < n; t++) {
    const j = order[t];
    let pick = -1, pickK = -1, pickC = Infinity, pickQ = 0;
    for (let k = 0; k < nFree; k++) {
      const i = free[k];
      if (forbidSame && i === j && n > 1) continue;
      const [c, q] = best(As, i, B, j, d, allowed, cost);
      if (c < pickC) { pickC = c; pick = i; pickK = k; pickQ = q; }
    }
    if (pick < 0) { // only the slot's own piece is left: take it from a filled slot instead
      pick = free[0]; pickK = 0; [pickC, pickQ] = best(As, pick, B, j, d, allowed, cost);
      if (forbidSame && n > 1) {
        // trade with a filled slot that both pieces fit (any, without a constraint)
        let other = order[0];
        if (allowed) {
          for (let u = 0; u < t; u++) {
            const o = order[u], mv = slotPiece[o];
            if (mv !== j && best(As, pick, B, o, d, allowed, cost)[0] < Infinity && best(As, mv, B, j, d, allowed, cost)[0] < Infinity) { other = o; break; }
          }
        }
        const moved = slotPiece[other];
        slotPiece[other] = pick; [slotCost[other], slotRot[other]] = best(As, pick, B, other, d, allowed, cost);
        pick = moved; [pickC, pickQ] = best(As, moved, B, j, d, allowed, cost);
      }
    }
    slotPiece[j] = pick; slotCost[j] = pickC; slotRot[j] = pickQ;
    free[pickK] = free[--nFree];
    if (onProgress && ((t + 1) % step === 0 || t === n - 1)) onProgress(t + 1, n);
  }
  return { slotPiece, slotCost, slotRot };
}
