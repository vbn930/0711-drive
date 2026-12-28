import * as THREE from 'three';
import type { CircleCollider, HeightSampler, StaticCollider } from '../contracts/world.ts';
import {
  QUALITY,
  type ChunkContext,
  type ChunkLayer,
  type CreateVegetation,
  type QualityProfile,
  type VegetationBundle,
} from '../contracts/app.ts';

export type TreeKind = 'broadleaf' | 'conifer';

export interface TreeInstanceRecord {
  id: string;
  x: number;
  z: number;
  radius: number;
  height: number;
  kind: TreeKind;
}

export interface VegetationAsset {
  schema: string;
  attribution: string;
  license: string;
  sourceSha256: string;
  trunkRadiusBaseM: number;
  stats: {
    total: number;
    osmTree: number;
    osmTreeRow: number;
    woodFill: number;
    broadleaf: number;
    conifer: number;
    chunksWithTrees: number;
  };
  chunks: Record<string, TreeInstanceRecord[]>;
}

const BASE_TREE_HEIGHT_M = 9.5;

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

interface MountedTreeChunk {
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
}

/**
 * Build the instanced vegetation ChunkLayer and trunk CircleColliders from parsed VegetationAsset data.
 */
export function createVegetationFromData(
  data: VegetationAsset,
  heights: HeightSampler,
  profile: QualityProfile,
): VegetationBundle {
  const shadows = QUALITY[profile].shadows;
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
  ): THREE.InstancedMesh | null {
    // Filter to instances with valid terrain height
    const seated: Array<{ rec: TreeInstanceRecord; y: number }> = [];
    for (const rec of records) {
      const y = heights.heightAt(rec.x, rec.z);
      if (y === null || !Number.isFinite(y)) continue;
      seated.push({ rec, y });
    }
    if (seated.length === 0) return null;

    const inst = new THREE.InstancedMesh(geo, treeMat, seated.length);
    inst.name = `trees-${kind}:${chunkId}`;
    inst.castShadow = shadows;
    inst.receiveShadow = shadows;

    for (let i = 0; i < seated.length; i++) {
      const { rec, y } = seated[i];
      const scaleY = rec.height / BASE_TREE_HEIGHT_M;
      const scaleXZ = rec.radius / (data.trunkRadiusBaseM || 0.35);
      dummy.position.set(rec.x, y, rec.z);
      dummy.rotation.set(0, hashAngle(rec.id), 0);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    return inst;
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

      const meshes: THREE.InstancedMesh[] = [];
      const bMesh = buildSpeciesMesh(chunk.id, 'broadleaf', broadleafGeo, broadleaf);
      if (bMesh) meshes.push(bMesh);
      const cMesh = buildSpeciesMesh(chunk.id, 'conifer', coniferGeo, conifer);
      if (cMesh) meshes.push(cMesh);

      if (meshes.length === 0) return null;

      const group = new THREE.Group();
      group.name = `vegetation:${chunk.id}`;
      for (const m of meshes) group.add(m);

      mounted.set(chunk.id, { group, meshes });
      return group;
    },

    setStride(_chunk: ChunkContext): void {
      // Instanced trees stay visible on both stride-1 and stride-4 chunks (at most 2 draws/chunk)
    },

    unmount(chunkId: string): void {
      const entry = mounted.get(chunkId);
      if (!entry) return;
      for (const m of entry.meshes) {
        m.dispose();
      }
      entry.group.clear();
      mounted.delete(chunkId);
    },

    dispose(): void {
      for (const entry of mounted.values()) {
        for (const m of entry.meshes) {
          m.dispose();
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
  const data = (await resp.json()) as VegetationAsset;
  return createVegetationFromData(data, heights, profile);
};
