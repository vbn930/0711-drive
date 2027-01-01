/**
 * `campus-buildings/0.1`: hand-made buildings and made ground, one entry each.
 * Everything a new building needs is in this file; see scripts/buildings/build-buildings.mjs.
 */
import type { QualityProfile } from '../contracts/app.ts';
import type { BuildingFootprint, StaticCollider } from '../contracts/world.ts';
import type { BuildingReplacementRef, FetchLike, Vec2, Vec3 } from '../world3d/index.ts';

export const SUPPORTED_BUILDINGS_SCHEMA = 'campus-buildings/0.1';

export interface BuildingEntry extends BuildingReplacementRef {
  label: string;
  /** The building loads and unloads together with this chunk. */
  chunk: string;
  switchDistanceMobileM: number;
  /** Upward faces above this height show the aerial image from far away. */
  roofMinY: number;
  /** Model frame: metres, x east, z south, before `rotationYRad`. `holes` are open
   * courtyards cut out of the footprint of the outline containing them; their
   * edges are colliders too, so the yard stays open but walls block the car.
   * `corridor` keeps an existing campus building passage clear through the model.
   * `surfaces` and `volumes` add height-aware colliders. */
  colliders: {
    outlines: Vec2[][];
    holes?: Vec2[][];
    corridor?: { centerline: Vec2[]; halfWidthM: number };
    circles: Vec3[];
    surfaces?: [Vec3, Vec3, Vec3][];
    volumes?: { outline: Vec2[]; minY: number; maxY: number }[];
  };
  /** Optional replacement: kept out of the initial blocking download, LoD2 stays coherent until the model is ready. */
  fetchAfterStart?: boolean;
  /** False when far visual simplification omits car-height collider geometry. Near missing/loading then retains LoD2 in the interaction range. */
  farCollisionSafe?: boolean;
  /** Name in the game credits; scripts/check-world-licenses.mjs looks for it there. */
  creditName: string;
  /** Extra places where the browser test measures the budget with this building near. */
  budgetSpots?: { name: string; x: number; z: number; heading: number }[];
}

export interface SharedMaterialEntry {
  file: string;
  size: number;
  metresPerTile: number;
  meanColour: string;
  roughness: number;
  metalness: number;
  envMapIntensity: number;
  /** See-through material; everything else is opaque. */
  opacity?: number;
}

export type GroundMaterial = 'asphalt' | 'paving' | 'grass';

export interface GroundEntry {
  chunk: string;
  mask: string;
  area: Vec2[];
  base: GroundMaterial;
  /** Later zones cover earlier ones. `lot`: car park whose aisles have no kerbs of their own. */
  zones: { material: GroundMaterial; polygon: Vec2[]; lot?: boolean }[];
}

export interface BuildingsData {
  schema: string;
  attribution: string;
  sky: { zenith: string; horizon: string; trees: string; ground: string };
  groundFadeM: Record<QualityProfile, Vec2>;
  materials: Record<string, SharedMaterialEntry>;
  buildings: BuildingEntry[];
  ground: GroundEntry[];
}

const finite = (v: unknown, length: number): boolean =>
  Array.isArray(v) && v.length === length && v.every(Number.isFinite);
