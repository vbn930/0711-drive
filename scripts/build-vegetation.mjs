import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_JSON_PATH = path.join(ROOT_DIR, 'data', 'osm', 'SOURCE.json');
const MANIFEST_PATH = path.join(ROOT_DIR, 'experiments', 'campus', 'fixtures', 'pilot', 'manifest.json');
const ROUTE_PATH = path.join(ROOT_DIR, 'experiments', 'campus', 'fixtures', 'pilot', 'route.json');
const CAMPUS_MAP_PATH = path.join(ROOT_DIR, 'src', 'data', 'campus-map.json');
const DEFAULT_OUTPUT_PATH = path.join(ROOT_DIR, 'assets', 'world', 'vegetation.json');

const OSM_CANDIDATE_PATHS = [
  path.join(ROOT_DIR, 'data', 'osm', 'campus-raw.osm.xml'),
  path.resolve(ROOT_DIR, '..', 'v0.2-drive', 'data', 'osm', 'campus-raw.osm.xml'),
  path.resolve(ROOT_DIR, '..', 'solo-drive', 'data', 'osm', 'campus-raw.osm.xml'),
];

export const MAX_TREES = 3000;
export const TRUNK_RADIUS_BASE_M = 0.35;
export const EXCLUSIONS = {
  roadBufferM: 2.5,
  buildingBufferM: 2.0,
  parkingBufferM: 1.0,
  footwayBufferM: 1.5,
  serviceRoadBufferM: 2.5,
  otherRoadBufferM: 4.5,
  parkedCarRadiusM: 6.0,
  fastTravelRadiusM: 8.0,
};

/** Fast travel seeds from docs/v0.2-plan.md §3 (world x, z). */
export const FAST_TRAVEL_SEEDS = [
  [-185, -45],
  [-296, -116],
  [-119, -137],
  [-447, -245],
  [-285, -188],
  [-600.1, -74.3],
  [9, -260],
  [-454.4, -231.5],
];

const REGION_ORIGIN_UTM_E = 508000.0;
const REGION_ORIGIN_UTM_N = 5399000.0;

/**
 * Exact WGS84 -> EPSG:25832 (UTM Zone 32N) -> campus-tile/0.1 world coordinates.
 * x = E - 508000 (east), z = 5399000 - N (south).
 */
