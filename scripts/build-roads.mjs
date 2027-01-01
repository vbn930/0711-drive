/**
 * Deterministically builds `assets/world/roads.json` (schema `campus-roads/0.1`)
 * from the pinned v0.3 OSM raw XML extract and the campus terrain pack.
 *
 * Includes:
 *   - Paved vehicular roads (`surface: 'road'`) and forest tracks / wide forest paths (`surface: 'gravel'`)
 *   - Closed `amenity=parking` polygons (`parkingAreas`)
 *   - World-edge road exit barriers 4 m inside the west/north/south edges and at
 *     the east guard rail (`edgeBarriers`)
 * Excludes:
 *   - `steps`, `footway`, `pedestrian`, `trunk`/`trunk_link`, `motorway`/`motorway_link`
 *   - `indoor=yes`, `access=private`/`no`, subterranean `layer < 0` tunnels (retaining surface `tunnel=building_passage`)
 *   - `bridge=yes` ways whose bare-earth DGM1 drop exceeds 1.5 m
 *
 * Enforces <= 260 KiB size limit (plan Risk R3).
 */
import fs from 'node:fs';
import {readSourceTerrain} from './world/source-terrain.mjs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BLOCKING } from '../src/contracts/world.ts';
import { WORLD_ORIGIN_UTM } from '../src/world/worldBounds.ts';
import { decodeHeightsPackI16 } from '../src/world3d/heightsCodec.ts';
import { osmCachePath } from './world/osm-cache.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_JSON_PATH = path.join(ROOT_DIR, 'data', 'osm', 'SOURCE.json');
const CAMPUS_DIR = path.join(ROOT_DIR, 'assets', 'world', 'campus');
const DEFAULT_OUTPUT_PATH = path.join(ROOT_DIR, 'assets', 'world', 'roads.json');
const LOCAL_OSM_XML = path.join(ROOT_DIR, 'data', 'osm', 'campus-raw.osm.xml');

export const MAX_ROADS_BYTES = 260 * 1024;
export const ROADS_SCHEMA = 'campus-roads/0.1';
const BRIDGE_DROP_LIMIT_M = 1.5;
const EDGE_BARRIER_INSET_M = 4.0;
const SIMPLIFY_EPS_M = 0.2;

const [REGION_ORIGIN_UTM_E, REGION_ORIGIN_UTM_N] = WORLD_ORIGIN_UTM;

