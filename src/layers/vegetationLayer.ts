import * as THREE from 'three';
import type { CircleCollider, HeightSampler, StaticCollider } from '../contracts/world.ts';
import {
  QUALITY,
  SUPPORTED_VEGETATION_SCHEMA_V2,
  type ChunkContext,
  type ChunkLayer,
  type CreateVegetation,
  type QualityProfile,
  type VegetationBundle,
  type VegetationTuple,
} from '../contracts/app.ts';

export const LEGACY_VEGETATION_SCHEMAS = [
  'campus-vegetation/0.1',
  '0711-drive-vegetation/0.2',
] as const;

export const MAX_TREES_PER_CHUNK = 240;

export type TreeKind = 'broadleaf' | 'conifer';

export interface TreeInstanceRecord {
  id: string;
  x: number;
  z: number;
  radius: number;
  height: number;
  kind: TreeKind;
}

export interface VegetationStats {
  total: number;
  osmTree: number;
  osmTreeRow: number;
  woodFill: number;
  broadleaf: number;
  conifer: number;
  chunksWithTrees: number;
}

export interface VegetationAsset {
  schema: string;
  attribution: string;
  license: string;
  sourceSha256: string;
  trunkRadiusBaseM: number;
  stats: VegetationStats;
  chunks: Record<string, TreeInstanceRecord[]>;
}

export interface VegetationAssetV2 {
  schema: typeof SUPPORTED_VEGETATION_SCHEMA_V2;
  attribution: string;
  license: string;
  sourceSha256: string;
  trunkRadiusBaseM?: number;
  stats?: Partial<VegetationStats>;
  chunks: Record<string, VegetationTuple[]>;
}

export type VegetationAssetInput = VegetationAsset | VegetationAssetV2;

const BASE_TREE_HEIGHT_M = 9.5;
const DEFAULT_TRUNK_RADIUS_BASE_M = 0.35;

/**
 * Parses and validates either compact `campus-vegetation/0.2` tuple assets
 * (`[x, z, radiusCm, heightDm, kindBit]`) or legacy v0.1 / `0711-drive-vegetation/0.2`
 * object-record assets. Intra-chunk order is preserved verbatim so deterministic
 * chunk shuffling stays evenly spread when mobile stride-4 renders the first half.
 */