export function latLonToWorld(latDeg, lonDeg) {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const lon0 = (9.0 * Math.PI) / 180; // UTM Zone 32N central meridian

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

/** Deterministic 32-bit FNV-1a hash -> [0, 1). */
function hashToUnit(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

function resolveOsmXmlPath(explicitPath) {
  const candidates = [explicitPath, process.env.OSM_RAW_XML, ...OSM_CANDIDATE_PATHS].filter(Boolean);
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
  /** @type {Map<string, { id: string, lat: number, lon: number, tags: Record<string, string> | null }>} */
  const nodes = new Map();
  /** @type {Map<string, { id: string, refs: string[], tags: Record<string, string> }>} */
  const ways = new Map();
  /** @type {Array<{ id: string, members: Array<{ type: string, ref: string, role: string }>, tags: Record<string, string> }>} */
  const relations = [];

  // Parse nodes (self-closing and with body)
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
    nodes.set(idM[1], {
      id: idM[1],
      lat: Number(latM[1]),
      lon: Number(lonM[1]),
      tags,
    });
  }

  // Parse ways
  const wayRe = /<way\s+[^>]*?\bid="(\d+)"[^>]*>([\s\S]*?)<\/way>/g;
  while ((m = wayRe.exec(xml)) !== null) {
    const id = m[1];
    const body = m[2];
    const refs = [];
    const ndRe = /<nd\s+ref="(\d+)"\s*\/>/g;
    let nm;
    while ((nm = ndRe.exec(body)) !== null) {
      refs.push(nm[1]);
    }
    const tags = body.includes('<tag') ? parseTags(body) : {};
    ways.set(id, { id, refs, tags });
  }

  // Parse relations
  const relRe = /<relation\s+[^>]*?\bid="(\d+)"[^>]*>([\s\S]*?)<\/relation>/g;
  while ((m = relRe.exec(xml)) !== null) {
    const id = m[1];
    const body = m[2];
    const tags = body.includes('<tag') ? parseTags(body) : {};
    if (
      tags.natural !== 'wood' &&
      tags.landuse !== 'forest' &&
      tags.amenity !== 'parking'
    ) {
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
  const cx = ax + t * dx;
  const cz = az + t * dz;
  const ex = px - cx;
  const ez = pz - cz;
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
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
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
    if (pointToSegmentDistSq(px, pz, r[j][0], r[j][1], r[i][0], r[i][1]) <= poly.bufferSq) {
      return true;
    }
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

/** Stitch way node-ref chains into closed rings for multipolygon relations. */
function assembleRings(wayIds, ways) {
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
      }
    }
    if (cur.length >= 4 && cur[0] === cur[cur.length - 1]) {
      rings.push(cur);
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

export function buildVegetation({ osmXmlPath, outputPath = DEFAULT_OUTPUT_PATH, write = true } = {}) {
  const sourceMeta = JSON.parse(fs.readFileSync(SOURCE_JSON_PATH, 'utf8'));
  const resolvedOsmPath = resolveOsmXmlPath(osmXmlPath);
  const rawXmlBuffer = fs.readFileSync(resolvedOsmPath);
  const actualSha = crypto.createHash('sha256').update(rawXmlBuffer).digest('hex').toUpperCase();
  const expectedSha = String(sourceMeta.rawXmlSha256).toUpperCase();
  if (actualSha !== expectedSha) {
    throw new Error(`OSM XML SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`);
  }

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const route = JSON.parse(fs.readFileSync(ROUTE_PATH, 'utf8'));
  const campusMap = JSON.parse(fs.readFileSync(CAMPUS_MAP_PATH, 'utf8'));
  const chunkSize = manifest.chunkSize;

  // Map chunk origin -> chunk metadata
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

  // 1. Collect LoD2 building ground footprints (world coords) + 2m buffer
  const buildingPolys = [];
  const pilotDir = path.dirname(MANIFEST_PATH);
  for (const ch of manifest.chunks) {
    const bPath = path.join(pilotDir, ch.buildings.file);
    const bData = JSON.parse(fs.readFileSync(bPath, 'utf8'));
    const ox = ch.worldPosition[0];
    const oz = ch.worldPosition[2];
    for (const b of bData.buildings) {
      for (const s of b.surfaces) {
        if (s.kind !== 'ground') continue;
        // First ring is outer footprint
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

  const spawnPos = gamePointToWorld(campusMap.spawn.position, affine);
  const spawnHeading = gameHeadingToWorld(campusMap.spawn.heading, affine);
  const apronCenter = gamePointToWorld(campusMap.spur.turningApron.center, affine);
  const apronRadiusSq = Math.pow(campusMap.spur.turningApron.radius + EXCLUSIONS.roadBufferM, 2);

  // Pull-off oriented box half-extents + roadBufferM
  const pullHalfW = campusMap.spawn.pullOffWidth * 0.5 + 1.5 + EXCLUSIONS.roadBufferM;
  const pullHalfL = campusMap.spawn.pullOffLength * 0.5 + 1.5 + EXCLUSIONS.roadBufferM;
  const spawnSin = Math.sin(spawnHeading);
  const spawnCos = Math.cos(spawnHeading);

  // Parked-car slots (matching src/fleet/fleet.ts in world coords)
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
  const xml = rawXmlBuffer.toString('utf8');
  const { nodes, ways, relations } = parseOsmXml(xml);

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

  // 4. Extract OSM parking areas, footways, other roads, tree rows, and woods/forests
  const parkingPolys = [];
  const footwayLines = [];
  const treeRowWays = [];
  const woodAreas = []; // { id, outers: Vec2[][], inners: Vec2[][] }

  const FOOTWAY_HIGHWAYS = new Set(['footway', 'path', 'cycleway', 'pedestrian', 'steps']);
  const OTHER_ROAD_HIGHWAYS = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'busway']);

  const sortedWayIds = [...ways.keys()].sort((a, b) => Number(a) - Number(b));
  for (const wid of sortedWayIds) {
    const w = ways.get(wid);
    const t = w.tags;
    const isClosed = w.refs.length >= 4 && w.refs[0] === w.refs[w.refs.length - 1];

    if (t.amenity === 'parking' && isClosed) {
      const ring = w.refs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) {
        parkingPolys.push(makeBufferedPolygon(ring, EXCLUSIONS.parkingBufferM));
      }
    }

    if (t.highway) {
      if (FOOTWAY_HIGHWAYS.has(t.highway)) {
        const pts = w.refs.map(getNodeWorld).filter(Boolean);
        if (pts.length >= 2) {
          footwayLines.push(makeBufferedPolyline(pts, EXCLUSIONS.footwayBufferM));
        }
      } else if (t.highway === 'service') {
        const pts = w.refs.map(getNodeWorld).filter(Boolean);
        if (pts.length >= 2) {
          footwayLines.push(makeBufferedPolyline(pts, EXCLUSIONS.serviceRoadBufferM));
        }
      } else if (OTHER_ROAD_HIGHWAYS.has(t.highway)) {
        const pts = w.refs.map(getNodeWorld).filter(Boolean);
        if (pts.length >= 2) {
          roadLines.push(makeBufferedPolyline(pts, EXCLUSIONS.otherRoadBufferM));
        }
      }
    }

    if (t.natural === 'tree_row') {
      const pts = w.refs.map(getNodeWorld).filter(Boolean);
      if (pts.length >= 2) {
        treeRowWays.push({ id: wid, pts, tags: t });
      }
    }

    if ((t.natural === 'wood' || t.landuse === 'forest') && isClosed) {
      const ring = w.refs.slice(0, -1).map(getNodeWorld).filter(Boolean);
      if (ring.length >= 3) {
        woodAreas.push({ id: `w${wid}`, outers: [ring], inners: [], tags: t });
      }
    }
  }

  relations.sort((a, b) => Number(a.id) - Number(b.id));
  for (const rel of relations) {
    const outerWayIds = rel.members.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => m.ref);
    const innerWayIds = rel.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => m.ref);
    const outerRings = assembleRings(outerWayIds, ways)
      .map((refs) => refs.slice(0, -1).map(getNodeWorld).filter(Boolean))
      .filter((r) => r.length >= 3);
    const innerRings = assembleRings(innerWayIds, ways)
      .map((refs) => refs.slice(0, -1).map(getNodeWorld).filter(Boolean))
      .filter((r) => r.length >= 3);

    if (outerRings.length === 0) continue;
    if (rel.tags.amenity === 'parking') {
      for (const r of outerRings) {
        parkingPolys.push(makeBufferedPolygon(r, EXCLUSIONS.parkingBufferM));
      }
    } else if (rel.tags.natural === 'wood' || rel.tags.landuse === 'forest') {
      woodAreas.push({ id: `r${rel.id}`, outers: outerRings, inners: innerRings, tags: rel.tags });
    }
  }

  const parkedRadiusSq = EXCLUSIONS.parkedCarRadiusM * EXCLUSIONS.parkedCarRadiusM;
  const fastTravelRadiusSq = EXCLUSIONS.fastTravelRadiusM * EXCLUSIONS.fastTravelRadiusM;

  function isExcluded(x, z) {
    // Turning apron
    const adx = x - apronCenter[0];
    const adz = z - apronCenter[1];
    if (adx * adx + adz * adz <= apronRadiusSq) return true;

    // Spawn pull-off bay
    const sdx = x - spawnPos[0];
    const sdz = z - spawnPos[1];
    const localFwd = sdx * spawnSin + sdz * spawnCos;
    const localRight = -sdx * spawnCos + sdz * spawnSin;
    if (Math.abs(localFwd) <= pullHalfL && Math.abs(localRight) <= pullHalfW) return true;

    // Parked-car slots (6m radius)
    for (const [px, pz] of parkedCarSlots) {
      const dx = x - px;
      const dz = z - pz;
      if (dx * dx + dz * dz <= parkedRadiusSq) return true;
    }

    // Fast travel seeds (8m radius)
    for (const [fx, fz] of FAST_TRAVEL_SEEDS) {
      const dx = x - fx;
      const dz = z - fz;
      if (dx * dx + dz * dz <= fastTravelRadiusSq) return true;
    }

    // Roads (loop, spur, other vehicular roads)
    for (const line of roadLines) {
      if (isNearPolyline(x, z, line)) return true;
    }

    // Footways & service roads
    for (const line of footwayLines) {
      if (isNearPolyline(x, z, line)) return true;
    }

    // LoD2 buildings (+ 2m)
    for (const poly of buildingPolys) {
      if (isInsideBufferedPolygon(x, z, poly)) return true;
    }

    // Parking areas
    for (const poly of parkingPolys) {
      if (isInsideBufferedPolygon(x, z, poly)) return true;
    }

    return false;
  }

  // 5. Place trees in deterministic priority order: natural=tree -> natural=tree_row -> wood/forest fill
  const spatial = createSpatialHash(8);
  const primaryTrees = []; // OSM tree + tree_row (always kept)
  const woodTrees = []; // Seeded wood/forest fill (thinned if total > MAX_TREES)

  const makeTreeRecord = (id, chunkId, x, z, tags, defaultConiferProb) => {
    const kind = classifySpecies(tags, id, defaultConiferProb);
    const height = parseHeight(tags, kind, id);
    const scale = Math.max(0.7, Math.min(1.45, height / 9.5));
    const radius = +(TRUNK_RADIUS_BASE_M * scale).toFixed(2);
    return {
      id,
      chunkId,
      x: +x.toFixed(2),
      z: +z.toFixed(2),
      radius,
      height: +height.toFixed(1),
      kind,
    };
  };

  // Priority 1: OSM natural=tree nodes
  const treeNodeIds = [];
  for (const [nid, n] of nodes.entries()) {
    if (n.tags && n.tags.natural === 'tree') treeNodeIds.push(nid);
  }
  treeNodeIds.sort((a, b) => Number(a) - Number(b));

  let osmTreeCount = 0;
  for (const nid of treeNodeIds) {
    const n = nodes.get(nid);
    const pt = getNodeWorld(nid);
    if (!pt) continue;
    const [x, z] = pt;
    const ch = chunkForPoint(x, z);
    if (!ch) continue;
    if (isExcluded(x, z)) continue;
    if (spatial.hasNeighborWithin(x, z, 2.5)) continue;
    spatial.add(x, z);
    primaryTrees.push(makeTreeRecord(`n:${nid}`, ch.id, x, z, n.tags, 0.18));
    osmTreeCount++;
  }

  // Priority 2: OSM natural=tree_row ways
  let osmTreeRowCount = 0;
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
          primaryTrees.push(makeTreeRecord(`r:${row.id}:${idx}`, ch.id, x, z, row.tags, 0.25));
          osmTreeRowCount++;
        }
        idx++;
        d += ROW_STEP_M;
      }
      carry = len - (d - ROW_STEP_M);
    }
  }

  // Priority 3: Deterministic jittered grid fill of natural=wood & landuse=forest polygons
  const WOOD_CELL_M = 9.0;
  const WOOD_JITTER_M = 3.0;
  const WOOD_MIN_SPACING_M = 5.0;

  for (const area of woodAreas) {
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const r of area.outers) {
      const b = ringBBox(r);
      if (b.minX < minX) minX = b.minX;
      if (b.minZ < minZ) minZ = b.minZ;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxZ > maxZ) maxZ = b.maxZ;
    }

    const gx0 = Math.floor(minX / WOOD_CELL_M);
    const gx1 = Math.ceil(maxX / WOOD_CELL_M);
    const gz0 = Math.floor(minZ / WOOD_CELL_M);
    const gz1 = Math.ceil(maxZ / WOOD_CELL_M);

    let localIdx = 0;
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const jx = (hashToUnit(`wx:${gx}:${gz}`) - 0.5) * 2 * WOOD_JITTER_M;
        const jz = (hashToUnit(`wz:${gx}:${gz}`) - 0.5) * 2 * WOOD_JITTER_M;
        const x = (gx + 0.5) * WOOD_CELL_M + jx;
        const z = (gz + 0.5) * WOOD_CELL_M + jz;

        const ch = chunkForPoint(x, z);
        if (!ch) continue;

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
        if (spatial.hasNeighborWithin(x, z, WOOD_MIN_SPACING_M)) continue;

        spatial.add(x, z);
        woodTrees.push(makeTreeRecord(`w:${area.id}:${localIdx}`, ch.id, x, z, area.tags, 0.55));
        localIdx++;
      }
    }
  }

  // Enforce MAX_TREES cap deterministically by thinning woodTrees via hash priority
  const woodBudget = Math.max(0, MAX_TREES - primaryTrees.length);
  let keptWood = woodTrees;
  if (woodTrees.length > woodBudget) {
    keptWood = [...woodTrees]
      .sort((a, b) => hashToUnit(`keep:${a.id}`) - hashToUnit(`keep:${b.id}`))
      .slice(0, woodBudget);
  }

  const allTrees = [...primaryTrees, ...keptWood];

  // Group by chunkId in canonical sorted order
  const chunksOut = {};
  const sortedChunkIds = manifest.chunks.map((c) => c.id).sort();
  for (const cid of sortedChunkIds) {
    chunksOut[cid] = [];
  }

  let broadleafCount = 0;
  let coniferCount = 0;
  for (const t of allTrees) {
    if (t.kind === 'conifer') coniferCount++;
    else broadleafCount++;
    chunksOut[t.chunkId].push({
      id: t.id,
      x: t.x,
      z: t.z,
      radius: t.radius,
      height: t.height,
      kind: t.kind,
    });
  }

  // Sort trees within each chunk deterministically
  for (const cid of sortedChunkIds) {
    chunksOut[cid].sort((a, b) => a.id.localeCompare(b.id));
  }

  const output = {
    schema: '0711-drive-vegetation/0.2',
    attribution: '© OpenStreetMap contributors',
    license: 'ODbL 1.0',
    sourceSha256: actualSha,
    trunkRadiusBaseM: TRUNK_RADIUS_BASE_M,
    stats: {
      total: allTrees.length,
      osmTree: osmTreeCount,
      osmTreeRow: osmTreeRowCount,
      woodFill: keptWood.length,
      broadleaf: broadleafCount,
      conifer: coniferCount,
      chunksWithTrees: sortedChunkIds.filter((cid) => chunksOut[cid].length > 0).length,
    },
    chunks: chunksOut,
  };

  const json = JSON.stringify(output);
  if (write) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, json, 'utf8');
  }
  return { output, json, bytes: Buffer.byteLength(json, 'utf8') };
}

// CLI entry point
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  let osmXmlPath;
  let outputPath = DEFAULT_OUTPUT_PATH;
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--osm' && process.argv[i + 1]) {
      osmXmlPath = process.argv[++i];
    } else if (process.argv[i] === '--out' && process.argv[i + 1]) {
      outputPath = path.resolve(process.argv[++i]);
    }
  }
  const { output, bytes } = buildVegetation({ osmXmlPath, outputPath, write: true });
  console.log(
    `Built ${path.relative(ROOT_DIR, outputPath)} (${(bytes / 1024).toFixed(1)} kB): ` +
      `${output.stats.total} trees (osm=${output.stats.osmTree}, row=${output.stats.osmTreeRow}, ` +
      `wood=${output.stats.woodFill}; broadleaf=${output.stats.broadleaf}, conifer=${output.stats.conifer}) ` +
      `across ${output.stats.chunksWithTrees}/19 chunks.`
  );
}
