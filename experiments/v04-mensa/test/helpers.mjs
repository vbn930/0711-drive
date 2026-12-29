// Small geometry checks on finalized MeshCollector output.
import { MeshCollector } from '../../v04-generator/src/mesh-builder.js';

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function make(draw) {
  const mesh = new MeshCollector(), result = draw(mesh);
  return { ...mesh.finalize(), result };
}

/** Every triangle with its corners, stored normal, computed normal, area, material and colour. */
export function triangles({ parts }) {
  const out = [];
  for (const p of parts) {
    for (let i = 0; i < p.index.length; i += 3) {
      const id = [p.index[i], p.index[i + 1], p.index[i + 2]];
      const v = id.map((k) => [p.position[k * 3], p.position[k * 3 + 1], p.position[k * 3 + 2]]);
      const c = cross(sub(v[1], v[0]), sub(v[2], v[0])), l = Math.hypot(...c);
      out.push({ v, n: c.map((x) => x / l), stored: [0, 1, 2].map((k) => p.normal[id[0] * 3 + k]), area: l / 2, material: p.material, color: [0, 1, 2].map((k) => p.color[id[0] * 4 + k]).join() });
    }
  }
  return out;
}

/** Edges that do not cancel out. 0 means the surface is closed and turned the same way everywhere. */
export function openEdges(tris) {
  const key = (p) => p.map((x) => Math.round(x * 2000)).join(), sum = new Map();
  for (const { v } of tris) {
    for (let i = 0; i < 3; i++) {
      const a = key(v[i]), b = key(v[(i + 1) % 3]);
      if (a === b) continue;
      const [k, s] = a < b ? [`${a}|${b}`, 1] : [`${b}|${a}`, -1];
      sum.set(k, (sum.get(k) ?? 0) + s);
    }
  }
  return [...sum.values()].filter(Boolean).length;
}

/** Positive when the closed surface faces outwards. Overlapping solids count twice. */
export const volume = (tris) => tris.reduce((s, { v }) => s + dot(v[0], cross(v[1], v[2])) / 6, 0);

export function bounds(tris) {
  const all = tris.flatMap((t) => t.v);
  return [0, 1, 2].map((k) => [Math.min(...all.map((p) => p[k])), Math.max(...all.map((p) => p[k]))]);
}

const area2 = (q) => q.reduce((s, a, i) => { const b = q[(i + 1) % q.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
function overlapArea(a, b) {
  let poly = a;
  for (let i = 0; i < 3 && poly.length; i++) {
    const p = b[i], q = b[(i + 1) % 3], side = (r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), next = [];
    poly.forEach((r, k) => {
      const s = poly[(k + 1) % poly.length], x = side(r), y = side(s);
      if (x >= 0) next.push(r);
      if (x * y < 0) next.push([r[0] + ((s[0] - r[0]) * x) / (x - y), r[1] + ((s[1] - r[1]) * x) / (x - y)]);
    });
    poly = next;
  }
  return poly.length > 2 ? Math.abs(area2(poly)) : 0;
}

/** Pairs of overlapping triangles in the same plane that face the same way and look different: these would flicker. */
export function flicker(tris, minArea = 0.0005, planeGap = 0.0015, includeSameColor = false) {
  const found = [], planes = new Map();
  for (const t of tris) {
    if (t.area < 1e-6) continue;
    const key = t.n.map((x) => Math.round(x * 500) + 0).join();
    if (!planes.has(key)) planes.set(key, []);
    planes.get(key).push({ ...t, h: dot(t.n, t.v[0]) });
  }
  for (const list of planes.values()) {
    list.sort((a, b) => a.h - b.h);
    const n = list[0].n, e = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], x = cross(e, n), l = Math.hypot(...x), X = x.map((q) => q / l), Y = cross(n, X);
    for (const t of list) { t.p = t.v.map((q) => [dot(q, X), dot(q, Y)]); t.b = [0, 1].map((k) => [Math.min(...t.p.map((q) => q[k])), Math.max(...t.p.map((q) => q[k]))]); }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].h - list[i].h < planeGap; j++) {
        const a = list[i], b = list[j];
        if (!includeSameColor && a.material === b.material && a.color === b.color) continue;
        if ([0, 1].some((k) => a.b[k][1] <= b.b[k][0] || b.b[k][1] <= a.b[k][0])) continue;
        const area = overlapArea(a.p, b.p);
        if (area > minArea) found.push({ area: +area.toFixed(4), at: a.v[0].map((q) => +q.toFixed(2)), n: n.map((q) => +q.toFixed(2)), materials: [a.material, b.material] });
      }
    }
  }
  return found;
}

/** First triangle hit by a ray, from either side. */
export function firstHit(tris, o, d) {
  let best = null, t0 = Infinity;
  for (const t of tris) {
    const e1 = sub(t.v[1], t.v[0]), e2 = sub(t.v[2], t.v[0]), h = cross(d, e2), a = dot(e1, h);
    if (Math.abs(a) < 1e-9) continue;
    const s = sub(o, t.v[0]), u = dot(s, h) / a;
    if (u < 0 || u > 1) continue;
    const q = cross(s, e1), v = dot(d, q) / a;
    if (v < 0 || u + v > 1) continue;
    const k = dot(e2, q) / a;
    if (k > 1e-6 && k < t0) { t0 = k; best = t; }
  }
  return best && { ...best, distance: t0, front: dot(best.n, d) < 0 };
}
