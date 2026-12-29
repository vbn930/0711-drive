import { box, plate } from '../frame.js';

/** Row of upright precast sun fins: each a closed slab turned out of the wall by `turn` radians. */
export function finRow(mesh, f, { u0, count, pitch, width = 1.35, thick = 0.14, y0, y1, turn = 0.5, gap = 0.1, paint }) {
  for (let i = 0; i < count; i++) {
    const a = u0 + i * pitch, c = Math.cos(turn), s = Math.sin(turn);
    const at = (l, t) => [a + l * c - t * s, gap + l * s + t * c];
    plate(mesh, f, paint, [at(0, 0), at(width, 0), at(width, thick), at(0, thick)], y0, y1);
  }
}

/** Openwork block wall: closed bars crossing with square holes between them. */
export function blockScreen(mesh, f, { u0, u1, y0, y1, module: m = 0.4, bar = 0.2, depth = 0.24, paint }) {
  const nu = Math.max(1, Math.round((u1 - u0 - bar) / m)), ny = Math.max(1, Math.round((y1 - y0 - bar) / m));
  const pu = (u1 - u0 - bar) / nu, py = (y1 - y0 - bar) / ny;
  for (let i = 0; i <= nu; i++) box(mesh, f, paint, [u0 + i * pu, u0 + i * pu + bar], [-depth, 0], [y0 + 0.01, y1 - 0.01]);
  for (let j = 0; j <= ny; j++) box(mesh, f, paint, [u0 + 0.01, u1 - 0.01], [-depth + 0.02, -0.02], [y0 + j * py, y0 + j * py + bar]);
}
