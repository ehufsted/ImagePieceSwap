import { section, check, randFloats } from './runner.js';
import { fft1, fft2, nextPow2 } from '../src/core/fft.js';

function dft(re, im, inv) {
  const n = re.length, oR = new Float64Array(n), oI = new Float64Array(n), s = inv ? 1 : -1;
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < n; t++) {
      const a = (s * 2 * Math.PI * k * t) / n;
      oR[k] += re[t] * Math.cos(a) - im[t] * Math.sin(a);
      oI[k] += re[t] * Math.sin(a) + im[t] * Math.cos(a);
    }
  }
  return [oR, oI];
}

export function run() {
  section('core.fft', 'Prediction: the FFT equals the direct DFT; inverse(forward) is the identity; the 2-D ' +
    'transform equals row and column DFTs; circular correlation through it equals the direct sum.');

  const re = Float64Array.from(randFloats(32, 1)), im = Float64Array.from(randFloats(32, 2));
  const [dR, dI] = dft(re, im, false);
  const fR = Float64Array.from(re), fI = Float64Array.from(im);
  fft1(fR, fI, 32);
  let e = 0;
  for (let k = 0; k < 32; k++) e = Math.max(e, Math.abs(fR[k] - dR[k]), Math.abs(fI[k] - dI[k]));
  check('1-D FFT (n 32) = direct DFT', e < 1e-10, `max error ${e.toExponential(2)}`);
  fft1(fR, fI, 32, true);
  let e2 = 0;
  for (let k = 0; k < 32; k++) e2 = Math.max(e2, Math.abs(fR[k] - re[k]), Math.abs(fI[k] - im[k]));
  check('inverse(forward) is the identity', e2 < 1e-12, `max error ${e2.toExponential(2)}`);

  const nx = 8, ny = 4;
  const a = Float64Array.from(randFloats(nx * ny, 3)), b = new Float64Array(nx * ny);
  const A = Float64Array.from(a), B = new Float64Array(nx * ny);
  fft2(A, B, nx, ny);
  let e3 = 0;
  for (let ky = 0; ky < ny; ky++) for (let kx = 0; kx < nx; kx++) {
    let sr = 0, si = 0;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const t = -2 * Math.PI * ((kx * x) / nx + (ky * y) / ny);
      sr += a[y * nx + x] * Math.cos(t); si += a[y * nx + x] * Math.sin(t);
    }
    e3 = Math.max(e3, Math.abs(A[ky * nx + kx] - sr), Math.abs(B[ky * nx + kx] - si));
  }
  check('2-D FFT (8x4) = direct 2-D DFT', e3 < 1e-10 && b.every((v) => v === 0), `max error ${e3.toExponential(2)}`);

  // circular correlation: IFFT(F(f) conj F(k)) (u) = sum_x f(x) k(x - u)
  const f = Float64Array.from(randFloats(nx * ny, 4)), k = Float64Array.from(randFloats(nx * ny, 5));
  const fr = Float64Array.from(f), fi = new Float64Array(nx * ny), kr = Float64Array.from(k), ki = new Float64Array(nx * ny);
  fft2(fr, fi, nx, ny); fft2(kr, ki, nx, ny);
  const pr = new Float64Array(nx * ny), pi = new Float64Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) { pr[i] = fr[i] * kr[i] + fi[i] * ki[i]; pi[i] = fi[i] * kr[i] - fr[i] * ki[i]; }
  fft2(pr, pi, nx, ny, true);
  let e4 = 0;
  for (let uy = 0; uy < ny; uy++) for (let ux = 0; ux < nx; ux++) {
    let s = 0;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) s += f[y * nx + x] * k[((y - uy + ny) % ny) * nx + ((x - ux + nx) % nx)];
    e4 = Math.max(e4, Math.abs(pr[uy * nx + ux] - s));
  }
  check('correlation through the FFT = the direct sum', e4 < 1e-10, `max error ${e4.toExponential(2)}`);
  check('nextPow2', nextPow2(1) === 1 && nextPow2(5) === 8 && nextPow2(256) === 256 && nextPow2(257) === 512);
}
