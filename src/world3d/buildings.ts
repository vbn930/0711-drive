import * as THREE from 'three';
import { selectHouseWallLook } from './houseWalls.ts';
import type {
  Bounds4,
  BuildingData,
  BuildingReplacementRef,
  PassThroughSpec,
  TexturesManifest,
  Vec2,
  Vec3,
} from './types.ts';

export const MIN_SURFACE_AREA_M2 = 0.05;

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

export interface TriangulatedSurface {
  positions: number[];
  normals: number[];
  indices: number[];
  normal: Point3;
  area: number;
}

export function parseAndCleanRing(flat: number[]): Point3[] {
  const pts: Point3[] = [];
  const eps = 1e-4;
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const x = flat[i];
    const y = flat[i + 1];
    const z = flat[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    const prev = pts[pts.length - 1];
    if (
      prev &&
      Math.abs(prev.x - x) < eps &&
      Math.abs(prev.y - y) < eps &&
      Math.abs(prev.z - z) < eps
    ) {
      continue;
    }
    pts.push({ x, y, z });
  }
  while (pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (
      Math.abs(first.x - last.x) < eps &&
      Math.abs(first.y - last.y) < eps &&
      Math.abs(first.z - last.z) < eps
    ) {
      pts.pop();
    } else {
      break;
    }
  }
  return pts;
}

export function computeNewellNormalAndArea(ring: Point3[]): {
  normal: Point3;
  area: number;
} {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    nx += (p.y - q.y) * (p.z + q.z);
    ny += (p.z - q.z) * (p.x + q.x);
    nz += (p.x - q.x) * (p.y + q.y);
  }
  const mag = Math.hypot(nx, ny, nz);
  if (mag < 1e-10) {
    return { normal: { x: 0, y: 1, z: 0 }, area: 0 };
  }
  return {
    normal: { x: nx / mag, y: ny / mag, z: nz / mag },
    area: mag * 0.5,
  };
}

/**
 * Triangulate a 3D planar polygon with optional interior holes using
 * dominant-axis projection and THREE.ShapeUtils.triangulateShape.
 * Preserves outward winding matching the Newell normal and skips degenerate faces.
 */
