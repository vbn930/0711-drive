import * as THREE from 'three';
import { OBJECT_KINDS, makeObjectGeometry, type ObjectKind } from './objects.ts';
import { SCULPTURE_KINDS, isSculptureKind, makeSculptureGeometry, type SculptureKind } from '../sculptures/models.ts';
import { SIGN_KINDS, makeSignGeometry, type SignKind } from './trafficSigns.ts';

export { OBJECT_KINDS, SIGN_KINDS, type ObjectKind, type SignKind };
export type StreetFurnitureKind = ObjectKind | SignKind | SculptureKind;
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
  return typeof kind === 'string' && (objectKinds.has(kind) || signKinds.has(kind) || isSculptureKind(kind));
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
    const geometry = isSculptureKind(kind) ? makeSculptureGeometry(kind,lod) : objectKinds.has(kind)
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

/** One placement's vertices already translated/rotated into world space, reusable across zone rebuilds. */
export interface PreparedStreetFurnitureGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly emissiveMasks: Float32Array;
  readonly vertexCount: number;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export function prepareStreetFurnitureGeometry(
  placement: StreetFurniturePlacement,
): PreparedStreetFurnitureGeometry {
  validatePlacement(placement, 0);
  const source = getSourceEntry(placement.kind, placement.lod);
  const { x, y, z, heading } = placement;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  const vertexCount = source.vertexCount;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const srcPos = source.positions;
  const srcNorm = source.normals;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const i3 = i * 3;
    const lx = srcPos[i3], ly = srcPos[i3 + 1], lz = srcPos[i3 + 2];
    const px = x + lx * cos + lz * sin;
    const py = y + ly;
    const pz = z - lx * sin + lz * cos;
    positions[i3] = px;
    positions[i3 + 1] = py;
    positions[i3 + 2] = pz;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
    const nx = srcNorm[i3], ny = srcNorm[i3 + 1], nz = srcNorm[i3 + 2];
    normals[i3] = nx * cos + nz * sin;
    normals[i3 + 1] = ny;
    normals[i3 + 2] = -nx * sin + nz * cos;
  }
  return {
    positions, normals, colors: source.colors, emissiveMasks: source.emissiveMasks, vertexCount,
    minX, minY, minZ, maxX, maxY, maxZ,
  };
}

export type PreparedStreetFurnitureLookup = (
  placement: StreetFurniturePlacement,
) => PreparedStreetFurnitureGeometry;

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
  preparedLookup?: PreparedStreetFurnitureLookup,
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
  for (const kind of [...STREET_FURNITURE_KINDS,...SCULPTURE_KINDS]) {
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
  let bounds: [number, number, number, number, number, number] | null = null;
  if (preparedLookup) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const { rows } of orderedGroups) {
      for (let r = 0; r < rows.length; r++) {
        const prepared = preparedLookup(rows[r]);
        const base3 = vertexCursor * 3;
        positions.set(prepared.positions, base3);
        normals.set(prepared.normals, base3);
        colors.set(prepared.colors, base3);
        emissiveMasks.set(prepared.emissiveMasks, vertexCursor);
        if (prepared.minX < minX) minX = prepared.minX;
        if (prepared.minY < minY) minY = prepared.minY;
        if (prepared.minZ < minZ) minZ = prepared.minZ;
        if (prepared.maxX > maxX) maxX = prepared.maxX;
        if (prepared.maxY > maxY) maxY = prepared.maxY;
        if (prepared.maxZ > maxZ) maxZ = prepared.maxZ;
        vertexCursor += prepared.vertexCount;
      }
    }
    bounds = [minX, minY, minZ, maxX, maxY, maxZ];
  } else {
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
  }

  const mergedGeometry = new THREE.BufferGeometry();
  mergedGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  mergedGeometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  mergedGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  mergedGeometry.setAttribute('emissiveMask', new THREE.BufferAttribute(emissiveMasks, 1));
  if (bounds) {
    const [minX, minY, minZ, maxX, maxY, maxZ] = bounds;
    mergedGeometry.boundingBox = new THREE.Box3(
      new THREE.Vector3(minX, minY, minZ),
      new THREE.Vector3(maxX, maxY, maxZ),
    );
    mergedGeometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2),
      Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2,
    );
  } else {
    mergedGeometry.computeBoundingBox();
    mergedGeometry.computeBoundingSphere();
  }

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
