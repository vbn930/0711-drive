#!/usr/bin/env node
/**
 * Deterministically builds compact `assets/world/vegetation.json`
 * (schema `campus-vegetation/0.2`) across all campus chunks.
 *
 * Compact tuple format per chunk: `[x, z, radiusCm, heightDm, kindBit]`
 * where `kindBit` is `0 = broadleaf`, `1 = conifer`.
 *
 * Limits (plan §3.3 & Risk R3):
 *   - MAX_TREES = 5500 total
 *   - MAX_TREES_PER_CHUNK = 240
 *   - MAX_VEGETATION_BYTES = 160 KiB
 *   - Clearances: >= 2.0 m from forest tracks, >= 1.5 m from paths/footways,
 *     >= halfWidth + 2.5 m from paved roads, >= 2.0 m from LoD2 buildings,
 *     >= 1.0 m from parking areas, >= 6.0 m from parked cars, >= 8.0 m from all 14 fast-travel seeds.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { osmCachePath } from './world/osm-cache.mjs';
import { WORLD_ORIGIN_UTM } from '../src/world/worldBounds.ts';
import { parseChunkBuildings } from '../src/world3d/chunkBuildingsCodec.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_JSON_PATH = path.join(ROOT_DIR, 'data', 'osm', 'SOURCE.json');
const CAMPUS_DIR = path.join(ROOT_DIR, 'assets', 'world', 'campus');
const ROADS_JSON_PATH = path.join(ROOT_DIR, 'assets', 'world', 'roads.json');
const CAMPUS_MAP_PATH = path.join(ROOT_DIR, 'src', 'data', 'campus-map.json');
const DEFAULT_OUTPUT_PATH = path.join(ROOT_DIR, 'assets', 'world', 'vegetation.json');
const LOCAL_OSM_XML = path.join(ROOT_DIR, 'data', 'osm', 'campus-raw.osm.xml');

export const VEGETATION_SCHEMA = 'campus-vegetation/0.2';
export const MAX_TREES = 5500;
export const MAX_TREES_PER_CHUNK = 240;
export const MAX_VEGETATION_BYTES = 160 * 1024;
export const TRUNK_RADIUS_BASE_M = 0.35;

// OSM corridor widths for ways that roads.json does not contain (B14, rail, paths, ...).
// The vegetation validator uses the same rule: width tag if present, else lanes * 3.25 m.
export const OSM_LANE_WIDTH_M = 3.25;
export const OSM_DEFAULT_HALF_WIDTH_M = {
  motorway: 5.5, motorway_link: 3.5, trunk: 5.0, trunk_link: 3.25,
  primary: 4.5, primary_link: 3.0, secondary: 4.0, secondary_link: 3.0,
  tertiary: 3.5, tertiary_link: 2.5, unclassified: 3.0, residential: 3.0,
  living_street: 2.5, service: 2.5, road: 3.0, busway: 3.0,
  track: 2.0, path: 1.5, footway: 1.25, cycleway: 1.5, pedestrian: 2.0,
  steps: 1.0, construction: 3.0, platform: 2.0,
};
export const OSM_RAIL_HALF_WIDTH_M = 2.5;
export const OSM_RAIL_CLEARANCE_M = 1.0;

function parseLeadingMetres(value) {
  const m = /^(\d+(?:\.\d+)?)/.exec(String(value ?? '').trim());
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

export function osmWayHalfWidth(tags) {
  const width = parseLeadingMetres(tags.width);
  if (Number.isFinite(width)) return width / 2;
  const lanes = parseLeadingMetres(tags.lanes);
  if (Number.isFinite(lanes)) return (lanes * OSM_LANE_WIDTH_M) / 2;
  return OSM_DEFAULT_HALF_WIDTH_M[tags.highway] ?? 2.5;
}

export const EXCLUSIONS = {
  roadBufferM: 2.5,
  buildingBufferM: 2.0,
  parkingBufferM: 1.0,
  trackBufferM: 2.0, // >= 4.0 m clear corridor along forest tracks (plan §2.3)
  footwayBufferM: 1.5, // >= 1.5 m from path/footway (plan §2.3)
  serviceRoadBufferM: 2.5,
  otherRoadBufferM: 4.5,
  parkedCarRadiusM: 6.0,
  fastTravelRadiusM: 8.0,
};

/** All 14 v0.3 fast-travel seeds (8 v0.2 + 6 new v0.3, plan §5.1) in world (x, z). */
export const FAST_TRAVEL_SEEDS = [
  [-185, -45],
  [-296, -116],
  [-119, -137],
  [-447, -245],
  [-285, -188],
  [-600.1, -74.3],
  [9, -260],
  [-454.4, -231.5],
  [-1088.5, 256.1], // allmandring_west
  [-667, 413], // fraunhofer
  [-896, 542], // hlrs
  [-426, -543], // dlr_mpa
  [-1445, -835], // iswa
  [-545.6, -858.2], // pfaffenwald
];

const [REGION_ORIGIN_UTM_E, REGION_ORIGIN_UTM_N] = WORLD_ORIGIN_UTM;

