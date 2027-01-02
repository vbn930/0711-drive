// Runs the Sculta scripts and writes the near and far GLB of both buildings.
// Usage: node experiments/v04-buildings/scripts/build-models.mjs [--check]
//   --check  rebuild in memory and compare with the committed files byte for byte
// The GLB files name a shared material on every mesh and carry UVs, but contain no texture: all buildings use the
// one set in materials/. Sculta 0.6.0 is expected in .tools/sculta-0.6.0/ or at the path in SCULTA.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url)), check = process.argv.includes('--check');
const sculta = process.env.SCULTA ?? path.join(here, '../../.tools/sculta-0.6.0/sculta.exe');
const library = JSON.parse(fs.readFileSync(path.join(here, 'materials/library.json'))).materials;
const nwz = path.join(here, '../nwz-sculta');
const frac = v => v - Math.floor(v);

// Rows of far_windows.png: u in facade modules / 4, h from 0 (bottom) to 1 (top) of the storey.
const row = (r, modules, h) => [modules / 4, (r * 128 + 2 + (1 - Math.min(1, Math.max(0, h))) * 124) / 512];
const farUv = {
  informatik([x, y, z], n, c) {
    const W = 67.93, L = 79.89, M = 2.4, mid = c[2] > 8.4 && c[2] < 11.9;
    const [z0, z1] = mid ? [8.61, 11.64] : c[2] > 11.9 ? [12.11, 15.09] : [4.76, 8.14], h = (z - z0) / (z1 - z0);
    if (Math.abs(n[1]) > 0.5) return row(0, (n[1] > 0 ? W - x : x) / M - (mid ? 0.48 : 0.19), h);
    if (Math.abs(n[0]) < 0.5) return row(0, 0.5, 0.9);
    const d = (n[0] < 0 ? L - y : y) / M;
    return c[1] > 8 && c[1] < L - 8.2 ? row(1, d - 0.29, h) : row(0, d - (mid ? 0.21 : 0.55), h);
  },
  nwz2([x, y, z], n, c) {
    if (Math.abs(n[2]) > 0.5 || (c[2] > 46.9 && c[2] < 52)) return row(3, 0.5, 0.5);
    const u = Math.abs(n[0]) > 0.5 ? (y + 31.84) / 2.385 : (x - 0.3) / 2.385;
    if (c[2] > 19) { const r = 19.35 + 4 * Math.floor((c[2] - 19.25) / 4); return row(2, u, (z - r) / 1.85); }
    if (c[0] < -8) return row(2, u, (z - (c[2] > 9 ? 10.5 : c[2] > 5 ? 6.15 : 2.15)) / (c[2] > 9 ? 3.7 : 1.5));
    return row(3, u, (z - 5.3) / 8.98);
  },
};

function readGlb(file) {
  const b = fs.readFileSync(file), len = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + len)), bin = b.subarray(28 + len);
  const read = i => {
    const a = json.accessors[i], v = json.bufferViews[a.bufferView], n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const [size, get, scale] = { 5121: [1, 'readUInt8', 255], 5123: [2, 'readUInt16LE', 65535], 5125: [4, 'readUInt32LE', 1], 5126: [4, 'readFloatLE', 1] }[a.componentType];
    const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = v.byteStride ?? n * size, out = [];
    for (let k = 0; k < a.count; k++) out.push(Array.from({ length: n }, (_, j) => bin[get](start + k * stride + j * size) / (a.normalized ? scale : 1)));
    return out;
  };
  return { json, read };
}

