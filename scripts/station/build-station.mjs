// Prepares assets/world/station/ for the game from the station pilot in experiments/v04-station.
// Usage: node scripts/station/build-station.mjs [--check]
//   - packs the near and far plaza with gzip
//   - bakes both exits, every stop, the noise barrier, the paving and the low wall into one model with one mesh per
//     material: 9 draw calls instead of the 33 of the separate models
//   - writes station.json: positions, switch distances, ground openings, colliders, camera walls and LoD2 roof corrections
//   --check  compares with the committed files instead of writing
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createHeights } from '../../experiments/v04-station/lib/heights.mjs';
import { LOD2_FIXES } from '../../experiments/v04-station/lib/lod2-fix.mjs';
import {
  BARRIER_ORIGIN, BARRIERS, COLLIDERS, FOOTPRINTS, LOOP_WALL_ORIGIN, OPENINGS, PLACED, PLAZA, TOWERS,
} from '../../experiments/v04-station/lib/layout.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = path.join(root, 'experiments/v04-station/glb');
const dir = path.join(root, 'assets/world/station');
const check = process.argv.includes('--check');
const heightAt = createHeights(new URL('../../assets/world/campus/', import.meta.url));

// ---------- models ----------
const ARRAY = { 5120: Int8Array, 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const ITEMS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ATTRIBUTES = { POSITION: 5126, NORMAL: 5120, TEXCOORD_0: 5126, COLOR_0: 5121 };

function readGlb(name) {
  const glb = fs.readFileSync(path.join(source, `${name}.glb`));
  const jsonBytes = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonBytes).toString('utf8'));
  const bin = glb.subarray(28 + jsonBytes);
  const read = (index) => {
    const a = json.accessors[index];
    const view = json.bufferViews[a.bufferView];
    const size = ITEMS[a.type];
    const Type = ARRAY[a.componentType];
    const step = (view.byteStride ?? size * Type.BYTES_PER_ELEMENT);
    const out = new Type(a.count * size);
    const data = new DataView(bin.buffer, bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0));
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[a.componentType];
    for (let i = 0; i < a.count; i++) {
      for (let k = 0; k < size; k++) out[i * size + k] = data[get](i * step + k * Type.BYTES_PER_ELEMENT, true);
    }
    return out;
  };
  return json.meshes.flatMap((mesh) => mesh.primitives.map((p) => ({
    material: json.materials[p.material].extras.sharedMaterial,
    index: read(p.indices),
    ...Object.fromEntries(Object.keys(ATTRIBUTES).map((key) => [key, read(p.attributes[key])])),
  })));
}

