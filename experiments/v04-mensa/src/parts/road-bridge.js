import { box, toXZ } from '../frame.js';
import { along, columnRow } from './columns.js';

/**
 * Deck over a road that runs along d: slab from u0 to u1 on two column rows, nothing between them.
 * `road` is [u0, u1] of the carriageway. Throws if the columns reach into it or the clear height is under minClear.
 */
export function roadBridge(mesh, f, {
  u0, u1, d0, d1, soffit, top, road, roadY, pitch, columnInset = 0.1, size = 0.3, footY, minClear = 4.5, paint, columnPaint = paint,
}) {
  const left = u0 + columnInset + size / 2, right = u1 - columnInset - size / 2, clear = soffit - Math.max(...roadY);
  if (left + size / 2 > road[0] || right - size / 2 < road[1]) throw new Error('roadBridge: columns stand on the carriageway');
  if (clear < minClear) throw new Error(`roadBridge: clear height ${clear.toFixed(2)} m is under ${minClear} m`);
  box(mesh, f, paint, [u0, u1], [d0, d1], [soffit, top]);
  const count = Math.floor((d1 - d0 - size) / pitch + 1e-6) + 1, first = d0 + size / 2 + 0.02;
  const colliders = [];
  for (const u of [left, right]) {
    for (const d of along(first, pitch, count)) colliders.push(...columnRow(mesh, f, { at: [u], d, size, y0: footY, y1: soffit, paint: columnPaint }));
  }
  colliders.push({ kind: 'prism', volumeId: 'deck', footprint: [[u0, d0], [u1, d0], [u1, d1], [u0, d1]].map(([u, d]) => toXZ(f, u, d)), minY: soffit, maxY: top });
  return { colliders, opening: { u: [left + size / 2, right - size / 2], soffitY: soffit, clearHeight: +clear.toFixed(2) } };
}
