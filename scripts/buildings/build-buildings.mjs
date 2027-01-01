// Prepares assets/world/buildings/ for the game from the hand-written part of buildings.json.
// Usage: node scripts/buildings/build-buildings.mjs [--check]
//   - packs the models named by each building from its `source` folder with gzip (a quarter of the size) and copies
//     the shared textures those models use
//   - draws one ground mask per chunk from the `ground` zones (red asphalt, green paving, blue grass; their sum is how
//     much of the made ground shows, so it fades to nothing at the edge of the area)
//   - takes the colliders of a building with `colliderSource` from the file its model build wrote
//   - writes the generated `materials` and `files` sections of buildings.json
//   --check  compares with the committed files instead of writing
// Adding a building or a ground area means editing buildings.json and running this again. No code changes.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildProjection, withProjection } from './night-projection.mjs';
import { parseBuildingsData } from '../../src/buildings3d/data.ts';
import { parseChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = path.join(root, 'assets/world/buildings');
const check = process.argv.includes('--check');
const GROUND = ['asphalt', 'paving', 'grass'];
const MASK_PX = 512;
const SAMPLES = 4;

const data = JSON.parse(fs.readFileSync(path.join(dir, 'buildings.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'assets/world/campus/manifest.json'), 'utf8'));
const libraryFile = path.join(root, data.materialSource);
const library = JSON.parse(fs.readFileSync(libraryFile, 'utf8')).materials;
const output = new Map();

// ---------- PNG ----------
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const part = (type, body) => {
  const b = Buffer.alloc(12 + body.length);
  b.writeUInt32BE(body.length, 0);
  b.write(type, 4, 'latin1');
  body.copy(b, 8);
  b.writeUInt32BE(crc(b.subarray(4, 8 + body.length)), 8 + body.length);
  return b;
};
function png(size, rgb) {
  const row = size * 3 + 1;
  const raw = Buffer.alloc(row * size);
  for (let y = 0; y < size; y++) rgb.copy(raw, y * row + 1, y * size * 3, (y + 1) * size * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    part('IHDR', head),
    part('IDAT', zlib.deflateSync(raw, { level: 9 })),
    part('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- ground masks ----------
const inside = (poly, x, z) => {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) odd = !odd;
  }
  return odd;
};
const edgeDistance = (poly, x, z) => {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j];
    const dx = poly[i][0] - ax;
    const dz = poly[i][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
};
const smooth = (t) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

function drawMask(ground) {
  const chunk = manifest.chunks.find((c) => c.id === ground.chunk);
  if (!chunk) throw new Error(`Ground area names unknown chunk ${ground.chunk}`);
  const [ox, , oz] = chunk.worldPosition;
  const step = manifest.chunkSize / MASK_PX;
  const rgb = Buffer.alloc(MASK_PX * MASK_PX * 3);
  for (let row = 0; row < MASK_PX; row++) {
    for (let col = 0; col < MASK_PX; col++) {
      const cx = ox + (col + 0.5) * step;
      const cz = oz + (row + 0.5) * step;
      if (!inside(ground.area, cx, cz)) continue;
      const cover = smooth(edgeDistance(ground.area, cx, cz) / ground.fadeM);
      const sum = [0, 0, 0];
      // The sample grid is two pixels wide, so edges are soft over about a metre.
      for (let i = 0; i < SAMPLES; i++) {
        for (let j = 0; j < SAMPLES; j++) {
          const x = cx + ((i + 0.5) / SAMPLES - 0.5) * 2 * step;
          const z = cz + ((j + 0.5) / SAMPLES - 0.5) * 2 * step;
          let material = ground.base;
          for (const zone of ground.zones) if (inside(zone.polygon, x, z)) material = zone.material;
          sum[GROUND.indexOf(material)]++;
        }
      }
      for (let k = 0; k < 3; k++) {
        rgb[(row * MASK_PX + col) * 3 + k] = Math.round((sum[k] / SAMPLES ** 2) * cover * 255);
      }
    }
  }
  return png(MASK_PX, rgb);
}

// ---------- collect ----------
// `extraMaterials`: used by the station only, which shares this set (scripts/station/build-station.mjs).
const materialNames = new Set([...(data.ground.length ? GROUND : []), ...(data.extraMaterials ?? [])]);
for (const building of data.buildings) {
  if (building.colliderSource) {
    building.colliders = JSON.parse(fs.readFileSync(path.join(root, building.colliderSource), 'utf8')).ground;
  }
  const near = fs.readFileSync(path.join(root, building.source, path.basename(building.detailedGlb, '.gz')));
  for (const file of [building.detailedGlb, building.distantGlb]) {
    const source = file === building.detailedGlb ? near : fs.readFileSync(path.join(root, building.source, path.basename(file, '.gz')));
    const glb = file === building.distantGlb ? withProjection(source, buildProjection(building.id, near, source, building.worldPosition[1])) : source;
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
    for (const material of json.materials) materialNames.add(material.extras.sharedMaterial);
    const packed = zlib.gzipSync(glb, { level: 9 });
    packed[9] = 255; // the byte naming the operating system, so every computer writes the same file
    output.set(file, packed);
  }
}
data.materials = {};
for (const name of [...materialNames].sort()) {
  const entry = library[name];
  if (!entry) throw new Error(`${name} is not in ${data.materialSource}`);
  const file = `materials/${entry.file}`;
  output.set(file, fs.readFileSync(path.join(path.dirname(libraryFile), entry.file)));
  data.materials[name] = {
    file,
    size: entry.size,
    metresPerTile: entry.metresPerTile,
    meanColour: entry.meanColour,
    roughness: entry.roughness,
    metalness: entry.metalness,
    envMapIntensity: entry.envMapIntensity,
    ...(entry.opacity && { opacity: entry.opacity }),
  };
}
// Validate the full generated registry before writing even one asset. Runtime
// shape checks cannot consult disk/chunk manifests; this build tool can.
parseBuildingsData(data);
const chunkIds = new Map();
for (const building of data.buildings) {
  const chunk = manifest.chunks.find(c => c.id === building.chunk);
  if (!chunk) throw new Error(`Building ${building.id}: unknown chunk ${building.chunk}`);
  let ids = chunkIds.get(chunk.id);
  if (!ids) {
    const file = path.join(root, 'assets/world/campus', chunk.buildings.file);
    ids = new Set(parseChunkBuildings(fs.readFileSync(file, 'utf8')).buildings.map(b => b.id));
    chunkIds.set(chunk.id, ids);
  }
  for (const id of building.hideLod2Ids) if (!ids.has(id)) throw new Error(`Building ${building.id}: unknown LoD2 ${id} in chunk ${chunk.id}`);
}
for (const ground of data.ground) output.set(ground.mask, drawMask(ground));

const LICENCE = {
  models: 'Own work, measured in LGL dl-de/by-2-0 data',
  materials: 'Own work, drawn from formulas',
  ground: 'Own work, traced from LGL DOP20 dl-de/by-2-0',
};
data.files = [...output].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, body]) => ({
  file,
  bytes: body.length,
  sha256: createHash('sha256').update(body).digest('hex'),
  license: LICENCE[file.split('/')[0]],
}));

/** JSON with one line per coordinate list. */
const n = '-?[\\d.]+';
const text = `${JSON.stringify(data, null, 1)
  .replace(new RegExp(`\\[\\s+(${n}),\\s+(${n})\\s+\\]`, 'g'), '[$1,$2]')
  .replace(new RegExp(`\\[\\s+(${n}),\\s+(${n}),\\s+(${n})\\s+\\]`, 'g'), '[$1,$2,$3]')
  .replace(/(\d\],)\s+(?=\[-?[\d.]+,)/g, '$1')
  .replace(/\[\s+(\[-?[\d.]+,)/g, '[$1')
  .replace(/(\d\])\s+\]/g, '$1]')}\n`;
output.set('buildings.json', Buffer.from(text));

let stale = 0;
for (const [file, body] of output) {
  const target = path.join(dir, file);
  if (check) {
    if (fs.existsSync(target) && fs.readFileSync(target).equals(body)) continue;
    stale++;
    console.log(`DIFFERS ${file}`);
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
    console.log(`${file}\t${body.length}`);
  }
}
if (check) console.log(stale ? `${stale} files differ` : `buildings: all ${output.size} files match`);
process.exitCode = stale ? 1 : 0;
