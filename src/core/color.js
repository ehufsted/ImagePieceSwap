// Color spaces, on interleaved RGB Float32 buffers in [0, 1] (sRGB-encoded).
//
// Two spaces, each a 3-channel buffer of the same shape, so every caller can
// treat them alike:
//   'rgb'  the encoded values themselves
//   'lab'  CIE L*a*b* (D65), rescaled to "unit Lab" exactly as the MATLAB
//          reference's lab2UnitLab.m does: each channel centered on the middle of
//          its usual range and divided by one shared 204, so L, a and b keep their
//          relative weights and sit roughly in [0, 1]
//
// The XYZ->RGB matrix is the exact numerical inverse of RGB->XYZ (computed at
// load), so the round trip is exact to float precision; the published rounded
// inverse is only good to about 1e-7.

export const SPACES = ['rgb', 'lab'];

export const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const linearToSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const M = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.0721750],
  [0.0193339, 0.1191920, 0.9503041],
];
function inv3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}
const Mi = inv3(M);
const WHITE = [M[0][0] + M[0][1] + M[0][2], M[1][0] + M[1][1] + M[1][2], M[2][0] + M[2][1] + M[2][2]];

const D = 6 / 29;
const f = (t) => (t > D * D * D ? Math.cbrt(t) : t / (3 * D * D) + 4 / 29);
const fi = (t) => (t > D ? t * t * t : 3 * D * D * (t - 4 / 29));

/** sRGB in [0,1] -> L* in [0,100], a*, b*. */
export function rgbToLab(r, g, b) {
  const R = srgbToLinear(r), G = srgbToLinear(g), B = srgbToLinear(b);
  const fx = f((M[0][0] * R + M[0][1] * G + M[0][2] * B) / WHITE[0]);
  const fy = f((M[1][0] * R + M[1][1] * G + M[1][2] * B) / WHITE[1]);
  const fz = f((M[2][0] * R + M[2][1] * G + M[2][2] * B) / WHITE[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L, a, b) {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const X = fi(fx) * WHITE[0], Y = fi(fy) * WHITE[1], Z = fi(fz) * WHITE[2];
  return [
    linearToSrgb(Mi[0][0] * X + Mi[0][1] * Y + Mi[0][2] * Z),
    linearToSrgb(Mi[1][0] * X + Mi[1][1] * Y + Mi[1][2] * Z),
    linearToSrgb(Mi[2][0] * X + Mi[2][1] * Y + Mi[2][2] * Z),
  ];
}

// lab2UnitLab.m: ranges [0 100], [-87 99], [-108 95], each re-centered on its
// own middle with a shared half-width of 102.
const UL_MID = [50, 6, -6.5];
const UL_SPAN = 204;
export const labToUnit = (L, a, b) => [
  (L - UL_MID[0]) / UL_SPAN + 0.5, (a - UL_MID[1]) / UL_SPAN + 0.5, (b - UL_MID[2]) / UL_SPAN + 0.5,
];
export const unitToLab = (u, v, w) => [
  (u - 0.5) * UL_SPAN + UL_MID[0], (v - 0.5) * UL_SPAN + UL_MID[1], (w - 0.5) * UL_SPAN + UL_MID[2],
];
/** One unit-Lab step is this many ΔE (CIE76). */
export const UNIT_LAB_DE = UL_SPAN;

/** The unit errors are reported in, for a compare space (rgb, lab, lum). */
export const errorUnit = (compare) => ({ rgb: '/255', lab: 'ΔE', lum: 'ΔL' }[compare] || '/255');

/** A new buffer: interleaved sRGB triples converted into `space`. */
export function toSpace(data, space) {
  if (space === 'rgb') return Float32Array.from(data);
  const out = new Float32Array(data.length);
  for (let p = 0; p < data.length; p += 3) {
    const c = labToUnit(...rgbToLab(data[p], data[p + 1], data[p + 2]));
    out[p] = c[0]; out[p + 1] = c[1]; out[p + 2] = c[2];
  }
  return out;
}

/** The inverse of toSpace, clamped to [0, 1] (paletteSwap.m clamps at the end too). */
export function fromSpace(data, space) {
  const out = new Float32Array(data.length);
  for (let p = 0; p < data.length; p += 3) {
    const c = space === 'lab' ? labToRgb(...unitToLab(data[p], data[p + 1], data[p + 2]))
      : [data[p], data[p + 1], data[p + 2]];
    out[p] = Math.min(1, Math.max(0, c[0]));
    out[p + 1] = Math.min(1, Math.max(0, c[1]));
    out[p + 2] = Math.min(1, Math.max(0, c[2]));
  }
  return out;
}
