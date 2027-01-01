import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseGlb } from '../tools/building-kit/lib/glb.mjs';
import { triangles } from '../tools/building-kit/lib/geometry.mjs';
import { triangulatePolygon3D } from '../src/world3d/buildings.ts';
import { parseChunkBuildings } from '../src/world3d/chunkBuildingsCodec.ts';

const CELL = 8;
const roots = new Map();

function cacheFor(root) {
  let cache = roots.get(root);
  if (!cache) {
    cache = { buildings: null, buildingBoxes: null, buildingModels: new Map(), chunks: new Map(), station: null, stationModels: new Map() };
    roots.set(root, cache);
  }
  return cache;
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`${label} unavailable: ${String(error.message ?? error)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} is invalid JSON`);
  }
}

function indexFromTriangles(items, blocked = []) {
  const grid = new Map();
  for (const { v: tri, source } of items) {
    const xs = tri.map((p) => p[0]), zs = tri.map((p) => p[2]);
    const [a, b, c] = tri;
    const area2 = Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]));
    if (!(area2 > 1e-9)) continue;
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    if (![minX, maxX, minZ, maxZ].every(Number.isFinite)) continue;
    for (let ix = Math.floor(minX / CELL); ix <= Math.floor(maxX / CELL); ix++) {
      for (let iz = Math.floor(minZ / CELL); iz <= Math.floor(maxZ / CELL); iz++) {
        const key = `${ix},${iz}`;
        let list = grid.get(key);
        if (!list) grid.set(key, list = []);
        list.push({ v: tri, source });
      }
    }
  }
  return { grid, blocked };
}

function pointInBox(box, x, z) {
  return x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ;
}

function triangleY(tri, x, z) {
  const [a, b, c] = tri;
  const den = (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
  if (Math.abs(den) < 1e-9) return null;
  const dx = x - a[0], dz = z - a[2];
  const u = (dx * (c[2] - a[2]) - dz * (c[0] - a[0])) / den;
  const v = ((b[0] - a[0]) * dz - (b[2] - a[2]) * dx) / den;
  if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) return null;
  return a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]);
}

function lowestIn(index, x, z, baseY) {
  const list = index.grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
  if (!list) return null;
  let best = null;
  for (const { v, source } of list) {
    const y = triangleY(v, x, z);
    if (y !== null && y > baseY + 1e-3 && (!best || y < best.y)) best = { y, source };
  }
  return best;
}

function worldPoint(entry, p) {
  const c = Math.cos(entry.rotationYRad), s = Math.sin(entry.rotationYRad);
  return [
    entry.worldPosition[0] + p[0] * c + p[2] * s,
    entry.worldPosition[1] + p[1],
    entry.worldPosition[2] - p[0] * s + p[2] * c,
  ];
}

function modelTriangles(root, relFile, label, transform) {
  let data;
  try {
    data = parseGlb(zlib.gunzipSync(fs.readFileSync(path.join(root, relFile))));
  } catch (error) {
    throw new Error(`${label} unavailable: ${String(error.message ?? error)}`);
  }
  const parsed = triangles(data).list;
  const undersides = parsed.filter((t) => t.n[1] < -0.1);
  if (!undersides.length) throw new Error(`${label} contains no downward-facing undersides`);
  return undersides.map((t) => ({ v: t.v.map((p) => transform(p)), source: label }));
}

function buildingBox(entry, cache) {
  if (!cache.buildingBoxes) cache.buildingBoxes = new Map();
  if (cache.buildingBoxes.has(entry.id)) return cache.buildingBoxes.get(entry.id);
  const pts = [];
  for (const key of ['outlines', 'holes']) {
    for (const outline of entry.colliders?.[key] ?? []) {
      for (const p of outline) {
        const q = worldPoint(entry, [p[0], 0, p[1]]);
        pts.push([q[0], q[2]]);
      }
    }
  }
  for (const circle of entry.colliders?.circles ?? []) {
    const q = worldPoint(entry, [circle[0], 0, circle[1]]);
    const r = circle[2] + 5;
    pts.push([q[0] - r, q[2] - r], [q[0] + r, q[2] + r]);
  }
  if (!pts.length) {
    cache.buildingBoxes.set(entry.id, null);
    return null;
  }
  const margin = 5;
  const box = {
    minX: Math.min(...pts.map((p) => p[0])) - margin,
    maxX: Math.max(...pts.map((p) => p[0])) + margin,
    minZ: Math.min(...pts.map((p) => p[1])) - margin,
    maxZ: Math.max(...pts.map((p) => p[1])) + margin,
  };
  cache.buildingBoxes.set(entry.id, box);
  return box;
}

