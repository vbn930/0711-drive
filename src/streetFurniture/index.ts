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
  /** Effective triangles across all merged placements in this zone. */
  readonly triangles: number;
  /** At most 1 draw call per non-empty zone (0 when empty). */
  readonly drawCalls: number;
}

export interface StreetFurnitureSector {
  readonly root: THREE.Group;
  readonly meshes: readonly THREE.Mesh[];
  readonly counts: StreetFurnitureCounts;
  /** Disposes the sector's merged geometry without disturbing shared source shapes or material. */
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

interface SharedSourceGeometry {
  readonly geometry: THREE.BufferGeometry;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly emissiveMasks: Float32Array;
  readonly vertexCount: number;
}

const sourceCache = new Map<string, SharedSourceGeometry>();
const nightGlowUniform: THREE.IUniform<number> = { value: 0 };
let sharedMaterial: THREE.MeshStandardMaterial | null = null;

/** Sets the shared lamp-lens night glow factor in [0, 1] across all street furniture zones. */
export function setStreetFurnitureNightGlow(level: number): void {
  if (typeof level !== 'number' || !Number.isFinite(level)) {
    throw new TypeError(`Expected finite night glow level, got ${String(level)}`);
  }
  nightGlowUniform.value = Math.max(0, Math.min(1, level));
}

/** Current shared lamp-lens night glow factor in [0, 1]. */
export function getStreetFurnitureNightGlow(): number {
  return nightGlowUniform.value;
}

/** Shared vertex-colored material with per-vertex emissiveMask support for lamp lenses. */
export function getSharedStreetFurnitureMaterial(): THREE.MeshStandardMaterial {
  if (!sharedMaterial) {
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
    material.name = 'street-furniture-shared';
    material.customProgramCacheKey = () => 'street-furniture-emissive-mask-v1';
    material.userData.lampGlowUniform = nightGlowUniform;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uLampGlow = nightGlowUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float emissiveMask;\nvarying float vEmissiveMask;',
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvEmissiveMask = emissiveMask;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uLampGlow;\nvarying float vEmissiveMask;',
        )
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.91, 0.70) * (vEmissiveMask * uLampGlow * 2.5);',
        );
    };
    sharedMaterial = material;
  }
  return sharedMaterial;
}

function getSourceEntry(kind: StreetFurnitureKind, lod: StreetFurnitureLod): SharedSourceGeometry {
  if (!validKind(kind)) throw new TypeError(`Unknown street furniture kind: ${String(kind)}`);
  if (!validLod(lod)) throw new TypeError(`Unknown street furniture LOD: ${String(lod)}`);
  const key = `${kind}:${lod}`;
  let entry = sourceCache.get(key);
  if (!entry) {
    const geometry = objectKinds.has(kind)
      ? makeObjectGeometry(kind as ObjectKind, lod)
      : makeSignGeometry(kind as SignKind, lod);
    const positions = geometry.getAttribute('position').array as Float32Array;
    const normals = geometry.getAttribute('normal').array as Float32Array;
    const colors = geometry.getAttribute('color').array as Float32Array;
    const emissiveMasks = geometry.getAttribute('emissiveMask').array as Float32Array;
    entry = { geometry, positions, normals, colors, emissiveMasks, vertexCount: positions.length / 3 };
    sourceCache.set(key, entry);
  }
  return entry;
}

/** Returns the shared cached source template geometry (do not dispose directly). */
export function getSharedStreetFurnitureGeometry(
  kind: StreetFurnitureKind,
  lod: StreetFurnitureLod,
): THREE.BufferGeometry {
  return getSourceEntry(kind, lod).geometry;
}

