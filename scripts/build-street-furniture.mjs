/**
 * Deterministically builds `assets/world/street-furniture.json`
 * (schema `campus-street-furniture/0.1`) from the pinned OpenStreetMap XML
 * extract, DGM1 terrain heights, road centerlines, and LoD2 building footprints.
 *
 * Positions come exclusively from OpenStreetMap nodes (never Mapillary).
 *
 * Usage:
 *   node scripts/build-street-furniture.mjs [--osm <file>] [--out <file>] [--check] [--report]
 */
import fs from 'node:fs';
import {loadGameTerrain} from './world/game-terrain.mjs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { latLonToWorld } from './build-roads.mjs';
import { osmCachePath } from './world/osm-cache.mjs';
import { closestOnSegment, insideRing, ringDistance, ringPoints } from './signs/solve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_JSON_PATH = path.join(ROOT, 'data', 'osm', 'SOURCE.json');
const DEFAULT_OUTPUT = path.join(ROOT, 'assets', 'world', 'street-furniture.json');

export const STREET_FURNITURE_ASSET_SCHEMA = 'campus-street-furniture/0.1';

/** Near / far triangle counts per kind (mirrors src/streetFurniture/objects.ts & trafficSigns.ts). */
export const KIND_TRIANGLES = {
  roadLamp: { near: 72, far: 16 },
  pedestrianLamp: { near: 80, far: 16 },
  sphereBollard: { near: 78, far: 18 },
  postBollard: { near: 56, far: 12 },
  cycleRack: { near: 60, far: 14 },
  bench: { near: 100, far: 24 },
  bin: { near: 56, far: 14 },
  concreteBlock: { near: 60, far: 12 },
  '205': { near: 26, far: 15 },
  '206': { near: 102, far: 20 },
  '240': { near: 130, far: 20 },
  '260': { near: 151, far: 36 },
  '239': { near: 92, far: 20 },
  '250': { near: 104, far: 36 },
  '274.1': { near: 122, far: 34 },
  '301': { near: 30, far: 19 },
  '314': { near: 32, far: 20 },
};

/**
 * Station model areas where the dedicated S-Bahn Universität & bus-stop models
 * bring their own lamps, benches, bins, bollards and signage.
 */
const STATION_BOXES = [
  { name: 'S-Bahn north plaza', minX: -288, maxX: -222, minZ: -255, maxZ: -195 },
  { name: 'S-Bahn south entrances & bus stops', minX: -212, maxX: -155, minZ: -72, maxZ: -26 },
];
const STATION_CIRCLES = [
  { name: 'Bus stop Universität (Schleife) Pos. 2', x: -110.9, z: -177.2, r: 14 },
  { name: 'Bus stop Universität (Schleife) Pos. 3', x: -101.4, z: -158.6, r: 14 },
  { name: 'Bus stop Universität (Schleife) Pos. 1', x: -93.6, z: -349.3, r: 14 },
  { name: 'S-Bahn west entrance', x: -356.0, z: 133.1, r: 14 },
];

const DEFAULT_ESTIMATED_CYCLE_RACKS = 3;
const MAX_RACKS_PER_NODE = 12;
const RACK_SPACING_M = 1.0;

export const round2 = (v) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};
export const round3 = (v) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};

