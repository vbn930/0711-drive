import * as THREE from 'three';
import { ROAD_SURFACE_LIFT, type HeightSampler } from '../contracts/world.ts';
import type { ChunkContext, ChunkLayer, CreateRoadLayer, RoadPolyline } from '../contracts/app.ts';

const MAX_ALONG_STEP_M = 1.25;
const MAX_ACROSS_STEP_M = 1.25;
const CURB_SHOULDER_WIDTH_M = 0.65;
const CURB_OUTER_LIFT_M = 0.045;
const CURB_INNER_LIFT_M = ROAD_SURFACE_LIFT - 0.004; // 0.056 m
const MARKING_LIFT_M = ROAD_SURFACE_LIFT + 0.014; // 0.074 m
const MARKING_HALF_WIDTH_M = 0.11;
const DASH_LEN_M = 3.2;
const GAP_LEN_M = 4.2;

interface Station {
  x: number;
  z: number;
  nx: number;
  nz: number;
  s: number; // cumulative arc length
}

interface MeshAccumulator {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

function createAccumulator(): MeshAccumulator {
  return { positions: [], normals: [], uvs: [], indices: [] };
}

function sampleHeightOrFallback(heights: HeightSampler, x: number, z: number): number | null {
  const h = heights.heightAt(x, z);
  if (h !== null && Number.isFinite(h)) return h;
  return null;
}

function sampleNormalOrUp(heights: HeightSampler, x: number, z: number): [number, number, number] {
  const s = heights.sample(x, z);
  if (s) return s.normal;
  return [0, 1, 0];
}

/**
 * Resample a polyline so consecutive stations are at most `maxStep` metres apart,
 * with smooth averaged perpendicular unit normals for seamless ribbon extrusion.
 */
function resamplePolyline(road: RoadPolyline, maxStep: number): Station[] {
  const raw = road.points;
  if (raw.length < 2) return [];

  // Deduplicate closing vertex if closed polyline repeats start at end
  const pts: [number, number][] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 1e-4) continue;
    }
    pts.push(p);
  }
  if (road.closed && pts.length >= 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-4) {
      pts.pop();
    }
  }
  if (pts.length < 2) return [];

  const segCount = road.closed ? pts.length : pts.length - 1;
  const sampled: { x: number; z: number; s: number }[] = [];
  let accS = 0;

  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;

    const steps = Math.max(1, Math.ceil(len / maxStep));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      sampled.push({
        x: a[0] + dx * t,
        z: a[1] + dz * t,
        s: accS + len * t,
      });
    }
    accS += len;
  }

  if (!road.closed) {
    const last = pts[pts.length - 1];
    sampled.push({ x: last[0], z: last[1], s: accS });
  }

  const n = sampled.length;
  if (n < 2) return [];

  const stations: Station[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = road.closed ? sampled[(i - 1 + n) % n] : sampled[Math.max(0, i - 1)];
    const next = road.closed ? sampled[(i + 1) % n] : sampled[Math.min(n - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz);
    const tx = len > 1e-6 ? dx / len : 1;
    const tz = len > 1e-6 ? dz / len : 0;
    // Right-hand perpendicular in XZ plane
    stations[i] = {
      x: sampled[i].x,
      z: sampled[i].z,
      nx: -tz,
      nz: tx,
      s: sampled[i].s,
    };
  }
  return stations;
}

function pushQuad(
  acc: MeshAccumulator,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  n0: [number, number, number],
  n1: [number, number, number],
  n2: [number, number, number],
  n3: [number, number, number],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): void {
  const base = acc.positions.length / 3;
  acc.positions.push(
    p0[0], p0[1], p0[2],
    p1[0], p1[1], p1[2],
    p2[0], p2[1], p2[2],
    p3[0], p3[1], p3[2],
  );
  acc.normals.push(
    n0[0], n0[1], n0[2],
    n1[0], n1[1], n1[2],
    n2[0], n2[1], n2[2],
    n3[0], n3[1], n3[2],
  );
  acc.uvs.push(u0, v0, u1, v0, u0, v1, u1, v1);
  // p0/p1 are left/right of one station and p2/p3 of the next; this order faces +Y.
  acc.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
}

function buildGeometryFromAccumulator(acc: MeshAccumulator): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
  geo.setIndex(acc.indices);
  geo.computeBoundingSphere();
  return geo;
}