function round2(v) {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function round1(v) {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function resolveOsmXmlPath(explicitPath) {
  const candidates = [explicitPath, process.env.OSM_RAW_XML, LOCAL_OSM_XML, osmCachePath()].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Raw OSM XML not found. Checked:\n${candidates.join('\n')}`);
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
    nodes.set(idM[1], { lat: Number(latM[1]), lon: Number(lonM[1]) });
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
    if (tags.amenity !== 'parking' && tags.natural !== 'wood' && tags.landuse !== 'forest') {
      continue;
    }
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

function loadHeightsSampler(campusDir, manifest) {
  const pack = manifest.heightsPack;
  // Bridge classification must remain based on unmodified bare-earth DGM1,
  // not the later gameplay road-bed result (which would introduce a cycle).
  const buf=readSourceTerrain(manifest);
  const chunkSize = manifest.chunkSize;
  const gw = pack.gridWidth;
  const gh = pack.gridHeight;
  const spacing = pack.spacing;
  const scale = pack.scale;
  const offset = pack.offset;
  const grids = decodeHeightsPackI16(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    { ...pack, encoding: 'int16-le' },
    manifest.chunks,
    { skipDigestCheck: true },
  );

  const byOrigin = new Map();
  for (const ch of manifest.chunks) {
    const view = grids.get(ch.id);
    if (!view) continue;
    const ox = Math.round(ch.worldPosition[0]);
    const oz = Math.round(ch.worldPosition[2]);
    byOrigin.set(`${ox},${oz}`, { ox, oz, view });
  }

  return function heightAt(x, z) {
    const ox = Math.floor(x / chunkSize) * chunkSize;
    const oz = Math.floor(z / chunkSize) * chunkSize;
    const cell = byOrigin.get(`${ox},${oz}`);
    if (!cell) return null;
    const gx = Math.max(0, Math.min(gw - 1.0001, (x - ox) / spacing));
    const gz = Math.max(0, Math.min(gh - 1.0001, (z - oz) / spacing));
    const c0 = Math.floor(gx);
    const r0 = Math.floor(gz);
    const fc = gx - c0;
    const fr = gz - r0;
    const v = cell.view;
    const h00 = v[r0 * gw + c0] * scale + offset;
    const h10 = v[r0 * gw + c0 + 1] * scale + offset;
    const h01 = v[(r0 + 1) * gw + c0] * scale + offset;
    const h11 = v[(r0 + 1) * gw + c0 + 1] * scale + offset;
    return (h00 * (1 - fc) + h10 * fc) * (1 - fr) + (h01 * (1 - fc) + h11 * fc) * fr;
  };
}

/**
 * Clip a 2D segment against an axis-aligned rectangle [minX, maxX] x [minZ, maxZ]
 * using Liang-Barsky. Returns { clipped: [[x0,z0],[x1,z1]], crossings: [{x,z,nx,nz}] } or null.
 */
function clipSegmentRect(ax, az, bx, bz, minX, maxX, minZ, maxZ) {
  const dx = bx - ax;
  const dz = bz - az;
  let t0 = 0;
  let t1 = 1;
  let enterEdge = null;
  let exitEdge = null;

  const edges = [
    [-dx, ax - minX, -1, 0], // west
    [dx, maxX - ax, 1, 0],   // east
    [-dz, az - minZ, 0, -1], // north
    [dz, maxZ - az, 0, 1],   // south
  ];

  for (const [p, q, nx, nz] of edges) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) {
        t0 = r;
        enterEdge = [nx, nz];
      }
    } else {
      if (r < t0) return null;
      if (r < t1) {
        t1 = r;
        exitEdge = [nx, nz];
      }
    }
  }

  const p0 = [ax + dx * t0, az + dz * t0];
  const p1 = [ax + dx * t1, az + dz * t1];
  const crossings = [];
  if (enterEdge && t0 > 1e-6) {
    crossings.push({ x: p0[0], z: p0[1], nx: enterEdge[0], nz: enterEdge[1] });
  }
  if (exitEdge && t1 < 1 - 1e-6) {
    crossings.push({ x: p1[0], z: p1[1], nx: exitEdge[0], nz: exitEdge[1] });
  }
  return { p0, p1, crossings };
}

/** Clip an open/closed polyline to the world rectangle into 0..N sub-polylines + edge crossings. */
function clipPolylineToRect(pts, minX, maxX, minZ, maxZ) {
  const chains = [];
  const crossings = [];
  let current = null;

  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const res = clipSegmentRect(ax, az, bx, bz, minX, maxX, minZ, maxZ);
    if (!res) {
      if (current && current.length >= 2) chains.push(current);
      current = null;
      continue;
    }
    for (const cr of res.crossings) crossings.push(cr);
    if (!current) {
      current = [res.p0, res.p1];
    } else {
      const last = current[current.length - 1];
      if (Math.hypot(last[0] - res.p0[0], last[1] - res.p0[1]) < 0.05) {
        current.push(res.p1);
      } else {
        if (current.length >= 2) chains.push(current);
        current = [res.p0, res.p1];
      }
    }
  }
  if (current && current.length >= 2) chains.push(current);
  return { chains, crossings };
}

/** Ramer-Douglas-Peucker simplification to keep roads.json compact without losing shape. */
function simplifyRDP(pts, eps) {
  if (pts.length <= 2) return pts;
  const [ax, az] = pts[0];
  const [bx, bz] = pts[pts.length - 1];
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);

  let maxDist = -1;
  let splitIdx = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, pz] = pts[i];
    const d =
      len < 1e-9
        ? Math.hypot(px - ax, pz - az)
        : Math.abs((px - ax) * dz - (pz - az) * dx) / len;
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }

  if (maxDist > eps && splitIdx > 0) {
    const left = simplifyRDP(pts.slice(0, splitIdx + 1), eps);
    const right = simplifyRDP(pts.slice(splitIdx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[pts.length - 1]];
}

function parseWidthHalfM(tags, defaultHalfM) {
  if (tags.width) {
    const m = /^(\d+(?:\.\d+)?)/.exec(tags.width.trim());
    if (m) {
      const w = Number(m[1]);
      if (Number.isFinite(w) && w >= 1.5 && w <= 14.0) {
        return round2(w * 0.5);
      }
    }
  }
  return defaultHalfM;
}

const PAVED_SURFACES = new Set([
  'asphalt',
  'paved',
  'concrete',
  'concrete:plates',
  'paving_stones',
  'sett',
  'cobblestone',
]);

const GRAVEL_SURFACES = new Set([
  'fine_gravel',
  'compacted',
  'gravel',
  'pebblestone',
  'dirt',
  'earth',
  'ground',
  'mud',
  'unpaved',
  'woodchips',
]);

const DEFAULT_HALF_WIDTH = {
  secondary: 4.0,
  tertiary: 4.0,
  unclassified: 3.5,
  residential: 3.0,
  living_street: 3.0,
  service: 2.25,
  track: 1.75,
  path: 1.0,
};

function classifyWay(tags, inWoodland) {
  const hw = tags.highway;
  if (!hw) return null;
  if (
    hw === 'steps' ||
    hw === 'footway' ||
    hw === 'pedestrian' ||
    hw === 'cycleway' ||
    hw === 'trunk' ||
    hw === 'trunk_link' ||
    hw === 'motorway' ||
    hw === 'motorway_link' ||
    hw === 'construction' ||
    hw === 'proposed'
  ) {
    return null;
  }
  if (tags.indoor === 'yes') return null;
  if (tags.access === 'private' || tags.access === 'no') return null;
  const isBuildingPassage = tags.tunnel === 'building_passage';
  const layerNum = tags.layer ? Number(tags.layer) : 0;
  if (!isBuildingPassage && Number.isFinite(layerNum) && layerNum < 0) return null;
  if (!isBuildingPassage && tags.tunnel === 'yes') return null;

  if (hw === 'secondary' || hw === 'tertiary' || hw === 'unclassified' || hw === 'residential' || hw === 'living_street') {
    return {
      surface: 'road',
      halfWidth: parseWidthHalfM(tags, DEFAULT_HALF_WIDTH[hw]),
    };
  }

  if (hw === 'service') {
    // Keep campus service roads; skip tiny private driveways/parking_aisles only if tagged private (handled above)
    const isUnpaved = GRAVEL_SURFACES.has(tags.surface || '');
    return {
      surface: isUnpaved ? 'gravel' : 'road',
      halfWidth: parseWidthHalfM(tags, DEFAULT_HALF_WIDTH.service),
    };
  }

  if (hw === 'track') {
    const isPaved = tags.tracktype === 'grade1' || PAVED_SURFACES.has(tags.surface || '');
    return {
      surface: isPaved ? 'road' : 'gravel',
      halfWidth: parseWidthHalfM(tags, DEFAULT_HALF_WIDTH.track),
    };
  }

  if (hw === 'path') {
    // Include forest paths (inside woodland or explicitly gravel/wide); keep narrow lawn paths on TrueDOP20
    const explicitWidth = tags.width ? Number(/^(\d+(?:\.\d+)?)/.exec(tags.width.trim())?.[1] ?? NaN) : NaN;
    const wideEnough = Number.isFinite(explicitWidth) && explicitWidth >= 1.5;
    const gravelSurface = GRAVEL_SURFACES.has(tags.surface || '');
    if (!inWoodland && !wideEnough && !gravelSurface) return null;
    if (tags.sac_scale || tags.informal === 'yes') return null;
    return {
      surface: PAVED_SURFACES.has(tags.surface || '') ? 'road' : 'gravel',
      halfWidth: parseWidthHalfM(tags, DEFAULT_HALF_WIDTH.path),
    };
  }

  return null;
}

export function buildRoads({ osmXmlPath, campusDir = CAMPUS_DIR, outputPath = DEFAULT_OUTPUT_PATH, write = true } = {}) {
  const STEEP_GROUND = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'world', 'steep-ground.json'), 'utf8'));
  const sourceMeta = JSON.parse(fs.readFileSync(SOURCE_JSON_PATH, 'utf8'));
  const resolvedOsmPath = resolveOsmXmlPath(osmXmlPath);
  const rawXmlBuffer = fs.readFileSync(resolvedOsmPath);
  const actualSha = crypto.createHash('sha256').update(rawXmlBuffer).digest('hex').toUpperCase();
  const expectedSha = String(sourceMeta.rawXmlSha256).toUpperCase();
  if (actualSha !== STEEP_GROUND.osmSha256.toUpperCase()) throw new Error('STEEPROADS closure metadata requires the pinned OSM source');
  if (actualSha !== expectedSha) {
    throw new Error(`OSM XML SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(campusDir, 'manifest.json'), 'utf8'));
  const chunkSize = manifest.chunkSize;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const ch of manifest.chunks) {
    const [ox, , oz] = ch.worldPosition;
    if (ox < minX) minX = ox;
    if (ox + chunkSize > maxX) maxX = ox + chunkSize;
    if (oz < minZ) minZ = oz;
    if (oz + chunkSize > maxZ) maxZ = oz + chunkSize;
  }

  // The eastern guard rail beam is 0.10 m thick; its inner (west) face sits on the
  // exact perimeter stop plane so a stopped car body touches the visible rail.
  const EAST_RAIL_HALF_THICKNESS_M = 0.05;
  const EAST_RAIL_INNER_X = maxX - BLOCKING.perimeterInsetM;
  const EAST_RAIL_CENTER_X = round2(EAST_RAIL_INNER_X + EAST_RAIL_HALF_THICKNESS_M);
  // Road-end barrier collision plane sits 0.06 m in front of the rail face; its
  // 0.12 m deep beam then touches the rail while the car body stays <= 0.15 m away.
  const EAST_BARRIER_X = round2(EAST_RAIL_INNER_X - 0.06);

  const heightAt = loadHeightsSampler(campusDir, manifest);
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

  // Collect woodland polygons first so we can identify forest paths accurately
  const woodOuters = [];
  const sortedWayIds = [...ways.keys()].sort((a, b) => Number(a) - Number(b));
  for (const wid of sortedWayIds) {
    const w = ways.get(wid);
    const t = w.tags;
    const isClosed = w.refs.length >= 4 && w.refs[0] === w.refs[w.refs.length - 1];
    if ((t.natural === 'wood' || t.landuse === 'forest') && isClosed) {
      const ring = w.refs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) woodOuters.push(ring);
    }
  }
  const worldBounds = { minX, maxX, minZ, maxZ };
  relations.sort((a, b) => Number(a.id) - Number(b.id));
  for (const rel of relations) {
    if (rel.tags.natural !== 'wood' && rel.tags.landuse !== 'forest') continue;
    const outerWayIds = rel.members.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => m.ref);
    for (const rRefs of assembleRings(outerWayIds, ways, {
      allowOutsideClose: true,
      getNodeWorld,
      bounds: worldBounds,
    })) {
      const ring = rRefs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) woodOuters.push(ring);
    }
  }
  const woodBoxes = woodOuters.map((ring) => {
    let bMinX = Infinity, bMaxX = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
    for (const [x, z] of ring) {
      if (x < bMinX) bMinX = x;
      if (x > bMaxX) bMaxX = x;
      if (z < bMinZ) bMinZ = z;
      if (z > bMaxZ) bMaxZ = z;
    }
    return { ring, bMinX, bMaxX, bMinZ, bMaxZ };
  });
  const isInWoodland = (x, z) => {
    for (const w of woodBoxes) {
      if (x < w.bMinX || x > w.bMaxX || z < w.bMinZ || z > w.bMaxZ) continue;
      if (pointInRing(x, z, w.ring)) return true;
    }
    return false;
  };

  // Extract roads, parking areas, and edge barriers
  const roads = [];
  const roadSources = [];
  const rawBarriers = [];
  const portalBarriers = [];
  const parkingAreas = [];
  const skippedBridges = [];

  for (const wid of sortedWayIds) {
    const w = ways.get(wid);
    const t = w.tags;
    const isClosedWay = w.refs.length >= 4 && w.refs[0] === w.refs[w.refs.length - 1];

    // Parking lot polygons
    if (t.amenity === 'parking' && isClosedWay) {
      const ring = w.refs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) {
        const insideAny = ring.some(([x, z]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ);
        if (insideAny) {
          const simp = simplifyRDP([...ring, ring[0]], 0.25).slice(0, -1);
          if (simp.length >= 3) {
            const flat = [];
            for (const [x, z] of simp) flat.push(round1(x), round1(z));
            parkingAreas.push(flat);
          }
        }
      }
    }

    if (!t.highway) continue;
    const pts = w.refs.map(getNodeWorld).filter(Boolean);
    if (pts.length < 2) continue;

    // Quick world bbox overlap check
    let wMinX = Infinity, wMaxX = -Infinity, wMinZ = Infinity, wMaxZ = -Infinity;
    for (const [x, z] of pts) {
      if (x < wMinX) wMinX = x;
      if (x > wMaxX) wMaxX = x;
      if (z < wMinZ) wMinZ = z;
      if (z > wMaxZ) wMaxZ = z;
    }
    if (wMaxX < minX || wMinX > maxX || wMaxZ < minZ || wMinZ > maxZ) continue;

    const midPt = pts[Math.floor(pts.length / 2)];
    const cls = classifyWay(t, t.highway === 'path' ? isInWoodland(midPt[0], midPt[1]) : false);
    if (!cls) continue;

    // Exclude bridge=yes ways where bare-earth DGM1 drops > 1.5 m (plan §4.2)
    if (t.bridge === 'yes') {
      const hs = pts.map(([x, z]) => heightAt(x, z)).filter((h) => h !== null);
      if (hs.length >= 2) {
        const endMean = (hs[0] + hs[hs.length - 1]) * 0.5;
        const drop = endMean - Math.min(...hs);
        if (drop > BRIDGE_DROP_LIMIT_M) {
          skippedBridges.push({ wayId: wid, name: t.name || '', highway: t.highway, dropM: round2(drop) });
          continue;
        }
      }
    }

    const { chains, crossings } = clipPolylineToRect(pts, minX, maxX, minZ, maxZ);
    for (const cr of crossings) {
      // 4 m inside other edges; the east edge barrier stands at the guard rail.
      const onEastEdge = cr.nx > 0.99;
      const bx = onEastEdge ? EAST_BARRIER_X : round2(cr.x - cr.nx * EDGE_BARRIER_INSET_M);
      const bz = round2(cr.z - (onEastEdge ? 0 : cr.nz * EDGE_BARRIER_INSET_M));
      rawBarriers.push({
        x: bx,
        z: bz,
        nx: cr.nx,
        nz: cr.nz,
        width: round2(cls.halfWidth * 2),
      });
    }

    for (const chain of chains) {
      const isClosed =
        isClosedWay &&
        chains.length === 1 &&
        crossings.length === 0 &&
        Math.hypot(chain[0][0] - chain[chain.length - 1][0], chain[0][1] - chain[chain.length - 1][1]) < 0.05;
      const simplified = simplifyRDP(chain, SIMPLIFY_EPS_M);
      const outPts = isClosed ? simplified.slice(0, -1) : simplified;
      if (outPts.length < (isClosed ? 3 : 2)) continue;
      // Skip degenerate sub-metre clipped stubs
      let totalLen = 0;
      for (let i = 1; i < simplified.length; i++) {
        totalLen += Math.hypot(simplified[i][0] - simplified[i - 1][0], simplified[i][1] - simplified[i - 1][1]);
      }
      if (totalLen < 1.0) continue;

      const rounded = outPts.map(([x, z]) => [round1(x), round1(z)]);
      // The pinned OSM subterranean tunnel is intentionally absent from the
      // modeled terrain. Close only its two source-confirmed surface approaches
      // before steep bare-earth portal walls. This is a gameplay-boundary cut,
      // not a claim about the tunnel deck's physical elevation.
      const closure = STEEP_GROUND.closures.find(c => c.wayId === String(wid));
      if (closure) {
        const ri = roads.length, idx = closure.endpoint === 'start' ? 0 : rounded.length - 1;
        const adjacent = closure.endpoint === 'start' ? 1 : idx - 1;
        const tunnel = ways.get(closure.tunnelWayId) ?? ways.get(Number(closure.tunnelWayId));
        const portalRef = closure.endpoint === 'start' ? w.refs[0] : w.refs.at(-1);
        if (ri !== closure.road || JSON.stringify(rounded[idx]) !== JSON.stringify(closure.original) || !tunnel?.refs.includes(portalRef) || tunnel.tags.tunnel !== 'yes' || !(Number(tunnel.tags.layer) < 0)) {
          throw new Error(`STEEPROADS pinned tunnel endpoint mismatch on OSM way ${wid}`);
        }
        const dx = rounded[idx][0] - rounded[adjacent][0], dz = rounded[idx][1] - rounded[adjacent][1], len = Math.hypot(dx, dz);
        rounded[idx] = closure.inset;
        portalBarriers.push({x: closure.inset[0], z: closure.inset[1], nx: dx/len, nz: dz/len, width: round2(cls.halfWidth*2 + 1.3), kind: 'unmodeled-tunnel'});
      }
      roads.push({
        points: rounded,
        halfWidth: cls.halfWidth,
        closed: isClosed,
        name: t.name || '',
        surface: cls.surface,
      });
      const info = { wayId: String(wid), highway: String(t.highway) };
      for (const key of ['service', 'incline', 'width', 'surface', 'smoothness', 'bridge', 'tunnel', 'layer', 'name', 'motor_vehicle', 'vehicle']) {
        if (t[key] !== undefined) info[key] = String(t[key]);
      }
      roadSources.push(info);
    }
  }

  // Also extract parking multipolygon relations
  for (const rel of relations) {
    if (rel.tags.amenity !== 'parking') continue;
    const outerWayIds = rel.members.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => m.ref);
    for (const rRefs of assembleRings(outerWayIds, ways)) {
      const ring = rRefs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length < 3) continue;
      if (!ring.some(([x, z]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ)) continue;
      const simp = simplifyRDP([...ring, ring[0]], 0.25).slice(0, -1);
      if (simp.length >= 3) {
        const flat = [];
        for (const [x, z] of simp) flat.push(round1(x), round1(z));
        parkingAreas.push(flat);
      }
    }
  }

  // Deduplicate edge barriers within 6 m on the same edge (keeping widest)
  rawBarriers.sort((a, b) => a.nx - b.nx || a.nz - b.nz || a.x - b.x || a.z - b.z || b.width - a.width);
  const edgeBarriers = [];
  for (const b of rawBarriers) {
    const dup = edgeBarriers.find(
      (e) => e.nx === b.nx && e.nz === b.nz && Math.hypot(e.x - b.x, e.z - b.z) < 6.0,
    );
    if (dup) {
      if (b.width > dup.width) dup.width = b.width;
    } else {
      edgeBarriers.push(b);
    }
  }

  if (portalBarriers.length !== STEEP_GROUND.closures.length) throw new Error("STEEPROADS missing pinned portal closures");
  edgeBarriers.push(...portalBarriers);

  // Continuous border guard rail whose inner face is the physical east stop; the
  // red-white road-end barriers stand on it at road crossings.
  const railX = EAST_RAIL_CENTER_X;
  const guardRails = [
    {
      points: [
        [railX, round2(minZ + 1)],
        [railX, round2(maxZ - 1)],
      ],
    },
  ];
  const output = {
    schema: ROADS_SCHEMA,
    attribution: '© OpenStreetMap contributors',
    license: 'ODbL 1.0',
    sourceSha256: actualSha,
    roads,
    parkingAreas,
    edgeBarriers,
    guardRails,
  };

  const json = JSON.stringify(output) + '\n';
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > MAX_ROADS_BYTES) {
    throw new Error(`roads.json exceeds ${MAX_ROADS_BYTES / 1024} KiB budget (${bytes} bytes)`);
  }

  if (write) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, json, 'utf8');
  }

  const stats = {
    bytes,
    roadCount: roads.length,
    pavedCount: roads.filter((r) => r.surface === 'road').length,
    gravelCount: roads.filter((r) => r.surface === 'gravel').length,
    parkingAreaCount: parkingAreas.length,
    edgeBarrierCount: edgeBarriers.length,
    guardRailSpanCount: guardRails.length,
    skippedBridges,
    roadSources,
  };
  return { output, json, bytes, stats, roadSources };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  let osmXmlPath;
  let campusDir = CAMPUS_DIR;
  let outputPath = DEFAULT_OUTPUT_PATH;
  const check = process.argv.includes('--check');
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--osm' && process.argv[i + 1]) osmXmlPath = process.argv[++i];
    else if (process.argv[i] === '--campus' && process.argv[i + 1]) campusDir = path.resolve(process.argv[++i]);
    else if (process.argv[i] === '--out' && process.argv[i + 1]) outputPath = path.resolve(process.argv[++i]);
  }
  const { stats, json } = buildRoads({ osmXmlPath, campusDir, outputPath, write: !check });
  if (check && fs.readFileSync(outputPath, 'utf8') !== json) throw new Error('Roads differ from deterministic regeneration');
  console.log(
    `${check ? 'Checked' : 'Built'} ${path.relative(ROOT_DIR, outputPath)} (${(stats.bytes / 1024).toFixed(1)} KiB): ` +
      `${stats.roadCount} roads (paved=${stats.pavedCount}, gravel=${stats.gravelCount}), ` +
      `${stats.parkingAreaCount} parking areas, ${stats.edgeBarrierCount} edge barriers, ` +
      `skippedBridges=${JSON.stringify(stats.skippedBridges)}`,
  );
}
