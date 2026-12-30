// The LoD2 body and the terrain of the game world, read in Node.
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './config.mjs';
import { decodeHeightsPackI16 } from '../../../src/world3d/heightsCodec.ts';

const campus = path.join(REPO, 'assets/world/campus');
let manifest = null, heights = null;
const load = () => { manifest ??= JSON.parse(fs.readFileSync(path.join(campus, 'manifest.json'), 'utf8')); return manifest; };
const loadHeights = () => {
  heights ??= (() => {
    const m = load();
    const raw = fs.readFileSync(path.join(campus, m.heightsPack.file));
    return decodeHeightsPackI16(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), m.heightsPack, m.chunks);
  })();
  return heights;
};

/** Surfaces of the given LoD2 ids in world coordinates: [{ kind, rings: [[[x, y, z], ...], ...] }]. */
export function lod2Surfaces(ids) {
  const out = [], found = new Set();
  for (const c of load().chunks) {
    if (!c.buildings.count) continue;
    const text = fs.readFileSync(path.join(campus, c.buildings.file), 'utf8');
    if (!ids.some((id) => text.includes(id))) continue;
    for (const b of JSON.parse(text).buildings) {
      if (!ids.includes(b.id)) continue;
      found.add(b.id);
      for (const s of b.surfaces) out.push({ kind: s.kind, rings: s.rings.map((r) => Array.from({ length: r.length / 3 }, (_, i) => [r[i * 3] + c.worldPosition[0], r[i * 3 + 1], r[i * 3 + 2] + c.worldPosition[2]])) });
    }
  }
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`LoD2 ${missing.join(', ')} is not in the campus data`);
  return out;
}

export function terrainAt(x, z) {
  const decoded = loadHeights();
  const size = load().chunkSize, c = manifest.chunks.find(({ worldPosition: [cx, , cz] }) => x >= cx && x <= cx + size && z >= cz && z <= cz + size);
  if (!c) return NaN;
  const t = c.terrain, fx = (x - c.worldPosition[0]) / t.spacing, fz = (z - c.worldPosition[2]) / t.spacing;
  const ix = Math.min(t.width - 2, Math.floor(fx)), iz = Math.min(t.height - 2, Math.floor(fz)), u = fx - ix, v = fz - iz;
  const grid = decoded.get(c.id);
  if (!grid) return NaN;
  const h = (i, k) => grid[k * t.width + i] * t.scale + t.offset;
  const nw = h(ix, iz), ne = h(ix + 1, iz), sw = h(ix, iz + 1), se = h(ix + 1, iz + 1);
  // Same SW–NE diagonal as the production terrain mesh.
  return u + v <= 1 ? nw + u * (ne - nw) + v * (sw - nw) : se + (1 - u) * (sw - se) + (1 - v) * (ne - se);
}

/** Highest surface per cell of a plan grid. `polygons` are lists of rings; a triangle is one ring of three points. */
export function heightMap(polygons, { x0, z0, nx, nz, step }) {
  const map = new Float32Array(nx * nz).fill(NaN);
  for (const rings of polygons) {
    const outer = rings[0], n = [0, 0, 0];
    outer.forEach((a, i) => { const b = outer[(i + 1) % outer.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); });
    if (Math.abs(n[1]) < 1e-6 * Math.hypot(...n) || !n[1]) continue;
    const xs = outer.map((p) => p[0]), zs = outer.map((p) => p[2]);
    const cell = (v, o, max) => Math.max(0, Math.min(max, Math.ceil((v - o) / step - 0.5)));
    for (let k = cell(Math.min(...zs), z0, nz); k < cell(Math.max(...zs), z0, nz); k++) {
      const z = z0 + (k + 0.5) * step;
      for (let i = cell(Math.min(...xs), x0, nx); i < cell(Math.max(...xs), x0, nx); i++) {
        const x = x0 + (i + 0.5) * step;
        let inside = false;
        for (const ring of rings) for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
          const p = ring[a], q = ring[b];
          if ((p[2] > z) !== (q[2] > z) && x < ((q[0] - p[0]) * (z - p[2])) / (q[2] - p[2]) + p[0]) inside = !inside;
        }
        if (!inside) continue;
        const y = outer[0][1] - (n[0] * (x - outer[0][0]) + n[2] * (z - outer[0][2])) / n[1], at = k * nx + i;
        if (!(map[at] >= y)) map[at] = y;
      }
    }
  }
  return map;
}

/** Compares two height maps while sliding one of them: where do the roofs match best? Result in cells. */
export function bestShift(model, lod2, nx, nz, reach) {
  let best = null, here = null;
  for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
    let sum = 0, count = 0, matched = 0;
    for (let k = reach; k < nz - reach; k++) for (let i = reach; i < nx - reach; i++) {
      const b = lod2[k * nx + i];
      if (!Number.isFinite(b)) continue;
      const a = model[(k + dz) * nx + i + dx];
      if (Number.isFinite(a)) matched++;
      sum += Number.isFinite(a) ? Math.min(4, Math.abs(a - b)) : 4; count++;
    }
    if (!count) throw new Error("No finite LoD2 roof samples");
    const score = { dx, dz, error: sum / count, matched };
    if (!dx && !dz) here = score;
    if (!best || score.error < best.error - 1e-9 || (Math.abs(score.error - best.error) <= 1e-9 && (score.matched > best.matched || (score.matched === best.matched && Math.hypot(dx, dz) < Math.hypot(best.dx, best.dz))))) best = score;
  }
  return { best, here };
}