const ring = (v: unknown): boolean => Array.isArray(v) && v.length >= 3 && v.every((p) => finite(p, 2));
const validSurface = (v: unknown): boolean => {
  if(!Array.isArray(v)||v.length!==3||!v.every(p=>finite(p,3)))return false;
  const [a,b,c]=v as [Vec3,Vec3,Vec3];
  const u=b.map((x,i)=>x-a[i]),w=c.map((x,i)=>x-a[i]);
  return Math.hypot(u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0])>1e-8;
};
/** A physical outline needs real area and no zero-length closing/adjacent edge. */
const collisionRing = (v: unknown): boolean => {
  if (!ring(v)) return false;
  const points = v as Vec2[];
  let twiceArea = 0;
  for (let i=0; i<points.length; i++) {
    const [x,z] = points[i];
    const [nx,nz] = points[(i+1)%points.length];
    if (x === nx && z === nz) return false;
    twiceArea += (x-points[0][0])*(nz-points[0][1])-(z-points[0][1])*(nx-points[0][0]);
  }
  return Number.isFinite(twiceArea) && Math.abs(twiceArea)>0;
};
const text = (v: unknown): boolean => typeof v === 'string' && v.length > 0;
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function parseBuildingsData(raw: unknown): BuildingsData {
  const data = raw as BuildingsData | null;
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`Invalid buildings file: ${what}`);
  };
  need(!!data && typeof data === 'object', 'expected JSON object');
  const d = data!;
  need(d.schema === SUPPORTED_BUILDINGS_SCHEMA, `schema "${d.schema}", expected "${SUPPORTED_BUILDINGS_SCHEMA}"`);
  need(!!d.materials && !!d.sky && Array.isArray(d.buildings) && Array.isArray(d.ground), 'missing section');
  need(finite(d.groundFadeM?.desktop, 2) && finite(d.groundFadeM?.mobile, 2), 'groundFadeM');
  const ids = new Set<string>();
  const hidden = new Set<string>();
  const budgetNames = new Set<string>();
  for (const b of d.buildings) {
    const at = `building "${b?.id}"`;
    need(text(b?.id) && !ids.has(b.id), `${at}: missing or repeated id`);
    ids.add(b.id);
    need(text(b.chunk) && text(b.detailedGlb) && text(b.distantGlb), `${at}: chunk or model file`);
    need(finite(b.worldPosition, 3) && Number.isFinite(b.rotationYRad), `${at}: position`);
    need(Array.isArray(b.hideLod2Ids) && b.hideLod2Ids.length > 0 && b.hideLod2Ids.every(text), `${at}: hideLod2Ids`);
    for (const id of b.hideLod2Ids) {
      need(!hidden.has(id), `${at}: repeated hideLod2Id ${id}`);
      hidden.add(id);
    }
    need(positive(b.switchDistanceM) && positive(b.switchDistanceMobileM), `${at}: switch distances`);
    need(Number.isFinite(b.roofMinY), `${at}: roofMinY`);
    need(b.fetchAfterStart === undefined || typeof b.fetchAfterStart === 'boolean', `${at}: fetchAfterStart`);
    need(b.farCollisionSafe === undefined || typeof b.farCollisionSafe === 'boolean', `${at}: farCollisionSafe`);
    need(text(b.creditName), `${at}: creditName`);
    need(b.budgetSpots === undefined || (Array.isArray(b.budgetSpots) && b.budgetSpots.every((s) => !!s && text(s.name) && finite([s.x, s.z, s.heading], 3))), `${at}: budgetSpots`);
    for (const spot of b.budgetSpots ?? []) { need(!budgetNames.has(spot.name), `${at}: duplicate budget spot ${spot.name}`); budgetNames.add(spot.name); }
    need((b.trim ?? []).every((t) => text(t.lod2Id) && finite(t.boxMin, 3) && finite(t.boxMax, 3)), `${at}: trim`);
    need(
      Array.isArray(b.colliders?.outlines) && b.colliders.outlines.length > 0 &&
        b.colliders.outlines.every(collisionRing) &&
        (b.colliders.holes === undefined ||
          (Array.isArray(b.colliders.holes) && b.colliders.holes.every(collisionRing))) &&
        (b.colliders.corridor === undefined ||
          (Array.isArray(b.colliders.corridor.centerline) &&
            b.colliders.corridor.centerline.length >= 2 &&
            b.colliders.corridor.centerline.every((p) => finite(p, 2)) &&
            positive(b.colliders.corridor.halfWidthM))) &&
        Array.isArray(b.colliders.circles) &&
        b.colliders.circles.every((c) => finite(c, 3) && c[2] > 0) &&
        (b.colliders.surfaces === undefined || (Array.isArray(b.colliders.surfaces) && b.colliders.surfaces.length <= 4000 && b.colliders.surfaces.every(validSurface))) &&
        (b.colliders.volumes === undefined || (Array.isArray(b.colliders.volumes) && b.colliders.volumes.every(v => !!v && collisionRing(v.outline) && Number.isFinite(v.minY) && Number.isFinite(v.maxY) && v.minY < v.maxY))),
      `${at}: colliders`,
    );
  }
  for (const g of d.ground) {
    const known = (m: string) => m in d.materials;
    need(text(g?.chunk) && text(g.mask) && ring(g.area) && known(g.base), `ground "${g?.chunk}"`);
    need(Array.isArray(g.zones) && g.zones.every((z) => known(z.material) && ring(z.polygon)), `ground "${g.chunk}": zones`);
  }
  return d;
}

