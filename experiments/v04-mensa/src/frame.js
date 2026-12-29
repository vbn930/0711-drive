// Local frames and closed primitives on top of the generator's MeshCollector.
// A frame is the generator's wall system: u along the wall (T), d outward (N), y up, n = (-tz, tx).
// Every part takes such a frame, so a generator wall edge can be passed in directly.
import { SHARED_MATERIALS, computeMaterialTint, hexToLinearRgb } from '../../v04-generator/src/shared-palette.js';
import { triangulatePolygonXZ } from '../../v04-generator/src/mesh-builder.js';

export function makeFrame(ox, oz, angle = 0) {
  const tx = Math.cos(angle), tz = Math.sin(angle);
  return { ox, oz, tx, tz, nx: -tz, nz: tx };
}

export const toXZ = (f, u, d) => [f.ox + f.tx * u + f.nx * d, f.oz + f.tz * u + f.nz * d];

const TURNS = { S: 0, W: 1, N: 2, E: 3 };
/** Frame of a wall that faces one side of the parent frame (S = +d, E = +u), starting at its left end seen from outside. */
export function sideFrame(f, side, u, d) {
  const [ox, oz] = toXZ(f, u, d);
  let { tx, tz } = f;
  for (let i = 0; i < TURNS[side]; i++) [tx, tz] = [-tz, tx];
  return { ox, oz, tx, tz, nx: -tz, nz: tx };
}

/** Material + colour pair. `glow` is the vertex alpha: the night brightness of glass. */
export function paint(material, hex = null, glow = 1) {
  // Saturated paint on window_frame uses the plain ratio: the shared helper lifts dark channels to 0.12.
  const tint = material === 'window_frame' && hex
    ? hexToLinearRgb(hex).map((c, i) => Math.min(1, c / hexToLinearRgb(SHARED_MATERIALS.window_frame.meanColour)[i]))
    : computeMaterialTint(material, hex);
  return { material, color: [...tint, glow] };
}

export function box(mesh, f, p, [u0, u1], [d0, d1], [y0, y1], mask = 63) {
  mesh.addWallBox(p.material, f.ox, f.oz, f.tx, f.tz, f.nx, f.nz, u0, u1, d0, d1, y0, y1, p.color, mask);
}

const world = (f, [u, d, y]) => { const [x, z] = toXZ(f, u, d); return [x, y, z]; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };

/** Flat polygon with 3 or 4 corners (u, d, y), counter-clockwise seen from its front. UVs are metres / tile. */
export function face(mesh, f, p, corners) {
  const w = corners.map((c) => world(f, c));
  const n = unit(cross(sub(w[1], w[0]), sub(w[2], w[0])));
  const m = SHARED_MATERIALS[p.material].metresPerTile || 4;
  const alongN = Math.abs(n[0] * f.nx + n[2] * f.nz), alongT = Math.abs(n[0] * f.tx + n[2] * f.tz);
  const uv = corners.map(([u, d, y]) => (Math.abs(n[1]) > 0.7 ? [u / m, d / m] : alongN >= alongT ? [u / m, -y / m] : [d / m, -y / m]));
  if (corners.length === 4) mesh.addQuad(p.material, ...w, n, uv, p.color);
  else mesh.addTri(p.material, ...w, n, uv, p.color);
}

const area2 = (poly) => poly.reduce((s, a, i) => { const b = poly[(i + 1) % poly.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);

function extrude(mesh, f, p, polygon, e0, e1, at, caps) {
  const poly = area2(polygon) < 0 ? [...polygon].reverse() : polygon;
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    face(mesh, f, p, [at(a, e1), at(a, e0), at(b, e0), at(b, e1)]);
  });
  // The shared triangulator works in (x, z) with +Y up, which is (a, -b) here.
  const t = triangulatePolygonXZ(poly.map(([a, b]) => [a, -b]));
  for (let i = 0; i < t.indices.length; i += 3) {
    const tri = [0, 1, 2].map((k) => { const [a, b] = t.vertices[t.indices[i + k]]; return [a, -b]; });
    face(mesh, f, caps, tri.map((q) => at(q, e1)));
    face(mesh, f, caps, [tri[2], tri[1], tri[0]].map((q) => at(q, e0)));
  }
}

/** Closed prism: outline in (u, y), extruded from d0 to d1. */
export const prismAlongD = (mesh, f, p, outline, d0, d1, caps = p) =>
  extrude(mesh, f, p, outline, d0, d1, ([u, y], d) => [u, d, y], caps);
/** Closed prism: outline in (d, y), extruded from u0 to u1. */
export const prismAlongU = (mesh, f, p, outline, u0, u1, caps = p) =>
  extrude(mesh, f, p, outline, -u1, -u0, ([d, y], e) => [-e, d, y], caps);
/** Closed plate: outline in plan (u, d), from y0 to y1. */
export const plate = (mesh, f, p, outline, y0, y1, caps = p) =>
  extrude(mesh, f, p, outline.map(([u, d]) => [u, -d]), y0, y1, ([u, e], y) => [u, -e, y], caps);

/** Closed square bar between two points (u, d, y); w is its horizontal width, h its depth across. */
export function beam(mesh, f, p, a, b, w, h = w) {
  const A = world(f, a), B = world(f, b), D = unit(sub(B, A));
  const S = Math.abs(D[1]) > 0.999 ? [f.tx, 0, f.tz] : unit(cross(D, [0, 1, 0]));
  const U = cross(S, D);
  const m = SHARED_MATERIALS[p.material].metresPerTile || 4, L = Math.hypot(...sub(B, A));
  const c = (P, s, t) => P.map((v, i) => v + (S[i] * s * w) / 2 + (U[i] * t * h) / 2);
  const ring = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  ring.forEach(([s, t], i) => {
    const [s2, t2] = ring[(i + 1) % 4], v = [c(A, s, t), c(B, s, t), c(B, s2, t2), c(A, s2, t2)];
    const n = unit(cross(sub(v[1], v[0]), sub(v[2], v[0])));
    const k = (i % 2 ? h : w) / m;
    mesh.addQuad(p.material, ...v, n, [[0, 0], [L / m, 0], [L / m, k], [0, k]], p.color);
  });
  const uv = [[0, 0], [w / m, 0], [w / m, h / m], [0, h / m]];
  mesh.addQuad(p.material, ...ring.map(([s, t]) => c(B, s, t)).reverse(), D, uv, p.color);
  mesh.addQuad(p.material, ...ring.map(([s, t]) => c(A, s, t)), D.map((v) => -v), uv, p.color);
}