function boxesOverlap(a, b) {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
}

function cityChunkIndex(root, cache, chunk) {
  if (cache.chunks.has(chunk.id)) return cache.chunks.get(chunk.id);
  const count = chunk.buildings?.count ?? 0;
  if (!count) {
    const empty = indexFromTriangles([]);
    cache.chunks.set(chunk.id, empty);
    return empty;
  }
  if (typeof chunk.buildings.file !== 'string' || !/^chunks\/[A-Za-z0-9_-]+\/buildings\.json$/.test(chunk.buildings.file)) {
    throw new Error(`city roof file path unavailable for ${chunk.id}`);
  }
  const data = parseChunkBuildings(fs.readFileSync(path.join(root, 'assets/world/campus', chunk.buildings.file), 'utf8'));
  if (!Array.isArray(data.buildings)) throw new Error(`city roof data for ${chunk.id} is invalid`);
  const [ox, oy = 0, oz] = chunk.worldPosition;
  const items = [], blocked = [];
  for (const building of data.buildings) {
    const pts = [];
    let roofUsable = 0, roofUnusable = 0;
    for (const surface of building.surfaces ?? []) {
      for (const ring of surface.rings ?? []) {
        for (let i = 0; i + 2 < ring.length; i += 3) pts.push([ring[i] + ox, ring[i + 2] + oz]);
      }
      if (surface.kind !== 'roof') continue;
      let tri = null;
      try {
        tri = triangulatePolygon3D(surface.rings);
      } catch {
        tri = null;
      }
      if (!tri || !tri.indices?.length) {
        roofUnusable++;
        continue;
      }
      roofUsable++;
      const pos = tri.positions;
      for (let i = 0; i < tri.indices.length; i += 3) {
        const v = [tri.indices[i], tri.indices[i + 1], tri.indices[i + 2]].map((index) => [
          pos[index * 3] + ox,
          pos[index * 3 + 1] + oy,
          pos[index * 3 + 2] + oz,
        ]);
        items.push({ v, source: `city roof ${building.id}` });
      }
    }
    if (roofUnusable > 0 || roofUsable === 0) {
      if (pts.length) {
        blocked.push({
          source: `city roof ${building.id}`,
          box: { minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minZ: Math.min(...pts.map((p) => p[1])), maxZ: Math.max(...pts.map((p) => p[1])) },
        });
      } else {
        throw new Error(`city roof geometry unavailable for ${building.id}`);
      }
    }
  }
  const index = indexFromTriangles(items, blocked);
  cache.chunks.set(chunk.id, index);
  return index;
}

function pointSegmentDistance(p, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1], den = dx * dx + dz * dz;
  const t = den ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / den)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

function pointInLocalRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function inBuildingFootprint(entry, p, margin = 5) {
  for (const ring of entry.colliders?.outlines ?? []) {
    if (pointInLocalRing(p, ring)) return true;
    for (let i = 0; i < ring.length; i++) {
      if (pointSegmentDistance(p, ring[i], ring[(i + 1) % ring.length]) <= margin) return true;
    }
  }
  return false;
}

function ownBuildingIndex(root, cache, entry) {
  if (cache.buildingModels.has(entry.id)) return cache.buildingModels.get(entry.id);
  const label = `near model ${entry.id}`;
  if (typeof entry.detailedGlb !== 'string' || !/^models\/[A-Za-z0-9_.-]+\.glb\.gz$/.test(entry.detailedGlb)) {
    throw new Error(`${label} path is invalid`);
  }
  const items = modelTriangles(root, `assets/world/buildings/${entry.detailedGlb}`, label, (p) => worldPoint(entry, p));
  const local = modelTriangles(root, `assets/world/buildings/${entry.detailedGlb}`, label, (p) => p);
  const filtered = items.filter((item, index) => {
    const tri = local[index].v;
    const centroid = [(tri[0][0] + tri[1][0] + tri[2][0]) / 3, (tri[0][2] + tri[1][2] + tri[2][2]) / 3];
    return inBuildingFootprint(entry, centroid);
  });
  if (!filtered.length) throw new Error(`${label} has no downward-facing underside near its footprint`);
  const index = indexFromTriangles(filtered);
  cache.buildingModels.set(entry.id, index);
  return index;
}