function round1(v) {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

export function latLonToWorld(latDeg, lonDeg) {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const lon0 = (9.0 * Math.PI) / 180;

  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const N = a / Math.sqrt(1 - e2 * sinLat * sinLat);
  const T = tanLat * tanLat;
  const C = ep2 * cosLat * cosLat;
  const A = cosLat * (lon - lon0);

  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const M =
    a *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat) -
      ((35 * e6) / 3072) * Math.sin(6 * lat));

  const easting =
    500000.0 +
    k0 *
      N *
      (A +
        ((1 - T + C) * A * A * A) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * Math.pow(A, 5)) / 120);

  const northing =
    k0 *
    (M +
      N *
        tanLat *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * Math.pow(A, 4)) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * Math.pow(A, 6)) / 720));

  return [easting - REGION_ORIGIN_UTM_E, REGION_ORIGIN_UTM_N - northing];
}

function hashToUnit(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  // Murmur3 fmix32 finalizer for full bit avalanche across adjacent grid coordinates
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function resolveOsmXmlPath(explicitPath) {
  const candidates = [explicitPath, process.env.OSM_RAW_XML, LOCAL_OSM_XML, osmCachePath()].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Raw OSM XML not found. Checked:\n${candidates.join('\n')}`);
}

function decodeXmlEntities(str) {
  if (!str.includes('&')) return str;
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function parseTags(body) {
  const tags = {};
  const tagRe = /<tag\s+k="([^"]+)"\s+v="([^"]*)"\s*\/>/g;
  let m;
  while ((m = tagRe.exec(body)) !== null) {
    tags[m[1]] = decodeXmlEntities(m[2]);
  }
  return tags;
}

function parseOsmXml(xml) {
  const nodes = new Map();
  const ways = new Map();
  const relations = [];

  const nodeRe = /<node\s+([^>]*?)(\/>|>([\s\S]*?)<\/node>)/g;
  let m;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const idM = /\bid="(\d+)"/.exec(attrs);
    const latM = /\blat="([^"]+)"/.exec(attrs);
    const lonM = /\blon="([^"]+)"/.exec(attrs);
    if (!idM || !latM || !lonM) continue;
    const body = m[3];
    const tags = body && body.includes('<tag') ? parseTags(body) : null;
    nodes.set(idM[1], { id: idM[1], lat: Number(latM[1]), lon: Number(lonM[1]), tags });
  }

  const wayRe = /<way\s+[^>]*?\bid="(\d+)"[^>]*>([\s\S]*?)<\/way>/g;
  while ((m = wayRe.exec(xml)) !== null) {
    const id = m[1];
    const body = m[2];
    const refs = [];
    const ndRe = /<nd\s+ref="(\d+)"\s*\/>/g;
    let nm;
    while ((nm = ndRe.exec(body)) !== null) refs.push(nm[1]);
    const tags = body.includes('<tag') ? parseTags(body) : {};
    ways.set(id, { id, refs, tags });
  }

  const relRe = /<relation\s+[^>]*?\bid="(\d+)"[^>]*>([\s\S]*?)<\/relation>/g;
  while ((m = relRe.exec(xml)) !== null) {
    const id = m[1];
    const body = m[2];
    const tags = body.includes('<tag') ? parseTags(body) : {};
    if (tags.natural !== 'wood' && tags.landuse !== 'forest' && tags.amenity !== 'parking') continue;
    const members = [];
    const memRe = /<member\s+type="([^"]+)"\s+ref="(\d+)"\s+role="([^"]*)"\s*\/>/g;
    let mm;
    while ((mm = memRe.exec(body)) !== null) {
      members.push({ type: mm[1], ref: mm[2], role: mm[3] });
    }
    relations.push({ id, members, tags });
  }

  return { nodes, ways, relations };
}

function pointToSegmentDistSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-12) {
    const ex = px - ax;
    const ez = pz - az;
    return ex * ex + ez * ez;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const ex = px - (ax + t * dx);
  const ez = pz - (az + t * dz);
  return ex * ex + ez * ez;
}

function pointInRing(px, pz, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-15) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function ringBBox(ring) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}

function makeBufferedPolygon(ring, bufferM) {
  const box = ringBBox(ring);
  return {
    ring,
    minX: box.minX - bufferM,
    minZ: box.minZ - bufferM,
    maxX: box.maxX + bufferM,
    maxZ: box.maxZ + bufferM,
    bufferSq: bufferM * bufferM,
  };
}

function isInsideBufferedPolygon(px, pz, poly) {
  if (px < poly.minX || px > poly.maxX || pz < poly.minZ || pz > poly.maxZ) return false;
  if (pointInRing(px, pz, poly.ring)) return true;
  if (poly.bufferSq <= 0) return false;
  const r = poly.ring;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if (pointToSegmentDistSq(px, pz, r[j][0], r[j][1], r[i][0], r[i][1]) <= poly.bufferSq) return true;
  }
  return false;
}

function makeBufferedPolyline(points, bufferM) {
  const box = ringBBox(points);
  return {
    points,
    minX: box.minX - bufferM,
    minZ: box.minZ - bufferM,
    maxX: box.maxX + bufferM,
    maxZ: box.maxZ + bufferM,
    bufferSq: bufferM * bufferM,
  };
}

function isNearPolyline(px, pz, line) {
  if (px < line.minX || px > line.maxX || pz < line.minZ || pz > line.maxZ) return false;
  const pts = line.points;
  for (let i = 1; i < pts.length; i++) {
    if (pointToSegmentDistSq(px, pz, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= line.bufferSq) {
      return true;
    }
  }
  return false;
}

/** Spatial grid index for fast bbox-based exclusion lookups across all chunks. */
function createBBoxGrid(items, cellSize = 64) {
  const buckets = new Map();
  for (const item of items) {
    const x0 = Math.floor(item.minX / cellSize);
    const x1 = Math.floor(item.maxX / cellSize);
    const z0 = Math.floor(item.minZ / cellSize);
    const z1 = Math.floor(item.maxZ / cellSize);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const key = `${cx},${cz}`;
        let list = buckets.get(key);
        if (!list) {
          list = [];
          buckets.set(key, list);
        }
        list.push(item);
      }
    }
  }
  return (x, z) => buckets.get(`${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`) || null;
}

function assembleRings(wayIds, ways, { allowOutsideClose = false, getNodeWorld = null, bounds = null } = {}) {
  const chains = [];
  for (const wid of wayIds) {
    const w = ways.get(wid);
    if (!w || w.refs.length < 2) continue;
    chains.push([...w.refs]);
  }
  const rings = [];
  while (chains.length > 0) {
    const cur = chains.shift();
    if (cur[0] === cur[cur.length - 1] && cur.length >= 4) {
      rings.push(cur);
      continue;
    }
    let stitched = true;
    while (stitched && cur[0] !== cur[cur.length - 1]) {
      stitched = false;
      const head = cur[0];
      const tail = cur[cur.length - 1];
      for (let i = 0; i < chains.length; i++) {
        const c = chains[i];
        if (c[0] === tail) {
          cur.push(...c.slice(1));
          chains.splice(i, 1);
          stitched = true;
          break;
        }
        if (c[c.length - 1] === tail) {
          cur.push(...c.slice(0, -1).reverse());
          chains.splice(i, 1);
          stitched = true;
          break;
        }
        if (c[c.length - 1] === head) {
          cur.unshift(...c.slice(0, -1));
          chains.splice(i, 1);
          stitched = true;
          break;
        }
        if (c[0] === head) {
          cur.unshift(...c.slice(1).reverse());
          chains.splice(i, 1);
          stitched = true;
          break;
        }
      }
    }
    if (cur.length >= 4 && cur[0] === cur[cur.length - 1]) {
      rings.push(cur);
    } else if (allowOutsideClose && getNodeWorld && bounds && cur.length >= 3) {
      const p0 = getNodeWorld(cur[0]);
      const p1 = getNodeWorld(cur[cur.length - 1]);
      if (
        p0 &&
        p1 &&
        ((p0[0] > bounds.maxX && p1[0] > bounds.maxX) ||
          (p0[0] < bounds.minX && p1[0] < bounds.minX) ||
          (p0[1] < bounds.minZ && p1[1] < bounds.minZ) ||
          (p0[1] > bounds.maxZ && p1[1] > bounds.maxZ))
      ) {
        rings.push([...cur, cur[0]]);
      }
    }
  }
  return rings;
}

function gamePointToWorld(pt, affine) {
  const [ax, bx, cx] = affine.worldX;
  const [az, bz, cz] = affine.worldZ;
  return [ax * pt[0] + bx * pt[1] + cx, az * pt[0] + bz * pt[1] + cz];
}

function gameHeadingToWorld(heading, affine) {
  const [ax, bx] = affine.worldX;
  const [az, bz] = affine.worldZ;
  const dx = Math.sin(heading);
  const dz = Math.cos(heading);
  return Math.atan2(ax * dx + bx * dz, az * dx + bz * dz);
}

function offsetPose(x, z, heading, forward, right) {
  const s = Math.sin(heading);
  const c = Math.cos(heading);
  return [x + s * forward - c * right, z + c * forward + s * right];
}

const CONIFER_RE = /\b(pinus|picea|abies|larix|taxus|pseudotsuga|thuja|cedrus|juniperus|fichte|kiefer|tanne|lärche|eibe)\b/i;

function classifySpecies(tags, seedKey, defaultConiferProb) {
  if (tags) {
    if (tags.leaf_type === 'needleleaved') return 'conifer';
    if (tags.leaf_type === 'broadleaved') return 'broadleaf';
    const bio = `${tags.genus || ''} ${tags.species || ''} ${tags.taxon || ''}`;
    if (CONIFER_RE.test(bio)) return 'conifer';
  }
  return hashToUnit(`sp:${seedKey}`) < defaultConiferProb ? 'conifer' : 'broadleaf';
}

function parseHeight(tags, kind, seedKey) {
  if (tags && tags.height) {
    const m = /^(\d+(?:\.\d+)?)/.exec(tags.height.trim());
    if (m) {
      const h = Number(m[1]);
      if (Number.isFinite(h) && h >= 2.5 && h <= 30) return h;
    }
  }
  const u = hashToUnit(`h:${seedKey}`);
  return kind === 'conifer' ? 8.0 + u * 6.0 : 6.8 + u * 5.2;
}

function createSpatialHash(cellSize) {
  const buckets = new Map();
  return {
    add(x, z) {
      const cx = Math.floor(x / cellSize);
      const cz = Math.floor(z / cellSize);
      const key = `${cx},${cz}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push([x, z]);
    },
    hasNeighborWithin(x, z, minDist) {
      const minDistSq = minDist * minDist;
      const r = Math.ceil(minDist / cellSize);
      const cx0 = Math.floor(x / cellSize);
      const cz0 = Math.floor(z / cellSize);
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const list = buckets.get(`${cx0 + dx},${cz0 + dz}`);
          if (!list) continue;
          for (const [nx, nz] of list) {
            const ex = x - nx;
            const ez = z - nz;
            if (ex * ex + ez * ez < minDistSq) return true;
          }
        }
      }
      return false;
    },
  };
}

