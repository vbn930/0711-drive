import * as THREE from 'three';
import { OBJECT_KINDS, makeObjectGeometry, type ObjectKind } from './objects.ts';
import { SIGN_KINDS, makeSignGeometry, type SignKind } from './trafficSigns.ts';

export { OBJECT_KINDS, SIGN_KINDS, type ObjectKind, type SignKind };
export type StreetFurnitureKind = ObjectKind | SignKind;
export type StreetFurnitureLod = 'near' | 'far';

export interface StreetFurniturePlacement {
  readonly kind: StreetFurnitureKind;
  readonly lod: StreetFurnitureLod;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Three.js Y-axis rotation in radians; positive yaw turns +Z toward +X. */
  readonly heading: number;
}

export interface StreetFurnitureCounts {
  readonly instances: number;
  /** Effective triangles across instances, not just unique geometry triangles. */
  readonly triangles: number;
  /** One draw call per nonempty kind + LOD combination. */
  readonly drawCalls: number;
}

export interface StreetFurnitureSector {
  readonly root: THREE.Group;
  readonly meshes: readonly THREE.InstancedMesh[];
  readonly counts: StreetFurnitureCounts;
  /** Disposes all sector-owned instance buffers, geometries and shared material. */
  dispose(): void;
}

export const STREET_FURNITURE_KINDS: readonly StreetFurnitureKind[] = Object.freeze([...OBJECT_KINDS, ...SIGN_KINDS]);
export const STREET_FURNITURE_LODS: readonly StreetFurnitureLod[] = Object.freeze(['near', 'far'] as const);
const objectKinds = new Set<string>(OBJECT_KINDS);
const signKinds = new Set<string>(SIGN_KINDS);

function validKind(kind: unknown): kind is StreetFurnitureKind {
  return typeof kind === 'string' && (objectKinds.has(kind) || signKinds.has(kind));
}

function validLod(lod: unknown): lod is StreetFurnitureLod {
  return lod === 'near' || lod === 'far';
}

export function makeStreetFurnitureGeometry(
  kind: StreetFurnitureKind,
  lod: StreetFurnitureLod,
): THREE.BufferGeometry {
  if (!validKind(kind)) throw new TypeError(`Unknown street furniture kind: ${String(kind)}`);
  if (!validLod(lod)) throw new TypeError(`Unknown street furniture LOD: ${String(lod)}`);
  return objectKinds.has(kind)
    ? makeObjectGeometry(kind as ObjectKind, lod)
    : makeSignGeometry(kind as SignKind, lod);
}

const finiteFloat32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(Math.fround(value));

function validatePlacement(value: StreetFurniturePlacement, index: number): void {
  if (!value || typeof value !== 'object' ||
      !validKind(value.kind) || !validLod(value.lod) ||
      !finiteFloat32(value.x) || !finiteFloat32(value.y) || !finiteFloat32(value.z) ||
      typeof value.heading !== 'number' || !Number.isFinite(value.heading)) {
    throw new TypeError(`Invalid street furniture placement at index ${index}`);
  }
}

/**
 * Creates a standalone sector. Only populated batches allocate GPU resources.
 * The batch order is the canonical kind list followed by near then far; inside
 * a batch, instance indices follow the input rows without mutating them.
 */
export function createStreetFurnitureSector(
  placements: readonly StreetFurniturePlacement[],
): StreetFurnitureSector {
  if (!Array.isArray(placements)) throw new TypeError('Expected a street furniture placement array');
  // Validate the entire input before allocating any resources.
  for (let i = 0; i < placements.length; i++) validatePlacement(placements[i], i);

  const root = new THREE.Group();
  root.name = 'street-furniture-sector';
  const batches = new Map<string, StreetFurniturePlacement[]>();
  const meshes: THREE.InstancedMesh[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  let material: THREE.MeshStandardMaterial | null = null;
  let disposed = false;
  let triangles = 0;

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    root.removeFromParent();
    for (const mesh of meshes) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    for (const geometry of geometries) geometry.dispose();
    material?.dispose();
  };

  for (const row of placements) {
    const key = `${row.kind}:${row.lod}`;
    const group = batches.get(key);
    if (group) group.push(row);
    else batches.set(key, [row]);
  }

  const position = new THREE.Vector3();
  const orientation = new THREE.Quaternion();
  const axis = new THREE.Vector3(0, 1, 0);
  const unitScale = new THREE.Vector3(1, 1, 1);
  const matrix = new THREE.Matrix4();

  try {
    if (placements.length > 0) {
      material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
    }
    for (const kind of STREET_FURNITURE_KINDS) {
      for (const lod of STREET_FURNITURE_LODS) {
        const batch = batches.get(`${kind}:${lod}`);
        if (!batch?.length || !material) continue;
        const geometry = makeStreetFurnitureGeometry(kind, lod);
        geometries.push(geometry);
        const mesh = new THREE.InstancedMesh(geometry, material, batch.length);
        meshes.push(mesh);
        mesh.name = `street-furniture:${kind}:${lod}`;
        for (let i = 0; i < batch.length; i++) {
          const row = batch[i];
          position.set(row.x, row.y, row.z);
          orientation.setFromAxisAngle(axis, row.heading);
          matrix.compose(position, orientation, unitScale);
          mesh.setMatrixAt(i, matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();
        root.add(mesh);
        triangles += (geometry.index?.count ?? geometry.getAttribute('position').count) / 3 * mesh.count;
      }
    }
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    root,
    meshes: Object.freeze(meshes),
    counts: Object.freeze({ instances: placements.length, triangles, drawCalls: meshes.length }),
    dispose,
  };
}