function resolveOsmPath(sourceJson, explicitPath) {
  if (explicitPath) return path.resolve(explicitPath);
  const candidates = [
    path.join(ROOT, sourceJson.rawXmlPath || 'data/osm/campus-raw.osm.xml'),
    osmCachePath(),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Pinned OSM XML not found. Checked: ${candidates.join(', ')}. Pass --osm <file> or place the pinned extract at ${candidates[0]}.`,
  );
}

/** Same gameplay terrain heights as rendering, physics and props. */
export function createTerrainSampler() {
  return loadGameTerrain(ROOT);
}

function inStationArea(x, z) {
  for (const b of STATION_BOXES) {
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return b.name;
  }
  for (const c of STATION_CIRCLES) {
    if (Math.hypot(x - c.x, z - c.z) <= c.r) return c.name;
  }
  return null;
}

function parseOsmFurniture(xml) {
  const nodes = new Map();
  const ways = [];
  const parseTags = (body = '') =>
    Object.fromEntries([...body.matchAll(/<tag k="([^"]*)" v="([^"]*)"/g)].map((m) => [m[1], m[2]]));

  for (const m of xml.matchAll(/<node ([^>]*?)(\/>|>([\s\S]*?)<\/node>)/g)) {
    const id = /\bid="(\d+)"/.exec(m[1])[1];
    const lat = +/\blat="([^"]+)"/.exec(m[1])[1];
    const lon = +/\blon="([^"]+)"/.exec(m[1])[1];
    const [x, z] = latLonToWorld(lat, lon);
    const tags = m[3] ? parseTags(m[3]) : {};
    nodes.set(id, { id, x, z, tags });
  }

  // Record ways so we can resolve `direction=forward|backward` on highway nodes and nearest paths.
  const nodeWayTangents = new Map();
  for (const m of xml.matchAll(/<way ([^>]*?)>([\s\S]*?)<\/way>/g)) {
    const tags = parseTags(m[2]);
    if (!tags.highway) continue;
    const refs = [...m[2].matchAll(/<nd ref="(\d+)"/g)].map((r) => r[1]);
    const pts = refs.map((id) => nodes.get(id)).filter(Boolean);
    if (pts.length < 2) continue;
    ways.push({ id: /\bid="(\d+)"/.exec(m[1])[1], pts, tags });
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz);
      if (len > 1e-4 && !nodeWayTangents.has(pts[i].id)) {
        nodeWayTangents.set(pts[i].id, [dx / len, dz / len]);
      }
    }
  }
  return { nodes, ways, nodeWayTangents };
}

/**
 * Maps an OSM traffic_sign / highway tag to one of our 9 implemented SignKinds,
 * or null if no model exists for that code.
 */
function matchSignKind(tags) {
  if (tags.highway === 'give_way') return '205';
  if (tags.highway === 'stop') return '206';
  const raw = tags.traffic_sign;
  if (!raw) return null;
  const tokens = raw.split(/[;,]/).map((s) => s.trim());
  for (const tok of tokens) {
    const m = /^DE:(\d+(?:\.\d+)?)/.exec(tok);
    if (!m) continue;
    const code = m[1];
    if (code === '205' || code === '206' || code === '240' || code === '260' ||
        code === '239' || code === '250' || code === '274.1' || code === '301' || code === '314') {
      return code;
    }
  }
  return null;
}

/**
 * Converts OSM compass bearing (degrees clockwise from North = -Z) into Three.js
 * Y-rotation radians where heading=0 faces +Z and +PI/2 faces +X.
 */
function compassDegToYaw(deg) {
  const rad = (deg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dz = -Math.cos(rad);
  return Math.atan2(dx, dz);
}

function parseOsmDirection(tags, nodeId, nodeWayTangents, kind) {
  const dir = tags.direction?.trim();
  if (!dir) return null;
  const cardinal = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
  let deg = cardinal[dir.toUpperCase()];
  if (deg === undefined && /^-?\d+(?:\.\d+)?$/.test(dir)) {
    deg = Number(dir);
  }
  if (deg !== undefined && Number.isFinite(deg)) {
    let yaw = compassDegToYaw(deg);
    if (kind === 'roadLamp' || kind === 'bin') yaw -= Math.PI / 2;
    return { heading: normalizeAngle(yaw), estimated: false };
  }
  if (dir === 'forward' || dir === 'backward') {
    const t = nodeWayTangents.get(nodeId);
    if (t) {
      // Traffic signs tagged direction=forward are read by vehicles travelling forward, so the plate faces -tangent.
      const sign = dir === 'forward' ? -1 : 1;
      return { heading: normalizeAngle(Math.atan2(t[0] * sign, t[1] * sign)), estimated: false };
    }
  }
  return null;
}

function normalizeAngle(rad) {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

export function buildSpatialWorld(manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset) {
  const { findChunk, heightAt } = createTerrainSampler();
  const roadSegs = [];
  for (const road of roadsAsset.roads) {
    const isPaved = road.surface !== 'gravel';
    for (let i = 1; i < road.points.length; i++) {
      const a = road.points[i - 1];
      const b = road.points[i];
      roadSegs.push({
        a,
        b,
        halfWidth: road.halfWidth,
        isPaved,
        minX: Math.min(a[0], b[0]) - road.halfWidth - 20,
        maxX: Math.max(a[0], b[0]) + road.halfWidth + 20,
        minZ: Math.min(a[1], b[1]) - road.halfWidth - 20,
        maxZ: Math.max(a[1], b[1]) + road.halfWidth + 20,
      });
    }
  }

  const footprints = collidersAsset.footprints.map(([, rings]) => {
    const ring = ringPoints(rings[0]);
    const xs = ring.map((p) => p[0]);
    const zs = ring.map((p) => p[1]);
    return { ring, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
  });

  // Also include hand-made building outlines (Informatik, NWZ II, Mensa, IWZ I/II) so nothing clips into them.
  for (const b of buildingsAsset?.buildings ?? []) {
    const [bx, , bz] = b.worldPosition;
    const c = Math.cos(b.rotationYRad);
    const s = Math.sin(b.rotationYRad);
    for (const outline of b.colliders?.outlines ?? []) {
      const ring = outline.map(([lx, lz]) => [bx + lx * c + lz * s, bz - lx * s + lz * c]);
      const xs = ring.map((p) => p[0]);
      const zs = ring.map((p) => p[1]);
      footprints.push({ ring, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) });
    }
  }

  // Exact station footprints, openings, and colliders from assets/world/station/station.json.
  const stationRings = [
    ...(stationAsset?.footprints ?? []).map((f) => ({ id: f.id, ring: ringPoints(f.ring) })),
    ...(stationAsset?.parts ?? []).flatMap((p) =>
      (p.openings ?? []).map((o, i) => ({ id: `${p.id}:opening:${i}`, ring: ringPoints(o) })),
    ),
  ];
  const stationSegs = (stationAsset?.colliders ?? [])
    .filter((c) => c.length === 5)
    .map((c) => ({ id: c[0], a: [c[1], c[2]], b: [c[3], c[4]] }));
  const stationCircles = (stationAsset?.colliders ?? [])
    .filter((c) => c.length === 4)
    .map((c) => ({ id: c[0], x: c[1], z: c[2], r: c[3] }));

  function inStationModel(x, z, clearance = 1.5) {
    const zoneHit = inStationArea(x, z);
    if (zoneHit) return zoneHit;
    const p = [x, z];
    for (const f of stationRings) {
      if (insideRing(p, f.ring) || ringDistance(p, f.ring) < clearance) return f.id;
    }
    for (const s of stationSegs) {
      if (closestOnSegment(p, s.a, s.b).d < clearance) return s.id;
    }
    for (const c of stationCircles) {
      if (Math.hypot(x - c.x, z - c.z) < c.r + clearance) return c.id;
    }
    return null;
  }

  function nearestRoad(x, z, maxDist = Infinity) {
    let best = null;
    for (const seg of roadSegs) {
      if (best && (x < seg.minX - best.d || x > seg.maxX + best.d || z < seg.minZ - best.d || z > seg.maxZ + best.d)) continue;
      const hit = closestOnSegment([x, z], seg.a, seg.b);
      if (hit.d < maxDist && (!best || hit.d < best.d)) {
        best = { ...hit, halfWidth: seg.halfWidth, isPaved: seg.isPaved };
      }
    }
    return best;
  }

  function onRoadLane(x, z, clearance) {
    for (const seg of roadSegs) {
      if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
      const hit = closestOnSegment([x, z], seg.a, seg.b);
      if (hit.d < seg.halfWidth + clearance) {
        return { ...hit, halfWidth: seg.halfWidth, isPaved: seg.isPaved };
      }
    }
    return null;
  }

  function inBuilding(x, z, clearance) {
    for (const f of footprints) {
      if (x < f.minX - clearance || x > f.maxX + clearance || z < f.minZ - clearance || z > f.maxZ + clearance) continue;
      if (insideRing([x, z], f.ring) || ringDistance([x, z], f.ring) < clearance) return true;
    }
    return false;
  }

  return { findChunk, heightAt, nearestRoad, onRoadLane, inBuilding, inStationModel };
}

function readWorldJson(root, rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
}

function loadWorldInputs(root) {
  const stationPath = path.join(root, 'assets/world/station/station.json');
  const buildingsPath = path.join(root, 'assets/world/buildings/buildings.json');
  return {
    manifest: readWorldJson(root, 'assets/world/campus/manifest.json'),
    roadsAsset: readWorldJson(root, 'assets/world/roads.json'),
    collidersAsset: readWorldJson(root, 'assets/world/colliders.json'),
    stationAsset: fs.existsSync(stationPath) ? JSON.parse(fs.readFileSync(stationPath, 'utf8')) : null,
    buildingsAsset: fs.existsSync(buildingsPath) ? JSON.parse(fs.readFileSync(buildingsPath, 'utf8')) : null,
  };
}

const worldCache = new Map();
const terrainCache = new Map();

/** Shared by the generator and the local placement tool so both use identical rules. */
export function loadStreetFurnitureWorld(root) {
  const base = path.resolve(root);
  if (worldCache.has(base)) return worldCache.get(base);
  const { manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset } = loadWorldInputs(base);
  const world = buildSpatialWorld(manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset);
  worldCache.set(base, world);
  return world;
}

export function loadTerrainHeightAt(root) {
  const base = path.resolve(root);
  if (terrainCache.has(base)) return terrainCache.get(base);
  const heightAt = loadGameTerrain(base).heightAt;
  terrainCache.set(base, heightAt);
  return heightAt;
}

const FURNITURE_CLEARANCE = Object.freeze({
  roadLamp: 0.45,
  pedestrianLamp: 0.45,
  bench: 0.7,
  bin: 0.45,
  sphereBollard: 0.4,
  postBollard: 0.4,
  cycleRack: 0.65,
});

export function furnitureClearance(kind) {
  return FURNITURE_CLEARANCE[kind] ?? 0.45;
}

function furniturePlacementClearance(kind) {
  return kind === 'cycleRack' ? 0.5 : furnitureClearance(kind);
}

/** Source-derived name: OSM node, kind, and source position for expanded racks. */
function sourceFurniturePieceId(row) {
  const node = String(row?.osmNodeId ?? '');
  if (!/^\d+$/.test(node)) throw new Error('Street furniture row has no numeric osmNodeId');
  if (typeof row.kind !== 'string' || !row.kind) throw new Error('Street furniture row has no kind');
  const kind = row.kind.replace(/[^A-Za-z0-9]/g, '_');
  if (row.kind === 'cycleRack') {
    if (!Number.isFinite(row.x) || !Number.isFinite(row.z)) {
      throw new Error('Street furniture cycleRack has non-finite source coordinates');
    }
    return `osm-${node}-${kind}-x${Math.round(row.x * 100)}-z${Math.round(row.z * 100)}`;
  }
  return `osm-${node}-${kind}`;
}

/** A generated row carries its stable id; moves preserve it. Older/foreign rows fall back to source derivation. */
export function furniturePieceId(row) {
  if (typeof row?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.id)) return row.id;
  return sourceFurniturePieceId(row);
}

/** Plan outline for overhead clearance: the whole physical piece, including a lamp arm and head. */
export function furnitureOutlineShapes(row) {
  if (row?.kind === 'roadLamp') {
    const at = (lx) => furnitureLocalPoint(row, lx);
    return [
      { a: at(0), b: at(0), r: 0.12 },
      { a: at(0), b: at(1.5), r: 0.08 },
      { a: at(1.5), b: at(1.5), r: 0.25 },
    ];
  }
  if (row?.kind === 'pedestrianLamp') {
    const at = furnitureLocalPoint(row, 0);
    return [{ a: at, b: at, r: 0.375 }];
  }
  return furnitureFootprintShapes(row);
}

export const FURNITURE_FIELDS = Object.freeze(['x', 'z', 'heading', 'removed']);

const FURNITURE_SIGN_WIDTHS = Object.freeze({
  '205': 0.9, '206': 0.9, '240': 0.6, '260': 0.6, '239': 0.42, '250': 0.6,
  '274.1': 0.84, '301': 0.9, '314': 0.42,
});

const FURNITURE_HEIGHTS = Object.freeze({
  roadLamp: 7.0,
  pedestrianLamp: 3.8,
  bench: 0.81,
  bin: 0.83,
  cycleRack: 0.9,
  postBollard: 0.9,
  sphereBollard: 0.4,
  concreteBlock: 0.4,
  '205': 2.7794,
  '206': 2.9,
  '240': 2.6,
  '260': 2.6,
  '239': 2.42,
  '250': 2.6,
  '274.1': 3.26,
  '301': 2.7794,
  '314': 2.42,
});

/** Maximum physical top height above the piece base, matching objects.ts and trafficSigns.ts. */
export function furnitureHeight(kind) {
  const height = FURNITURE_HEIGHTS[kind];
  if (!Number.isFinite(height)) throw new Error(`unknown furniture height for kind ${String(kind)}`);
  return height;
}

function furnitureLocalPoint(row, lx, lz = 0) {
  const c = Math.cos(row.heading), s = Math.sin(row.heading);
  return [row.x + lx * c + lz * s, row.z - lx * s + lz * c];
}

/** Conservative plan footprints shared by validation and the placement checker. */
export function furnitureFootprintShapes(row) {
  if (!Number.isFinite(row?.x) || !Number.isFinite(row?.z) || !Number.isFinite(row?.heading) || typeof row?.kind !== 'string') {
    throw new Error('invalid furniture pose or kind');
  }
  const place = (halfLength, radius) => {
    const a = furnitureLocalPoint(row, -halfLength);
    const b = furnitureLocalPoint(row, halfLength);
    return [{ a, b, r: radius }];
  };
  switch (row.kind) {
    case 'roadLamp': return place(0, 0.12);
    case 'pedestrianLamp': return place(0, 0.10);
    case 'postBollard': return place(0, 0.10);
    case 'sphereBollard': return place(0, 0.22);
    case 'bench': return place(0.75, 0.25);
    case 'cycleRack': return place(0.40, 0.05);
    case 'concreteBlock': return place(0.25, 0.225);
    case 'bin': {
      return [{ a: furnitureLocalPoint(row, 0), b: furnitureLocalPoint(row, 0.195), r: 0.18 }];
    }
    default: {
      const width = FURNITURE_SIGN_WIDTHS[row.kind];
      if (width === undefined) throw new Error(`unknown furniture kind ${row.kind}`);
      const radius = 0.06;
      return place(width / 2 - radius, radius);
    }
  }
}

function furniturePointSegment(point, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const den = dx * dx + dz * dz;
  const t = den ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / den)) : 0;
  return Math.hypot(point[0] - (a[0] + t * dx), point[1] - (a[1] + t * dz));
}

function furnitureOrientation(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function furnitureSegmentsIntersect(a, b, c, d) {
  const abC = furnitureOrientation(a, b, c), abD = furnitureOrientation(a, b, d);
  const cdA = furnitureOrientation(c, d, a), cdB = furnitureOrientation(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) return true;
  return furniturePointSegment(a, c, d) <= 1e-8 || furniturePointSegment(b, c, d) <= 1e-8 ||
    furniturePointSegment(c, a, b) <= 1e-8 || furniturePointSegment(d, a, b) <= 1e-8;
}

/** Same contact tolerance as the read-only placement check (10 mm contact band). */
export function furnitureShapesContact(a, b, tolerance = 0.01) {
  const distance = furnitureSegmentsIntersect(a.a, a.b, b.a, b.b)
    ? 0
    : Math.min(
      furniturePointSegment(a.a, b.a, b.b), furniturePointSegment(a.b, b.a, b.b),
      furniturePointSegment(b.a, a.a, a.b), furniturePointSegment(b.b, a.a, a.b),
    );
  return distance - a.r - b.r <= tolerance;
}

/** One mast with two opposite lamp arms is allowed to share its pole position. */
export function isSameMastPair(a, b) {
  if (!a || !b || a.kind !== 'roadLamp' || b.kind !== 'roadLamp') return false;
  if (![a.x, a.z, a.heading, b.x, b.z, b.heading].every(Number.isFinite)) return false;
  if (Math.hypot(a.x - b.x, a.z - b.z) >= 0.3) return false;
  const delta = Math.atan2(Math.sin(a.heading - b.heading), Math.cos(a.heading - b.heading));
  return Math.abs(delta) > Math.PI - 0.35;
}

export function furnitureConflict(row, others) {
  const shapes = furnitureFootprintShapes(row);
  for (const other of others) {
    if (!other || other.removed === true) continue;
    if (other.id !== undefined && row.id !== undefined && other.id === row.id) continue;
    if (isSameMastPair(row, other)) continue;
    const otherShapes = furnitureFootprintShapes(other);
    for (const a of shapes) for (const b of otherShapes) {
      if (furnitureShapesContact(a, b)) return other.id ?? furniturePieceId(other);
    }
  }
  return null;
}

export function furniturePlacementRefusal(world, kind, x, z) {
  if (!world.findChunk(x, z)) return 'outside campus chunk bounds';
  const height = world.heightAt(x, z);
  if (height === null || !Number.isFinite(height)) return 'outside DGM terrain coverage';
  const station = world.inStationModel(x, z);
  if (station) return `inside station exclusion area (${station})`;
  const clearance = furniturePlacementClearance(kind);
  if (world.inBuilding(x, z, clearance)) return `inside or within ${clearance} m of a building footprint`;
  if (world.onRoadLane(x, z, clearance)) return `on or within ${clearance} m of a drivable road lane`;
  return null;
}

/** Validation shared by override loading and deterministic regeneration. */
export function validateFurnitureChanges(original, changes, world, others = null) {
  const fail = (message) => { throw new Error(`World placement: ${message}`); };
  const own = (object, key) => Object.hasOwn(object, key);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) {
    fail('changes must be a nonempty object');
  }
  for (const key of Object.keys(changes)) {
    if (!FURNITURE_FIELDS.includes(key)) fail(`unsupported furniture field ${key}`);
  }
  if (own(changes, 'removed') && changes.removed !== true) {
    fail('removed: must be true; use reset to restore a piece');
  }
  const next = { ...original, ...changes };
  const finite = (value, field, lo, hi) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < lo || value > hi) {
      fail(`${field}: expected finite number in [${lo}, ${hi}]`);
    }
  };
  finite(next.x, 'x', -1e6, 1e6);
  finite(next.z, 'z', -1e6, 1e6);
  if (typeof next.heading !== 'number' || !Number.isFinite(next.heading) || Math.abs(next.heading) > Math.PI + 0.001) {
    fail('heading: expected finite number within [-PI, PI] (generator values are rounded to 0.001)');
  }
  if (!world) fail('spatial rules are unavailable');
  if (changes.removed !== true) {
    const refusal = furniturePlacementRefusal(world, original.kind, next.x, next.z);
    if (refusal) {
      fail(`furniture ${furniturePieceId(original)} at ${next.x}, ${next.z} refused: ${refusal}`);
    }
    if (own(changes, 'x') || own(changes, 'z')) {
      next.y = round2(world.heightAt(next.x, next.z));
    }
    if (others) {
      const conflict = furnitureConflict({ ...next, id: original.id ?? furniturePieceId(original) }, others);
      if (conflict) {
        fail(`furniture ${original.id ?? furniturePieceId(original)} overlaps another piece ${conflict}`);
      }
    }
  }
  return next;
}

const sortFurnitureRows = (a, b) =>
  Number(a.osmNodeId) - Number(b.osmNodeId) || a.x - b.x || a.z - b.z;

/** Apply stored overrides to a generated/committed asset without changing untouched rows. */
export function applyFurnitureOverrides(asset, overrides, { heightAt = null, world = null } = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new Error('World placement: invalid furniture override store');
  }
  const ids = Object.keys(overrides);
  if (!ids.length) return asset;
  const seen = new Set();
  const zones = {};
  const byKind = {};
  const finalRows = [];
  const overriddenRows = new Map();
  let totalPlacements = 0;
  for (const chunkId of Object.keys(asset.zones)) {
    const rows = [];
    for (const row of asset.zones[chunkId]) {
      const id = furniturePieceId(row);
      if (!Object.hasOwn(overrides, id)) {
        rows.push(row);
        finalRows.push({ id, row });
        continue;
      }
      seen.add(id);
      const entry = overrides[id];
      if (
        !entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).sort().join(',') !== 'changes,reason' ||
        !entry.changes || typeof entry.changes !== 'object' || Array.isArray(entry.changes) ||
        !Object.keys(entry.changes).length ||
        typeof entry.reason !== 'string' || !entry.reason.trim()
      ) {
        throw new Error(`World placement: invalid override for ${id}`);
      }
      if (world) validateFurnitureChanges(row, entry.changes, world);
      if (entry.changes.removed === true) continue;
      const next = { ...row };
      if (Object.hasOwn(entry.changes, 'x')) next.x = entry.changes.x;
      if (Object.hasOwn(entry.changes, 'z')) next.z = entry.changes.z;
      if (Object.hasOwn(entry.changes, 'heading')) next.heading = entry.changes.heading;
      if ((Object.hasOwn(entry.changes, 'x') || Object.hasOwn(entry.changes, 'z')) && heightAt) {
        const height = heightAt(next.x, next.z);
        if (height === null || !Number.isFinite(height)) {
          throw new Error(`World placement: furniture ${id} has no terrain height at ${next.x}, ${next.z}`);
        }
        next.y = round2(height);
      }
      const destinationChunk = world ? world.findChunk(next.x, next.z) : null;
      if (world && !destinationChunk) {
        throw new Error(`World placement: furniture ${id} has no destination chunk at ${next.x}, ${next.z}`);
      }
      const targetChunk = destinationChunk ? destinationChunk.id : chunkId;
      if (!zones[targetChunk]) zones[targetChunk] = [];
      zones[targetChunk].push(next);
      finalRows.push({ id, row: next });
      overriddenRows.set(id, next);
    }
    if (rows.length) { zones[chunkId] = (zones[chunkId] ?? []).concat(rows); }
  }
  for (const [id, row] of overriddenRows) {
    const conflict = furnitureConflict(
      { ...row, id },
      finalRows.filter((entry) => entry.id !== id).map((entry) => ({ ...entry.row, id: entry.id })),
    );
    if (conflict) throw new Error(`World placement: furniture ${id} overlaps another piece ${conflict}`);
  }
  for (const chunkId of Object.keys(zones)) {
    const rows = zones[chunkId];
    rows.sort(sortFurnitureRows);
    totalPlacements += rows.length;
    for (const row of rows) byKind[row.kind] = (byKind[row.kind] || 0) + 1;
  }
  const unknown = ids.filter((id) => !seen.has(id));
  if (unknown.length) throw new Error(`World placement: override references unknown furniture id ${unknown[0]}`);
  const sortedZones = Object.fromEntries(
    Object.keys(zones).sort().map((chunkId) => [chunkId, zones[chunkId]]),
  );
  const sortedByKind = Object.fromEntries(Object.entries(byKind).sort(([a], [b]) => a.localeCompare(b)));
  return {
    ...asset,
    stats: {
      ...asset.stats,
      totalPlacements,
      occupiedZones: Object.keys(sortedZones).length,
      byKind: sortedByKind,
    },
    zones: sortedZones,
  };
}

export function readFurnitureSourceFixes(root) {
  const file = path.join(root, 'data', 'street-furniture-source-fixes.json');
  if (!fs.existsSync(file)) return null;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Street furniture source fixes: invalid JSON');
  }
  const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  if (!doc || doc.schema !== 'street-furniture-source-fixes/1' || !plain(doc.remove) || !plain(doc.move)) {
    throw new Error('Street furniture source fixes: invalid schema');
  }
  for (const [id, reason] of Object.entries(doc.remove)) {
    if (!id || typeof reason !== 'string' || !reason.trim()) throw new Error(`Street furniture source fixes: invalid remove ${id}`);
  }
  for (const [id, fix] of Object.entries(doc.move)) {
    if (!id || !plain(fix) || !Number.isFinite(fix.x) || !Number.isFinite(fix.z) || typeof fix.reason !== 'string' || !fix.reason.trim()) {
      throw new Error(`Street furniture source fixes: invalid move ${id}`);
    }
  }
  return doc;
}

export function applyFurnitureSourceFixes(asset, fixes, { heightAt = null, world = null } = {}) {
  if (!fixes) return asset;
  const removes = fixes.remove ?? {}, moves = fixes.move ?? {};
  const fixIds = [...Object.keys(removes), ...Object.keys(moves)];
  if (!fixIds.length) return asset;
  const seen = new Set();
  const zones = {};
  for (const chunkId of Object.keys(asset.zones)) {
    const rows = [];
    for (const row of asset.zones[chunkId]) {
      const id = furniturePieceId(row);
      if (Object.hasOwn(removes, id)) {
        seen.add(id);
        continue;
      }
      if (Object.hasOwn(moves, id)) {
        seen.add(id);
        const fix = moves[id];
        const next = { ...row, x: fix.x, z: fix.z };
        if (world) {
          const refusal = furniturePlacementRefusal(world, row.kind, fix.x, fix.z);
          if (refusal) throw new Error(`Street furniture source fixes: ${id} refused: ${refusal}`);
        }
        if (heightAt) {
          const height = heightAt(fix.x, fix.z);
          if (height === null || !Number.isFinite(height)) throw new Error(`Street furniture source fixes: ${id} has no terrain height`);
          next.y = round2(height);
        }
        rows.push(next);
        continue;
      }
      rows.push(row);
    }
    if (rows.length) zones[chunkId] = rows;
  }
  const unknown = fixIds.filter((id) => !seen.has(id));
  if (unknown.length) throw new Error(`Street furniture source fixes: unknown piece ${unknown[0]}`);
  const byKind = {};
  let totalPlacements = 0;
  const sortedZones = Object.fromEntries(Object.keys(zones).sort().map((chunkId) => {
    const rows = zones[chunkId].slice().sort(sortFurnitureRows);
    totalPlacements += rows.length;
    for (const row of rows) byKind[row.kind] = (byKind[row.kind] || 0) + 1;
    return [chunkId, rows];
  }));
  const sortedByKind = Object.fromEntries(Object.entries(byKind).sort(([a], [b]) => a.localeCompare(b)));
  return {
    ...asset,
    stats: {
      ...asset.stats,
      totalPlacements,
      occupiedZones: Object.keys(sortedZones).length,
      byKind: sortedByKind,
    },
    zones: sortedZones,
  };
}

function estimateHeadingFromRoad(kind, x, z, roadHit) {
  if (!roadHit) return 0;
  // Vector from furniture position toward nearest road centerline
  const vx = roadHit.q[0] - x;
  const vz = roadHit.q[1] - z;
  const vl = Math.hypot(vx, vz);
  const toRoad = vl > 1e-4 ? [vx / vl, vz / vl] : [-roadHit.t[1], roadHit.t[0]];
  const tangent = roadHit.t;

  switch (kind) {
    case 'roadLamp':
    case 'bin':
      // Local +X points toward the road centerline.
      return normalizeAngle(Math.atan2(toRoad[0], toRoad[1]) - Math.PI / 2);
    case 'bench':
      // Bench seat faces +Z toward the road/path.
      return normalizeAngle(Math.atan2(toRoad[0], toRoad[1]));
    case 'cycleRack':
      // U-rack lies along X (row along X or perpendicular); orient along road tangent.
      return normalizeAngle(Math.atan2(tangent[0], tangent[1]) - Math.PI / 2);
    case 'pedestrianLamp':
    case 'postBollard':
    case 'sphereBollard':
      return 0;
    default: {
      // Traffic signs: stand on the right side of travel and face oncoming traffic.
      // Right-hand side of tangent t=(tx,tz) in (x east, z south) is (-tz, tx).
      const rightOfT = [-tangent[1], tangent[0]];
      const sideDot = (-toRoad[0]) * rightOfT[0] + (-toRoad[1]) * rightOfT[1];
      const travel = sideDot >= 0 ? tangent : [-tangent[0], -tangent[1]];
      // Plate +Z faces opposite to travel direction.
      return normalizeAngle(Math.atan2(-travel[0], -travel[1]));
    }
  }
}

export function buildStreetFurnitureAsset({ xml, sourceJson, manifest, roadsAsset, collidersAsset, stationAsset = null, buildingsAsset = null, overrides = null, sourceFixes = undefined }) {
  const osmXmlSha256 = crypto.createHash('sha256').update(xml).digest('hex').toUpperCase();
  if (sourceJson.rawXmlSha256 && osmXmlSha256 !== sourceJson.rawXmlSha256.toUpperCase()) {
    throw new Error(`OSM XML SHA-256 mismatch: expected ${sourceJson.rawXmlSha256}, got ${osmXmlSha256}`);
  }

  const osm = parseOsmFurniture(xml.toString('utf8'));
  const world = buildSpatialWorld(manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset);
  const fixes = sourceFixes === undefined ? readFurnitureSourceFixes(ROOT) : sourceFixes;
  const rackMoves = fixes?.move ?? {};

  const zones = {};
  const omitted = [];
  const moved = [];
  const byKind = {};
  const placedRows = [];

  // Sort nodes deterministically by numeric OSM id
  const sortedNodes = [...osm.nodes.values()].sort((a, b) => Number(a.id) - Number(b.id));

  for (const node of sortedNodes) {
    const t = node.tags;
    const isLamp = t.highway === 'street_lamp';
    const isBench = t.amenity === 'bench';
    const isBin = t.amenity === 'waste_basket';
    const isBollard = t.barrier === 'bollard';
    const isCycle = t.amenity === 'bicycle_parking';
    const isSign = Boolean(t.traffic_sign || t.highway === 'give_way' || t.highway === 'stop');

    if (!isLamp && !isBench && !isBin && !isBollard && !isCycle && !isSign) continue;

    // Must fall inside the campus world
    const chunk0 = world.findChunk(node.x, node.z);
    if (!chunk0) continue;

    // Identify target kind(s)
    let rawCategory = '';
    let kind = null;
    let kindEstimated = false;

    if (isLamp) {
      rawCategory = 'street_lamp';
      if (t.lamp_mount === 'wire') {
        omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'wire-hung lamp (no pole)' });
        continue;
      }
      const nearRoad = world.nearestRoad(node.x, node.z, 25);
      const isRoadside = Boolean(nearRoad && nearRoad.isPaved && nearRoad.d <= nearRoad.halfWidth + 5.0);
      kind = isRoadside ? 'roadLamp' : 'pedestrianLamp';
      kindEstimated = true;
    } else if (isBench) {
      rawCategory = 'bench';
      kind = 'bench';
    } else if (isBin) {
      rawCategory = 'waste_basket';
      kind = 'bin';
    } else if (isBollard) {
      rawCategory = 'bollard';
      kind = (t.bollard === 'sphere' || t.material === 'stone') ? 'sphereBollard' : 'postBollard';
    } else if (isCycle) {
      rawCategory = 'bicycle_parking';
      kind = 'cycleRack';
    } else if (isSign) {
      rawCategory = t.traffic_sign ? `traffic_sign:${t.traffic_sign}` : `highway:${t.highway}`;
      kind = matchSignKind(t);
      if (!kind) {
        omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'unsupported traffic_sign code' });
        continue;
      }
    }
    const clearance = furnitureClearance(kind);

    // Station exclusion check (station areas + exact station.json footprints/colliders)
    const stationHit = world.inStationModel(node.x, node.z);
    if (stationHit) {
      omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: `station area (${stationHit})` });
      continue;
    }

    // Building footprint check
    const buildingBlockedSource = world.inBuilding(node.x, node.z, clearance);
    // An explicitly moved expanded rack retains the original OSM-derived id even
    // when the source node is now blocked by a newly modelled building entrance.
    // Only named rack fixes may survive this source-node rejection; every final
    // position still passes the same world and furniture-conflict checks below.
    const hasNamedRackMove = isCycle && Object.keys(rackMoves).some(id => id.startsWith(`osm-${node.id}-cycleRack-`));
    if (buildingBlockedSource && !hasNamedRackMove) {
      omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'inside building footprint' });
      continue;
    }

    // Heading (OSM direction tag or estimated from nearest road)
    const roadForHeading = world.nearestRoad(node.x, node.z, 80);
    const parsedDir = parseOsmDirection(t, node.id, osm.nodeWayTangents, kind);
    const heading = parsedDir ? parsedDir.heading : estimateHeadingFromRoad(kind, node.x, node.z, roadForHeading);
    const headingEstimated = !parsedDir;

    // Road lane clearance check (nudge onto verge if possible, omit bollards on drivable lanes)
    let px = node.x;
    let pz = node.z;
    let movedM = 0;
    let moveReason = null;

    const candidateRow = (itemKind, x, z, itemHeading) => ({
      kind: itemKind,
      x: round2(x),
      z: round2(z),
      heading: round3(itemHeading),
      osmNodeId: node.id,
    });
    const overlapsPlaced = (itemKind, x, z, itemHeading) =>
      furnitureConflict(candidateRow(itemKind, x, z, itemHeading), placedRows) !== null;

    const laneHit = world.onRoadLane(px, pz, clearance);
    if (laneHit) {
      if (isBollard) {
        omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'on drivable road lane' });
        continue;
      }
      // Try nudging perpendicular to the road onto the nearer (or right-hand) verge.
      // Distinct source nodes can share the same road endpoint projection; a candidate
      // must also be clear of already placed furniture so pieces never collapse onto
      // the same colliding spot. Keep the original two baseline verges first so all
      // previously valid nudges stay byte-identical.
      const n1 = [-laneHit.t[1], laneHit.t[0]];
      const n2 = [laneHit.t[1], -laneHit.t[0]];
      const fromCenter = [px - laneHit.q[0], pz - laneHit.q[1]];
      const dot1 = fromCenter[0] * n1[0] + fromCenter[1] * n1[1];
      const sides = dot1 >= 0 ? [n1, n2] : [n2, n1];
      const targetOffset = laneHit.halfWidth + clearance + 0.35;
      const worldClear = (cx, cz) =>
        Boolean(world.findChunk(cx, cz)) && !world.inStationModel(cx, cz) &&
        !world.inBuilding(cx, cz, clearance) && !world.onRoadLane(cx, cz, clearance);
      const choose = (cx, cz) => {
        movedM = Math.hypot(cx - px, cz - pz);
        px = cx;
        pz = cz;
        moveReason = 'nudged off road lane';
      };
      let placed = false;
      let hadWorldClearBaseline = false;
      for (const n of sides) {
        const cx = laneHit.q[0] + n[0] * targetOffset;
        const cz = laneHit.q[1] + n[1] * targetOffset;
        if (!worldClear(cx, cz)) continue;
        hadWorldClearBaseline = true;
        if (overlapsPlaced(kind, cx, cz, heading)) continue;
        choose(cx, cz);
        placed = true;
        break;
      }
      if (!placed && hadWorldClearBaseline) {
        const fallbackPoints = [];
        const addFallback = (n, offset, along = 0) => {
          fallbackPoints.push([
            laneHit.q[0] + n[0] * offset + laneHit.t[0] * along,
            laneHit.q[1] + n[1] * offset + laneHit.t[1] * along,
          ]);
        };
        for (const extra of [0.35, 0.7, 1.05, 1.4, 1.75, 2.1]) {
          for (const n of sides) addFallback(n, targetOffset + extra);
        }
        for (const along of [-0.35, 0.35, -0.7, 0.7, -1.05, 1.05, -1.4, 1.4, -1.75, 1.75, -2.1, 2.1]) {
          for (const n of sides) addFallback(n, targetOffset, along);
        }
        for (const [cx, cz] of fallbackPoints) {
          if (!worldClear(cx, cz)) continue;
          if (overlapsPlaced(kind, cx, cz, heading)) continue;
          choose(cx, cz);
          placed = true;
          break;
        }
      }
      if (!placed) {
        omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'on road lane (no clear verge)' });
        continue;
      }
      moved.push({ osmNodeId: node.id, kind, movedM: round2(movedM), reason: moveReason });
    }

    const pushItem = (itemKind, x, z, itemHeading, extra = {}, sourceId = null) => {
      const chunk = world.findChunk(x, z);
      if (!chunk) return false;
      const y = world.heightAt(x, z);
      if (y === null || !Number.isFinite(y)) return false;
      if (!zones[chunk.id]) zones[chunk.id] = [];
      const row = {
        kind: itemKind,
        x: round2(x),
        y: round2(y),
        z: round2(z),
        heading: round3(itemHeading),
        headingEstimated,
        osmNodeId: node.id,
        ...extra,
      };
      const placedRow = { id: sourceId ?? sourceFurniturePieceId(row), ...row };
      if (furnitureConflict(placedRow, placedRows)) return false;
      zones[chunk.id].push(placedRow);
      placedRows.push(placedRow);
      byKind[itemKind] = (byKind[itemKind] || 0) + 1;
      return true;
    };

    if (isCycle) {
      const rawCap = t.capacity ? Number.parseInt(t.capacity, 10) : NaN;
      const hasCapacity = Number.isFinite(rawCap) && rawCap > 0;
      const rawRacks = hasCapacity ? Math.max(1, Math.ceil(rawCap / 2)) : DEFAULT_ESTIMATED_CYCLE_RACKS;
      const rackCount = Math.min(MAX_RACKS_PER_NODE, rawRacks);
      const capacityEstimated = !hasCapacity || rawRacks > MAX_RACKS_PER_NODE;

      // Expand into a row of U-racks spaced 1.0 m apart along the perpendicular of the U-rack's local X axis (local +Z).
      const dirX = Math.sin(heading);
      const dirZ = Math.cos(heading);
      let placedRacks = 0;
      const rackClearance = furniturePlacementClearance('cycleRack');
      for (let r = 0; r < rackCount; r++) {
        const offset = (r - (rackCount - 1) / 2) * RACK_SPACING_M;
        const rx = px + dirX * offset;
        const rz = pz + dirZ * offset;
        const sourceId = sourceFurniturePieceId({ kind: 'cycleRack', osmNodeId: node.id, x: round2(rx), z: round2(rz) });
        // The narrow recovery is for a newly occupied building footprint, not
        // for a road-lane or station exclusion. Those original checks stay hard.
        if (world.inStationModel(rx, rz) || world.onRoadLane(rx, rz, rackClearance)) continue;
        const sourceBlocked = buildingBlockedSource || world.inBuilding(rx, rz, rackClearance);
        const move = sourceBlocked ? rackMoves[sourceId] : null;
        if (sourceBlocked && !move) continue;
        const x = move ? move.x : rx, z = move ? move.z : rz;
        if (move) {
          if (Math.hypot(x - round2(rx), z - round2(rz)) > 2) throw new Error(`Street furniture source fixes: ${sourceId} exceeds 2 m displacement`);
          const refusal = furniturePlacementRefusal(world, 'cycleRack', x, z);
          if (refusal) throw new Error(`Street furniture source fixes: ${sourceId} refused: ${refusal}`);
        }
        const extra = {
          ...(capacityEstimated ? { capacityEstimated: true } : {}),
          ...(movedM > 0 ? { movedM: round2(movedM), moveReason } : {}),
        };
        if (pushItem('cycleRack', x, z, heading, extra, sourceId)) placedRacks++;
      }
      if (placedRacks === 0) {
        omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'cycle racks blocked by lane/building/station' });
      }
    } else {
      const extra = {
        ...(kindEstimated ? { kindEstimated: true } : {}),
        ...(movedM > 0 ? { movedM: round2(movedM), moveReason } : {}),
      };
      if (!pushItem(kind, px, pz, heading, extra)) {
        omitted.push({ osmNodeId: node.id, rawKind: rawCategory, reason: 'overlaps existing street furniture or outside terrain' });
      }
    }
  }

  // Sort zone keys and sort placements inside each zone for byte-for-byte determinism
  const sortedZones = {};
  let totalPlacements = 0;
  for (const chunkId of Object.keys(zones).sort()) {
    const list = zones[chunkId];
    list.sort((a, b) => Number(a.osmNodeId) - Number(b.osmNodeId) || a.x - b.x || a.z - b.z);
    sortedZones[chunkId] = list;
    totalPlacements += list.length;
  }

  const sortedByKind = Object.fromEntries(Object.entries(byKind).sort(([a], [b]) => a.localeCompare(b)));
  const baseAsset = {
    schema: STREET_FURNITURE_ASSET_SCHEMA,
    license: sourceJson.license || 'ODbL 1.0',
    attribution: `${sourceJson.attribution || '© OpenStreetMap contributors'}; terrain & building outlines: LGL, www.lgl-bw.de, dl-de/by-2-0`,
    attributionUrl: sourceJson.attributionUrl || 'https://www.openstreetmap.org/copyright',
    sources: {
      osmAcquisitionUrl: sourceJson.acquisitionUrl,
      osmFetchedAtUtc: sourceJson.fetchedAtUtc,
      osmXmlSha256,
      terrain: 'assets/world/campus/heights.bin (DGM1)',
      buildings: 'assets/world/colliders.json (LGL LoD2 footprints)',
      roads: 'assets/world/roads.json',
    },
    stats: {
      totalPlacements,
      occupiedZones: Object.keys(sortedZones).length,
      byKind: sortedByKind,
      movedCount: moved.length,
      omittedCount: omitted.length,
    },
    zones: sortedZones,
  };
  let asset = fixes ? applyFurnitureSourceFixes(baseAsset, fixes, { heightAt: world.heightAt, world }) : baseAsset;
  if (overrides && Object.keys(overrides).length) {
    asset = applyFurnitureOverrides(asset, overrides, { heightAt: world.heightAt, world });
  }
  return { asset, moved, omitted };
}

export function serializeAsset(asset) {
  return `${JSON.stringify(asset, null, 1)}\n`;
}

function printReport(asset, moved, omitted, manifest) {
  console.log(`Total placements: ${asset.stats.totalPlacements} across ${asset.stats.occupiedZones} zones`);
  console.log('By kind:', asset.stats.byKind);
  console.log(`Moved: ${moved.length}, Omitted: ${omitted.length}`);

  const omitReasons = {};
  for (const o of omitted) omitReasons[o.reason] = (omitReasons[o.reason] || 0) + 1;
  console.log('Omitted by reason:', omitReasons);

  const zoneStats = [];
  for (const [chunkId, rows] of Object.entries(asset.zones)) {
    let nearTris = 0;
    let farTris = 0;
    for (const r of rows) {
      nearTris += KIND_TRIANGLES[r.kind].near;
      farTris += KIND_TRIANGLES[r.kind].far;
    }
    const chunkMeta = manifest.chunks.find((c) => c.id === chunkId);
    zoneStats.push({
      chunkId,
      count: rows.length,
      nearTris,
      farTris,
      drawCalls: 1,
      cx: chunkMeta.worldPosition[0] + 125,
      cz: chunkMeta.worldPosition[2] + 125,
    });
  }
  zoneStats.sort((a, b) => b.nearTris - a.nearTris);
  console.log('\nTop 12 zones by near triangles:');
  for (const z of zoneStats.slice(0, 12)) {
    console.log(`  ${z.chunkId}: count=${z.count}, nearTris=${z.nearTris}, farTris=${z.farTris}, drawCalls=${z.drawCalls}`);
  }

  // Worst view near S-Bahn plaza (-255, -220): evaluate view radii (desktop/mobile)
  const plaza = [-255, -220];
  console.log('\nWorst view near S-Bahn plaza (-255, -220) across candidate view radii:');
  for (const radius of [80, 120, 160, 220, 300, 350]) {
    let count = 0, nearTris = 0, farTris = 0, mixedTris = 0;
    const hitZones = new Set();
    for (const [chunkId, rows] of Object.entries(asset.zones)) {
      for (const r of rows) {
        const d = Math.hypot(r.x - plaza[0], r.z - plaza[1]);
        if (d <= radius) {
          count++;
          hitZones.add(chunkId);
          nearTris += KIND_TRIANGLES[r.kind].near;
          farTris += KIND_TRIANGLES[r.kind].far;
          mixedTris += d <= 60 ? KIND_TRIANGLES[r.kind].near : KIND_TRIANGLES[r.kind].far;
        }
      }
    }
    console.log(
      `  radius=${radius}m: zones=${hitZones.size} (+${hitZones.size} drawCalls), items=${count}, allNear=${nearTris} tris, mixed(60m near)=${mixedTris} tris, allFar=${farTris} tris`,
    );
  }
}

export function readFurnitureOverrides(root) {
  const file = path.join(root, 'data', 'world-placement-overrides.json');
  if (!fs.existsSync(file)) return null;
  let store;
  try {
    store = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('World placement: invalid JSON in data/world-placement-overrides.json');
  }
  if (!store || typeof store !== 'object' || Array.isArray(store) || store.schema !== 'world-placement-overrides/1') {
    throw new Error('World placement: invalid override store schema');
  }
  if (store.furniture === undefined) return null;
  if (!store.furniture || typeof store.furniture !== 'object' || Array.isArray(store.furniture)) {
    throw new Error('World placement: invalid override type store furniture');
  }
  return Object.keys(store.furniture).length ? store.furniture : null;
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const report = args.includes('--report');
  const getArg = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : null;
  };

  const sourceJson = JSON.parse(fs.readFileSync(SOURCE_JSON_PATH, 'utf8'));
  const osmPath = resolveOsmPath(sourceJson, getArg('osm'));
  const outPath = getArg('out') ? path.resolve(getArg('out')) : DEFAULT_OUTPUT;

  const xml = fs.readFileSync(osmPath);
  const { manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset } = loadWorldInputs(ROOT);
  const overrides = readFurnitureOverrides(ROOT);
  const sourceFixes = readFurnitureSourceFixes(ROOT);

  const first = buildStreetFurnitureAsset({ xml, sourceJson, manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset, overrides, sourceFixes });
  const bytes1 = serializeAsset(first.asset);

  if (check) {
    const second = buildStreetFurnitureAsset({ xml, sourceJson, manifest, roadsAsset, collidersAsset, stationAsset, buildingsAsset, overrides, sourceFixes });
    const bytes2 = serializeAsset(second.asset);
    if (bytes1 !== bytes2) {
      throw new Error('Determinism check failed: two consecutive runs produced different bytes');
    }
    if (!fs.existsSync(outPath)) {
      throw new Error(`--check failed: ${outPath} does not exist`);
    }
    const existing = fs.readFileSync(outPath, 'utf8');
    if (existing !== bytes1) {
      throw new Error(`--check failed: ${outPath} differs from freshly generated bytes`);
    }
    console.log(`--check passed: ${outPath} (${Buffer.byteLength(bytes1)} bytes, deterministic across 2 runs)`);
    if (report) printReport(first.asset, first.moved, first.omitted, manifest);
    return;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bytes1, 'utf8');
  console.log(`Wrote ${outPath} (${Buffer.byteLength(bytes1)} bytes)`);
  printReport(first.asset, first.moved, first.omitted, manifest);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
