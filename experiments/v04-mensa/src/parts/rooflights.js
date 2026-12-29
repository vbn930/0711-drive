import { box, face } from '../frame.js';
import { createRng, hashString } from '../../../v04-generator/src/mesh-builder.js';

/**
 * Stepped glazed roof boxes on a square grid. steps[row][col] is the height of a cell in steps (0 = flat roof);
 * rows run along +d, columns along +u. A glass strip closes every height difference.
 */
export function rooflightField(mesh, f, { u0, d0, cell, steps, base, step, post = 0.2, fascia = 0.35, glass, frame, roof, seed = 'rooflights' }) {
  const rng = createRng(hashString(seed)), rows = steps.length, cols = steps[0].length;
  const [cu, cd] = cell, h = (r, c) => (r < 0 || c < 0 || r >= rows || c >= cols ? 0 : steps[r][c]);
  const y = (k) => base + k * step, half = post / 2;
  const U = (c) => u0 + c * cu, D = (r) => d0 + r * cd;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!h(r, c)) continue;
      let e = c;
      while (e + 1 < cols && h(r, e + 1) === h(r, c)) e++;
      const t = y(h(r, c)) - 0.06;
      face(mesh, f, roof, [[U(c), D(r + 1), t], [U(e + 1), D(r + 1), t], [U(e + 1), D(r), t], [U(c), D(r), t]]);
      c = e;
    }
  }
  // One post per grid node, tall enough for its highest neighbour.
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const near = [h(r - 1, c - 1), h(r - 1, c), h(r, c - 1), h(r, c)], hi = Math.max(...near), lo = Math.min(...near);
      if (hi > lo) box(mesh, f, frame, [U(c) - half, U(c) + half], [D(r) - half, D(r) + half], [y(lo) - 0.1, y(hi) - 0.01]);
    }
  }
  const pane = (hi, lo, box4, quad) => {
    box(mesh, f, frame, ...box4, [y(hi) - Math.min(fascia, step - 0.1), y(hi)]);
    const shade = 0.82 + 0.18 * rng();
    face(mesh, f, { material: glass.material, color: [...glass.color.slice(0, 3).map((v) => v * shade), 0.45 + 0.4 * rng()] }, quad(y(lo) - 0.06, y(hi) - 0.2));
  };
  const t = half - 0.02;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c < cols; c++) {
      const n = h(r - 1, c), s = h(r, c), a = U(c), b = U(c + 1), d = D(r);
      if (n === s) continue;
      pane(Math.max(n, s), Math.min(n, s), [[a + 0.03, b - 0.03], [d - t, d + t]], (y0, y1) => (n > s
        ? [[a, d, y0], [b, d, y0], [b, d, y1], [a, d, y1]] : [[b, d, y0], [a, d, y0], [a, d, y1], [b, d, y1]]));
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const w = h(r, c - 1), e = h(r, c), a = D(r), b = D(r + 1), u = U(c);
      if (w === e) continue;
      // Kept 4 cm lower than the cross pieces, which overlap it at the nodes.
      pane(Math.max(w, e), Math.min(w, e), [[u - t, u + t], [a + t, b - t]], (y0, y1) => (w > e
        ? [[u, b, y0], [u, a, y0], [u, a, y1], [u, b, y1]] : [[u, a, y0], [u, b, y0], [u, b, y1], [u, a, y1]]));
    }
  }
}