interface PreparedRoad {
  stations: Station[];
  halfWidth: number;
  closed: boolean;
  asphaltCols: number;
  /** Pre-sampled [row][col] positions & normals for asphalt (cols+1 vertices per station). */
  asphaltVerts: ([number, number, number] | null)[][];
  asphaltNorms: [number, number, number][][];
  /** Pre-sampled left & right shoulder outer vertices per station. */
  leftOuter: ([number, number, number] | null)[];
  leftInner: ([number, number, number] | null)[];
  rightInner: ([number, number, number] | null)[];
  rightOuter: ([number, number, number] | null)[];
  /** Pre-sampled dashed centerline quads. */
  dashes: Array<{
    midX: number;
    midZ: number;
    p0: [number, number, number];
    p1: [number, number, number];
    p2: [number, number, number];
    p3: [number, number, number];
    n0: [number, number, number];
    n1: [number, number, number];
    n2: [number, number, number];
    n3: [number, number, number];
  }>;
}

function prepareRoad(road: RoadPolyline, heights: HeightSampler): PreparedRoad | null {
  const stations = resamplePolyline(road, MAX_ALONG_STEP_M);
  if (stations.length < 2) return null;

  const fullWidth = road.halfWidth * 2;
  const asphaltCols = Math.max(2, Math.ceil(fullWidth / MAX_ACROSS_STEP_M));
  const n = stations.length;

  const asphaltVerts: ([number, number, number] | null)[][] = new Array(n);
  const asphaltNorms: [number, number, number][][] = new Array(n);
  const leftOuter: ([number, number, number] | null)[] = new Array(n);
  const leftInner: ([number, number, number] | null)[] = new Array(n);
  const rightInner: ([number, number, number] | null)[] = new Array(n);
  const rightOuter: ([number, number, number] | null)[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const st = stations[i];
    const rowV: ([number, number, number] | null)[] = new Array(asphaltCols + 1);
    const rowN: [number, number, number][] = new Array(asphaltCols + 1);

    for (let c = 0; c <= asphaltCols; c++) {
      const frac = c / asphaltCols; // 0 = -halfWidth, 1 = +halfWidth
      const lateral = (frac - 0.5) * fullWidth;
      const vx = st.x + st.nx * lateral;
      const vz = st.z + st.nz * lateral;
      const ty = sampleHeightOrFallback(heights, vx, vz);
      rowV[c] = ty === null ? null : [vx, ty + ROAD_SURFACE_LIFT, vz];
      rowN[c] = sampleNormalOrUp(heights, vx, vz);
    }
    asphaltVerts[i] = rowV;
    asphaltNorms[i] = rowN;

    // Curb shoulders
    const samplePt = (lat: number, lift: number): [number, number, number] | null => {
      const vx = st.x + st.nx * lat;
      const vz = st.z + st.nz * lat;
      const ty = sampleHeightOrFallback(heights, vx, vz);
      return ty === null ? null : [vx, ty + lift, vz];
    };

    leftOuter[i] = samplePt(-(road.halfWidth + CURB_SHOULDER_WIDTH_M), CURB_OUTER_LIFT_M);
    leftInner[i] = samplePt(-road.halfWidth, CURB_INNER_LIFT_M);
    rightInner[i] = samplePt(road.halfWidth, CURB_INNER_LIFT_M);
    rightOuter[i] = samplePt(road.halfWidth + CURB_SHOULDER_WIDTH_M, CURB_OUTER_LIFT_M);
  }

  // Dashed centerlines resampled along each dash
  const dashes: PreparedRoad['dashes'] = [];
  const cycle = DASH_LEN_M + GAP_LEN_M;
  const segCount = road.closed ? n : n - 1;

  for (let i = 0; i < segCount; i++) {
    const a = stations[i];
    const b = stations[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 1e-4) continue;

    let localS = 0;
    while (localS < segLen - 1e-3) {
      const globalS = a.s + localS;
      const phase = ((globalS % cycle) + cycle) % cycle;
      if (phase < DASH_LEN_M - 1e-3) {
        const dashRem = DASH_LEN_M - phase;
        const step = Math.min(segLen - localS, dashRem, MAX_ALONG_STEP_M);
        if (step >= 0.05) {
          const t0 = localS / segLen;
          const t1 = (localS + step) / segLen;
          const ax = a.x + dx * t0;
          const az = a.z + dz * t0;
          const bx = a.x + dx * t1;
          const bz = a.z + dz * t1;

          // Interpolate perpendicular normal smoothly
          const nx0 = a.nx + (b.nx - a.nx) * t0;
          const nz0 = a.nz + (b.nz - a.nz) * t0;
          const l0 = Math.hypot(nx0, nz0) || 1;
          const ux0 = (nx0 / l0) * MARKING_HALF_WIDTH_M;
          const uz0 = (nz0 / l0) * MARKING_HALF_WIDTH_M;

          const nx1 = a.nx + (b.nx - a.nx) * t1;
          const nz1 = a.nz + (b.nz - a.nz) * t1;
          const l1 = Math.hypot(nx1, nz1) || 1;
          const ux1 = (nx1 / l1) * MARKING_HALF_WIDTH_M;
          const uz1 = (nz1 / l1) * MARKING_HALF_WIDTH_M;

          const y0L = sampleHeightOrFallback(heights, ax - ux0, az - uz0);
          const y0R = sampleHeightOrFallback(heights, ax + ux0, az + uz0);
          const y1L = sampleHeightOrFallback(heights, bx - ux1, bz - uz1);
          const y1R = sampleHeightOrFallback(heights, bx + ux1, bz + uz1);

          if (y0L !== null && y0R !== null && y1L !== null && y1R !== null) {
            const p0: [number, number, number] = [ax - ux0, y0L + MARKING_LIFT_M, az - uz0];
            const p1: [number, number, number] = [ax + ux0, y0R + MARKING_LIFT_M, az + uz0];
            const p2: [number, number, number] = [bx - ux1, y1L + MARKING_LIFT_M, bz - uz1];
            const p3: [number, number, number] = [bx + ux1, y1R + MARKING_LIFT_M, bz + uz1];
            const norm = sampleNormalOrUp(heights, (ax + bx) * 0.5, (az + bz) * 0.5);
            dashes.push({
              midX: (ax + bx) * 0.5,
              midZ: (az + bz) * 0.5,
              p0,
              p1,
              p2,
              p3,
              n0: norm,
              n1: norm,
              n2: norm,
              n3: norm,
            });
          }
        }
        localS += Math.max(step, 1e-3);
      } else {
        localS += Math.max(cycle - phase, 1e-3);
      }
    }
  }

  return {
    stations,
    halfWidth: road.halfWidth,
    closed: road.closed,
    asphaltCols,
    asphaltVerts,
    asphaltNorms,
    leftOuter,
    leftInner,
    rightInner,
    rightOuter,
    dashes,
  };
}