function pack(source, name) {
  const { json, read } = readGlb(source), far = name.endsWith('-far') ? farUv[name.replace('-far', '')] : null;
  const chunks = [], views = [], accessors = [], meshes = [], nodes = [], materials = [];
  let offset = 0, triangles = 0;
  const add = (buffer, target, accessor) => {
    const pad = Buffer.alloc((4 - buffer.length % 4) % 4);
    views.push({ buffer: 0, byteOffset: offset, byteLength: buffer.length, target }); chunks.push(buffer, pad); offset += buffer.length + pad.length;
    accessors.push({ bufferView: views.length - 1, ...accessor }); return accessors.length - 1;
  };
  // NWZ II's independently closed, non-deforming components share materials.
  // Combine their primitive arrays before the ordinary packing pass: one draw
  // per existing material, no global geometric decimation or vertex movement.
  const inputs = [];
  for (const node of json.nodes) {
    if (node.mesh === undefined) continue;
    if (node.translation || node.rotation || node.scale || node.matrix) throw new Error(`${name}: unexpected node transform`);
    for (const p of json.meshes[node.mesh].primitives) {
      const key = json.materials[p.material].name.replace(/^mat:/, ''), spec = library[key];
      if (!spec) throw new Error(`${name}: ${key} is not a shared material`);
      const pos = read(p.attributes.POSITION), nor = read(p.attributes.NORMAL), col = p.attributes.COLOR_0 === undefined ? null : read(p.attributes.COLOR_0);
      const index = p.indices === undefined ? pos.map((_, i) => i) : read(p.indices).map(v => v[0]);
      const prev = name.startsWith('nwz2') ? inputs.find(q => q.key === key) : null;
      if (prev) {
        const shift = prev.pos.length;
        prev.pos.push(...pos); prev.nor.push(...nor);
        prev.col = (prev.col ?? Array.from({length:shift},()=>[1,1,1])).concat(col ?? pos.map(()=>[1,1,1]));
        prev.index.push(...index.map(v => v + shift));
      } else inputs.push({key,spec,pos,nor,col,index});
    }
  }
  for (const {key,spec,pos,nor,col,index} of inputs) {
      const seen = new Map(), verts = [], order = [];
      for (let t = 0; t < index.length; t += 3) {
        const tri = [0, 1, 2].map(k => index[t + k]), model = v => [v[0], -v[2], v[1]];
        const centre = [0, 1, 2].map(j => tri.reduce((s, i) => s + model(pos[i])[j], 0) / 3);
        const [a, b, c] = tri.map(i => model(pos[i])), e = [0, 1, 2].map(j => b[j] - a[j]), f = [0, 1, 2].map(j => c[j] - a[j]);
        const face = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], size = Math.hypot(...face), n = face.map(v => v / size);
        for (const i of tri) {
          const [x, y, z] = model(pos[i]), m = spec.metresPerTile, ax = n.map(Math.abs);
          const uv = far && key === 'far_windows' ? far([x, y, z], n, centre)
            : ax[2] > ax[0] && ax[2] > ax[1] ? [x / m, -y / m] : ax[0] > ax[1] ? [(n[0] > 0 ? y : -y) / m, -z / m] : [(n[1] > 0 ? -x : x) / m, -z / m];
          const rgb = col ? col[i].slice(0, 3) : [1, 1, 1];
          // Alpha of a glass vertex is the brightness of that window at night; it is not transparency.
          // The bluish tint marks the open storey, glasshouse and slits: unlit in the near model as in the distant one.
          const house = key === 'glass' && [0.78, 0.84, 0.86].every((v, j) => Math.abs(rgb[j] - ((v + 0.055) / 1.055) ** 2.4) < 0.006);
          const h = frac(Math.sin(Math.round(rgb[0] * 4000) * 12.9898) * 43758.5453), lit = key !== 'glass' ? 1 : h < 0.42 && !house ? 0.45 + h * 1.3 : 0;
          const v = [...pos[i].map(q => +q.toFixed(4)), ...nor[i].map(q => Math.round(q * 127)), ...uv.map(q => +q.toFixed(4)), ...[...rgb, lit].map(q => Math.round(Math.min(1, q) * 255))];
          const id = v.join(); let at = seen.get(id);
          if (at === undefined) { at = verts.length; seen.set(id, at); verts.push(v); }
          order.push(at);
        }
      }
      triangles += order.length / 3;
      const N = verts.length, P = Buffer.alloc(N * 12), Q = Buffer.alloc(N * 4), U = Buffer.alloc(N * 8), C = Buffer.alloc(N * 4), big = N > 65535, I = Buffer.alloc(order.length * (big ? 4 : 2));
      verts.forEach((v, i) => { for (let j = 0; j < 3; j++) { P.writeFloatLE(v[j], i * 12 + j * 4); Q.writeInt8(v[3 + j], i * 4 + j); } U.writeFloatLE(v[6], i * 8); U.writeFloatLE(v[7], i * 8 + 4); for (let j = 0; j < 4; j++) C.writeUInt8(v[8 + j], i * 4 + j); });
      order.forEach((v, i) => big ? I.writeUInt32LE(v, i * 4) : I.writeUInt16LE(v, i * 2));
      const bound = f => [0, 1, 2].map(j => Math.fround(verts.reduce((m, v) => f(m, v[j]), verts[0][j])));
      const attributes = {
        POSITION: add(P, 34962, { componentType: 5126, count: N, type: 'VEC3', min: bound(Math.min), max: bound(Math.max) }),
        NORMAL: add(Q, 34962, { componentType: 5120, normalized: true, count: N, type: 'VEC3' }),
        TEXCOORD_0: add(U, 34962, { componentType: 5126, count: N, type: 'VEC2' }),
        COLOR_0: add(C, 34962, { componentType: 5121, normalized: true, count: N, type: 'VEC4' }),
      };
      views[accessors[attributes.NORMAL].bufferView].byteStride = 4;
      const indices = add(I, 34963, { componentType: big ? 5125 : 5123, count: order.length, type: 'SCALAR' });
      materials.push({ name: key, pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 0, roughnessFactor: spec.roughness }, extras: { sharedMaterial: key } });
      meshes.push({ name: key, primitives: [{ attributes, indices, material: materials.length - 1 }] });
      nodes.push({ name: key, mesh: meshes.length - 1 });
  }
  const gltf = { asset: { version: '2.0', generator: 'Sculta 0.6.0, repacked by build-models.mjs' }, extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'], scene: 0, scenes: [{ name, nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: offset }] };
  let text = Buffer.from(JSON.stringify(gltf)); text = Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(20), binHead = Buffer.alloc(8);
  head.write('glTF', 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + text.length + offset, 8); head.writeUInt32LE(text.length, 12); head.write('JSON', 16);
  binHead.writeUInt32LE(offset, 0); binHead.write('BIN\0', 4, 'latin1');
  return { data: Buffer.concat([head, text, binHead, ...chunks]), triangles, parts: meshes.length };
}

