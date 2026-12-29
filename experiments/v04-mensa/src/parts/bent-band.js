import { box, face } from '../frame.js';
import { createRng, hashString } from '../../../v04-generator/src/mesh-builder.js';

// line: [u, d] points from left to right seen from outside. Offsets are mitred so bends stay closed.
function mitres(line) {
  const n = line.length, seg = line.slice(1).map((b, i) => { const a = line[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; });
  return line.map((_, i) => {
    const a = seg[Math.max(0, i - 1)], b = seg[Math.min(n - 2, i)], s = [a[0] + b[0], a[1] + b[1]], k = 2 / (s[0] ** 2 + s[1] ** 2);
    return [s[0] * k, s[1] * k];
  });
}
const each = (v, i) => (Array.isArray(v) ? v[i] : v);

/** Projecting band or slab edge along a straight or bent line. top and thickness may differ at every point. */
export function projectingBand(mesh, f, { line, depth, top, thickness = 0.18, paint }) {
  const m = mitres(line), P = (i, out, up) => [line[i][0] + m[i][0] * depth * out, line[i][1] + m[i][1] * depth * out, each(top, i) - (up ? 0 : each(thickness, i))];
  const quad = (a, b, c, d) => { face(mesh, f, paint, [a, b, c]); face(mesh, f, paint, [a, c, d]); };
  for (let i = 0; i + 1 < line.length; i++) {
    quad(P(i, 1, 0), P(i + 1, 1, 0), P(i + 1, 1, 1), P(i, 1, 1));
    quad(P(i + 1, 0, 0), P(i, 0, 0), P(i, 0, 1), P(i + 1, 0, 1));
    quad(P(i, 1, 1), P(i + 1, 1, 1), P(i + 1, 0, 1), P(i, 0, 1));
    quad(P(i, 0, 0), P(i + 1, 0, 0), P(i + 1, 1, 0), P(i, 1, 0));
  }
  const e = line.length - 1;
  quad(P(0, 0, 0), P(0, 1, 0), P(0, 1, 1), P(0, 0, 1));
  quad(P(e, 1, 0), P(e, 0, 0), P(e, 0, 1), P(e, 1, 1));
}

/**
 * Ribbon window along a straight or bent line. sill and head may differ at every point (band edges need not be parallel).
 * module is the wanted pane width; closed(paneIndex) puts a solid panel instead of glass.
 */
export function ribbonWindow(mesh, f, { line, sill, head, module = 1.2, mullion = 0.05, closed = () => false, glass, frame, panel, glow = [0.05, 0.6], seed = 'ribbon' }) {
  const rng = createRng(hashString(seed));
  let index = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(L / module));
    const out = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
    const at = (t, y, off = 0) => [a[0] + (b[0] - a[0]) * t + out[0] * off, a[1] + (b[1] - a[1]) * t + out[1] * off, y];
    const S = (t) => each(sill, i) + (each(sill, i + 1) - each(sill, i)) * t, H = (t) => each(head, i) + (each(head, i + 1) - each(head, i)) * t;
    if (Math.min(H(0) - S(0), H(1) - S(1)) < 0) throw new Error('ribbonWindow: head is below sill');
    for (let k = 0; k < n; k++, index++) {
      const t0 = k / n, t1 = (k + 1) / n, shade = 0.75 + 0.25 * rng(), g = glow[0] + (glow[1] - glow[0]) * rng() ** 2;
      const p = closed(index) ? panel : { material: glass.material, color: [...glass.color.slice(0, 3).map((v) => v * shade), g] };
      const q = [at(t0, S(t0)), at(t1, S(t1)), at(t1, H(t1)), at(t0, H(t0))];
      // A band may run out to a point: skip the side that has no height.
      if (H(t1) - S(t1) > 1e-6) face(mesh, f, p, [q[0], q[1], q[2]]);
      if (H(t0) - S(t0) > 1e-6) face(mesh, f, p, [q[0], q[2], q[3]]);
    }
    const c = { ox: 0, oz: 0 };
    [c.ox, c.oz] = [f.ox + f.tx * a[0] + f.nx * a[1], f.oz + f.tz * a[0] + f.nz * a[1]];
    c.tx = (f.tx * (b[0] - a[0]) + f.nx * (b[1] - a[1])) / L; c.tz = (f.tz * (b[0] - a[0]) + f.nz * (b[1] - a[1])) / L;
    c.nx = -c.tz; c.nz = c.tx;
    for (let k = 0; k <= n; k++) {
      const t = k / n, u = Math.min(L - mullion / 2, Math.max(mullion / 2, t * L));
      if (H(t) - S(t) > 0.05) box(mesh, c, frame, [u - mullion / 2, u + mullion / 2], [-0.03, 0.05], [S(t) + 0.005, H(t) - 0.005]);
    }
  }
}

/** Plain concrete wall slab with a joint pattern: dark strips 6 mm in front of the wall, no texture. */
export function concreteWall(mesh, f, { length, y0, y1, thick = 0.2, jointsU = [], jointsY = [], joint = 0.03, paint, jointPaint }) {
  box(mesh, f, paint, [0, length], [-thick, 0], [y0, y1]);
  for (const u of jointsU) box(mesh, f, jointPaint, [u - joint / 2, u + joint / 2], [-0.01, 0.006], [y0 + 0.01, y1 - 0.01]);
  for (const y of jointsY) box(mesh, f, jointPaint, [0.01, length - 0.01], [-0.01, 0.005], [y - joint / 2, y + joint / 2]);
}
