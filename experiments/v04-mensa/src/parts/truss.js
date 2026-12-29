import { beam } from '../frame.js';

/** Zigzag roof girder along u: bottom chord u0..u1, shorter top chord, sloping ends, one V per bay. */
export function zigzagTruss(mesh, f, { u0, u1, bays, d = 0, y0, y1, chord = 0.28, web = 0.2, width = 0.25, bottomChord = true, paint }) {
  const p = (u1 - u0) / bays, top = y1 - chord / 2, low = y0 + chord / 2;
  const T = (i) => [u0 + (i + 0.5) * p, d, top], B = (i) => [u0 + i * p, d, low];
  beam(mesh, f, paint, [T(0)[0] - chord / 2, d, top], [T(bays - 1)[0] + chord / 2, d, top], width, chord);
  if (bottomChord) beam(mesh, f, paint, B(0), B(bays), width, chord);
  for (let i = 0; i < bays; i++) {
    // Diagonals are narrower than the chords and end inside them.
    beam(mesh, f, paint, B(i), T(i), width - 0.04, web);
    beam(mesh, f, paint, T(i), B(i + 1), width - 0.06, web * 0.98);
  }
}
