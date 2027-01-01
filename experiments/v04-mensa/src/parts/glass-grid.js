import { box, face } from '../frame.js';
import { createRng, hashString } from '../../../v04-generator/src/mesh-builder.js';

/**
 * Wall of a column-and-slab frame filled with large panes: one column per bay line, one beam per level.
 * levels are the floor heights from bottom to top (the last one is the roof edge).
 * fill(bay, level) returns 'glass', 'wall', 'open' (nothing, the caller builds what is behind) or 'none' (no frame either).
 */
export function glassGrid(mesh, f, {
  length, bays, levels, column = 0.2, beamHeight = 0.4, topBeam = beamHeight, depth = 0.2, ends = [true, true],
  fill = () => 'glass', panes = 1, glass, frame, wall = frame, mullion = frame, mullionWidth = 0.05, glow = [0.35, 1], seed = 'grid',
}) {
  const rng = createRng(hashString(seed)), pitch = length / bays, half = column / 2, last = levels.length - 2;
  const framed = (b, l) => b >= 0 && b < bays && fill(b, l) !== 'none';
  const line = (k) => Math.min(length - half, Math.max(half, k * pitch));
  // Columns stand 2 cm in front of the beams and stop 1 cm below the top one, so no two faces share a plane.
  for (let k = 0; k <= bays; k++) {
    if ((k === 0 && !ends[0]) || (k === bays && !ends[1])) continue;
    for (let l = 0; l <= last; l++) {
      if (!framed(k - 1, l) && !framed(k, l)) continue;
      let top = l;
      while (top < last && (framed(k - 1, top + 1) || framed(k, top + 1))) top++;
      box(mesh, f, frame, [line(k) - half, line(k) + half], [-depth, 0], [levels[l], levels[top + 1] - 0.01]);
      l = top;
    }
  }
  for (let l = 0; l <= last; l++) {
    const h = l === last ? topBeam : beamHeight;
    for (let b = 0; b < bays; b++) {
      if (!framed(b, l)) continue;
      let e = b;
      while (e + 1 < bays && framed(e + 1, l)) e++;
      box(mesh, f, frame, [b === 0 && !ends[0] ? Math.max(line(b), depth + .002) : line(b), e === bays - 1 && !ends[1] ? Math.min(line(e + 1), length - depth - .002) : line(e + 1)], [-depth + 0.02, -0.02], [levels[l + 1] - h, levels[l + 1]]);
      b = e;
    }
    for (let b = 0; b < bays; b++) {
      const kind = fill(b, l), u0 = line(b) + half - 0.01, u1 = line(b + 1) - half + 0.01, y0 = levels[l], y1 = levels[l + 1] - h + 0.01;
      if (kind === 'wall') box(mesh, f, wall, [u0, u1], [-depth + 0.04, -0.06], [y0 - 0.01, y1]);
      if (kind !== 'glass') continue;
      const w = (u1 - u0) / panes, d = -depth / 2;
      for (let i = 0; i < panes; i++) {
        const shade = 0.82 + 0.18 * rng(), g = glow[0] + (glow[1] - glow[0]) * rng();
        const color = [glass.color[0] * shade, glass.color[1] * shade, glass.color[2] * shade, g];
        const a = u0 + i * w, c = a + w;
        face(mesh, f, { material: glass.material, color }, [[a, d, y0], [c, d, y0], [c, d, y1], [a, d, y1]]);
        if (i) box(mesh, f, mullion, [a - mullionWidth / 2, a + mullionWidth / 2], [d - 0.02, d + 0.05], [y0 - 0.005, y1]);
      }
    }
  }
}

/** Inside faces of a recess behind open bays: floor, ceiling and the closed sides (N, E, S, W of the frame). */
export function recess(mesh, f, { u0, u1, d0, d1, y0, y1, closed, back, floor, ceiling }) {
  face(mesh, f, floor, [[u0, d1, y0], [u1, d1, y0], [u1, d0, y0], [u0, d0, y0]]);
  face(mesh, f, ceiling, [[u0, d0, y1], [u1, d0, y1], [u1, d1, y1], [u0, d1, y1]]);
  if (closed.includes('N')) face(mesh, f, back.N ?? back, [[u0, d0, y0], [u1, d0, y0], [u1, d0, y1], [u0, d0, y1]]);
  if (closed.includes('S')) face(mesh, f, back.S ?? back, [[u1, d1, y0], [u0, d1, y0], [u0, d1, y1], [u1, d1, y1]]);
  if (closed.includes('W')) face(mesh, f, back.W ?? back, [[u0, d1, y0], [u0, d0, y0], [u0, d0, y1], [u0, d1, y1]]);
  if (closed.includes('E')) face(mesh, f, back.E ?? back, [[u1, d0, y0], [u1, d1, y0], [u1, d1, y1], [u1, d0, y1]]);
}