export function triangulatePolygon3D(
  rings: number[][],
  minArea = MIN_SURFACE_AREA_M2,
): TriangulatedSurface | null {
  if (rings.length === 0) return null;
  const outer = parseAndCleanRing(rings[0]);
  if (outer.length < 3) return null;

  const { normal, area } = computeNewellNormalAndArea(outer);
  if (area < minArea) return null;

  const holes: Point3[][] = [];
  for (let i = 1; i < rings.length; i++) {
    const hole = parseAndCleanRing(rings[i]);
    if (hole.length >= 3) {
      holes.push(hole);
    }
  }

  const ax = Math.abs(normal.x);
  const ay = Math.abs(normal.y);
  const az = Math.abs(normal.z);

  const project = (p: Point3): THREE.Vector2 => {
    if (ax >= ay && ax >= az) {
      return new THREE.Vector2(p.y, p.z);
    }
    if (ay >= ax && ay >= az) {
      return new THREE.Vector2(p.x, p.z);
    }
    return new THREE.Vector2(p.x, p.y);
  };

  const contour2d = outer.map(project);
  const holes2d = holes.map((h) => h.map(project));

  let faces: number[][];
  try {
    faces = THREE.ShapeUtils.triangulateShape(contour2d, holes2d);
  } catch {
    return null;
  }
  if (!faces || faces.length === 0) return null;

  const allPts: Point3[] = [...outer];
  for (const h of holes) {
    for (const p of h) allPts.push(p);
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (const p of allPts) {
    positions.push(p.x, p.y, p.z);
    normals.push(normal.x, normal.y, normal.z);
  }

  for (const face of faces) {
    const i0 = face[0];
    let i1 = face[1];
    let i2 = face[2];
    const a = allPts[i0];
    const b = allPts[i1];
    const c = allPts[i2];
    if (!a || !b || !c) continue;

    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const acx = c.x - a.x;
    const acy = c.y - a.y;
    const acz = c.z - a.z;

    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;

    const crossLen = Math.hypot(cx, cy, cz);
    if (crossLen < 1e-8) continue;

    const dot = cx * normal.x + cy * normal.y + cz * normal.z;
    if (dot < 0) {
      const tmp = i1;
      i1 = i2;
      i2 = tmp;
    }
    indices.push(i0, i1, i2);
  }

  if (indices.length === 0) return null;
  return { positions, normals, indices, normal, area };
}

export function selectWallTextureKey(
  building: Pick<BuildingData, 'id' | 'function' | 'measuredHeight'>,
  manifest: TexturesManifest,
): string {
  const override = manifest.rules.landmarkOverrides[building.id];
  if (override && manifest.textures[override]) {
    return override;
  }
  const fn = building.function ?? '';
  const height = building.measuredHeight ?? 0;
  for (const rule of manifest.rules.byFunction) {
    if (!fn.startsWith(rule.prefix)) continue;
    if (rule.minHeight !== undefined && height < rule.minHeight) continue;
    if (manifest.textures[rule.texture]) {
      return rule.texture;
    }
  }
  return 'facade_tiles';
}

export function computeRoofUV(
  lx: number,
  lz: number,
  boundsLocal: Bounds4,
): [number, number] {
  const [x0, z0, x1, z1] = boundsLocal;
  const u = (lx - x0) / (x1 - x0);
  const v = 1 - (lz - z0) / (z1 - z0);
  return [u, v];
}

export function computeWallUV(
  p: Point3,
  normal: Point3,
  baseY: number,
  repeatW: number,
  repeatH: number,
): [number, number] {
  const hLen = Math.hypot(normal.x, normal.z);
  let tx = 1;
  let tz = 0;
  if (hLen > 1e-4) {
    const nx = normal.x / hLen;
    const nz = normal.z / hLen;
    tx = nz;
    tz = -nx;
  }
  const u = (p.x * tx + p.z * tz) / repeatW;
  const v = (p.y - baseY) / repeatH;
  return [u, v];
}

function distPointToSegmentXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function minDistanceToPolylineXZ(
  px: number,
  pz: number,
  polylineLocal: Vec3[],
): number {
  let best = Infinity;
  for (let i = 0; i < polylineLocal.length - 1; i++) {
    const a = polylineLocal[i];
    const b = polylineLocal[i + 1];
    const d = distPointToSegmentXZ(px, pz, a[0], a[2], b[0], b[2]);
    if (d < best) best = d;
  }
  return best;
}

/** One roadway through a building, in chunk-local coordinates. */
interface Corridor {
  line: Vec3[];
  halfWidthM: number;
  clearanceM: number;
}

function segmentDistanceXZ(a: Point3, b: Point3, c: Vec3, d: Vec3): number {
  const side = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
  if (
    side(a.x, a.z, b.x, b.z, c[0], c[2]) * side(a.x, a.z, b.x, b.z, d[0], d[2]) < 0 &&
    side(c[0], c[2], d[0], d[2], a.x, a.z) * side(c[0], c[2], d[0], d[2], b.x, b.z) < 0
  ) {
    return 0;
  }
  return Math.min(
    distPointToSegmentXZ(a.x, a.z, c[0], c[2], d[0], d[2]),
    distPointToSegmentXZ(b.x, b.z, c[0], c[2], d[0], d[2]),
    distPointToSegmentXZ(c[0], c[2], a.x, a.z, b.x, b.z),
    distPointToSegmentXZ(d[0], d[2], a.x, a.z, b.x, b.z),
  );
}

function pointInRingXZ(x: number, z: number, ring: Point3[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * True if the roadway envelope overlaps the ground ring. A wide footprint can
 * cover the road without having any vertex near it.
 */
function ringTouchesCorridor(ring: Point3[], corridor: Corridor): boolean {
  const { line, halfWidthM } = corridor;
  if (line.some((p) => pointInRingXZ(p[0], p[2], ring))) return true;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (let k = 0; k + 1 < line.length; k++) {
      if (segmentDistanceXZ(a, b, line[k], line[k + 1]) <= halfWidthM) return true;
    }
  }
  return false;
}

/**
 * Split a vertical wall polygon of a pass-through building along its horizontal
 * span so that portions within `corridorHalfWidthM` of the roadway are raised to
 * `terrainY + assumedClearanceM`, leaving bridge abutments intact on both sides
 * and an open vehicle tunnel underneath (CONTRACT.md section 5.6).
 */
export function clipWallSurfaceForPassThrough(
  rings: number[][],
  passThrough: PassThroughSpec,
  loopLocal: Vec3[],
  sampleTerrainLocalY: (lx: number, lz: number) => number,
): number[][][] {
  return clipWallForCorridors(
    rings,
    [
      {
        line: loopLocal,
        halfWidthM: passThrough.corridorHalfWidthM,
        clearanceM: passThrough.assumedClearanceM,
      },
    ],
    sampleTerrainLocalY,
  );
}

function clipWallForCorridors(
  rings: number[][],
  corridors: readonly Corridor[],
  sampleTerrainLocalY: (lx: number, lz: number) => number,
): number[][][] {
  const outer = parseAndCleanRing(rings[0]);
  if (outer.length < 3) return [rings];

  const { normal, area } = computeNewellNormalAndArea(outer);
  if (area < MIN_SURFACE_AREA_M2) return [];

  if (Math.abs(normal.y) > 0.5) return [rings];

  const hLen = Math.hypot(normal.x, normal.z);
  if (hLen < 1e-4) return [rings];
  const tx = normal.z / hLen;
  const tz = -normal.x / hLen;

  let minS = Infinity;
  let maxS = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let pMinS = outer[0];
  let pMaxS = outer[0];

  for (const p of outer) {
    const s = p.x * tx + p.z * tz;
    if (s < minS) {
      minS = s;
      pMinS = p;
    }
    if (s > maxS) {
      maxS = s;
      pMaxS = p;
    }
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const span = maxS - minS;
  if (span < 0.05) return [rings];

  const steps = Math.max(4, Math.ceil(span / 0.5));
  /** Clearance of the roadway under each step, or null outside every corridor. */
  const clearances: (number | null)[] = new Array(steps);
  let anyInside = false;
  let maxClearanceY = -Infinity;

  for (let i = 0; i < steps; i++) {
    const frac = (i + 0.5) / steps;
    const x = pMinS.x + (pMaxS.x - pMinS.x) * frac;
    const z = pMinS.z + (pMaxS.z - pMinS.z) * frac;
    let clearance: number | null = null;
    for (const c of corridors) {
      if (minDistanceToPolylineXZ(x, z, c.line) > c.halfWidthM) continue;
      clearance = Math.max(clearance ?? 0, c.clearanceM);
    }
    clearances[i] = clearance;
    if (clearance !== null) {
      anyInside = true;
      const clearanceY = sampleTerrainLocalY(x, z) + clearance;
      if (clearanceY > maxClearanceY) {
        maxClearanceY = clearanceY;
      }
    }
  }

  // Preserve upper sloped/stepped fascia walls that already clear the roadway envelope (M3)
  if (!anyInside || minY >= maxClearanceY - 1e-3) return [rings];

  const outPolygons: number[][][] = [];
  let segStart = 0;
  while (segStart < steps) {
    const clearance = clearances[segStart];
    let segEnd = segStart + 1;
    while (segEnd < steps && clearances[segEnd] === clearance) segEnd++;

    const f0 = segStart / steps;
    const f1 = segEnd / steps;
    const x0 = pMinS.x + (pMaxS.x - pMinS.x) * f0;
    const z0 = pMinS.z + (pMaxS.z - pMinS.z) * f0;
    const x1 = pMinS.x + (pMaxS.x - pMinS.x) * f1;
    const z1 = pMinS.z + (pMaxS.z - pMinS.z) * f1;

    let botY = minY;
    if (clearance !== null) {
      const midX = (x0 + x1) * 0.5;
      const midZ = (z0 + z1) * 0.5;
      const terrY = sampleTerrainLocalY(midX, midZ);
      botY = Math.max(minY, terrY + clearance);
    }

    if (maxY - botY > 0.15) {
      const qA: Point3 = { x: x0, y: botY, z: z0 };
      const qB: Point3 = { x: x1, y: botY, z: z1 };
      const qC: Point3 = { x: x1, y: maxY, z: z1 };
      const qD: Point3 = { x: x0, y: maxY, z: z0 };
      const test = computeNewellNormalAndArea([qA, qB, qC, qD]);
      const dot =
        test.normal.x * normal.x +
        test.normal.y * normal.y +
        test.normal.z * normal.z;
      const ordered = dot >= 0 ? [qA, qB, qC, qD] : [qA, qD, qC, qB];
      outPolygons.push([
        [
          ordered[0].x, ordered[0].y, ordered[0].z,
          ordered[1].x, ordered[1].y, ordered[1].z,
          ordered[2].x, ordered[2].y, ordered[2].z,
          ordered[3].x, ordered[3].y, ordered[3].z,
        ],
      ]);
    }
    segStart = segEnd;
  }

  return outPolygons;
}

function hashBuildingId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function buildingAccentTint(building: BuildingData): [number, number, number] {
  switch (building.id) {
    case 'DEBW_5221000QfQm':
    case 'DEBW_5221000Qfvo':
      return [0.91, 0.95, 1.0];
    case 'DEBW_5221000Qycz':
      return [0.97, 0.95, 0.91];
    case 'DEBW_5221000Qh4s':
      return [0.98, 0.97, 0.94];
    case 'DEBW_5221000QfxH':
      return [0.94, 0.96, 0.99];
    case 'DEBW_52211z0001w':
      return [0.99, 0.96, 0.93];
    default: {
      const h = hashBuildingId(building.id);
      const warm = 0.93 + h * 0.1;
      const cool = 0.93 + (1 - h) * 0.08;
      return [warm, (warm + cool) * 0.5, cool];
    }
  }
}

interface GeometryAccumulator {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  houseWallLooks: number[];
  indices: number[];
  vertexCount: number;
}

function createAccumulator(): GeometryAccumulator {
  return {
    positions: [],
    normals: [],
    uvs: [],
    colors: [],
    houseWallLooks: [],
    indices: [],
    vertexCount: 0,
  };
}

function finalizeAccumulator(
  acc: GeometryAccumulator,
  includeColors: boolean,
): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(acc.positions, 3),
  );
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
  if (includeColors) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
  }
  if (acc.houseWallLooks.length) geo.setAttribute('houseWallLook', new THREE.Uint8BufferAttribute(acc.houseWallLooks, 1));
  geo.setIndex(acc.indices);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export interface ChunkBuildingGeometries {
  roofGeometry: THREE.BufferGeometry | null;
  wallGeometries: Map<string, THREE.BufferGeometry>;
  buildingCount: number;
  skippedDegenerateSurfaces: number;
}

export interface BuildChunkBuildingsOptions {
  buildings: BuildingData[];
  roofBoundsLocal: Bounds4;
  texturesManifest: TexturesManifest;
  passThroughSpecs: PassThroughSpec[];
  /** Route loop, the corridor of specs that have no `centerline` of their own. */
  loopLocal: Vec3[];
  /** Chunk world x/z, which maps `centerline` (world) into chunk-local. */
  originXZ?: Vec2;
  /** LoD2 ids drawn by a replacement model instead (v0.4 GLB hook). */
  hiddenBuildingIds?: ReadonlySet<string>;
  /** Keep original walls for all replacement IDs, including partially trimmed LoD2. */
  protectedHouseWallIds?: ReadonlySet<string>;
  sampleTerrainLocalY: (lx: number, lz: number) => number;
}

/** Union of the LoD2 ids listed by any of the `replacements` entries. */
export function collectHiddenBuildingIds(
  ...lists: (readonly BuildingReplacementRef[] | undefined)[]
): Set<string> {
  const ids = new Set<string>();
  for (const list of lists) {
    for (const ref of list ?? []) {
      for (const id of ref.hideLod2Ids ?? []) ids.add(id);
    }
  }
  return ids;
}

/** All LoD2 host IDs owned by detailed models, including partial trim hosts. */
export function collectProtectedHouseWallIds(
  ...lists: (readonly BuildingReplacementRef[] | undefined)[]
): Set<string> {
  const ids = collectHiddenBuildingIds(...lists);
  for (const list of lists) for (const ref of list ?? []) {
    for (const trim of ref.trim ?? []) ids.add(trim.lod2Id);
  }
  return ids;
}

/**
 * Take the parts drawn by replacement models out of a chunk: whole buildings
 * named by `hideLod2Ids` and the surfaces inside a `trim` box. They come back
 * per replacement id, so they can be shown until the model is ready.
 */
export function splitReplacedBuildings(
  buildings: readonly BuildingData[],
  refs: readonly BuildingReplacementRef[],
  originXZ: Vec2,
): { kept: BuildingData[]; replaced: Map<string, BuildingData[]> } {
  const replaced = new Map<string, BuildingData[]>();
  const put = (id: string, building: BuildingData) => {
    const list = replaced.get(id);
    if (list) list.push(building);
    else replaced.set(id, [building]);
  };
  const kept: BuildingData[] = [];
  for (const building of buildings) {
    const owner = refs.find((ref) => ref.hideLod2Ids.includes(building.id));
    if (owner) {
      put(owner.id, building);
      continue;
    }
    let surfaces = building.surfaces;
    for (const ref of refs) {
      for (const trim of ref.trim ?? []) {
        if (trim.lod2Id !== building.id) continue;
        const cos = Math.cos(ref.rotationYRad);
        const sin = Math.sin(ref.rotationYRad);
        const inBox = (surface: BuildingData['surfaces'][number]) => {
          const ring = surface.rings[0];
          for (let i = 0; i + 2 < ring.length; i += 3) {
            const dx = ring[i] + originXZ[0] - ref.worldPosition[0];
            const dz = ring[i + 2] + originXZ[1] - ref.worldPosition[2];
            const p = [dx * cos - dz * sin, ring[i + 1] - ref.worldPosition[1], dx * sin + dz * cos];
            if (p.some((v, k) => v < trim.boxMin[k] || v > trim.boxMax[k])) return false;
          }
          return ring.length > 0;
        };
        const cut = surfaces.filter(inBox);
        if (cut.length === 0) continue;
        surfaces = surfaces.filter((surface) => !cut.includes(surface));
        put(ref.id, { ...building, surfaces: cut });
      }
    }
    kept.push(surfaces === building.surfaces ? building : { ...building, surfaces });
  }
  return { kept, replaced };
}

/**
 * Merge all roofs in a chunk into 1 BufferGeometry and all walls grouped by
 * texture key into <= 6 BufferGeometries.
 */
export function buildChunkBuildingGeometries(
  options: BuildChunkBuildingsOptions,
): ChunkBuildingGeometries {
  const {
    buildings,
    roofBoundsLocal,
    texturesManifest,
    passThroughSpecs,
    loopLocal,
    sampleTerrainLocalY,
    originXZ = [0, 0],
    hiddenBuildingIds,
    protectedHouseWallIds,
  } = options;

  const corridorsById = new Map<string, Corridor[]>();
  for (const spec of passThroughSpecs) {
    const line: Vec3[] = spec.centerline
      ? spec.centerline.map(([x, z]) => [x - originXZ[0], 0, z - originXZ[1]])
      : loopLocal;
    const list = corridorsById.get(spec.buildingId) ?? [];
    list.push({
      line,
      halfWidthM: spec.corridorHalfWidthM,
      clearanceM: spec.assumedClearanceM,
    });
    corridorsById.set(spec.buildingId, list);
  }

  const roofAcc = createAccumulator();
  const wallAccs = new Map<string, GeometryAccumulator>();
  let skippedDegenerateSurfaces = 0;
  let buildingCount = 0;

  for (const building of buildings) {
    if (hiddenBuildingIds?.has(building.id)) continue;
    buildingCount++;
    const texKey = selectWallTextureKey(building, texturesManifest);
    const houseWallLook = selectHouseWallLook(building, texKey, texturesManifest, protectedHouseWallIds);
    const texEntry = texturesManifest.textures[texKey];
    const [repeatW, repeatH] = texEntry ? texEntry.metresPerRepeat : [4, 4];
    const corridors = corridorsById.get(building.id);
    const [tintR, tintG, tintB] = buildingAccentTint(building);

    for (const surface of building.surfaces) {
      // LoD2 has no ceiling inside a passage cut out of a solid. Lift the
      // downward-facing footprint panels next to the road to form its soffit.
      // Reuse the wall batch so this costs no additional draw call.
      const soffit = surface.kind === 'ground';
      let soffitClearance = 0;
      if (soffit) {
        if (!corridors) continue;
        const ring = parseAndCleanRing(surface.rings[0]);
        for (const c of corridors) {
          if (ringTouchesCorridor(ring, c)) soffitClearance = Math.max(soffitClearance, c.clearanceM);
        }
        if (soffitClearance === 0) continue;
      }

      if (surface.kind === 'roof') {
        const tri = triangulatePolygon3D(surface.rings);
        if (!tri) {
          skippedDegenerateSurfaces++;
          continue;
        }
        const baseVertex = roofAcc.vertexCount;
        const vCount = tri.positions.length / 3;
        for (let i = 0; i < vCount; i++) {
          const lx = tri.positions[i * 3];
          const ly = tri.positions[i * 3 + 1];
          const lz = tri.positions[i * 3 + 2];
          roofAcc.positions.push(lx, ly, lz);
          roofAcc.normals.push(
            tri.normals[i * 3],
            tri.normals[i * 3 + 1],
            tri.normals[i * 3 + 2],
          );
          const [u, v] = computeRoofUV(lx, lz, roofBoundsLocal);
          roofAcc.uvs.push(u, v);
        }
        for (const idx of tri.indices) {
          roofAcc.indices.push(baseVertex + idx);
        }
        roofAcc.vertexCount += vCount;
        continue;
      }

      const ringSets = corridors && !soffit
        ? clipWallForCorridors(surface.rings, corridors, sampleTerrainLocalY)
        : [surface.rings];

      let acc = wallAccs.get(texKey);
      if (!acc) {
        acc = createAccumulator();
        wallAccs.set(texKey, acc);
      }

      for (const ringSet of ringSets) {
        const tri = triangulatePolygon3D(ringSet);
        if (!tri) {
          skippedDegenerateSurfaces++;
          continue;
        }
        const baseVertex = acc.vertexCount;
        const vCount = tri.positions.length / 3;
        const heightSpan = Math.max(building.measuredHeight ?? 10, 4);

        for (let i = 0; i < vCount; i++) {
          const lx = tri.positions[i * 3];
          const lz = tri.positions[i * 3 + 2];
          const ly = soffit
            ? sampleTerrainLocalY(lx, lz) + soffitClearance
            : tri.positions[i * 3 + 1];
          acc.positions.push(lx, ly, lz);
          acc.normals.push(
            tri.normals[i * 3],
            tri.normals[i * 3 + 1],
            tri.normals[i * 3 + 2],
          );
          const [u, v] = computeWallUV(
            { x: lx, y: ly, z: lz },
            tri.normal,
            building.baseY,
            repeatW,
            repeatH,
          );
          acc.uvs.push(u, v);
          if (texKey === 'punched_brick') acc.houseWallLooks.push(houseWallLook);

          const relH = Math.max(0, ly - building.baseY);
          const plinthAo =
            relH < 1.2
              ? 0.84 + (relH / 1.2) * 0.1
              : 0.94 + Math.min(1, relH / heightSpan) * 0.08;
          acc.colors.push(
            Math.min(1, tintR * plinthAo),
            Math.min(1, tintG * plinthAo),
            Math.min(1, tintB * plinthAo),
          );
        }
        for (const idx of tri.indices) {
          acc.indices.push(baseVertex + idx);
        }
        acc.vertexCount += vCount;
      }
    }
  }

  const wallGeometries = new Map<string, THREE.BufferGeometry>();
  for (const [key, acc] of wallAccs.entries()) {
    const geo = finalizeAccumulator(acc, true);
    if (geo) wallGeometries.set(key, geo);
  }

  return {
    roofGeometry: finalizeAccumulator(roofAcc, false),
    wallGeometries,
    buildingCount,
    skippedDegenerateSurfaces,
  };
}
