import { box, face } from '../frame.js';
import { createRng, hashString } from '../../../v04-generator/src/mesh-builder.js';

/** Solid wall with recessed window bands. openings: { u0, u1, y0, y1, panes }. They must not overlap. */
export function bandWall(mesh, f, { length, y0, y1, openings = [], reveal = 0.18, wall, glass, frame, glow = [0.05, 0.6], seed = 'band' }) {
  const rng = createRng(hashString(seed)), sorted = (v) => [...new Set(v.map((x) => +x.toFixed(4)))].sort((a, b) => a - b);
  const us = sorted([0, length, ...openings.flatMap((o) => [o.u0, o.u1])]), ys = sorted([y0, y1, ...openings.flatMap((o) => [o.y0, o.y1])]);
  const hole = (u, y) => openings.some((o) => u > o.u0 && u < o.u1 && y > o.y0 && y < o.y1);
  for (let i = 0; i + 1 < us.length; i++) {
    for (let j = 0; j + 1 < ys.length; j++) {
      const [a, b, c, d] = [us[i], us[i + 1], ys[j], ys[j + 1]];
      if (!hole((a + b) / 2, (c + d) / 2)) face(mesh, f, wall, [[a, 0, c], [b, 0, c], [b, 0, d], [a, 0, d]]);
    }
  }
  for (const o of openings) {
    const { u0: a, u1: b, y0: c, y1: d, panes = 1 } = o, r = -reveal;
    face(mesh, f, wall, [[a, 0, c], [a, r, c], [b, r, c], [b, 0, c]].reverse());
    face(mesh, f, wall, [[a, 0, d], [a, r, d], [b, r, d], [b, 0, d]]);
    face(mesh, f, wall, [[a, 0, c], [a, r, c], [a, r, d], [a, 0, d]]);
    face(mesh, f, wall, [[b, 0, c], [b, r, c], [b, r, d], [b, 0, d]].reverse());
    for (let i = 0; i < panes; i++) {
      const p = a + ((b - a) * i) / panes, q = a + ((b - a) * (i + 1)) / panes, s = 0.75 + 0.25 * rng();
      face(mesh, f, { material: glass.material, color: [...glass.color.slice(0, 3).map((v) => v * s), glow[0] + (glow[1] - glow[0]) * rng() ** 2] }, [[p, r, c], [q, r, c], [q, r, d], [p, r, d]]);
      if (i) box(mesh, f, frame, [p - 0.035, p + 0.035], [r - 0.02, r + 0.06], [c - 0.01, d + 0.01]);
    }
    box(mesh, f, frame, [a - 0.01, b + 0.01], [r - 0.02, r + 0.05], [d - 0.07, d + 0.01]);
    box(mesh, f, frame, [a - 0.01, b + 0.01], [r - 0.02, r + 0.05], [c - 0.01, c + 0.06]);
  }
}
