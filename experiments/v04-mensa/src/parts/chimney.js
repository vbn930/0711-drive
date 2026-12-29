import { box, toXZ } from '../frame.js';

/** Plain shaft with a slightly wider foot and a shallow recessed mouth. Returns its collider. */
export function chimney(mesh, f, { u, d, size: [w, l], y0, y1, wall = 0.3, footTop = null, footGrow = 0.3, paint, mouthPaint }) {
  const U = [u - w / 2, u + w / 2], D = [d - l / 2, d + l / 2];
  box(mesh, f, paint, U, D, [y0, y1 - 0.6]);
  // Rim of four closed walls around the mouth.
  box(mesh, f, paint, U, [D[0], D[0] + wall], [y1 - 0.6, y1]);
  box(mesh, f, paint, U, [D[1] - wall, D[1]], [y1 - 0.6, y1]);
  box(mesh, f, paint, [U[0], U[0] + wall], [D[0] + wall, D[1] - wall], [y1 - 0.6, y1]);
  box(mesh, f, paint, [U[1] - wall, U[1]], [D[0] + wall, D[1] - wall], [y1 - 0.6, y1]);
  box(mesh, f, mouthPaint, [U[0] + wall, U[1] - wall], [D[0] + wall, D[1] - wall], [y1 - 0.65, y1 - 0.55]);
  if (footTop) box(mesh, f, paint, [U[0] - footGrow, U[1] + footGrow], [D[0] + 0.02, D[1] - 0.02], [y0, footTop]);
  return { kind: 'prism', volumeId: 'chimney', footprint: [[U[0], D[0]], [U[1], D[0]], [U[1], D[1]], [U[0], D[1]]].map(([a, b]) => toXZ(f, a, b)), minY: y0, maxY: y1 };
}
