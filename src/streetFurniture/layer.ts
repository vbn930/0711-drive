import * as THREE from 'three';
import type { ChunkContext, ChunkLayer, QualityProfile } from '../contracts/app.ts';
import type { CircleCollider, HeightSampler, StaticCollider } from '../contracts/world.ts';
import {
  createStreetFurnitureSector,
  getSharedStreetFurnitureMaterial,
  getStreetFurnitureNightGlow,
  setStreetFurnitureNightGlow,
  STREET_FURNITURE_KINDS,
  type StreetFurnitureKind,
  type StreetFurnitureLod,
  type StreetFurniturePlacement,
  type StreetFurnitureSector,
} from './index.ts';

export { setStreetFurnitureNightGlow, getStreetFurnitureNightGlow };

export const STREET_FURNITURE_SCHEMA = 'campus-street-furniture/0.1';

/** Profile view distances and near/far LOD switch distances (metres).
 * Lamps and signs keep the full range; compact ground props (racks, benches,
 * bins, bollards, blocks) switch to far LOD sooner and cull closer on mobile. */
export const STREET_FURNITURE_RANGE: Record<QualityProfile, {
  viewM: number;
  nearM: number;
  smallViewM: number;
  smallNearM: number;
}> = {
  desktop: { viewM: 220, nearM: 80, smallViewM: 220, smallNearM: 80 },
  mobile: { viewM: 120, nearM: 55, smallViewM: 80, smallNearM: 28 },
};

const LOD_HYSTERESIS = 1.15;
/** Placement LOD is a pure function of the camera's 4 m grid cell. */
const LOD_CELL_M = 4;

/** Compact ground props whose near detail is only needed close to the camera. */
const COMPACT_PROP_KINDS: ReadonlySet<StreetFurnitureKind> = new Set<StreetFurnitureKind>([
  'sphereBollard', 'postBollard', 'cycleRack', 'bench', 'bin', 'concreteBlock',
]);

/**
 * Lightweight physical CircleCollider radii (metres) for solid street furniture.
 * Only vertical poles and bollards collide; benches, bins, racks, and signs stay
 * pass-through (matching campus signs) so they never snag driveways or paths.
 */
export const STREET_FURNITURE_COLLIDER_RADIUS: Partial<Record<StreetFurnitureKind, number>> = {
  roadLamp: 0.12,
  pedestrianLamp: 0.10,
  postBollard: 0.10,
  sphereBollard: 0.22,
};

export interface StreetFurnitureAssetRow {
  readonly kind: StreetFurnitureKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  readonly headingEstimated?: boolean;
  readonly osmNodeId?: string;
}

export interface StreetFurnitureAsset {
  readonly schema: typeof STREET_FURNITURE_SCHEMA;
  readonly license: string;
  readonly attribution: string;
  readonly zones: Readonly<Record<string, readonly StreetFurnitureAssetRow[]>>;
}

export interface StreetFurnitureWarmupSpec {
  readonly material: THREE.Material;
}

export interface StreetFurnitureRuntimeStats {
  readonly visibleZones: number;
  readonly nearZones: number;
  readonly farZones: number;
  readonly visibleInstances: number;
  readonly visibleTriangles: number;
  readonly visibleDrawCalls: number;
  readonly colliderCount: number;
  readonly nightGlow: number;
}

export interface StreetFurnitureLayerBundle {
  readonly layer: ChunkLayer;
  readonly colliders: readonly StaticCollider[];
  readonly warmupMaterials: readonly StreetFurnitureWarmupSpec[];
  update(x: number, z: number, viewDistanceScale?: number): void;
  stats(): StreetFurnitureRuntimeStats;
  dispose(): void;
}

const VALID_KINDS = new Set<string>(STREET_FURNITURE_KINDS);

export function parseStreetFurnitureAsset(data: unknown): StreetFurnitureAsset {
  const asset = data as Partial<StreetFurnitureAsset> | null;
  if (asset?.schema !== STREET_FURNITURE_SCHEMA || !asset.zones || typeof asset.zones !== 'object') {
    throw new Error('Street furniture data has an unsupported schema');
  }
  return asset as StreetFurnitureAsset;
}

type RowState = 'hidden' | StreetFurnitureLod;

