// Fills the wedge-shaped gaps the game's road layer leaves where two road lines meet at an angle. src/layers/roadLayer.ts ends each
// line square to its own direction, so on the outside of the bend the ground shows through. No dependency.
const CURB = 0.65, LIFT = 0.06, INNER = 0.056, OUTER = 0.045, UNDER = 0.4, BELOW = 0.003; // as in roadLayer.ts; UNDER = overlap below both roads
const unit = ([x, z]) => { const l = Math.hypot(x, z) || 1; return [x / l, z / l]; };

/** Joints of exactly two paved road ends: { at, a, b } with the direction into each road and its half width. */
export function roadJoints(roads) {
  const nodes = new Map();
  for (const r of roads) {
    if (r.surface === 'gravel' || r.closed || r.points.length < 2) continue;
    const p = r.points, n = p.length;
    for (const [e, q] of [[p[0], p[1]], [p[n - 1], p[n - 2]]]) {
      const key = e.map(v => v.toFixed(2)).join(); if (!nodes.has(key)) nodes.set(key, []);
      nodes.get(key).push({ at: e, dir: unit([q[0] - e[0], q[1] - e[1]]), half: r.halfWidth });
    }
  }
  return [...nodes.values()].filter(n => n.length === 2).map(([a, b]) => ({ at: a.at, a, b }));
}

/** Triangles for all joints within `radius` of one of `places`: { asphalt, shoulder }, flat arrays of x, y, z. */
export function fillJoints(roads, heightAt, places, radius) {
  const asphalt = [], shoulder = [];
  for (const { at: [x, z], a, b } of roadJoints(roads)) {
    if (!places.some(([u, w]) => Math.hypot(u - x, w - z) < radius)) continue;
    const turn = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0]; // the outside of the bend lies opposite to both roads
    if (Math.abs(turn) < 0.002) continue;
    const out = r => { const n = [-r.dir[1], r.dir[0]], o = r === a ? b.dir : a.dir; return n[0] * o[0] + n[1] * o[1] > 0 ? [-n[0], -n[1]] : n; };
    const na = out(a), nb = out(b);
    const point = (r, n, d, lift, back) => { const u = x + n[0] * d + r.dir[0] * back, w = z + n[1] * d + r.dir[1] * back, h = heightAt(u, w); return h === null ? null : [u, h + lift - BELOW, w]; };
    // across the gap: under road a, edge of a, edge of b, under road b
    const row = (da, db, lift) => [point(a, na, da, lift, UNDER), point(a, na, da, lift, 0), point(b, nb, db, lift, 0), point(b, nb, db, lift, UNDER)];
    const strip = (list, p, q) => { for (let i = 0; i < 3; i++) for (const t of [[p[i], p[i + 1], q[i + 1]], [p[i], q[i + 1], q[i]]]) {
      if (t.some(v => !v)) continue;
      const [e, f, g] = t, up = (f[2] - e[2]) * (g[0] - e[0]) - (f[0] - e[0]) * (g[2] - e[2]);
      if (Math.abs(up) > 1e-6) list.push(...(up > 0 ? [e, f, g] : [e, g, f]).flat());
    } };
    const n = Math.max(2, Math.ceil(Math.max(a.half, b.half) / 0.6)), rows = Array.from({ length: n + 1 }, (_, i) => row(a.half * i / n, b.half * i / n, LIFT));
    for (let i = 0; i < n; i++) strip(asphalt, rows[i], rows[i + 1]);
    strip(shoulder, row(a.half, b.half, INNER), row(a.half + CURB, b.half + CURB, OUTER));
  }
  return { asphalt: new Float32Array(asphalt), shoulder: new Float32Array(shoulder) };
}
