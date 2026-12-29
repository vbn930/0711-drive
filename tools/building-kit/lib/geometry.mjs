// Geometry checks on a parsed GLB. No file access, so the tests can feed them broken models.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const at = (array, i, n = 3) => Array.from({ length: n }, (_, k) => array[i * n + k]);

/** Triangles with corners, corner order normal, area, material and colour. Broken ones are counted and left out. */
export function triangles(model) {
  const list = [], broken = [];
  model.parts.forEach((p, part) => {
    const count = p.position.length / 3;
    if (p.mode !== 4 || p.index.length % 3) broken.push(`${p.name}: not a triangle list`);
    for (let i = 0; i + 2 < p.index.length; i += 3) {
      const id = [p.index[i], p.index[i + 1], p.index[i + 2]];
      if (id.some((k) => k >= count)) { broken.push(`${p.name} triangle ${i / 3}: index outside the vertex list`); continue; }
      const v = id.map((k) => at(p.position, k));
      if (!v.flat().every(Number.isFinite)) { broken.push(`${p.name} triangle ${i / 3}: position is not a number`); continue; }
      const c = cross(sub(v[1], v[0]), sub(v[2], v[0])), l = Math.hypot(...c);
      list.push({ part, id, v, area: l / 2, n: l ? c.map((x) => x / l) : [0, 0, 0], material: p.material, color: p.color ? at(p.color, id[0], p.color.length / count).map((x) => Math.round(x * 255)).join() : '' });
    }
  });
  return { list, broken };
}

/** Area at or below 1e-7 m² counts as zero: the strictest of the older scripts. */
export const zeroArea = (tris) => tris.filter((t) => !(t.area > 1e-7));

/** Corner order against stored normals. `flat` also asks that every stored normal is the face normal. */
export function wrongNormals(model, tris, flat = false) {
  const wrong = [];
  for (const t of tris) {
    const { normal } = model.parts[t.part];
    if (!normal) { wrong.push(t); continue; }
    const stored = t.id.map((k) => at(normal, k)), sum = stored.reduce((s, n) => s + dot(t.n, n), 0);
    if (t.area > 1e-7 && (sum <= 0 || (flat && stored.some((n) => dot(t.n, n) / Math.hypot(...n) < 0.999)))) wrong.push(t);
  }
  return wrong;
}

/** Closed surface per draw call: points welded by exact position, every edge used once in each direction. */
export function closedness(tris, part) {
  const points = new Map(), edges = new Map();
  let volume = 0;
  for (const t of tris) {
    if (t.part !== part) continue;
    const id = t.v.map((p) => { const key = p.join(); if (!points.has(key)) points.set(key, points.size); return points.get(key); });
    volume += dot(t.v[0], cross(t.v[1], t.v[2])) / 6;
    for (let j = 0; j < 3; j++) {
      const a = id[j], b = id[(j + 1) % 3], key = a < b ? a * 1e7 + b : b * 1e7 + a, e = edges.get(key) ?? { count: 0, turn: 0 };
      e.count++; e.turn += a < b ? 1 : -1; edges.set(key, e);
    }
  }
  const all = [...edges.values()];
  return { open: all.filter((e) => e.count === 1).length, crowded: all.filter((e) => e.count > 2).length, unbalanced: all.filter((e) => e.turn).length, volume: +volume.toFixed(3) };
}