export function buildVegetation({
  osmXmlPath,
  campusDir = CAMPUS_DIR,
  roadsJsonPath = ROADS_JSON_PATH,
  outputPath = DEFAULT_OUTPUT_PATH,
  write = true,
} = {}) {
  const sourceMeta = JSON.parse(fs.readFileSync(SOURCE_JSON_PATH, 'utf8'));
  const resolvedOsmPath = resolveOsmXmlPath(osmXmlPath);
  const rawXmlBuffer = fs.readFileSync(resolvedOsmPath);
  const actualSha = crypto.createHash('sha256').update(rawXmlBuffer).digest('hex').toUpperCase();
  const expectedSha = String(sourceMeta.rawXmlSha256).toUpperCase();
  if (actualSha !== expectedSha) {
    throw new Error(`OSM XML SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(campusDir, 'manifest.json'), 'utf8'));
  const route = JSON.parse(fs.readFileSync(path.join(campusDir, 'route.json'), 'utf8'));
  const campusMap = JSON.parse(fs.readFileSync(CAMPUS_MAP_PATH, 'utf8'));
  const chunkSize = manifest.chunkSize;

  const chunkByOrigin = new Map();
  for (const ch of manifest.chunks) {
    const ox = Math.round(ch.worldPosition[0]);
    const oz = Math.round(ch.worldPosition[2]);
    chunkByOrigin.set(`${ox},${oz}`, ch);
  }
  const chunkForPoint = (x, z) => {
    const ox = Math.floor(x / chunkSize) * chunkSize;
    const oz = Math.floor(z / chunkSize) * chunkSize;
    return chunkByOrigin.get(`${ox},${oz}`) || null;
  };

  // 1. Collect LoD2 building ground footprints (+ 2.0 m buffer) across all chunks
  const buildingPolys = [];
  for (const ch of manifest.chunks) {
    const bData = parseChunkBuildings(fs.readFileSync(path.join(campusDir, ch.buildings.file), 'utf8'));
    const ox = ch.worldPosition[0];
    const oz = ch.worldPosition[2];
    for (const b of bData.buildings) {
      for (const s of b.surfaces) {
        if (s.kind !== 'ground') continue;
        const flat = s.rings[0];
        if (!flat || flat.length < 9) continue;
        const ring = [];
        for (let i = 0; i < flat.length; i += 3) {
          ring.push([ox + flat[i], oz + flat[i + 2]]);
        }
        buildingPolys.push(makeBufferedPolygon(ring, EXCLUSIONS.buildingBufferM));
      }
    }
  }

  // 2. Collect main loop & spur roads, spawn pull-off, turning apron, and parked-car slots
  const affine = route.gameToWorld;
  const loopPts = campusMap.loop.points.map((p) => gamePointToWorld(p, affine));
  const spurPts = campusMap.spur.points.map((p) => gamePointToWorld(p, affine));
  const roadLines = [
    makeBufferedPolyline(loopPts, campusMap.meta.mainRoadHalfWidth + EXCLUSIONS.roadBufferM),
    makeBufferedPolyline(spurPts, campusMap.meta.spurRoadHalfWidth + EXCLUSIONS.roadBufferM),
  ];

  // Also exclude all roads/tracks in roads.json with appropriate clearance
  const roadsideCorridors = []; // 35 m corridor around roads/tracks for adaptive 9 m vs 13 m spacing
  if (fs.existsSync(roadsJsonPath)) {
    const roadsAsset = JSON.parse(fs.readFileSync(roadsJsonPath, 'utf8'));
    for (const r of roadsAsset.roads ?? []) {
      const pts = r.closed ? [...r.points, r.points[0]] : r.points;
      if (pts.length < 2) continue;
      const buf = r.surface === 'gravel'
        ? Math.max(EXCLUSIONS.trackBufferM, r.halfWidth + 0.5)
        : r.halfWidth + EXCLUSIONS.roadBufferM;
      roadLines.push(makeBufferedPolyline(pts, buf));
      roadsideCorridors.push(makeBufferedPolyline(pts, 35.0));
    }
  }

  const spawnPos = gamePointToWorld(campusMap.spawn.position, affine);
  const spawnHeading = gameHeadingToWorld(campusMap.spawn.heading, affine);
  const apronCenter = gamePointToWorld(campusMap.spur.turningApron.center, affine);
  const apronRadiusSq = Math.pow(campusMap.spur.turningApron.radius + EXCLUSIONS.roadBufferM, 2);

  const pullHalfW = campusMap.spawn.pullOffWidth * 0.5 + 1.5 + EXCLUSIONS.roadBufferM;
  const pullHalfL = campusMap.spawn.pullOffLength * 0.5 + 1.5 + EXCLUSIONS.roadBufferM;
  const spawnSin = Math.sin(spawnHeading);
  const spawnCos = Math.cos(spawnHeading);

  const vergePos = (idx) => {
    const a = loopPts[idx];
    const b = loopPts[idx + 1];
    const h = Math.atan2(b[0] - a[0], b[1] - a[1]);
    return offsetPose((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, h, 0, campusMap.meta.mainRoadHalfWidth + 0.75);
  };
  const parkedCarSlots = [
    spawnPos,
    offsetPose(spawnPos[0], spawnPos[1], spawnHeading, 1.6, 2.65),
    vergePos(18),
    vergePos(46),
    vergePos(61),
  ];

  // 3. Parse raw OSM XML
  const { nodes, ways, relations } = parseOsmXml(rawXmlBuffer.toString('utf8'));
  const nodeWorldCache = new Map();
  const getNodeWorld = (ref) => {
    let pt = nodeWorldCache.get(ref);
    if (pt !== undefined) return pt;
    const n = nodes.get(ref);
    if (!n) {
      nodeWorldCache.set(ref, null);
      return null;
    }
    pt = latLonToWorld(n.lat, n.lon);
    nodeWorldCache.set(ref, pt);
    return pt;
  };

  // 4. Extract OSM parking areas, tracks, footways, other roads, tree rows, and woods/forests
  const parkingPolys = [];
  const footwayLines = [];
  const treeRowWays = [];
  const woodAreas = [];

  const FOOTWAY_HIGHWAYS = new Set(['footway', 'path', 'cycleway', 'pedestrian', 'steps']);
  const RAILWAY_VALUES = new Set(['rail', 'light_rail', 'tram', 'narrow_gauge', 'subway', 'monorail', 'funicular']);

  const sortedWayIds = [...ways.keys()].sort((a, b) => Number(a) - Number(b));
  for (const wid of sortedWayIds) {
    const w = ways.get(wid);
    const t = w.tags;
    const isClosed = w.refs.length >= 4 && w.refs[0] === w.refs[w.refs.length - 1];

    if (t.amenity === 'parking' && isClosed) {
      const ring = w.refs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) parkingPolys.push(makeBufferedPolygon(ring, EXCLUSIONS.parkingBufferM));
    }

    if (t.highway) {
      const pts = w.refs.map(getNodeWorld).filter(Boolean);
      if (pts.length >= 2) {
        const half = osmWayHalfWidth(t);
        if (t.highway === 'track') {
          footwayLines.push(makeBufferedPolyline(pts, Math.max(EXCLUSIONS.trackBufferM, half + 1.0)));
          roadsideCorridors.push(makeBufferedPolyline(pts, 35.0));
        } else if (FOOTWAY_HIGHWAYS.has(t.highway)) {
          footwayLines.push(makeBufferedPolyline(pts, Math.max(EXCLUSIONS.footwayBufferM, half + 1.0)));
        } else if (t.highway === 'service') {
          footwayLines.push(makeBufferedPolyline(pts, Math.max(EXCLUSIONS.serviceRoadBufferM, half + 1.0)));
        } else {
          // Every other carriageway, including B14/trunk/motorway and non-drivable classes.
          roadLines.push(makeBufferedPolyline(pts, Math.max(EXCLUSIONS.otherRoadBufferM, half + EXCLUSIONS.roadBufferM)));
          roadsideCorridors.push(makeBufferedPolyline(pts, 35.0));
        }
      }
    }

    if (t.railway && RAILWAY_VALUES.has(t.railway)) {
      const pts = w.refs.map(getNodeWorld).filter(Boolean);
      if (pts.length >= 2) {
        const widthHalf = parseLeadingMetres(t.width);
        const half = Number.isFinite(widthHalf) ? Math.max(OSM_RAIL_HALF_WIDTH_M, widthHalf / 2) : OSM_RAIL_HALF_WIDTH_M;
        footwayLines.push(makeBufferedPolyline(pts, half + OSM_RAIL_CLEARANCE_M));
      }
    }

    if (t.natural === 'tree_row') {
      const pts = w.refs.map(getNodeWorld).filter(Boolean);
      if (pts.length >= 2) treeRowWays.push({ id: wid, pts, tags: t });
    }

    if ((t.natural === 'wood' || t.landuse === 'forest') && isClosed) {
      const ring = w.refs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) woodAreas.push({ id: `w${wid}`, outers: [ring], inners: [], tags: t });
    }
  }

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const ch of manifest.chunks) {
    const [ox, , oz] = ch.worldPosition;
    if (ox < minX) minX = ox;
    if (ox + chunkSize > maxX) maxX = ox + chunkSize;
    if (oz < minZ) minZ = oz;
    if (oz + chunkSize > maxZ) maxZ = oz + chunkSize;
  }
  const worldBounds = { minX, maxX, minZ, maxZ };

  relations.sort((a, b) => Number(a.id) - Number(b.id));
  for (const rel of relations) {
    const outerWayIds = rel.members.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => m.ref);
    const innerWayIds = rel.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => m.ref);
    const isWood = rel.tags.natural === 'wood' || rel.tags.landuse === 'forest';
    const outerRings = assembleRings(outerWayIds, ways, {
      allowOutsideClose: isWood,
      getNodeWorld,
      bounds: worldBounds,
    })
      .map((refs) => refs.slice(0, -1).map(getNodeWorld).filter(Boolean))
      .filter((r) => r.length >= 3);
    const innerRings = assembleRings(innerWayIds, ways)
      .map((refs) => refs.slice(0, -1).map(getNodeWorld).filter(Boolean))
      .filter((r) => r.length >= 3);

    if (outerRings.length === 0) continue;
    if (rel.tags.amenity === 'parking') {
      for (const r of outerRings) parkingPolys.push(makeBufferedPolygon(r, EXCLUSIONS.parkingBufferM));
    } else if (rel.tags.natural === 'wood' || rel.tags.landuse === 'forest') {
      woodAreas.push({ id: `r${rel.id}`, outers: outerRings, inners: innerRings, tags: rel.tags });
    }
  }

  // Build spatial grids for fast exclusion & roadside proximity checks across all chunks
  const roadGrid = createBBoxGrid(roadLines, 64);
  const footwayGrid = createBBoxGrid(footwayLines, 64);
  const buildingGrid = createBBoxGrid(buildingPolys, 64);
  const parkingGrid = createBBoxGrid(parkingPolys, 64);
  const roadsideGrid = createBBoxGrid(roadsideCorridors, 64);

  const parkedRadiusSq = EXCLUSIONS.parkedCarRadiusM * EXCLUSIONS.parkedCarRadiusM;
  const fastTravelRadiusSq = EXCLUSIONS.fastTravelRadiusM * EXCLUSIONS.fastTravelRadiusM;

  function isExcluded(x, z) {
    const adx = x - apronCenter[0];
    const adz = z - apronCenter[1];
    if (adx * adx + adz * adz <= apronRadiusSq) return true;

    const sdx = x - spawnPos[0];
    const sdz = z - spawnPos[1];
    const localFwd = sdx * spawnSin + sdz * spawnCos;
    const localRight = -sdx * spawnCos + sdz * spawnSin;
    if (Math.abs(localFwd) <= pullHalfL && Math.abs(localRight) <= pullHalfW) return true;

    for (const [px, pz] of parkedCarSlots) {
      const dx = x - px;
      const dz = z - pz;
      if (dx * dx + dz * dz <= parkedRadiusSq) return true;
    }

    for (const [fx, fz] of FAST_TRAVEL_SEEDS) {
      const dx = x - fx;
      const dz = z - fz;
      if (dx * dx + dz * dz <= fastTravelRadiusSq) return true;
    }

    const rCand = roadGrid(x, z);
    if (rCand) {
      for (const line of rCand) if (isNearPolyline(x, z, line)) return true;
    }
    const fCand = footwayGrid(x, z);
    if (fCand) {
      for (const line of fCand) if (isNearPolyline(x, z, line)) return true;
    }
    const bCand = buildingGrid(x, z);
    if (bCand) {
      for (const poly of bCand) if (isInsideBufferedPolygon(x, z, poly)) return true;
    }
    const pCand = parkingGrid(x, z);
    if (pCand) {
      for (const poly of pCand) if (isInsideBufferedPolygon(x, z, poly)) return true;
    }

    return false;
  }

  function isNearRoadOrTrack35m(x, z) {
    const cand = roadsideGrid(x, z);
    if (!cand) return false;
    for (const line of cand) {
      if (isNearPolyline(x, z, line)) return true;
    }
    return false;
  }

  // 5. Place trees in deterministic priority order:
  //    (1) natural=tree -> (2) natural=tree_row -> (3a) roadside wood (9 m) -> (3b) deep interior wood (13 m)
  const spatial = createSpatialHash(8);
  const primaryTrees = [];
  const woodRoadsideTrees = [];
  const woodInteriorTrees = [];

  const makeTreeRecord = (id, chunkId, x, z, tags, defaultConiferProb, sourceTier) => {
    const kind = classifySpecies(tags, id, defaultConiferProb);
    const height = parseHeight(tags, kind, id);
    const scale = Math.max(0.7, Math.min(1.45, height / 9.5));
    const radiusCm = Math.round(TRUNK_RADIUS_BASE_M * scale * 100);
    const heightDm = Math.round(height * 10);
    const kindBit = kind === 'conifer' ? 1 : 0;
    return {
      id,
      chunkId,
      x: round1(x),
      z: round1(z),
      radiusCm,
      heightDm,
      kindBit,
      sourceTier,
    };
  };

  // Priority 1: OSM natural=tree nodes
  const treeNodeIds = [];
  for (const [nid, n] of nodes.entries()) {
    if (n.tags && n.tags.natural === 'tree') treeNodeIds.push(nid);
  }
  treeNodeIds.sort((a, b) => Number(a) - Number(b));

  for (const nid of treeNodeIds) {
    const n = nodes.get(nid);
    const pt = getNodeWorld(nid);
    if (!pt) continue;
    const [x, z] = pt;
    const ch = chunkForPoint(x, z);
    if (!ch || isExcluded(x, z) || spatial.hasNeighborWithin(x, z, 2.5)) continue;
    spatial.add(x, z);
    primaryTrees.push(makeTreeRecord(`n:${nid}`, ch.id, x, z, n.tags, 0.18, 'osmTree'));
  }

  // Priority 2: OSM natural=tree_row ways
  const ROW_STEP_M = 8.0;
  for (const row of treeRowWays) {
    let idx = 0;
    let carry = 0;
    for (let i = 1; i < row.pts.length; i++) {
      const [ax, az] = row.pts[i - 1];
      const [bx, bz] = row.pts[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.5) continue;
      let d = i === 1 ? 0 : Math.max(0, ROW_STEP_M - carry);
      while (d <= len) {
        const t = d / len;
        const x = ax + (bx - ax) * t;
        const z = az + (bz - az) * t;
        const ch = chunkForPoint(x, z);
        if (ch && !isExcluded(x, z) && !spatial.hasNeighborWithin(x, z, 4.0)) {
          spatial.add(x, z);
          primaryTrees.push(makeTreeRecord(`r:${row.id}:${idx}`, ch.id, x, z, row.tags, 0.25, 'osmTreeRow'));
        }
        idx++;
        d += ROW_STEP_M;
      }
      carry = len - (d - ROW_STEP_M);
    }
  }

  // Priority 3: Adaptive deterministic wood/forest fill (9 m near roads/tracks, 13 m interior)
  function fillWoodGrid(cellM, jitterM, minSpacingM, requireRoadside, targetArr, prefix) {
    for (const area of woodAreas) {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (const r of area.outers) {
        const b = ringBBox(r);
        if (b.minX < minX) minX = b.minX;
        if (b.minZ < minZ) minZ = b.minZ;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.maxZ > maxZ) maxZ = b.maxZ;
      }
      const gx0 = Math.floor(minX / cellM);
      const gx1 = Math.ceil(maxX / cellM);
      const gz0 = Math.floor(minZ / cellM);
      const gz1 = Math.ceil(maxZ / cellM);

      let localIdx = 0;
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const jx = (hashToUnit(`${prefix}x:${gx}:${gz}`) - 0.5) * 2 * jitterM;
          const jz = (hashToUnit(`${prefix}z:${gx}:${gz}`) - 0.5) * 2 * jitterM;
          const x = (gx + 0.5) * cellM + jx;
          const z = (gz + 0.5) * cellM + jz;

          const ch = chunkForPoint(x, z);
          if (!ch) continue;

          const nearRoad = isNearRoadOrTrack35m(x, z);
          if (requireRoadside && !nearRoad) continue;
          if (!requireRoadside && nearRoad) continue;

          let inOuter = false;
          for (const r of area.outers) {
            if (pointInRing(x, z, r)) {
              inOuter = true;
              break;
            }
          }
          if (!inOuter) continue;

          let inInner = false;
          for (const r of area.inners) {
            if (pointInRing(x, z, r)) {
              inInner = true;
              break;
            }
          }
          if (inInner) continue;

          if (isExcluded(x, z)) continue;
          if (spatial.hasNeighborWithin(x, z, minSpacingM)) continue;

          spatial.add(x, z);
          targetArr.push(makeTreeRecord(`${prefix}:${area.id}:${localIdx}`, ch.id, x, z, area.tags, 0.55, 'woodFill'));
          localIdx++;
        }
      }
    }
  }

  fillWoodGrid(9.0, 3.0, 5.5, true, woodRoadsideTrees, 'wr');
  fillWoodGrid(13.0, 4.0, 8.0, false, woodInteriorTrees, 'wi');

  // New eastern border: a deterministic wood edge inside the guard rail so the
  // B14 corridor reads as forest/border rather than an open cut through the map.
  const borderTrees = [];
  {
    const stripNear = maxX - 19;
    const stripFar = maxX - 7;
    const step = 7.0;
    const gx0 = Math.ceil(stripNear / step);
    const gx1 = Math.floor(stripFar / step);
    const gz0 = Math.floor(minZ / step);
    const gz1 = Math.floor(maxZ / step);
    let idx = 0;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const x = (gx + 0.5) * step + (hashToUnit(`wbx:${gx}:${gz}`) - 0.5) * 4.4;
        const z = (gz + 0.5) * step + (hashToUnit(`wbz:${gx}:${gz}`) - 0.5) * 4.4;
        if (x < stripNear || x > stripFar) continue;
        const ch = chunkForPoint(x, z);
        if (!ch || isExcluded(x, z) || spatial.hasNeighborWithin(x, z, 4.5)) continue;
        spatial.add(x, z);
        borderTrees.push(makeTreeRecord(`wb:${idx}`, ch.id, x, z, {}, 0.18, 'woodFill'));
        idx++;
      }
    }
  }

  // 6. Enforce per-chunk cap (<= 240/chunk) preserving primary trees, then blended roadside/interior wood
  const sortedChunkIds = manifest.chunks.map((c) => c.id).sort();
  const byChunk = new Map(sortedChunkIds.map((cid) => [cid, []]));

  const addWithChunkCap = (list, keyFn) => {
    const ordered = [...list].sort(
      (a, b) => keyFn(a) - keyFn(b) || a.id.localeCompare(b.id),
    );
    for (const t of ordered) {
      const bucket = byChunk.get(t.chunkId);
      if (bucket.length < MAX_TREES_PER_CHUNK) {
        bucket.push(t);
      }
    }
  };

  addWithChunkCap(primaryTrees, (a) => hashToUnit(`cap:${a.id}`));
  // Blend roadside (wr, ~1.5x retention), border wood edge (wb) and deep interior (wi)
  addWithChunkCap(
    [...woodRoadsideTrees, ...woodInteriorTrees, ...borderTrees],
    (a) => hashToUnit(`cap:${a.id}`) * (a.id.startsWith('wb:') ? 0.35 : a.id.startsWith('wr:') ? 0.65 : 1.0),
  );

  // 7. Enforce global MAX_TREES (<= 5500) by deterministically thinning woodFill trees
  const keptPrimary = [];
  const keptWood = [];
  for (const cid of sortedChunkIds) {
    for (const t of byChunk.get(cid)) {
      if (t.sourceTier === 'woodFill') keptWood.push(t);
      else keptPrimary.push(t);
    }
  }

  const woodBudget = Math.max(0, MAX_TREES - keptPrimary.length);
  let finalWood = keptWood;
  if (keptWood.length > woodBudget) {
    // Weighted uniform thinning: roadside wood ~1.5x denser than deep interior, zero bald interior patches
    finalWood = [...keptWood]
      .sort((a, b) => {
        const scoreA = hashToUnit(`keep:${a.id}`) * (a.id.startsWith('wb:') ? 0.35 : a.id.startsWith('wr:') ? 0.65 : 1.0);
        const scoreB = hashToUnit(`keep:${b.id}`) * (b.id.startsWith('wb:') ? 0.35 : b.id.startsWith('wr:') ? 0.65 : 1.0);
        return scoreA - scoreB || a.id.localeCompare(b.id);
      })
      .slice(0, woodBudget);
  }

  const allTrees = [...keptPrimary, ...finalWood];

  // Group into compact tuple arrays per chunk, deterministically shuffled so
  // mobile stride-4 thinning (first Math.ceil(n / 2) elements) is spatially uniform!
  const chunkRecs = new Map(sortedChunkIds.map((cid) => [cid, []]));
  let osmTreeCount = 0;
  let osmTreeRowCount = 0;
  let woodFillCount = 0;
  let broadleafCount = 0;
  let coniferCount = 0;

  for (const t of allTrees) {
    chunkRecs.get(t.chunkId).push(t);
    if (t.sourceTier === 'osmTree') osmTreeCount++;
    else if (t.sourceTier === 'osmTreeRow') osmTreeRowCount++;
    else woodFillCount++;
    if (t.kindBit === 1) coniferCount++;
    else broadleafCount++;
  }

  const chunksOut = {};
  let maxPerChunk = 0;
  for (const cid of sortedChunkIds) {
    const list = chunkRecs.get(cid);
    list.sort(
      (a, b) => hashToUnit(`order:${a.id}`) - hashToUnit(`order:${b.id}`) || a.id.localeCompare(b.id),
    );
    if (list.length > maxPerChunk) maxPerChunk = list.length;
    chunksOut[cid] = list.map((t) => [t.x, t.z, t.radiusCm, t.heightDm, t.kindBit]);
  }

  const output = {
    schema: VEGETATION_SCHEMA,
    attribution: '© OpenStreetMap contributors',
    license: 'ODbL 1.0',
    sourceSha256: actualSha,
    trunkRadiusBaseM: TRUNK_RADIUS_BASE_M,
    tupleFields: ['x', 'z', 'radiusCm', 'heightDm', 'kindBit'],
    kindValues: ['broadleaf', 'conifer'],
    stats: {
      total: allTrees.length,
      osmTree: osmTreeCount,
      osmTreeRow: osmTreeRowCount,
      woodFill: woodFillCount,
      broadleaf: broadleafCount,
      conifer: coniferCount,
      chunksWithTrees: sortedChunkIds.filter((cid) => chunksOut[cid].length > 0).length,
      maxPerChunk,
    },
    chunks: chunksOut,
  };

  const json = JSON.stringify(output);
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > MAX_VEGETATION_BYTES) {
    throw new Error(`vegetation.json exceeds ${MAX_VEGETATION_BYTES / 1024} KiB budget (${bytes} bytes)`);
  }

  if (write) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, json, 'utf8');
  }
  return { output, json, bytes };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  let osmXmlPath;
  let campusDir = CAMPUS_DIR;
  let roadsJsonPath = ROADS_JSON_PATH;
  let outputPath = DEFAULT_OUTPUT_PATH;
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--osm' && process.argv[i + 1]) osmXmlPath = process.argv[++i];
    else if (process.argv[i] === '--campus' && process.argv[i + 1]) campusDir = path.resolve(process.argv[++i]);
    else if (process.argv[i] === '--roads' && process.argv[i + 1]) roadsJsonPath = path.resolve(process.argv[++i]);
    else if (process.argv[i] === '--out' && process.argv[i + 1]) outputPath = path.resolve(process.argv[++i]);
  }
  const { output, bytes } = buildVegetation({ osmXmlPath, campusDir, roadsJsonPath, outputPath, write: true });
  console.log(
    `Built ${path.relative(ROOT_DIR, outputPath)} (${(bytes / 1024).toFixed(1)} KiB): ` +
      `${output.stats.total} trees (osm=${output.stats.osmTree}, row=${output.stats.osmTreeRow}, ` +
      `wood=${output.stats.woodFill}; broadleaf=${output.stats.broadleaf}, conifer=${output.stats.conifer}; ` +
      `maxPerChunk=${output.stats.maxPerChunk}) across ${output.stats.chunksWithTrees}/${Object.keys(output.chunks).length} chunks.`,
  );
}
