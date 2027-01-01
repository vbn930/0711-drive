import { face, prismAlongD } from '../frame.js';

/**
 * Sawtooth roof on a flat deck: gables on the wall plane (d = 0), ridges running back to -depth.
 * One tooth per `pitch`: valley, sheet slope (`down`), ridge (`flat`), steep glass (`up`). teeth[i] = 0 leaves a flat gap.
 * glassAt 'end' puts the glass on the +u side of each tooth.
 */
export function sawtoothRoof(mesh, f, {
  u0 = 0, pitch, teeth, depth, y, rise, up, flat = 0.2, down, glassAt = 'end', panes = 4, border = 0.22, bar = 0.1, gable, sheet, frame = sheet, glass,
}) {
  const valley = pitch - up - flat - down;
  if (valley < -1e-9) throw new Error('sawtoothRoof: up + flat + down must fit into the pitch');
  teeth.forEach((on, i) => {
    if (!on) return;
    const start = u0 + i * pitch, m = (x) => (glassAt === 'end' ? start + x : start + pitch - x);
    const a = valley / 2, b = a + down, c = b + flat, e = c + up;
    prismAlongD(mesh, f, sheet, [[m(a), y], [m(b), y + rise], [m(c), y + rise], [m(e), y]], -depth, 0, gable);
    // Glass strip 3 cm in front of the steep face, one closed frame behind it.
    const len = Math.hypot(up, rise), sx = glassAt === 'end' ? 1 : -1, nu = (rise / len) * sx, ny = up / len;
    const at = (t, d, off) => [m(c + up * t) + nu * off, d, y + rise * (1 - t) + ny * off];
    const t0 = border / len, t1 = 1 - t0, w = (depth - 2 * border - bar * (panes - 1)) / panes;
    const strip = (p, d0, d1, ta, tb, off) => {
      const q = [at(ta, d0, off), at(tb, d0, off), at(tb, d1, off), at(ta, d1, off)];
      face(mesh, f, p, sx > 0 ? q : q.reverse());
    };
    strip(frame, -border * 0.5, -depth + border * 0.5, t0 * 0.5, 1 - t0 * 0.5, 0.012);
    for (let k = 0; k < panes; k++) {
      const d0 = -border - k * (w + bar);
      strip({ ...glass, color: [...glass.color.slice(0, 3), 0.35 + 0.1 * ((i + k) % 4)] }, d0, d0 - w, t0, t1, 0.03);
    }
  });
}