export function bounds(tris, map = (p) => p) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) for (const q of t.v) { const p = map(q); for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; } }
  return { min, max };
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
  return poly.length > 2 ? { area: Math.abs(area2(poly)), mid: [0, 1].map((k) => poly.reduce((s, p) => s + p[k], 0) / poly.length) } : { area: 0 };
}
/** Overlapping triangles in one plane that face the same way and look different: these flicker. `buried` ones lie inside a solid and are never seen. */
export function flicker(tris, minArea = 0.0005, planeGap = 0.0015) {
  const found = [], planes = new Map();
  for (const t of tris) {
    if (t.area < 1e-6) continue;
    const key = t.n.map((x) => Math.round(x * 500) + 0).join();
    if (!planes.has(key)) planes.set(key, []);
    planes.get(key).push({ ...t, h: dot(t.n, t.v[0]) });
  }
  for (const list of planes.values()) {
    list.sort((a, b) => a.h - b.h);
    const n = list[0].n, x = cross(Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], n), l = Math.hypot(...x), X = x.map((q) => q / l), Y = cross(n, X);
    for (const t of list) { t.p = t.v.map((q) => [dot(q, X), dot(q, Y)]); t.b = [0, 1].map((k) => [Math.min(...t.p.map((q) => q[k])), Math.max(...t.p.map((q) => q[k]))]); }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].h - list[i].h < planeGap; j++) {
        const a = list[i], b = list[j];
        if (a.material === b.material && a.color === b.color) continue;
        if ([0, 1].some((k) => a.b[k][1] <= b.b[k][0] || b.b[k][1] <= a.b[k][0])) continue;
        const { area, mid } = overlapArea(a.p, b.p);
        if (area > minArea) found.push({ area, n, at: X.map((v, k) => v * mid[0] + Y[k] * mid[1] + n[k] * b.h), materials: [a.material, b.material] });
      }
    }
  }
  const flat = found.length ? flatten(tris) : null;
  for (const f of found) f.buried = isBuried(flat, f.at, f.n);
  return found.sort((a, b) => a.buried - b.buried || b.area - a.area);
}
/** Inside a solid every line of sight away from the face meets the back of another face first. One free line is enough to be seen. */
function isBuried(flat, at, n) {
  const from = at.map((v, k) => v + n[k] * 0.003), side = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], x = cross(side, n), l = Math.hypot(...x), X = x.map((v) => v / l), Y = cross(n, X);
  for (const [a, b] of [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7], [2, 1], [-2, 1], [1, -2], [-1, -2]]) {
    const d = n.map((v, k) => v + X[k] * a + Y[k] * b), s = Math.hypot(...d), hit = firstHit(flat, from, d.map((v) => v / s));
    if (!hit || hit.front) return false;
  }
  return true;
}

/** First triangle hit from either side. `flat` comes from flatten(). */
export const flatten = (tris) => { const f = new Float64Array(tris.length * 9); tris.forEach((t, i) => t.v.forEach((p, k) => p.forEach((x, j) => { f[i * 9 + k * 3 + j] = x; }))); return f; };
export function firstHit(flat, [ox, oy, oz], [dx, dy, dz]) {
  let best = -1, near = Infinity, front = false;
  for (let i = 0; i < flat.length; i += 9) {
    const ax = flat[i], ay = flat[i + 1], az = flat[i + 2], ex = flat[i + 3] - ax, ey = flat[i + 4] - ay, ez = flat[i + 5] - az, fx = flat[i + 6] - ax, fy = flat[i + 7] - ay, fz = flat[i + 8] - az;
    const hx = dy * fz - dz * fy, hy = dz * fx - dx * fz, hz = dx * fy - dy * fx, a = ex * hx + ey * hy + ez * hz;
    if (Math.abs(a) < 1e-9) continue;
    const sx = ox - ax, sy = oy - ay, sz = oz - az, u = (sx * hx + sy * hy + sz * hz) / a;
    if (u < 0 || u > 1) continue;
    const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex, v = (dx * qx + dy * qy + dz * qz) / a;
    if (v < 0 || u + v > 1) continue;
    const t = (fx * qx + fy * qy + fz * qz) / a;
    if (t > 1e-6 && t < near) { near = t; best = i / 9; front = a > 0; }
  }
  return best < 0 ? null : { index: best, distance: near, front };
}
/** Looks at the model from outside along fixed random lines. Meeting the back of a face first means a hole or a turned face. */
export function backsSeen(tris, { min, max }, rays = 3000) {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647, flat = flatten(tris), found = [];
  const mid = min.map((v, i) => (v + max[i]) / 2), r0 = Math.hypot(max[0] - min[0], max[2] - min[2]) / 2 + 15;
  let hits = 0;
  for (let i = 0; i < rays; i++) {
    const a = rnd() * 2 * Math.PI, r = r0 * (1 + rnd()), from = [mid[0] + r * Math.cos(a), min[1] + 0.5 + (max[1] - min[1] + 30) * rnd() ** 2, mid[2] + r * Math.sin(a)];
    const to = min.map((v, k) => v + (max[k] - v) * rnd()), d = sub(to, from), l = Math.hypot(...d), hit = firstHit(flat, from, d.map((x) => x / l));
    if (hit) hits++;
    if (hit && !hit.front) found.push({ material: tris[hit.index].material, at: from.map((x, k) => x + (d[k] / l) * hit.distance) });
  }
  return { rays, hits, found };
}