/** Returns an independent BufferGeometry copy for standalone inspection or disposal. */
export function makeStreetFurnitureGeometry(
  kind: StreetFurnitureKind,
  lod: StreetFurnitureLod,
): THREE.BufferGeometry {
  return getSourceEntry(kind, lod).geometry.clone();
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
 * Merges all static street furniture placements of a zone into a single Mesh
 * using one shared material across all zones (1 draw call per non-empty zone).
 * Source shapes are cached and shared across zones; calling `sector.dispose()`
 * frees only the sector's merged geometry.
 */
export function createStreetFurnitureSector(
  placements: readonly StreetFurniturePlacement[],
): StreetFurnitureSector {
  if (!Array.isArray(placements)) throw new TypeError('Expected a street furniture placement array');
  for (let i = 0; i < placements.length; i++) validatePlacement(placements[i], i);

  const root = new THREE.Group();
  root.name = 'street-furniture-sector';

  if (placements.length === 0) {
    let disposed = false;
    return {
      root,
      meshes: Object.freeze([]),
      counts: Object.freeze({ instances: 0, triangles: 0, drawCalls: 0 }),
      dispose(): void {
        if (disposed) return;
        disposed = true;
        root.removeFromParent();
      },
    };
  }

  const buckets = new Map<string, StreetFurniturePlacement[]>();
  for (const row of placements) {
    const key = `${row.kind}:${row.lod}`;
    const group = buckets.get(key);
    if (group) group.push(row);
    else buckets.set(key, [row]);
  }

  const orderedGroups: Array<{ source: SharedSourceGeometry; rows: StreetFurniturePlacement[] }> = [];
  let totalVertices = 0;
  for (const kind of STREET_FURNITURE_KINDS) {
    for (const lod of STREET_FURNITURE_LODS) {
      const rows = buckets.get(`${kind}:${lod}`);
      if (!rows?.length) continue;
      const source = getSourceEntry(kind, lod);
      orderedGroups.push({ source, rows });
      totalVertices += source.vertexCount * rows.length;
    }
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const colors = new Float32Array(totalVertices * 3);
  const emissiveMasks = new Float32Array(totalVertices);

  let vertexCursor = 0;
  for (const { source, rows } of orderedGroups) {
    const srcPos = source.positions;
    const srcNorm = source.normals;
    const srcCol = source.colors;
    const srcEm = source.emissiveMasks;
    const vCount = source.vertexCount;
    for (let r = 0; r < rows.length; r++) {
      const { x, y, z, heading } = rows[r];
      const cos = Math.cos(heading);
      const sin = Math.sin(heading);
      const base3 = vertexCursor * 3;
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const o3 = base3 + i3;
        const lx = srcPos[i3], ly = srcPos[i3 + 1], lz = srcPos[i3 + 2];
        positions[o3] = x + lx * cos + lz * sin;
        positions[o3 + 1] = y + ly;
        positions[o3 + 2] = z - lx * sin + lz * cos;

        const nx = srcNorm[i3], ny = srcNorm[i3 + 1], nz = srcNorm[i3 + 2];
        normals[o3] = nx * cos + nz * sin;
        normals[o3 + 1] = ny;
        normals[o3 + 2] = -nx * sin + nz * cos;
      }
      colors.set(srcCol, base3);
      emissiveMasks.set(srcEm, vertexCursor);
      vertexCursor += vCount;
    }
  }

  const mergedGeometry = new THREE.BufferGeometry();
  mergedGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  mergedGeometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  mergedGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  mergedGeometry.setAttribute('emissiveMask', new THREE.BufferAttribute(emissiveMasks, 1));
  mergedGeometry.computeBoundingBox();
  mergedGeometry.computeBoundingSphere();

  const mesh = new THREE.Mesh(mergedGeometry, getSharedStreetFurnitureMaterial());
  mesh.name = 'street-furniture:merged';
  root.add(mesh);

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    root.removeFromParent();
    mesh.removeFromParent();
    mergedGeometry.dispose();
  };

  return {
    root,
    meshes: Object.freeze([mesh]),
    counts: Object.freeze({
      instances: placements.length,
      triangles: totalVertices / 3,
      drawCalls: 1,
    }),
    dispose,
  };
}
