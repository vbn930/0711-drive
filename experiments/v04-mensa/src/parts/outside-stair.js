import { beam, box, prismAlongD } from '../frame.js';
import { railing } from './slab-edge.js';

/**
 * One straight flight along u from (u0, y0) to (u1, y1), between d0 and d1.
 * 'steel': two stringers, open treads, railings. 'concrete': solid sloping slab with steps and side walls.
 */
export function outsideStair(mesh, f, { u0, y0, u1, y1, d0, d1, kind = 'steel', riser = 0.17, railHeight = 1, sideWall = 1, paint, treadPaint = paint, railPaint = paint }) {
  const steps = Math.max(2, Math.round(Math.abs(y1 - y0) / riser)), du = (u1 - u0) / steps, dy = (y1 - y0) / steps;
  const pitch = Math.atan2(Math.abs(y1 - y0), Math.abs(u1 - u0));
  if (pitch > 0.87) throw new Error('outsideStair: steeper than 50 degrees');
  if (kind === 'steel') {
    for (const d of [d0 + 0.04, d1 - 0.04]) {
      beam(mesh, f, paint, [u0, d, y0 - 0.12], [u1, d, y1 - 0.12], 0.07, 0.24);
      railing(mesh, f, { u0, u1, d, y0, y1, height: railHeight, posts: 1.5, rails: 3, paint: railPaint });
    }
    for (let i = 0; i < steps; i++) {
      const a = u0 + i * du, b = a + du, top = y0 + (i + (dy > 0 ? 1 : 0)) * dy;
      box(mesh, f, treadPaint, [Math.min(a, b) + 0.01, Math.max(a, b) + 0.02], [d0 + 0.06, d1 - 0.06], [top - 0.04, top - 0.005]);
    }
    return;
  }
  // Stepped outline above a sloping soffit, closed at both ends.
  const line = [];
  for (let i = 0; i < steps; i++) {
    const u = u0 + i * du, top = Math.max(y0 + i * dy, y0 + (i + 1) * dy);
    line.push([u, top], [u + du, top]);
  }
  const under = 0.3 / Math.cos(pitch);
  prismAlongD(mesh, f, treadPaint, [...line, [u1, Math.min(y1, line.at(-1)[1]) - under], [u0, Math.min(y0, line[0][1]) - under]], d0 + 0.1, d1 - 0.1);
  for (const [a, b] of [[d0 - 0.1, d0 + 0.1], [d1 - 0.1, d1 + 0.1]]) {
    prismAlongD(mesh, f, paint, [[u0, y0 - under - 0.1], [u1, y1 - under - 0.1], [u1, y1 + sideWall], [u0, y0 + sideWall]], a, b);
  }
}