export function parseVegetationAsset(raw: unknown): VegetationAsset {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid vegetation asset: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const schema = obj.schema;
  const isV2 = schema === SUPPORTED_VEGETATION_SCHEMA_V2;
  const isLegacy =
    typeof schema === 'string' &&
    (LEGACY_VEGETATION_SCHEMAS as readonly string[]).includes(schema);

  if (!isV2 && !isLegacy) {
    throw new Error(
      `Unsupported vegetation schema "${String(schema)}"; expected "${SUPPORTED_VEGETATION_SCHEMA_V2}" or legacy v0.1`,
    );
  }
  if (!obj.chunks || typeof obj.chunks !== 'object' || Array.isArray(obj.chunks)) {
    throw new Error('Invalid vegetation asset: "chunks" must be a map of chunkId to tree list');
  }

  const rawChunks = obj.chunks as Record<string, unknown>;
  const chunks: Record<string, TreeInstanceRecord[]> = {};
  let total = 0;
  let broadleaf = 0;
  let conifer = 0;
  let chunksWithTrees = 0;

  for (const [chunkId, list] of Object.entries(rawChunks)) {
    if (!Array.isArray(list)) {
      throw new Error(`Invalid vegetation chunk "${chunkId}": expected array`);
    }
    const parsed: TreeInstanceRecord[] = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (isV2) {
        if (!Array.isArray(entry) || entry.length < 5) {
          throw new Error(`Invalid vegetation v2 tuple in ${chunkId}[${i}]`);
        }
        const [x, z, radiusCm, heightDm, kindBit] = entry as unknown[];
        if (
          typeof x !== 'number' ||
          typeof z !== 'number' ||
          typeof radiusCm !== 'number' ||
          typeof heightDm !== 'number' ||
          !Number.isFinite(x) ||
          !Number.isFinite(z) ||
          !Number.isFinite(radiusCm) ||
          !Number.isFinite(heightDm) ||
          radiusCm <= 0 ||
          heightDm <= 0 ||
          (kindBit !== 0 && kindBit !== 1)
        ) {
          throw new Error(`Malformed vegetation v2 tuple in ${chunkId}[${i}]`);
        }
        const kind: TreeKind = kindBit === 1 ? 'conifer' : 'broadleaf';
        parsed[i] = {
          id: `t:${chunkId}:${i}`,
          x,
          z,
          radius: radiusCm / 100,
          height: heightDm / 10,
          kind,
        };
      } else {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`Invalid legacy vegetation entry in ${chunkId}[${i}]`);
        }
        const rec = entry as Record<string, unknown>;
        if (
          typeof rec.id !== 'string' ||
          typeof rec.x !== 'number' ||
          typeof rec.z !== 'number' ||
          typeof rec.radius !== 'number' ||
          typeof rec.height !== 'number' ||
          !Number.isFinite(rec.x) ||
          !Number.isFinite(rec.z) ||
          !Number.isFinite(rec.radius) ||
          !Number.isFinite(rec.height) ||
          rec.radius <= 0 ||
          rec.height <= 0 ||
          (rec.kind !== 'broadleaf' && rec.kind !== 'conifer')
        ) {
          throw new Error(`Malformed legacy vegetation record in ${chunkId}[${i}]`);
        }
        parsed[i] = {
          id: rec.id,
          x: rec.x,
          z: rec.z,
          radius: rec.radius,
          height: rec.height,
          kind: rec.kind,
        };
      }
      if (parsed[i].kind === 'conifer') conifer++;
      else broadleaf++;
      total++;
    }
    if (parsed.length > 0) chunksWithTrees++;
    chunks[chunkId] = parsed;
  }

  const rawStats = (obj.stats && typeof obj.stats === 'object' ? obj.stats : {}) as Partial<VegetationStats>;
  const trunkRadiusBaseM =
    typeof obj.trunkRadiusBaseM === 'number' && Number.isFinite(obj.trunkRadiusBaseM) && obj.trunkRadiusBaseM > 0
      ? obj.trunkRadiusBaseM
      : DEFAULT_TRUNK_RADIUS_BASE_M;

  return {
    schema: String(schema),
    attribution: typeof obj.attribution === 'string' ? obj.attribution : '© OpenStreetMap contributors',
    license: typeof obj.license === 'string' ? obj.license : 'ODbL 1.0',
    sourceSha256: typeof obj.sourceSha256 === 'string' ? obj.sourceSha256 : '',
    trunkRadiusBaseM,
    stats: {
      total: typeof rawStats.total === 'number' ? rawStats.total : total,
      osmTree: typeof rawStats.osmTree === 'number' ? rawStats.osmTree : 0,
      osmTreeRow: typeof rawStats.osmTreeRow === 'number' ? rawStats.osmTreeRow : 0,
      woodFill: typeof rawStats.woodFill === 'number' ? rawStats.woodFill : 0,
      broadleaf: typeof rawStats.broadleaf === 'number' ? rawStats.broadleaf : broadleaf,
      conifer: typeof rawStats.conifer === 'number' ? rawStats.conifer : conifer,
      chunksWithTrees: typeof rawStats.chunksWithTrees === 'number' ? rawStats.chunksWithTrees : chunksWithTrees,
    },
    chunks,
  };
}

function hashAngle(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ((h >>> 0) / 4294967296) * Math.PI * 2;
}

/**
 * Append a non-indexed geometry part with a vertical color gradient into target arrays.
 */
function appendColoredGeometry(
  source: THREE.BufferGeometry,
  bottomColorHex: number,
  topColorHex: number,
  yMin: number,
  yMax: number,
  positions: number[],
  normals: number[],
  colors: number[],
): void {
  const nonIndexed = source.index ? source.toNonIndexed() : source;
  nonIndexed.computeVertexNormals();
  const pos = nonIndexed.getAttribute('position');
  const norm = nonIndexed.getAttribute('normal');

  const cBottom = new THREE.Color(bottomColorHex);
  const cTop = new THREE.Color(topColorHex);
  const cTmp = new THREE.Color();
  const span = Math.max(1e-4, yMax - yMin);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    positions.push(x, y, z);
    normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
    const t = Math.max(0, Math.min(1, (y - yMin) / span));
    cTmp.copy(cBottom).lerp(cTop, t);
    colors.push(cTmp.r, cTmp.g, cTmp.b);
  }

  if (nonIndexed !== source) nonIndexed.dispose();
  source.dispose();
}

