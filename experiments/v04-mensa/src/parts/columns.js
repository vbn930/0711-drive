import { box, plate, toXZ } from '../frame.js';

/** Positions along a wall: `count` points from u0, `pitch` metres apart. */
export const along = (u0, pitch, count) => Array.from({ length: count }, (_, i) => u0 + i * pitch);

/**
 * Row of columns centred on the points `at` (any spacing) of the line d. section 'square' or 'round'.
 * y0 is a height or a function of u for sloping ground. Returns one collider per column.
 */
export function columnRow(mesh, f, { at, d = 0, size = 0.2, section = 'square', sides = 10, y0, y1, paint, renderFootOffset = 0 }) {
  return at.map((u) => {
    const foot = typeof y0 === 'function' ? y0(u) : y0, r = size / 2;
    if (section === 'round') {
      plate(mesh, f, paint, Array.from({ length: sides }, (_, i) => {
        const a = (2 * Math.PI * i) / sides;
        return [u + r * Math.cos(a), d + r * Math.sin(a)];
      }), foot + renderFootOffset, y1);
    } else box(mesh, f, paint, [u - r, u + r], [d - r, d + r], [foot + renderFootOffset, y1]);
    const [x, z] = toXZ(f, u, d);
    return { kind: 'column', x, z, radius: r, minY: foot, maxY: y1 };
  });
}