interface MountedZone {
  readonly group: THREE.Group;
  readonly rows: readonly StreetFurnitureAssetRow[];
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  sector: StreetFurnitureSector | null;
  lod: StreetFurnitureLod | null;
  rowStates: RowState[];
}

function distanceToBox2D(x: number, z: number, minX: number, maxX: number, minZ: number, maxZ: number): number {
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
  return Math.hypot(dx, dz);
}

/** Builds static CircleColliders for street lamps and bollards across all zones. */
export function buildStreetFurnitureColliders(asset: StreetFurnitureAsset): CircleCollider[] {
  const colliders: CircleCollider[] = [];
  let seq = 0;
  for (const rows of Object.values(asset.zones)) {
    for (const row of rows) {
      const radius = STREET_FURNITURE_COLLIDER_RADIUS[row.kind];
      if (!radius) continue;
      if (!Number.isFinite(row.x) || !Number.isFinite(row.z)) continue;
      colliders.push({
        shape: 'circle',
        kind: 'prop',
        sourceId: `furniture:${row.kind}:${row.osmNodeId ?? seq++}`,
        x: row.x,
        z: row.z,
        radius,
      });
    }
  }
  return colliders;
}

/** Creates a distance-culled, LOD-switching ChunkLayer from a parsed StreetFurnitureAsset. */
export function createStreetFurnitureLayerFromAsset(
  asset: StreetFurnitureAsset,
  heights: HeightSampler,
  profile: QualityProfile,
): StreetFurnitureLayerBundle {
  const range = STREET_FURNITURE_RANGE[profile];
  const colliders = buildStreetFurnitureColliders(asset);
  const mounted = new Map<string, MountedZone>();
  let lastX = 0;
  let lastZ = 0;
  let lastScale = 1;
  let hasView = false;

  const syncZone = (entry: MountedZone): void => {
    if (!hasView) return;
    const cellX = Math.round(lastX / LOD_CELL_M) * LOD_CELL_M;
    const cellZ = Math.round(lastZ / LOD_CELL_M) * LOD_CELL_M;
    const dist = distanceToBox2D(cellX, cellZ, entry.minX, entry.maxX, entry.minZ, entry.maxZ);
    const maxView = range.viewM * lastScale;
    if (dist > maxView) {
      entry.group.visible = false;
      return;
    }
    const nearLimit = range.nearM * lastScale;
    const wantLod: StreetFurnitureLod =
      dist <= (entry.lod === 'near' ? nearLimit * LOD_HYSTERESIS : nearLimit) ? 'near' : 'far';
    const smallView = range.smallViewM * lastScale;
    const smallNear = range.smallNearM * lastScale;

    let changed = false;
    const nextStates: RowState[] = new Array(entry.rows.length);
    for (let i = 0; i < entry.rows.length; i++) {
      const r = entry.rows[i];
      const compact = COMPACT_PROP_KINDS.has(r.kind);
      const viewLimit = compact ? smallView : maxView;
      const nearRadius = compact ? smallNear : nearLimit;
      const d = Math.hypot(r.x - cellX, r.z - cellZ);
      const state: RowState = d > viewLimit ? 'hidden' : d <= nearRadius ? 'near' : 'far';
      nextStates[i] = state;
      if (state !== entry.rowStates[i]) changed = true;
    }
    entry.lod = wantLod;

    if (changed || !entry.sector) {
      entry.sector?.dispose();
      const placements: StreetFurniturePlacement[] = [];
      for (let i = 0; i < entry.rows.length; i++) {
        const its = nextStates[i];
        if (its === 'hidden') continue;
        const r = entry.rows[i];
        placements.push({
          kind: r.kind,
          lod: its,
          x: r.x,
          y: heights.heightAt(r.x, r.z) ?? r.y,
          z: r.z,
          heading: r.heading,
        });
      }
      entry.rowStates = nextStates;
      if (placements.length === 0) {
        entry.sector = null;
        entry.group.visible = false;
        return;
      }
      entry.sector = createStreetFurnitureSector(placements);
      entry.group.add(entry.sector.root);
    }
    entry.group.visible = true;
  };

  const layer: ChunkLayer = {
    id: 'street-furniture',

    mount(chunk: ChunkContext): THREE.Object3D | null {
      const raw = asset.zones[chunk.id];
      if (!raw?.length) return null;
      const rows = raw.filter(
        (r) =>
          VALID_KINDS.has(r.kind) &&
          Number.isFinite(r.x) &&
          Number.isFinite(r.y) &&
          Number.isFinite(r.z) &&
          Number.isFinite(r.heading),
      );
      if (rows.length === 0) return null;
      if (mounted.has(chunk.id)) this.unmount(chunk.id);

      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const r of rows) {
        if (r.x < minX) minX = r.x;
        if (r.x > maxX) maxX = r.x;
        if (r.z < minZ) minZ = r.z;
        if (r.z > maxZ) maxZ = r.z;
      }

      const group = new THREE.Group();
      group.name = `street-furniture:${chunk.id}`;
      group.visible = false;
      // Pre-build far geometry on mount so GPU preparation uploads it before the chunk becomes visible.
      const initialPlacements: StreetFurniturePlacement[] = rows.map((r) => ({
        kind: r.kind,
        lod: 'far',
        x: r.x,
        y: heights.heightAt(r.x, r.z) ?? r.y,
        z: r.z,
        heading: r.heading,
      }));
      const initialSector = createStreetFurnitureSector(initialPlacements);
      group.add(initialSector.root);
      const entry: MountedZone = {
        group, rows, minX, maxX, minZ, maxZ, sector: initialSector, lod: 'far',
        rowStates: rows.map(() => 'far'),
      };
      mounted.set(chunk.id, entry);
      if (hasView) syncZone(entry);
      return group;
    },

    setStride(_chunk: ChunkContext): void {
      // Visibility and near/far LOD are controlled by update().
    },

    unmount(chunkId: string): void {
      const entry = mounted.get(chunkId);
      if (!entry) return;
      entry.sector?.dispose();
      entry.group.clear();
      mounted.delete(chunkId);
    },

    dispose(): void {
      for (const chunkId of [...mounted.keys()]) this.unmount(chunkId);
    },
  };

  let lastCellX = NaN;
  let lastCellZ = NaN;
  let hasEval = false;
  const update = (x: number, z: number, viewDistanceScale = 1): void => {
    const nextScale = Math.max(0.25, viewDistanceScale);
    const scaleChanged = nextScale !== lastScale;
    lastX = x;
    lastZ = z;
    lastScale = nextScale;
    hasView = true;
    const cellX = Math.round(x / LOD_CELL_M);
    const cellZ = Math.round(z / LOD_CELL_M);
    if (!hasEval || scaleChanged || cellX !== lastCellX || cellZ !== lastCellZ) {
      lastCellX = cellX;
      lastCellZ = cellZ;
      hasEval = true;
      for (const entry of mounted.values()) syncZone(entry);
    }
  };

  const stats = (): StreetFurnitureRuntimeStats => {
    let visibleZones = 0;
    let nearZones = 0;
    let farZones = 0;
    let visibleInstances = 0;
    let visibleTriangles = 0;
    let visibleDrawCalls = 0;
    for (const entry of mounted.values()) {
      if (!entry.group.visible || !entry.sector) continue;
      visibleZones++;
      if (entry.lod === 'near') nearZones++;
      else if (entry.lod === 'far') farZones++;
      visibleInstances += entry.sector.counts.instances;
      visibleTriangles += entry.sector.counts.triangles;
      visibleDrawCalls += entry.sector.counts.drawCalls;
    }
    return {
      visibleZones,
      nearZones,
      farZones,
      visibleInstances,
      visibleTriangles,
      visibleDrawCalls,
      colliderCount: colliders.length,
      nightGlow: getStreetFurnitureNightGlow(),
    };
  };

  return {
    layer,
    colliders,
    warmupMaterials: [{ material: getSharedStreetFurnitureMaterial() }],
    update,
    stats,
    dispose: () => layer.dispose(),
  };
}

/** Fetches `derived/street-furniture.json` and constructs the runtime layer bundle. */
export async function createStreetFurnitureLayer(
  assetBase: string,
  heights: HeightSampler,
  profile: QualityProfile,
): Promise<StreetFurnitureLayerBundle> {
  const url = new URL('derived/street-furniture.json', assetBase).href;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} loading ${url}`);
  const asset = parseStreetFurnitureAsset(await response.json());
  return createStreetFurnitureLayerFromAsset(asset, heights, profile);
}