console.log(execFileSync(sculta, ['--version'], { encoding: 'utf8' }).trim());
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'v04-'));
let ok = true;
for (const [name, home] of [['informatik', here], ['informatik-far', here], ['nwz2', nwz], ['nwz2-far', nwz]]) {
  const raw = path.join(temp, `${name}.glb`), target = path.join(home, 'glb', `${name}.glb`);
  const report = JSON.parse(execFileSync(sculta, ['eval', '--scene', '--json', '--out', raw, path.join(home, 'model', `${name}.sculta`)], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  const bad = Object.entries(report.parts).filter(([, p]) => !p.watertight || !p.consistent_winding || p.non_manifold_edges || p.degenerate_faces);
  if (!report.ok || bad.length) throw new Error(`${name}: invalid geometry in ${bad.map(([k]) => k)}`);
  const { data, triangles, parts } = pack(raw, name), far = name.endsWith('-far');
  const over = triangles > (far ? 1500 : 30000) || parts > (far ? 2 : 8) || (!far && data.length > 2e6);
  console.log(`${name}.glb ${data.length} bytes, ${triangles} triangles, ${parts} draw calls, sha256 ${createHash('sha256').update(data).digest('hex').slice(0, 16)}${over ? '  OVER BUDGET' : ''}`);
  if (!check) fs.writeFileSync(target, data);
  else if (!fs.readFileSync(target).equals(data)) { ok = false; console.log('  DIFFERS from the committed file'); }
}
fs.rmSync(temp, { recursive: true });
if (check) console.log(ok ? 'models: identical to the committed files' : 'models: NOT identical');
process.exit(ok ? 0 : 1);