/** One GLB with one mesh per material, in the vertex layout of the pilot's models. */
function writeGlb(parts) {
  const views = [];
  const accessors = [];
  const chunks = [];
  let offset = 0;
  const add = (array, componentType, type, target, extra = {}) => {
    const size = ITEMS[type];
    const pad = size * array.BYTES_PER_ELEMENT % 4 ? 4 - (size * array.BYTES_PER_ELEMENT % 4) : 0;
    let body = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    let byteStride;
    if (pad && target === 34962) {
      const width = size * array.BYTES_PER_ELEMENT;
      byteStride = width + pad;
      const wide = Buffer.alloc((array.length / size) * byteStride);
      for (let i = 0; i < array.length / size; i++) body.copy(wide, i * byteStride, i * width, (i + 1) * width);
      body = wide;
    }
    const length = body.length;
    if (length % 4) body = Buffer.concat([body, Buffer.alloc(4 - (length % 4))]);
    views.push({ buffer: 0, byteOffset: offset, byteLength: length, ...(byteStride && { byteStride }), target });
    accessors.push({ bufferView: views.length - 1, componentType, count: array.length / size, type, ...extra });
    chunks.push(body);
    offset += body.length;
    return accessors.length - 1;
  };
  const names = [...parts.keys()].sort();
  const meshes = names.map((name, material) => {
    const p = parts.get(name);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    p.POSITION.forEach((v, i) => { min[i % 3] = Math.min(min[i % 3], v); max[i % 3] = Math.max(max[i % 3], v); });
    return { name, primitives: [{
      material,
      indices: add(p.index, 5125, 'SCALAR', 34963),
      attributes: {
        POSITION: add(p.POSITION, 5126, 'VEC3', 34962, { min, max }),
        NORMAL: add(p.NORMAL, 5120, 'VEC3', 34962, { normalized: true }),
        TEXCOORD_0: add(p.TEXCOORD_0, 5126, 'VEC2', 34962),
        COLOR_0: add(p.COLOR_0, 5121, 'VEC4', 34962, { normalized: true }),
      },
    }] };
  });
  let json = Buffer.from(JSON.stringify({
    asset: { version: '2.0', generator: 'scripts/station/build-station.mjs' },
    extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'],
    scene: 0, scenes: [{ nodes: names.map((_, i) => i) }], nodes: names.map((name, mesh) => ({ name, mesh })), meshes,
    materials: names.map((name) => ({ name, extras: { sharedMaterial: name } })),
    accessors, bufferViews: views, buffers: [{ byteLength: offset }],
  }));
  if (json.length % 4) json = Buffer.concat([json, Buffer.alloc(4 - (json.length % 4), 32)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(28 + json.length + offset, 8);
  head.writeUInt32LE(json.length, 12);
  head.write('JSON', 16, 'latin1');
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(offset, 0);
  binHead.write('BIN\0', 4, 'latin1');
  return Buffer.concat([head, json, binHead, ...chunks]);
}

/** Extra height of road paint: the game draws its roads with a depth offset. */
const PAINT_LIFT = 0.015;
const STOPS_ORIGIN = [BARRIER_ORIGIN[0], 0, BARRIER_ORIGIN[1]];

/** Everything outside the plaza, turned and placed as in the pilot's viewer. */
function bakeStops() {
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  const parts = new Map();
  const put = (name, matrix, drape = false) => {
    const isExit = name === 'exit-a' || name === 'exit-b';
    const local = new THREE.Matrix4().makeTranslation(-STOPS_ORIGIN[0], 0, -STOPS_ORIGIN[2]).multiply(matrix);
    const turn = new THREE.Matrix3().getNormalMatrix(local);
    const v = new THREE.Vector3();
    for (const p of readGlb(name)) {
      if (!parts.has(p.material)) parts.set(p.material, { index: [], keep: [], POSITION: [], NORMAL: [], TEXCOORD_0: [], COLOR_0: [] });
      const out = parts.get(p.material);
      const base = out.POSITION.length / 3;
      for (const i of p.index) out.index.push(base + i);
      // The ground is cut under both exit wells in either LOD. Retain their
      // surfaces touching or below the local ground plane: disconnected
      // narrow landings and floors are essential, unlike the small sign details.
      for (let t = 0; t < p.index.length; t += 3) {
        out.keep.push(isExit && [0, 1, 2].some((k) => p.POSITION[p.index[t + k] * 3 + 1] <= 0.05));
      }
      for (let i = 0; i < p.POSITION.length; i += 3) {
        v.fromArray(p.POSITION, i).applyMatrix4(local);
        if (drape) v.y += heightAt(v.x + STOPS_ORIGIN[0], v.z + STOPS_ORIGIN[2]) + PAINT_LIFT;
        out.POSITION.push(v.x, v.y, v.z);
        v.fromArray(p.NORMAL, i).applyMatrix3(turn).normalize().multiplyScalar(127);
        out.NORMAL.push(Math.round(v.x), Math.round(v.y), Math.round(v.z));
      }
      for (const a of p.TEXCOORD_0) out.TEXCOORD_0.push(a);
      for (const a of p.COLOR_0) out.COLOR_0.push(a);
    }
  };
  for (const [name, [x, z]] of [['barrier', BARRIER_ORIGIN], ['pavement', BARRIER_ORIGIN], ['loop-wall', LOOP_WALL_ORIGIN]]) {
    put(name, new THREE.Matrix4().makeTranslation(x, 0, z));
  }
  for (const { model, at: [x, z], rotation, y } of PLACED) {
    const turn = new THREE.Quaternion().setFromAxisAngle(up, rotation);
    const paint = model === 'bus-marking'; // each point lies on the road, so the letters cannot sink into a bend of it
    put(model, new THREE.Matrix4().compose(new THREE.Vector3(x, paint ? 0 : y ?? heightAt(x, z), z), turn, one), paint);
  }
  for (const p of parts.values()) {
    p.index = new Uint32Array(p.index);
    p.POSITION = new Float32Array(p.POSITION);
    p.NORMAL = new Int8Array(p.NORMAL);
    p.TEXCOORD_0 = new Float32Array(p.TEXCOORD_0);
    p.COLOR_0 = new Uint8Array(p.COLOR_0);
  }
  return parts;
}

/**
 * The stops from a distance: without the parts (connected triangles) that are smaller than `size` metres,
 * such as railing bars, seats, fittings and lettering.
 */
function withoutSmallParts(parts, size) {
  const out = new Map();
  for (const [name, p] of parts) {
    if (name === 'glass') { // the panes are small but make the shelters
      out.set(name, p);
      continue;
    }
    const parent = Array.from({ length: p.POSITION.length / 3 }, (_, i) => i);
    const find = (i) => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const first = new Map();
    for (let i = 0; i < parent.length; i++) {
      const key = [0, 1, 2].map((k) => Math.round(p.POSITION[i * 3 + k] * 1000)).join();
      if (first.has(key)) parent[find(i)] = find(first.get(key));
      else first.set(key, i);
    }
    for (let t = 0; t < p.index.length; t += 3) {
      parent[find(p.index[t + 1])] = find(p.index[t]);
      parent[find(p.index[t + 2])] = find(p.index[t]);
    }
    const boxes = new Map();
    for (let i = 0; i < parent.length; i++) {
      const root = find(i);
      if (!boxes.has(root)) boxes.set(root, [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
      const b = boxes.get(root);
      for (let k = 0; k < 3; k++) {
        b[k] = Math.min(b[k], p.POSITION[i * 3 + k]);
        b[k + 3] = Math.max(b[k + 3], p.POSITION[i * 3 + k]);
      }
    }
    const big = (i) => {
      const b = boxes.get(find(i));
      return Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) >= size;
    };
    const used = new Map();
    const index = [];
    for (let t = 0; t < p.index.length; t += 3) {
      if (!p.keep[t / 3] && !big(p.index[t])) continue;
      for (let k = 0; k < 3; k++) {
        const i = p.index[t + k];
        if (!used.has(i)) used.set(i, used.size);
        index.push(used.get(i));
      }
    }
    if (!index.length) continue;
    const pick = (array, width) => {
      const picked = new array.constructor(used.size * width);
      for (const [from, to] of used) picked.set(array.subarray(from * width, (from + 1) * width), to * width);
      return picked;
    };
    out.set(name, {
      index: new Uint32Array(index), POSITION: pick(p.POSITION, 3), NORMAL: pick(p.NORMAL, 3),
      TEXCOORD_0: pick(p.TEXCOORD_0, 2), COLOR_0: pick(p.COLOR_0, 4),
    });
  }
  return out;
}

const pack = (glb) => {
  const packed = zlib.gzipSync(glb, { level: 9 });
  packed[9] = 255; // the byte naming the operating system, so every computer writes the same file
  return packed;
};
const stops = bakeStops();
const stopsFar = withoutSmallParts(stops, 2.4);
const output = new Map([
  ['plaza.glb.gz', pack(fs.readFileSync(path.join(source, 'plaza.glb')))],
  ['plaza-far.glb.gz', pack(fs.readFileSync(path.join(source, 'plaza-far.glb')))],
  ['stops.glb.gz', pack(writeGlb(stops))],
  ['stops-far.glb.gz', pack(writeGlb(stopsFar))],
]);

// ---------- data ----------
const mm = (v) => Math.round(v * 1000) / 1000 + 0;
const flat = (ring) => ring.flat().map(mm);
const opening = (...ids) => ids.map((id) => flat(OPENINGS.find((o) => o.id === id).ring));
const boxOf = (points) => {
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)].map(mm);
};
const stopPoints = [...stops.values()].flatMap((p) => {
  const out = [];
  for (let i = 0; i < p.POSITION.length; i += 3) out.push([p.POSITION[i] + STOPS_ORIGIN[0], p.POSITION[i + 2] + STOPS_ORIGIN[2]]);
  return out;
});
// Solid walls the chase camera must not pass: [x0, z0, x1, z1, foot, top] in world metres.
const towerWalls = TOWERS.flatMap(({ x, z }) => Array.from({ length: 8 }, (_, i) => {
  const [a, b] = [i, i + 1].map((k) => [PLAZA.x + x + 2.45 * Math.cos((k * Math.PI) / 4), PLAZA.z + z + 2.45 * Math.sin((k * Math.PI) / 4)]);
  return [...a, ...b, PLAZA.ground, PLAZA.ground + 7.4];
}));
const barrierWalls = BARRIERS.flatMap(({ points }) => points.slice(1).flatMap((q, i) => {
  const p = points[i];
  // Match the physical barrier's subdivisions (buildBarrier in the pilot).
  // Camera rectangles are horizontal, so cover each sloped panel's higher
  // end and its 4.05 m post, rather than truncating it at the lower end.
  const n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 4));
  const at = (k) => p.map((v, j) => v + (q[j] - v) * k / n);
  return Array.from({ length: n }, (_, k) => {
    const a = at(k), b = at(k + 1);
    const feet = [heightAt(...a), heightAt(...b)];
    return [...a, ...b, Math.min(...feet) - 0.25, Math.max(...feet) + 4.05];
  });
}));

