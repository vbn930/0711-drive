import { beam, box } from '../frame.js';

/** Straight metal railing, level or sloping from y0 to y1. */
export function railing(mesh, f, { u0, u1, d = 0, y0, y1 = y0, height = 1, posts = 1.6, rails = 3, bar = 0.05, paint }) {
  const n = Math.max(1, Math.round(Math.abs(u1 - u0) / posts));
  const at = (k) => [u0 + ((u1 - u0) * k) / n, y0 + ((y1 - y0) * k) / n];
  for (let k = 0; k <= n; k++) {
    const [u, y] = at(k);
    box(mesh, f, paint, [u - bar / 2, u + bar / 2], [d - bar / 2, d + bar / 2], [y - 0.05, y + height - bar]);
  }
  for (let r = 0; r < rails; r++) {
    const lift = height * (1 - r / rails);
    beam(mesh, f, paint, [u0, d, y0 + lift], [u1, d, y1 + lift], bar * (r ? 0.4 : 1.3), bar * (r ? 0.7 : 1));
  }
}

/** Floor slab from d0 to d1 whose outer edge (d1) carries a railing, a solid upstand or nothing. */
export function slabEdge(mesh, f, { u0, u1, d0, d1, top, thickness = 0.18, edge = null, paint }) {
  box(mesh, f, paint, [u0, u1], [d0, d1], [top - thickness, top]);
  if (edge?.kind === 'railing') railing(mesh, f, { u0: u0 + 0.05, u1: u1 - 0.05, d: d1 - 0.08, y0: top, ...edge });
  if (edge?.kind === 'upstand') {
    const { height, drop = thickness, thick = 0.2 } = edge;
    box(mesh, f, edge.paint ?? paint, [u0, u1], [d1, d1 + thick], [top - drop, top + height]);
  }
}
