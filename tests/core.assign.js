import { section, check, measure, num, randFloats, randPerm } from './runner.js';
import { hungarian, costMatrix, solveOptimal, solveGreedy } from '../src/core/assign.js';
import { isPermutation } from '../src/core/pieces.js';

function brute(C, n) {
  let best = Infinity;
  const perm = Array.from({ length: n }, (_, i) => i);
  const rec = (k, acc) => {
    if (acc >= best) return;
    if (k === n) { best = acc; return; }
    for (let i = k; i < n; i++) {
      [perm[k], perm[i]] = [perm[i], perm[k]];
      rec(k + 1, acc + C[perm[k] * n + k]);
      [perm[k], perm[i]] = [perm[i], perm[k]];
    }
  };
  rec(0, 0);
  return best;
}

const total = (C, n, colRow) => { let s = 0; for (let j = 0; j < n; j++) s += C[colRow[j] * n + j]; return s; };
const identityOrder = (n) => Int32Array.from({ length: n }, (_, i) => i);

export function run() {
  section('core.assign', 'Prediction: the Hungarian solver equals brute force on every small case; both solvers ' +
    'return permutations; optimal never costs more than greedy; same-image mode leaves no piece in its own slot; ' +
    'a shuffled copy is unshuffled exactly.');

  let worst = 0, cases = 0, perms = true;
  for (let n = 1; n <= 7; n++) {
    for (let seed = 0; seed < 25; seed++) {
      const C = Float64Array.from(randFloats(n * n, 1000 * n + seed));
      if (seed % 5 === 0) for (let i = 0; i < C.length; i++) C[i] = Math.round(C[i] * 3); // ties
      const colRow = hungarian(C, n);
      perms = perms && isPermutation(colRow, n);
      worst = Math.max(worst, Math.abs(total(C, n, colRow) - brute(C, n)));
      cases++;
    }
  }
  check(`Hungarian = brute force over all permutations (n 1-7, ${cases} cases, incl. ties)`, worst < 1e-9 && perms,
    `max gap ${worst.toExponential(2)}`);

  let dominated = true, greedyPerm = true, optPerm = true, gaps = [];
  for (let seed = 0; seed < 8; seed++) {
    const n = 40 + seed * 7, d = 12;
    const A = randFloats(n * d, 50 + seed), B = randFloats(n * d, 90 + seed);
    const o = solveOptimal(A, B, n, d), g = solveGreedy(A, B, n, d, identityOrder(n));
    optPerm = optPerm && isPermutation(o.slotPiece, n);
    greedyPerm = greedyPerm && isPermutation(g.slotPiece, n);
    const so = o.slotCost.reduce((a, b) => a + b, 0), sg = g.slotCost.reduce((a, b) => a + b, 0);
    if (so > sg + 1e-6) dominated = false;
    gaps.push(sg / so);
  }
  check('optimal returns permutations', optPerm);
  check('greedy returns permutations', greedyPerm);
  check('optimal total <= greedy total (8 random cases)', dominated,
    `greedy/optimal ${Math.min(...gaps).toFixed(2)}-${Math.max(...gaps).toFixed(2)}`);

  // same image: A = B, where the identity is a perfect match and must be refused
  let noFixed = true, permsSame = true;
  for (const n of [2, 3, 5, 17]) {
    const d = 6, A = randFloats(n * d, 7 * n);
    for (const r of [solveOptimal(A, A, n, d, { forbidSame: true }), solveGreedy(A, A, n, d, identityOrder(n), { forbidSame: true })]) {
      permsSame = permsSame && isPermutation(r.slotPiece, n);
      for (let j = 0; j < n; j++) if (r.slotPiece[j] === j) noFixed = false;
    }
  }
  check('same-image: no piece stays in its own slot (n 2, 3, 5, 17; both solvers)', noFixed && permsSame);
  const C2 = costMatrix(randFloats(12, 3), randFloats(12, 3), 2, 6, { forbidSame: true });
  check('same-image n = 2: the two pieces swap', hungarian(C2, 2).join() === '1,0');

  // a shuffled copy: slot j holds piece perm[j]
  const n = 60, d = 12, A = randFloats(n * d, 5), perm = randPerm(n, 6);
  const B = new Float32Array(n * d);
  for (let j = 0; j < n; j++) B.set(A.subarray(perm[j] * d, perm[j] * d + d), j * d);
  const ro = solveOptimal(A, B, n, d), rg = solveGreedy(A, B, n, d, identityOrder(n));
  check('optimal unshuffles a shuffled copy exactly, at zero cost',
    ro.slotPiece.every((v, j) => v === perm[j]) && ro.slotCost.every((c) => c === 0));
  check('greedy does too (every piece is distinct)', rg.slotPiece.every((v, j) => v === perm[j]));

  for (const nn of [400, 900]) {
    const dd = 48, AA = randFloats(nn * dd, 1), BB = randFloats(nn * dd, 2);
    const t0 = performance.now();
    solveOptimal(AA, BB, nn, dd);
    const t1 = performance.now();
    solveGreedy(AA, BB, nn, dd, identityOrder(nn));
    measure(`time for ${nn} pieces, 48 values each`, `optimal ${num((t1 - t0) / 1000, 2)} s, greedy ${num((performance.now() - t1) / 1000, 2)} s`);
  }
}