function finalizeMergedGeometry(
  positions: number[],
  normals: number[],
  colors: number[],
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Merged trunk + broadleaf canopy with vertex colors.
 * Triangle count: 10 (5-sided open trunk) + 20 (icosahedron canopy) = 30 <= 32 triangles.
 */
export function createBroadleafTreeGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];

  // Open 5-sided tapered trunk (extends 0.15 m below y=0 so sloped terrain never exposes bottom)
  // The flat bottom of the scaled icosahedron is at 3.63 m.
  const trunk = new THREE.CylinderGeometry(0.22, 0.35, 4.15, 5, 1, true);
  trunk.translate(0, 1.925, 0);
  appendColoredGeometry(trunk, 0x563f2a, 0x74563a, -0.15, 4, positions, normals, colors);

  // 20-triangle icosahedron canopy
  const canopy = new THREE.IcosahedronGeometry(2.65, 0);
  canopy.scale(1.0, 0.92, 1.0);
  canopy.translate(0, 5.7, 0);
  appendColoredGeometry(canopy, 0x356331, 0x5c9a4d, 3.2, 8.2, positions, normals, colors);

  return finalizeMergedGeometry(positions, normals, colors);
}

/**
 * Merged trunk + two-tier conifer canopy with vertex colors.
 * Triangle count: 10 (5-sided open trunk) + 6 (lower open cone) + 6 (upper open cone) = 22 <= 32 triangles.
 */
export function createConiferTreeGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];

  const trunk = new THREE.CylinderGeometry(0.18, 0.35, 2.75, 5, 1, true);
  trunk.translate(0, 1.225, 0);
  appendColoredGeometry(trunk, 0x4e3926, 0x694e35, -0.15, 2.6, positions, normals, colors);

  const lower = new THREE.ConeGeometry(2.35, 5.2, 6, 1, true);
  lower.translate(0, 4.6, 0);
  appendColoredGeometry(lower, 0x224729, 0x336339, 2.0, 7.2, positions, normals, colors);

  const upper = new THREE.ConeGeometry(1.55, 4.6, 6, 1, true);
  upper.translate(0, 7.3, 0);
  appendColoredGeometry(upper, 0x2b5732, 0x427c48, 5.0, 9.6, positions, normals, colors);

  return finalizeMergedGeometry(positions, normals, colors);
}

interface MountedSpeciesMesh {
  mesh: THREE.InstancedMesh;
  fullCount: number;
}

interface MountedTreeChunk {
  group: THREE.Group;
  stride: 1 | 4;
  species: MountedSpeciesMesh[];
}

/**
 * Build the instanced vegetation ChunkLayer and trunk CircleColliders from v0.1 or v0.2 data.
 * - Colliders always cover every tree in the asset regardless of profile or stride.
 * - Mobile stride-4 chunks render half the instances (`Math.ceil(fullCount / 2)`) with zero reallocation.
 * - Tree shadows are enabled on stride-1 chunks only (when `QUALITY[profile].shadows` is true).
 */