export async function loadBuildingsData(url: string, fetchImpl: FetchLike): Promise<BuildingsData> {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return parseBuildingsData(await res.json());
}

/** Model-frame x/z to world x/z. */
export function toWorldXZ(b: BuildingReplacementRef, x: number, z: number): Vec2 {
  const c = Math.cos(b.rotationYRad);
  const s = Math.sin(b.rotationYRad);
  return [b.worldPosition[0] + x * c + z * s, b.worldPosition[2] - x * s + z * c];
}

/** World x/z to model-frame x/z. */
export function toModelXZ(b: BuildingReplacementRef, x: number, z: number): Vec2 {
  const c = Math.cos(b.rotationYRad);
  const s = Math.sin(b.rotationYRad);
  const dx = x - b.worldPosition[0];
  const dz = z - b.worldPosition[2];
  return [dx * c - dz * s, dx * s + dz * c];
}

/** LOD selection must encompass height-aware bridges/stairs as well as the
 * base outline. Legacy entries keep precisely their established bounds. */
export function buildingInteractionPoints(b: BuildingEntry): Vec2[] {
  const points=b.colliders.outlines.flat();
  if (b.colliders.surfaces) {
    for(const tri of b.colliders.surfaces)for(const [x,,z] of tri)points.push([x,z]);
    for(const volume of b.colliders.volumes??[])points.push(...volume.outline);
  }
  return points;
}

/** Collider groups of one building: `lod2` applies until the model is shown, `model` from then on. */
export const lod2Group = (id: string): string => `lod2:${id}`;
export const modelGroup = (id: string): string => `model:${id}`;

export interface BuildingColliders {
  colliders: StaticCollider[];
  footprints: BuildingFootprint[];
}

/**
 * The LoD2 colliders with those of replaced buildings put in a group, plus the
 * colliders of the models. What blocks the car always matches what is drawn.
 */