const data = {
  schema: 'campus-station/0.1',
  attribution: '© OpenStreetMap contributors (ODbL 1.0): stairs, exits, stops, noise barrier. Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert): sizes, ground heights and roof heights from DGM1, DOM1, DOP20 and LoD2. The models are drawn by this project; no photograph is used.',
  license: 'ODbL 1.0',
  // Loaded while one of these chunks is; the plaza lies across their border.
  chunks: ['c_2030_21596', 'c_2031_21596'],
  parts: [
    {
      id: 'plaza', position: [PLAZA.x, 0, PLAZA.z].map(mm),
      box: [PLAZA.x - PLAZA.rim, PLAZA.z - PLAZA.rim, PLAZA.x + PLAZA.rim, PLAZA.z + PLAZA.rim].map(mm),
      near: 'plaza.glb.gz', far: 'plaza-far.glb.gz', switchDistanceM: { desktop: 150, mobile: 60 },
      openings: opening('plaza', 'plaza-trench', 'service-stair'),
    },
    {
      id: 'stops', position: STOPS_ORIGIN, box: boxOf(stopPoints),
      near: 'stops.glb.gz', far: 'stops-far.glb.gz', switchDistanceM: { desktop: 110, mobile: 50 },
      openings: opening('exit-a', 'exit-b'),
    },
  ],
  // [id, ax, az, bx, bz] walls and [id, x, z, radius] posts; always solid, whatever is loaded.
  colliders: COLLIDERS.map((c) => c.shape === 'segment'
    ? [c.sourceId, ...[c.ax, c.az, c.bx, c.bz].map(mm)]
    : [c.sourceId, ...[c.x, c.z, c.radius].map(mm)]),
  footprints: FOOTPRINTS.map(({ id, rings }) => ({ id, ring: rings[0].map(mm) })),
  cameraWalls: { plaza: towerWalls.map((w) => w.map(mm)), stops: barrierWalls.map((w) => w.map(mm)) },
  // Official LoD2 roofs that are one large ramp where the buildings really have flat steps.
  lod2Fixes: Object.entries(LOD2_FIXES).map(([id, f]) => ({
    id, chunk: f.chunk, count: f.count, base: f.base, drop: f.drop, parts: f.parts, walls: f.walls,
  })),
};
data.files = [...output].map(([file, body]) => ({
  file, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'),
  license: 'Own work, measured in OpenStreetMap ODbL 1.0 and LGL dl-de/by-2-0 data',
}));
const isRow = (v) => Array.isArray(v) && v.every((x) => typeof x !== 'object');
const write = (v, indent = '') => {
  if (isRow(v) || typeof v !== 'object' || v === null) return JSON.stringify(v);
  const inner = `${indent} `;
  const rows = Array.isArray(v) ? v.map((x) => write(x, inner)) : Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${write(x, inner)}`);
  const [open, close] = Array.isArray(v) ? '[]' : '{}';
  return rows.length ? `${open}\n${inner}${rows.join(`,\n${inner}`)}\n${indent}${close}` : `${open}${close}`;
};
output.set('station.json', Buffer.from(`${write(data)}\n`));

let stale = 0;
for (const [file, body] of output) {
  const target = path.join(dir, file);
  if (check) {
    if (fs.existsSync(target) && fs.readFileSync(target).equals(body)) continue;
    stale++;
    console.log(`DIFFERS ${file}`);
  } else {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(target, body);
    console.log(`${file}\t${body.length}`);
  }
}
if (!check) {
  const count = (parts) => [...parts].map(([name, p]) => `${name} ${p.index.length / 3}`).join(', ');
  console.log(`stops: ${count(stops)}\nstops-far: ${count(stopsFar)}`);
}
if (check) console.log(stale ? `${stale} files differ` : `station: all ${output.size} files match`);
process.exitCode = stale ? 1 : 0;
