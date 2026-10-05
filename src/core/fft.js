// Radix-2 FFT, in place on separate real and imaginary Float64Arrays, and the 2-D
// transform built from it (rows, then columns). Sizes must be powers of two.
// The inverse is scaled by 1/N, so inverse(forward(x)) = x.

const plans = new Map();

function plan(n) {
  let p = plans.get(n);
  if (p) return p;
  if (n & (n - 1)) throw new Error(`FFT size must be a power of two: ${n}`);
  const rev = new Uint32Array(n);
  for (let i = 0, bits = Math.log2(n); i < n; i++) {
    let r = 0;
    for (let b = 0, x = i; b < bits; b++, x >>= 1) r = (r << 1) | (x & 1);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  p = { rev, cos, sin };
  plans.set(n, p);
  return p;
}

export const nextPow2 = (n) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/** In-place 1-D FFT of re/im (length n) at stride `step` from `off`; inverse when `inv`. */
export function fft1(re, im, n, inv = false, off = 0, step = 1) {
  if (n === 1) return;
  const { rev, cos, sin } = plan(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      const a = off + i * step, b = off + j * step;
      let t = re[a]; re[a] = re[b]; re[b] = t;
      t = im[a]; im[a] = im[b]; im[b] = t;
    }
  }
  const sgn = inv ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, tstep = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * tstep], wi = sgn * sin[k * tstep];
        const a = off + (start + k) * step, b = a + half * step;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
  if (inv) for (let i = 0; i < n; i++) { re[off + i * step] /= n; im[off + i * step] /= n; }
}

let colRe = new Float64Array(0), colIm = new Float64Array(0);

/**
 * In-place 2-D FFT of an nx x ny array (row-major). Columns are copied out to a
 * contiguous buffer first: transforming them in place at a stride of nx touched
 * a new cache line at every butterfly, and was most of the cost: a 256 x 512
 * transform took 16.5 ms that way, 5.0 ms this way (Chrome).
 */
export function fft2(re, im, nx, ny, inv = false) {
  for (let y = 0; y < ny; y++) fft1(re, im, nx, inv, y * nx, 1);
  if (colRe.length < ny) { colRe = new Float64Array(ny); colIm = new Float64Array(ny); }
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) { colRe[y] = re[y * nx + x]; colIm[y] = im[y * nx + x]; }
    fft1(colRe, colIm, ny, inv);
    for (let y = 0; y < ny; y++) { re[y * nx + x] = colRe[y]; im[y * nx + x] = colIm[y]; }
  }
}
