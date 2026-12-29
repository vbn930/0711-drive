// Cuts convex openings out of an indexed triangle mesh, seen from above. No dependency on three.js.
//   attributes: { position: { array, itemSize: 3 }, ... }   index: array of vertex numbers
//   openings:   [[ [x, z], ... ], ...]  convex rings in the mesh's own x/z, any winding
// Triangles crossing an opening's edge are split exactly on it and every attribute is interpolated, so height, normal and
// aerial-image coordinates stay the same as before. Untouched triangles keep their order.
export function cutOpenings({ attributes, index }, openings) {
  const names = Object.keys(attributes), size = names.map(n => attributes[n].itemSize), src = names.map(n => attributes[n].array);
  const P = attributes.position.array, added = names.map(() => []), out = [];
  let count = P.length / 3, cut = 0;
  const rings = openings.map(r => {
    let area = 0; r.forEach(([x, z], i) => { const [u, w] = r[(i + 1) % r.length]; area += x * w - u * z; });
    const ring = area < 0 ? [...r].reverse() : r, xs = ring.map(p => p[0]), zs = ring.map(p => p[1]);
    return { ring, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  });
  const vertex = i => names.map((_, k) => Array.from(src[k].slice(i * size[k], (i + 1) * size[k])));
  const lerp = (p, q, t) => p.map((v, k) => v.map((a, j) => a + (q[k][j] - a) * t));
  const pos = names.indexOf('position');
  const emit = poly => {
    const ids = poly.map(v => { if (v.id !== undefined) return v.id; v.data.forEach((d, k) => added[k].push(...d)); return (v.id = count++); });
    for (let i = 2; i < ids.length; i++) {
      const [a, b, c] = [poly[0], poly[i - 1], poly[i]].map(v => v.data[pos]);
      if (Math.hypot((b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > 1e-7) out.push(ids[0], ids[i - 1], ids[i]);
    }
  };
  for (let t = 0; t < index.length; t += 3) {
    const ids = [index[t], index[t + 1], index[t + 2]], xs = ids.map(i => P[i * 3]), zs = ids.map(i => P[i * 3 + 2]);
    const near = rings.filter(r => Math.max(...xs) > r.x0 && Math.min(...xs) < r.x1 && Math.max(...zs) > r.z0 && Math.min(...zs) < r.z1);
    if (!near.length) { out.push(...ids); continue; }
    let pieces = [ids.map(id => ({ id, data: vertex(id) }))], touched = false;
    for (const { ring } of near) {
      const next = [];
      for (const piece of pieces) {
        let inside = piece; const outside = [];
        for (let e = 0; e < ring.length && inside.length > 2; e++) {
          const [ax, az] = ring[e], [bx, bz] = ring[(e + 1) % ring.length];
          const side = v => (bx - ax) * (v.data[pos][2] - az) - (bz - az) * (v.data[pos][0] - ax); // > 0 inside
          const keep = [], away = [];
          inside.forEach((v, i) => {
            const w = inside[(i + 1) % inside.length], p = side(v), q = side(w);
            if (p >= 0) keep.push(v); if (p <= 0) away.push(v);
            if ((p > 0 && q < 0) || (p < 0 && q > 0)) { const m = { data: lerp(v.data, w.data, p / (p - q)) }; keep.push(m); away.push(m); }
          });
          if (away.length > 2) outside.push(away);
          inside = keep;
        }
        if (inside.length > 2) { touched = true; next.push(...outside); } else next.push(piece);
      }
      pieces = next;
    }
    if (!touched) out.push(...ids); else { cut++; pieces.forEach(emit); }
  }
  return {
    attributes: Object.fromEntries(names.map((n, k) => { const array = new Float32Array(src[k].length + added[k].length); array.set(src[k]); array.set(added[k], src[k].length); return [n, { array, itemSize: size[k] }]; })),
    index: new Uint32Array(out), trianglesCut: cut,
  };
}