function pointInChunk(x: number, z: number, chunk: ChunkContext): boolean {
  return (
    x >= chunk.originX &&
    x < chunk.originX + chunk.size &&
    z >= chunk.originZ &&
    z < chunk.originZ + chunk.size
  );
}

interface MountedChunk {
  group: THREE.Group;
  stride: 1 | 4;
  geometries: THREE.BufferGeometry[];
}

export const createRoadLayer: CreateRoadLayer = (
  roads: readonly RoadPolyline[],
  heights: HeightSampler,
): ChunkLayer => {
  const prepared: PreparedRoad[] = [];
  for (const r of roads) {
    const p = prepareRoad(r, heights);
    if (p) prepared.push(p);
  }

  const asphaltMat = new THREE.MeshStandardMaterial({
    color: 0x3b424d,
    roughness: 0.86,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });

  const shoulderMat = new THREE.MeshStandardMaterial({
    color: 0xaab2bc,
    roughness: 0.9,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const markingMat = new THREE.MeshBasicMaterial({
    color: 0xf1f5f9,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });

  const mounted = new Map<string, MountedChunk>();

  function buildChunkMeshes(chunk: ChunkContext): { meshes: THREE.Mesh[]; geometries: THREE.BufferGeometry[] } {
    const asphaltAcc = createAccumulator();
    const shoulderAcc = createAccumulator();
    const markingAcc = createAccumulator();

    for (const road of prepared) {
      const n = road.stations.length;
      const segCount = road.closed ? n : n - 1;

      for (let i = 0; i < segCount; i++) {
        const iNext = (i + 1) % n;
        const stA = road.stations[i];
        const stB = road.stations[iNext];
        const midX = (stA.x + stB.x) * 0.5;
        const midZ = (stA.z + stB.z) * 0.5;
        if (!pointInChunk(midX, midZ, chunk)) continue;

        const v0 = stA.s / 10;
        const v1 = (iNext === 0 ? stA.s + Math.hypot(stB.x - stA.x, stB.z - stA.z) : stB.s) / 10;

        // Asphalt strips across the width
        const rowA = road.asphaltVerts[i];
        const rowB = road.asphaltVerts[iNext];
        const normA = road.asphaltNorms[i];
        const normB = road.asphaltNorms[iNext];
        for (let c = 0; c < road.asphaltCols; c++) {
          const p0 = rowA[c];
          const p1 = rowA[c + 1];
          const p2 = rowB[c];
          const p3 = rowB[c + 1];
          if (!p0 || !p1 || !p2 || !p3) continue;
          pushQuad(
            asphaltAcc,
            p0,
            p1,
            p2,
            p3,
            normA[c],
            normA[c + 1],
            normB[c],
            normB[c + 1],
            c / road.asphaltCols,
            v0,
            (c + 1) / road.asphaltCols,
            v1,
          );
        }

        // Left & right curb shoulders
        const loA = road.leftOuter[i];
        const liA = road.leftInner[i];
        const loB = road.leftOuter[iNext];
        const liB = road.leftInner[iNext];
        if (loA && liA && loB && liB) {
          pushQuad(shoulderAcc, loA, liA, loB, liB, normA[0], normA[0], normB[0], normB[0], 0, v0, 1, v1);
        }

        const riA = road.rightInner[i];
        const roA = road.rightOuter[i];
        const riB = road.rightInner[iNext];
        const roB = road.rightOuter[iNext];
        const lastCol = road.asphaltCols;
        if (riA && roA && riB && roB) {
          pushQuad(
            shoulderAcc,
            riA,
            roA,
            riB,
            roB,
            normA[lastCol],
            normA[lastCol],
            normB[lastCol],
            normB[lastCol],
            0,
            v0,
            1,
            v1,
          );
        }
      }

      // Dashed centerlines
      for (const d of road.dashes) {
        if (!pointInChunk(d.midX, d.midZ, chunk)) continue;
        pushQuad(markingAcc, d.p0, d.p1, d.p2, d.p3, d.n0, d.n1, d.n2, d.n3, 0, 0, 1, 1);
      }
    }

    const meshes: THREE.Mesh[] = [];
    const geometries: THREE.BufferGeometry[] = [];

    const shoulderGeo = buildGeometryFromAccumulator(shoulderAcc);
    if (shoulderGeo) {
      const m = new THREE.Mesh(shoulderGeo, shoulderMat);
      m.name = `road-shoulders:${chunk.id}`;
      m.receiveShadow = true;
      meshes.push(m);
      geometries.push(shoulderGeo);
    }

    const asphaltGeo = buildGeometryFromAccumulator(asphaltAcc);
    if (asphaltGeo) {
      const m = new THREE.Mesh(asphaltGeo, asphaltMat);
      m.name = `road-asphalt:${chunk.id}`;
      m.receiveShadow = true;
      meshes.push(m);
      geometries.push(asphaltGeo);
    }

    const markingGeo = buildGeometryFromAccumulator(markingAcc);
    if (markingGeo) {
      const m = new THREE.Mesh(markingGeo, markingMat);
      m.name = `road-markings:${chunk.id}`;
      meshes.push(m);
      geometries.push(markingGeo);
    }

    return { meshes, geometries };
  }

  function clearChunkGeometries(entry: MountedChunk): void {
    for (const geo of entry.geometries) {
      geo.dispose();
    }
    entry.geometries.length = 0;
    entry.group.clear();
  }

  function populateIfStride1(entry: MountedChunk, chunk: ChunkContext): void {
    entry.stride = chunk.stride;
    if (chunk.stride === 1) {
      if (entry.geometries.length === 0) {
        const { meshes, geometries } = buildChunkMeshes(chunk);
        for (const m of meshes) entry.group.add(m);
        entry.geometries.push(...geometries);
      }
      entry.group.visible = entry.geometries.length > 0;
    } else {
      clearChunkGeometries(entry);
      entry.group.visible = false;
    }
  }

  return {
    id: 'roads',

    mount(chunk: ChunkContext): THREE.Object3D | null {
      // Quick check: does any road station or dash fall in this chunk?
      let hasRoad = false;
      for (const road of prepared) {
        const n = road.stations.length;
        const segCount = road.closed ? n : n - 1;
        for (let i = 0; i < segCount; i++) {
          const a = road.stations[i];
          const b = road.stations[(i + 1) % n];
          if (pointInChunk((a.x + b.x) * 0.5, (a.z + b.z) * 0.5, chunk)) {
            hasRoad = true;
            break;
          }
        }
        if (hasRoad) break;
      }
      if (!hasRoad) return null;

      // Replace existing mount if called again for same chunkId
      if (mounted.has(chunk.id)) {
        this.unmount(chunk.id);
      }

      const group = new THREE.Group();
      group.name = `roads:${chunk.id}`;
      const entry: MountedChunk = { group, stride: chunk.stride, geometries: [] };
      mounted.set(chunk.id, entry);
      populateIfStride1(entry, chunk);
      return group;
    },

    setStride(chunk: ChunkContext): void {
      const entry = mounted.get(chunk.id);
      if (!entry) return;
      if (entry.stride === chunk.stride) return;
      populateIfStride1(entry, chunk);
    },

    unmount(chunkId: string): void {
      const entry = mounted.get(chunkId);
      if (!entry) return;
      clearChunkGeometries(entry);
      mounted.delete(chunkId);
    },

    dispose(): void {
      for (const entry of mounted.values()) {
        clearChunkGeometries(entry);
      }
      mounted.clear();
      asphaltMat.dispose();
      shoulderMat.dispose();
      markingMat.dispose();
    },
  };
};
