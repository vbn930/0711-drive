// Small mesh builder. Collects triangles per shared material and writes a GLB in the same form as
// ../../v04-buildings/scripts/build-models.mjs: material by name, UVs in tiles, vertex colour as tint, no texture inside.
const lin = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const sub = (a, b) => a.map((v, i) => v - b[i]), add = (a, b) => a.map((v, i) => v + b[i]), mul = (a, s) => a.map(v => v * s);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };

export class Mesh {
  constructor(library) { this.library = library; this.parts = new Map(); this.frame = p => p; }
  /** Material plus finished colour; the tint that turns the texture's mean colour into it. light = brightness at night, 0 to 1. */
  paint(material, colour, light = 0) {
    const spec = this.library[material]; if (!spec) throw new Error(`no shared material ${material}`);
    const mean = rgb(spec.meanColour), want = colour ? rgb(colour) : null;
    const tint = want ? want.map((v, i) => Math.min(1, lin(v) / Math.max(lin(mean[i]), 1e-4))) : [1, 1, 1];
    return { material, tint, light };
  }
  tri(paint, a, b, c, normals) {
    const p = [a, b, c].map(this.frame), n = unit(cross(sub(p[1], p[0]), sub(p[2], p[0])));
    if (Math.hypot(...cross(sub(p[1], p[0]), sub(p[2], p[0]))) < 1e-7) return;
    const m = this.library[paint.material].metresPerTile ?? 2, ax = n.map(Math.abs);
    if (!this.parts.has(paint.material)) this.parts.set(paint.material, []);
    const N = normals && normals.map(v => { const o = this.frame([0, 0, 0]); return unit(sub(this.frame(v), o)); });
    p.forEach(([x, y, z], i) => {
      const uv = ax[1] >= ax[0] && ax[1] >= ax[2] ? [x / m, z / m] : ax[0] > ax[2] ? [(n[0] > 0 ? -z : z) / m, -y / m] : [(n[2] > 0 ? x : -x) / m, -y / m];
      this.parts.get(paint.material).push([x, y, z, ...(N ? N[i] : n), ...uv, ...paint.tint, material(paint)]);
    });
  }
  quad(paint, a, b, c, d) { this.tri(paint, a, b, c); this.tri(paint, a, c, d); }
  /** Both faces: a sheet seen from two sides. */
  sheet(paint, a, b, c, d) { this.quad(paint, a, b, c, d); this.quad(paint, d, c, b, a); }
  polygon(paint, points) { for (let i = 2; i < points.length; i++) this.tri(paint, points[0], points[i - 1], points[i]); }
  /** Eight corners: bottom ring then top ring, both counter-clockwise seen from above. skip: letters of faces to leave out (b, t). */
  hexa(paint, low, high, skip = '') {
    const n = low.length;
    if (!skip.includes('b')) this.polygon(paint, [...low].reverse());
    if (!skip.includes('t')) this.polygon(paint, high);
    for (let i = 0; i < n; i++) if (!skip.includes(String(i))) this.quad(paint, low[i], low[(i + 1) % n], high[(i + 1) % n], high[i]);
  }
  box(paint, [x0, y0, z0], [x1, y1, z1], skip = '') {
    const r = y => [[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]];
    this.hexa(paint, r(y0), r(y1), skip);
  }
  /** Straight bar with a rectangular section between two points. */
  bar(paint, p, q, w, h, caps = false) {
    const d = unit(sub(q, p)), side = Math.abs(d[1]) > 0.99 ? [1, 0, 0] : unit(cross(d, [0, 1, 0])), up = cross(side, d);
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => add(mul(side, s * w / 2), mul(up, t * h / 2)));
    for (let i = 0; i < 4; i++) this.quad(paint, add(p, c[(i + 1) % 4]), add(p, c[i]), add(q, c[i]), add(q, c[(i + 1) % 4]));
    if (caps) { this.polygon(paint, c.map(v => add(p, v))); this.polygon(paint, [...c].reverse().map(v => add(q, v))); }
  }
  /** Round pipe along a path, mitred at the bends, smooth sides. */
  pipe(paint, path, r, n = 8, caps = true) {
    const dirs = path.slice(1).map((p, i) => unit(sub(p, path[i])));
    let side = Math.abs(dirs[0][1]) > 0.9 ? [1, 0, 0] : unit(cross(dirs[0], [0, 1, 0]));
    const rings = path.map((p, i) => {
      const a = dirs[Math.max(0, i - 1)], b = dirs[Math.min(dirs.length - 1, i)], t = unit(add(a, b));
      if (i > 0) { const along = side.reduce((s, v, k) => s + v * a[k], 0); side = unit(sub(side, mul(a, along))); }
      const up = cross(side, a);
      return Array.from({ length: n }, (_, k) => {
        const f = (k + 0.5) / n * 2 * Math.PI, o = add(mul(side, Math.cos(f) * r), mul(up, Math.sin(f) * r));
        const s = o.reduce((m, v, j) => m + v * t[j], 0) / Math.max(0.3, a.reduce((m, v, j) => m + v * t[j], 0)); // slide onto the mitre plane
        return { p: add(p, sub(o, mul(a, s))), n: unit(o) };
      });
    });
    for (let i = 1; i < rings.length; i++) for (let k = 0; k < n; k++) {
      const [a, b, c, d] = [rings[i - 1][k], rings[i - 1][(k + 1) % n], rings[i][(k + 1) % n], rings[i][k]];
      this.tri(paint, a.p, c.p, b.p, [a.n, c.n, b.n]); this.tri(paint, a.p, d.p, c.p, [a.n, d.n, c.n]);
    }
    if (caps) { this.polygon(paint, rings[0].map(v => v.p)); this.polygon(paint, rings.at(-1).map(v => v.p).reverse()); }
  }
  /** Surface of revolution piece round the y axis at (cx, cz): profile of [radius, y], azimuth degrees from..to. Front face to the left of the profile direction seen with azimuth into the page. */
  sweep(paint, profile, from, to, n, [cx, cz] = [0, 0], both = false) {
    const at = (az, [r, y]) => { const t = az * Math.PI / 180; return [cx + r * Math.sin(t), y, cz - r * Math.cos(t)]; };
    for (let i = 0; i < n; i++) {
      const p = from + (to - from) * i / n, q = from + (to - from) * (i + 1) / n;
      for (let k = 1; k < profile.length; k++) {
        const f = [at(p, profile[k - 1]), at(p, profile[k]), at(q, profile[k]), at(q, profile[k - 1])];
        both ? this.sheet(paint, ...f) : this.quad(paint, ...f);
      }
    }
  }
  triangles() { return [...this.parts.values()].reduce((s, v) => s + v.length / 3, 0); }

  glb(name) {
    const chunks = [], views = [], accessors = [], meshes = [], nodes = [], materials = []; let offset = 0;
    const push = (buffer, target, accessor, byteStride) => {
      const pad = Buffer.alloc((4 - buffer.length % 4) % 4);
      views.push({ buffer: 0, byteOffset: offset, byteLength: buffer.length, target, ...(byteStride && { byteStride }) }); chunks.push(buffer, pad); offset += buffer.length + pad.length;
      accessors.push({ bufferView: views.length - 1, ...accessor }); return accessors.length - 1;
    };
    for (const [key, soup] of this.parts) {
      const seen = new Map(), verts = [], order = soup.map(v => {
        const q = [...v.slice(0, 3).map(n => +n.toFixed(3) + 0), ...v.slice(3, 6).map(n => Math.round(n * 127) + 0), ...v.slice(6, 8).map(n => +n.toFixed(3) + 0), ...v.slice(8).map(n => Math.round(n * 255))], id = q.join();
        if (!seen.has(id)) { seen.set(id, verts.length); verts.push(q); } return seen.get(id);
      });
      const N = verts.length, P = Buffer.alloc(N * 12), Q = Buffer.alloc(N * 4), U = Buffer.alloc(N * 8), C = Buffer.alloc(N * 4), big = N > 65535, I = Buffer.alloc(order.length * (big ? 4 : 2));
      verts.forEach((v, i) => { for (let j = 0; j < 3; j++) { P.writeFloatLE(v[j], i * 12 + j * 4); Q.writeInt8(v[3 + j], i * 4 + j); } U.writeFloatLE(v[6], i * 8); U.writeFloatLE(v[7], i * 8 + 4); for (let j = 0; j < 4; j++) C.writeUInt8(v[8 + j], i * 4 + j); });
      order.forEach((v, i) => big ? I.writeUInt32LE(v, i * 4) : I.writeUInt16LE(v, i * 2));
      const bound = f => [0, 1, 2].map(j => Math.fround(verts.reduce((m, v) => f(m, v[j]), verts[0][j])));
      const attributes = {
        POSITION: push(P, 34962, { componentType: 5126, count: N, type: 'VEC3', min: bound(Math.min), max: bound(Math.max) }),
        NORMAL: push(Q, 34962, { componentType: 5120, normalized: true, count: N, type: 'VEC3' }, 4),
        TEXCOORD_0: push(U, 34962, { componentType: 5126, count: N, type: 'VEC2' }),
        COLOR_0: push(C, 34962, { componentType: 5121, normalized: true, count: N, type: 'VEC4' }),
      };
      const indices = push(I, 34963, { componentType: big ? 5125 : 5123, count: order.length, type: 'SCALAR' });
      materials.push({ name: key, pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 0, roughnessFactor: this.library[key].roughness }, extras: { sharedMaterial: key } });
      meshes.push({ name: key, primitives: [{ attributes, indices, material: materials.length - 1 }] }); nodes.push({ name: key, mesh: meshes.length - 1 });
    }
    const gltf = { asset: { version: '2.0', generator: 'v04-station/scripts/build-station.mjs' }, extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'], scene: 0, scenes: [{ name, nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: offset }] };
    let text = Buffer.from(JSON.stringify(gltf)); text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)]);
    const head = Buffer.alloc(20), tail = Buffer.alloc(8);
    head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + offset, 8); head.writeUInt32LE(text.length, 12); head.write('JSON', 16);
    tail.writeUInt32LE(offset, 0); tail.write('BIN\0', 4, 'latin1');
    return Buffer.concat([head, text, tail, ...chunks]);
  }
}
/** Vertex alpha: brightness at night on glass; everywhere else 1 minus the glow. */
const material = p => p.material === 'glass' ? p.light : 1 - p.light;