export function createVegetationFromData(
  raw: VegetationAssetInput,
  heights: HeightSampler,
  profile: QualityProfile,
): VegetationBundle {
  const data = parseVegetationAsset(raw);
  const shadowsEnabled = QUALITY[profile].shadows;
  const broadleafGeo = createBroadleafTreeGeometry();
  const coniferGeo = createConiferTreeGeometry();

  const treeMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
    flatShading: true,
  });

  // Collect all trunk colliders at boot so physics has full coverage immediately
  const colliders: StaticCollider[] = [];
  for (const list of Object.values(data.chunks)) {
    for (const t of list) {
      const col: CircleCollider = {
        shape: 'circle',
        kind: 'tree',
        sourceId: t.id,
        x: t.x,
        z: t.z,
        radius: t.radius,
      };
      colliders.push(col);
    }
  }

  const mounted = new Map<string, MountedTreeChunk>();
  const dummy = new THREE.Object3D();

  function buildSpeciesMesh(
    chunkId: string,
    kind: TreeKind,
    geo: THREE.BufferGeometry,
    records: TreeInstanceRecord[],
  ): MountedSpeciesMesh | null {
    // Filter to instances with valid terrain height while preserving chunk order
    const seated: Array<{ rec: TreeInstanceRecord; y: number }> = [];
    for (const rec of records) {
      const y = heights.heightAt(rec.x, rec.z);
      if (y === null || !Number.isFinite(y)) continue;
      seated.push({ rec, y });
    }
    if (seated.length === 0) return null;

    const inst = new THREE.InstancedMesh(geo, treeMat, seated.length);
    inst.name = `trees-${kind}:${chunkId}`;

    for (let i = 0; i < seated.length; i++) {
      const { rec, y } = seated[i];
      const scaleY = rec.height / BASE_TREE_HEIGHT_M;
      const scaleXZ = rec.radius / (data.trunkRadiusBaseM || DEFAULT_TRUNK_RADIUS_BASE_M);
      dummy.position.set(rec.x, y, rec.z);
      dummy.rotation.set(0, hashAngle(rec.id), 0);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    return { mesh: inst, fullCount: seated.length };
  }

  function applyStride(entry: MountedTreeChunk, stride: 1 | 4): void {
    entry.stride = stride;
    const castAndReceiveShadow = shadowsEnabled && stride === 1;
    const thinMobile = profile === 'mobile' && stride === 4;
    for (const { mesh, fullCount } of entry.species) {
      mesh.count = thinMobile ? Math.ceil(fullCount / 2) : fullCount;
      mesh.castShadow = castAndReceiveShadow;
      mesh.receiveShadow = castAndReceiveShadow;
    }
  }

  const layer: ChunkLayer = {
    id: 'vegetation',

    mount(chunk: ChunkContext): THREE.Object3D | null {
      const list = data.chunks[chunk.id];
      if (!list || list.length === 0) return null;

      if (mounted.has(chunk.id)) {
        this.unmount(chunk.id);
      }

      const broadleaf: TreeInstanceRecord[] = [];
      const conifer: TreeInstanceRecord[] = [];
      for (const t of list) {
        if (t.kind === 'conifer') conifer.push(t);
        else broadleaf.push(t);
      }

      const species: MountedSpeciesMesh[] = [];
      const bMesh = buildSpeciesMesh(chunk.id, 'broadleaf', broadleafGeo, broadleaf);
      if (bMesh) species.push(bMesh);
      const cMesh = buildSpeciesMesh(chunk.id, 'conifer', coniferGeo, conifer);
      if (cMesh) species.push(cMesh);

      if (species.length === 0) return null;

      const group = new THREE.Group();
      group.name = `vegetation:${chunk.id}`;
      for (const s of species) group.add(s.mesh);

      const entry: MountedTreeChunk = { group, stride: chunk.stride, species };
      applyStride(entry, chunk.stride);
      mounted.set(chunk.id, entry);
      return group;
    },

    setStride(chunk: ChunkContext): void {
      const entry = mounted.get(chunk.id);
      if (!entry) return;
      if (entry.stride === chunk.stride) return;
      applyStride(entry, chunk.stride);
    },

    unmount(chunkId: string): void {
      const entry = mounted.get(chunkId);
      if (!entry) return;
      for (const { mesh } of entry.species) {
        mesh.dispose();
      }
      entry.group.clear();
      mounted.delete(chunkId);
    },

    dispose(): void {
      for (const entry of mounted.values()) {
        for (const { mesh } of entry.species) {
          mesh.dispose();
        }
        entry.group.clear();
      }
      mounted.clear();
      broadleafGeo.dispose();
      coniferGeo.dispose();
      treeMat.dispose();
    },
  };

  return { layer, colliders };
}

export const createVegetation: CreateVegetation = async (
  assetBase: string,
  heights: HeightSampler,
  profile: QualityProfile,
): Promise<VegetationBundle> => {
  const base = assetBase.endsWith('/') ? assetBase : `${assetBase}/`;
  const url = `${base}derived/vegetation.json`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch vegetation asset (${resp.status}): ${url}`);
  }
  const data = (await resp.json()) as VegetationAssetInput;
  return createVegetationFromData(data, heights, profile);
};