function stationPartIndex(root, cache, part) {
  if (cache.stationModels.has(part.id)) return cache.stationModels.get(part.id);
  const label = `station ${part.id}`;
  if (typeof part.near !== 'string' || !/^[A-Za-z0-9_.-]+\.glb\.gz$/.test(part.near) || !Array.isArray(part.position) || part.position.length !== 3 || !part.position.every(Number.isFinite)) {
    throw new Error(`${label} data is invalid`);
  }
  const offset = part.position;
  const items = modelTriangles(root, `assets/world/station/${part.near}`, label, (p) => [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]]);
  const index = indexFromTriangles(items);
  cache.stationModels.set(part.id, index);
  return index;
}

export function lowestOverhead(root, points, baseY) {
  if (!points.length) throw new Error('piece outline has no sample points');
  const xs = points.map((p) => p[0]), zs = points.map((p) => p[1]);
  const box = {
    minX: Math.min(...xs) - 1,
    maxX: Math.max(...xs) + 1,
    minZ: Math.min(...zs) - 1,
    maxZ: Math.max(...zs) + 1,
  };
  const cache = cacheFor(root);
  const indices = [];

  const manifest = readJson(path.join(root, 'assets/world/campus/manifest.json'), 'campus manifest for overhead clearance');
  if (!Array.isArray(manifest.chunks) || !Number.isFinite(manifest.chunkSize) || manifest.chunkSize <= 0) {
    throw new Error('campus manifest for overhead clearance is invalid');
  }
  for (const chunk of manifest.chunks) {
    const [cx, , cz] = chunk.worldPosition ?? [];
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
    const cb = { minX: cx, maxX: cx + manifest.chunkSize, minZ: cz, maxZ: cz + manifest.chunkSize };
    if (boxesOverlap(box, cb)) indices.push(cityChunkIndex(root, cache, chunk));
  }

  if (!cache.buildings) {
    const raw = readJson(path.join(root, 'assets/world/buildings/buildings.json'), 'near building data for overhead clearance');
    if (!Array.isArray(raw.buildings)) throw new Error('near building data for overhead clearance is invalid');
    cache.buildings = raw.buildings;
  }
  for (const entry of cache.buildings) {
    if (!entry || typeof entry.id !== 'string' || !Array.isArray(entry.worldPosition) || !Number.isFinite(entry.rotationYRad) || !Array.isArray(entry.colliders?.outlines)) {
      throw new Error('near building entry for overhead clearance is invalid');
    }
    const bb = buildingBox(entry, cache);
    if (bb && boxesOverlap(box, bb)) indices.push(ownBuildingIndex(root, cache, entry));
  }

  if (!cache.station) {
    const data = readJson(path.join(root, 'assets/world/station/station.json'), 'station data for overhead clearance');
    if (!Array.isArray(data.parts)) throw new Error('station data for overhead clearance is invalid');
    cache.station = data;
  }
  for (const part of cache.station.parts) {
    if (!part || !Array.isArray(part.box) || part.box.length !== 4 || !part.box.every(Number.isFinite)) {
      throw new Error('station part data for overhead clearance is invalid');
    }
    const pb = { minX: Math.min(part.box[0], part.box[2]), maxX: Math.max(part.box[0], part.box[2]), minZ: Math.min(part.box[1], part.box[3]), maxZ: Math.max(part.box[1], part.box[3]) };
    if (boxesOverlap(box, pb)) indices.push(stationPartIndex(root, cache, part));
  }

  if (!indices.length) return null;
  let best = null;
  for (const [x, z] of points) {
    for (const index of indices) {
      for (const unavailable of index.blocked ?? []) {
        if (pointInBox(unavailable.box, x, z)) throw new Error(`${unavailable.source} geometry is unavailable or unusable`);
      }
      const hit = lowestIn(index, x, z, baseY);
      if (hit && (!best || hit.y < best.y)) best = { y: hit.y, source: hit.source, at: [x, z] };
    }
  }
  return best;
}