export function mergeBuildingColliders(
  lod2: { colliders: readonly StaticCollider[]; footprints: readonly BuildingFootprint[] },
  buildings: readonly BuildingEntry[],
): BuildingColliders {
  const owner = new Map<string, string>();
  for (const b of buildings) for (const id of b.hideLod2Ids) owner.set(id, lod2Group(b.id));
  const colliders: StaticCollider[] = lod2.colliders.map((c) => {
    const group = c.kind === 'building' ? owner.get(c.sourceId) : undefined;
    return group ? { ...c, group } : c;
  });
  const footprints: BuildingFootprint[] = lod2.footprints.map((f) => {
    const group = owner.get(f.id);
    return group ? { ...f, group } : f;
  });
  for (const b of buildings) {
    const base = { kind: 'building' as const, sourceId: b.id, group: modelGroup(b.id) };
    const holes = (b.colliders.holes ?? []).map((hole) => ({
      model: hole,
      world: hole.map(([x, z]) => toWorldXZ(b, x, z)),
    }));
    const corridor = b.colliders.corridor
      ? {
          centerline: b.colliders.corridor.centerline.map(([x, z]) => toWorldXZ(b, x, z)),
          halfWidthM: b.colliders.corridor.halfWidthM,
        }
      : null;
    /** Cuts passage portions out of wall colliders; the footprint corridor keeps isClear open. */
    const addSegment = (ax: number, az: number, bx: number, bz: number) => {
      if (!corridor) {
        colliders.push({ ...base, shape: 'segment', ax, az, bx, bz });
        return;
      }
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 1e-9) return;
      const steps = Math.max(1, Math.ceil(length / 0.05));
      const line = corridor.centerline;
      const outside = (t: number) => {
        const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        for (let i = 1; i < line.length; i++) {
          const [p0, p1] = [line[i - 1], line[i]];
          const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
          const u = Math.max(0, Math.min(1, ((x - p0[0]) * dx + (z - p0[1]) * dz) / (dx * dx + dz * dz || 1)));
          if (Math.hypot(x - p0[0] - dx * u, z - p0[1] - dz * u) <= corridor.halfWidthM) return false;
        }
        return true;
      };
      let start: number | null = null;
      const emit = (t0: number, t1: number) => {
        const x0 = ax + (bx - ax) * t0, z0 = az + (bz - az) * t0;
        const x1 = ax + (bx - ax) * t1, z1 = az + (bz - az) * t1;
        if (Math.hypot(x1 - x0, z1 - z0) > 0.01) colliders.push({ ...base, shape: 'segment', ax: x0, az: z0, bx: x1, bz: z1 });
      };
      for (let i = 0; i <= steps; i++) {
        const t = i / steps, open = outside(t);
        if (open && start === null) start = t;
        if (!open && start !== null) { emit(start, (i - 1) / steps); start = null; }
      }
      if (start !== null) emit(start, 1);
    };
    for (const outline of b.colliders.outlines) {
      const world = outline.map(([x, z]) => toWorldXZ(b, x, z));
      world.forEach(([ax, az], i) => {
        const [bx, bz] = world[(i + 1) % world.length];
        addSegment(ax, az, bx, bz);
      });
      const inside = holes.filter((h) => insidePolygon(outline, h.model[0][0], h.model[0][1]));
      footprints.push({
        id: b.id,
        group: base.group,
        rings: [world.flat(), ...inside.map((h) => h.world.flat())],
        ...(corridor ? { corridor } : {}),
      });
    }
    for (const hole of holes) {
      const world = hole.world;
      world.forEach(([ax, az], i) => {
        const [bx, bz] = world[(i + 1) % world.length];
        addSegment(ax, az, bx, bz);
      });
    }
    for (const v of b.colliders.volumes ?? []) {
      const world = v.outline.map(([x,z]) => toWorldXZ(b,x,z));
      footprints.push({ id:b.id, group:base.group, rings:[world.flat()], minY:v.minY+b.worldPosition[1], maxY:v.maxY+b.worldPosition[1] });
    }
    for (const surface of b.colliders.surfaces ?? []) {
      const vertices = surface.map(([x, y, z]) => {
        const [wx, wz] = toWorldXZ(b, x, z);
        return [wx, y + b.worldPosition[1], wz] as Vec3;
      }) as [Vec3, Vec3, Vec3];
      colliders.push({ ...base, shape: 'surface', vertices });
    }
    for (const [x, z, radius] of b.colliders.circles) {
      const [wx, wz] = toWorldXZ(b, x, z);
      colliders.push({ ...base, shape: 'circle', x: wx, z: wz, radius });
    }
  }
  return { colliders, footprints };
}

function insidePolygon(polygon: readonly Vec2[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i];
    const [xj, zj] = polygon[j];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) inside = !inside;
  }
  return inside;
}

/** Answers questions about the made ground for physics and the road layer. */
export interface GroundPlan {
  /** Inside an area with made ground. */
  covers(x: number, z: number): boolean;
  /** Inside a car park whose aisles merge with the ground around them. */
  isLot(x: number, z: number): boolean;
  /** World rings of the same authored lot surfaces, for exact road clipping. */
  lotRings?: readonly (readonly (readonly [number,number])[])[];
}

export function createGroundPlan(ground: readonly GroundEntry[]): GroundPlan {
  const areas = ground.map((g) => {
    const xs = g.area.map((p) => p[0]);
    const zs = g.area.map((p) => p[1]);
    return {
      minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs),
      polygon: g.area,
      lots: g.zones.filter((zone) => zone.lot).map((zone) => zone.polygon),
    };
  });
  const areaAt = (x: number, z: number) =>
    areas.find((a) => x >= a.minX && x <= a.maxX && z >= a.minZ && z <= a.maxZ && insidePolygon(a.polygon, x, z));
  return {
    covers: (x, z) => areaAt(x, z) !== undefined,
    isLot: (x, z) => areaAt(x, z)?.lots.some((lot) => insidePolygon(lot, x, z)) ?? false,
    lotRings: areas.flatMap(a=>a.lots),
  };
}
