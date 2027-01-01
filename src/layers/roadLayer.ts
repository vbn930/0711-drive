import * as THREE from 'three';
import {
  GRAVEL_SURFACE_LIFT,
  ROAD_SURFACE_LIFT,
  type HeightSampler,
} from '../contracts/world.ts';
import type {
  CampusRoadsAsset,
  ChunkContext,
  ChunkLayer,
  ChunkLayerPreparation,
  CreateRoadLayer,
  RoadEdgeBarrier,
  RoadGuardRail,
  RoadPolyline,
} from '../contracts/app.ts';

import type { WarmupMaterialSpec } from '../app/shaderWarmup.ts';
import { fillJoint, roadJoints } from './roadJoints.ts';
import { RoadDrapeSampler, roadExclusion, drapeRoadPatchSteps, drapeRoadTriangleSteps, flushRoadDrapeCollectorSteps, mergeRoadPatches, convexRoadPatch, patchOverlapsChunk, type RoadPatch, type RoadDrapeCollector, type RoadExclusion } from './roadDrape.ts';

export const SUPPORTED_ROADS_SCHEMA = 'campus-roads/0.1';
/**
 * Render-only lift for gravel forest tracks: 1.5 cm above GRAVEL_SURFACE_LIFT (0.04 m)
 * so multi-column gravel ribbons clear convex DGM1 terrain folds while keeping tyres
 * grounded (no visible sink/float), keeping the +0.02 m contact shadow (0.06 m) above
 * the ribbon, and leaving parking areas untouched.
 */
export const GRAVEL_VISUAL_LIFT_M = GRAVEL_SURFACE_LIFT + 0.015; // 0.055 m

const MAX_ALONG_STEP_M = 1.25;
const GRAVEL_ALONG_STEP_M = 2.5;
const MAX_ACROSS_STEP_M = 1.25;
const CURB_SHOULDER_WIDTH_M = 0.65;
const CURB_OUTER_LIFT_M = 0.045;
const CURB_INNER_LIFT_M = ROAD_SURFACE_LIFT - 0.004; // 0.056 m
const MARKING_LIFT_M = ROAD_SURFACE_LIFT + 0.014; // 0.074 m
const MARKING_HALF_WIDTH_M = 0.11;
const MIN_DASH_HALF_WIDTH_M = 2.6;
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

function isFinitePair(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

function isCampusRoadsAsset(input: readonly RoadPolyline[] | CampusRoadsAsset): input is CampusRoadsAsset {
  return !Array.isArray(input);
}

/**
 * Validates and normalizes a `campus-roads/0.1` JSON payload.
 */
export function parseCampusRoadsAsset(raw: unknown): CampusRoadsAsset {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid campus roads asset: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== SUPPORTED_ROADS_SCHEMA) {
    throw new Error(
      `Unsupported campus roads schema "${String(obj.schema)}"; expected "${SUPPORTED_ROADS_SCHEMA}"`,
    );
  }
  if (!Array.isArray(obj.roads)) {
    throw new Error('Invalid campus roads asset: "roads" must be an array');
  }

  const roads: RoadPolyline[] = [];
  for (let i = 0; i < obj.roads.length; i++) {
    const item = obj.roads[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object' || !Array.isArray(item.points)) {
      throw new Error(`Invalid campus roads entry at index ${i}: missing points array`);
    }
    if (typeof item.halfWidth !== 'number' || !Number.isFinite(item.halfWidth) || item.halfWidth <= 0) {
      throw new Error(`Invalid campus roads entry at index ${i}: halfWidth must be a positive number`);
    }
    if (item.surface !== undefined && item.surface !== 'road' && item.surface !== 'gravel') {
      throw new Error(`Invalid campus roads entry at index ${i}: unsupported surface "${String(item.surface)}"`);
    }
    const points: [number, number][] = [];
    for (let j = 0; j < item.points.length; j++) {
      const pt = item.points[j];
      if (!isFinitePair(pt)) {
        throw new Error(`Invalid road point at roads[${i}].points[${j}]`);
      }
      points.push([pt[0], pt[1]]);
    }
    roads.push({
      points,
      halfWidth: item.halfWidth,
      closed: Boolean(item.closed),
      name: typeof item.name === 'string' ? item.name : '',
      surface: item.surface,
    });
  }

  const parkingAreas: number[][] = [];
  if (obj.parkingAreas !== undefined) {
    if (!Array.isArray(obj.parkingAreas)) {
      throw new Error('Invalid campus roads asset: "parkingAreas" must be an array');
    }
    for (let i = 0; i < obj.parkingAreas.length; i++) {
      const ring = obj.parkingAreas[i];
      if (!Array.isArray(ring) || ring.length < 6 || ring.length % 2 !== 0) {
        throw new Error(`Invalid parking polygon at parkingAreas[${i}]`);
      }
      const nums: number[] = [];
      for (let j = 0; j < ring.length; j++) {
        if (typeof ring[j] !== 'number' || !Number.isFinite(ring[j])) {
          throw new Error(`Invalid coordinate at parkingAreas[${i}][${j}]`);
        }
        nums.push(ring[j]);
      }
      parkingAreas.push(nums);
    }
  }

  const edgeBarriers: RoadEdgeBarrier[] = [];
  if (obj.edgeBarriers !== undefined) {
    if (!Array.isArray(obj.edgeBarriers)) {
      throw new Error('Invalid campus roads asset: "edgeBarriers" must be an array');
    }
    for (let i = 0; i < obj.edgeBarriers.length; i++) {
      const b = obj.edgeBarriers[i] as Record<string, unknown> | null;
      if (
        !b ||
        typeof b !== 'object' ||
        typeof b.x !== 'number' ||
        typeof b.z !== 'number' ||
        typeof b.nx !== 'number' ||
        typeof b.nz !== 'number' ||
        typeof b.width !== 'number' ||
        !Number.isFinite(b.x) ||
        !Number.isFinite(b.z) ||
        !Number.isFinite(b.nx) ||
        !Number.isFinite(b.nz) ||
        !Number.isFinite(b.width) ||
        b.width <= 0 ||
        (b.kind !== undefined && b.kind !== 'unmodeled-tunnel')
      ) {
        throw new Error(`Invalid edge barrier at edgeBarriers[${i}]`);
      }
      edgeBarriers.push({ x: b.x, z: b.z, nx: b.nx, nz: b.nz, width: b.width, ...(b.kind ? {kind: b.kind as 'unmodeled-tunnel'} : {}) });
    }
  }

  const guardRails: RoadGuardRail[] = [];
  if (obj.guardRails !== undefined) {
    if (!Array.isArray(obj.guardRails)) {
      throw new Error('Invalid campus roads asset: "guardRails" must be an array');
    }
    for (let i = 0; i < obj.guardRails.length; i++) {
      const rail = obj.guardRails[i] as Record<string, unknown> | null;
      if (!rail || typeof rail !== 'object' || !Array.isArray(rail.points) || rail.points.length < 2) {
        throw new Error(`Invalid guard rail at guardRails[${i}]`);
      }
      const points: [number, number][] = [];
      for (const p of rail.points) {
        if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) {
          throw new Error(`Invalid guard rail coordinate at guardRails[${i}]`);
        }
        points.push([p[0], p[1]]);
      }
      guardRails.push({ points });
    }
  }

  return {
    schema: SUPPORTED_ROADS_SCHEMA,
    attribution: typeof obj.attribution === 'string' ? obj.attribution : '© OpenStreetMap contributors',
    license: 'ODbL 1.0',
    sourceSha256: typeof obj.sourceSha256 === 'string' ? obj.sourceSha256 : '',
    roads,
    parkingAreas,
    edgeBarriers,
    ...(guardRails.length ? { guardRails } : {}),
  };
}

/**
 * Fetches and validates `${assetBase}derived/roads.json` (`campus-roads/0.1`).
 */
export async function loadCampusRoads(
  assetBase: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CampusRoadsAsset> {
  const base = assetBase.endsWith('/') ? assetBase : `${assetBase}/`;
  const url = `${base}derived/roads.json`;
  const resp = await fetchImpl(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch roads asset (${resp.status}): ${url}`);
  }
  return parseCampusRoadsAsset(await resp.json());
}

function sampleHeightOrFallback(heights: HeightSampler, x: number, z: number): number | null {
  const h = heights.heightAt(x, z);
  if (h !== null && Number.isFinite(h)) return h;
  return null;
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

/** Copy at most 2,048 scalar values per generator operation, including
 * index conversion. Keep the final immutable buffers out of the scene
 * until all material parts are complete. */
function* buildGeometryFromAccumulator(acc: MeshAccumulator): Generator<void,THREE.BufferGeometry|null> {
  if (acc.indices.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  let complete = false;
  try {
    function* floats(data:number[]):Generator<void,Float32Array> {
      const out=new Float32Array(data.length);
      for(let i=0;i<data.length;i+=2048){out.set(data.slice(i,i+2048),i);yield;}
      return out;
    }
    const p=yield* floats(acc.positions), n=yield* floats(acc.normals), u=yield* floats(acc.uvs);
    let large=false;
    for(let i=0;i<acc.indices.length;i+=2048){
      if(acc.indices.slice(i,i+2048).some(v=>v>=65535))large=true;
      yield;
    }
    const index=large?new Uint32Array(acc.indices.length):new Uint16Array(acc.indices.length);
    for(let i=0;i<acc.indices.length;i+=2048){index.set(acc.indices.slice(i,i+2048),i);yield;}
    geo.setAttribute('position',new THREE.BufferAttribute(p,3));
    geo.setAttribute('normal',new THREE.BufferAttribute(n,3));
    geo.setAttribute('uv',new THREE.BufferAttribute(u,2));
    geo.setIndex(new THREE.BufferAttribute(index,1));
    // Same box-centred bounding sphere as Three; bound the two vertex
    // scans rather than hiding a whole material's work in the final step.
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<p.length;i+=2046){
      for(let j=i;j<Math.min(p.length,i+2046);j+=3)for(let k=0;k<3;k++){
        min[k]=Math.min(min[k],p[j+k]);max[k]=Math.max(max[k],p[j+k]);
      }
      yield;
    }
    const center=new THREE.Vector3((min[0]+max[0])*.5,(min[1]+max[1])*.5,(min[2]+max[2])*.5);
    let radiusSq=0;
    for(let i=0;i<p.length;i+=2046){
      for(let j=i;j<Math.min(p.length,i+2046);j+=3){
        const x=center.x-p[j],y=center.y-p[j+1],z=center.z-p[j+2];
        radiusSq=Math.max(radiusSq,x*x+y*y+z*z);
      }
      yield;
    }
    geo.boundingSphere=new THREE.Sphere(center,Math.sqrt(radiusSq));
    complete=true;
    return geo;
  } finally { if(!complete)geo.dispose(); }
}

interface PreparedRoad {
  surface: 'road' | 'gravel';
  stations: Station[];
  halfWidth: number;
  closed: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ribbonCols: number;
  /** Pre-sampled [row][col] positions (cols+1 vertices per station). */
  ribbonVerts: ([number, number, number] | null)[][];
  /** Pre-sampled left & right shoulder outer vertices per station (paved roads only). */
  leftOuter: ([number, number, number] | null)[] | null;
  leftInner: ([number, number, number] | null)[] | null;
  rightInner: ([number, number, number] | null)[] | null;
  rightOuter: ([number, number, number] | null)[] | null;
  /** Pre-sampled dashed centerline quads (paved wide roads only). */
  dashes: Array<{
    midX: number;
    midZ: number;
    p0: [number, number, number];
    p1: [number, number, number];
    p2: [number, number, number];
    p3: [number, number, number];
  }>;
}

function prepareRoad(road: RoadPolyline, heights: HeightSampler): PreparedRoad | null {
  const surface: 'road' | 'gravel' = road.surface === 'gravel' ? 'gravel' : 'road';
  const isGravel = surface === 'gravel';
  const maxStep = isGravel ? GRAVEL_ALONG_STEP_M : MAX_ALONG_STEP_M;
  const stations = resamplePolyline(road, maxStep);
  if (stations.length < 2) return null;

  const fullWidth = road.halfWidth * 2;
  const ribbonCols = Math.max(2, Math.ceil(fullWidth / MAX_ACROSS_STEP_M));
  const surfaceLift = isGravel ? GRAVEL_VISUAL_LIFT_M : ROAD_SURFACE_LIFT;
  const n = stations.length;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const st = stations[i];
    if (st.x < minX) minX = st.x;
    if (st.x > maxX) maxX = st.x;
    if (st.z < minZ) minZ = st.z;
    if (st.z > maxZ) maxZ = st.z;
  }
  const boundPad = road.halfWidth + (isGravel ? 0 : CURB_SHOULDER_WIDTH_M);
  minX -= boundPad;
  maxX += boundPad;
  minZ -= boundPad;
  maxZ += boundPad;

  const ribbonVerts: ([number, number, number] | null)[][] = new Array(n);
  const leftOuter: ([number, number, number] | null)[] | null = isGravel ? null : new Array(n);
  const leftInner: ([number, number, number] | null)[] | null = isGravel ? null : new Array(n);
  const rightInner: ([number, number, number] | null)[] | null = isGravel ? null : new Array(n);
  const rightOuter: ([number, number, number] | null)[] | null = isGravel ? null : new Array(n);

  for (let i = 0; i < n; i++) {
    const st = stations[i];
    const rowV: ([number, number, number] | null)[] = new Array(ribbonCols + 1);

    for (let c = 0; c <= ribbonCols; c++) {
      const frac = c / ribbonCols; // 0 = -halfWidth, 1 = +halfWidth
      const lateral = (frac - 0.5) * fullWidth;
      const vx = st.x + st.nx * lateral;
      const vz = st.z + st.nz * lateral;
      const ty = sampleHeightOrFallback(heights, vx, vz);
      rowV[c] = ty === null ? null : [vx, ty + surfaceLift, vz];
    }
    ribbonVerts[i] = rowV;

    if (!isGravel && leftOuter && leftInner && rightInner && rightOuter) {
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
  }

  // Dashed centerlines on wide paved roads only (no dashes on gravel tracks or narrow service lanes)
  const dashes: PreparedRoad['dashes'] = [];
  if (!isGravel && road.halfWidth >= MIN_DASH_HALF_WIDTH_M) {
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
              dashes.push({
                midX: (ax + bx) * 0.5,
                midZ: (az + bz) * 0.5,
                p0,
                p1,
                p2,
                p3,
              });
            }
          }
          localS += Math.max(step, 1e-3);
        } else {
          localS += Math.max(cycle - phase, 1e-3);
        }
      }
    }
  }

  return {
    surface,
    stations,
    halfWidth: road.halfWidth,
    closed: road.closed,
    minX,
    maxX,
    minZ,
    maxZ,
    ribbonCols,
    ribbonVerts,
    leftOuter,
    leftInner,
    rightInner,
    rightOuter,
    dashes,
  };
}

/** Where the ground around hand-made buildings is drawn by the terrain itself. */
export interface MadeGroundPlan {
  covers(x: number, z: number): boolean;
  /** Car park: its aisles are part of the ground, so they get no ribbon, kerb or line. */
  isLot(x: number, z: number): boolean;
  lotRings?: readonly (readonly (readonly [number,number])[])[];
}

/** Inside the driving surface of a paved road other than `self`. */
function onOtherRoad(prepared: readonly PreparedRoad[], self: PreparedRoad, x: number, z: number): boolean {
  for (const road of prepared) {
    if (road === self || road.surface !== 'road') continue;
    if (x < road.minX || x > road.maxX || z < road.minZ || z > road.maxZ) continue;
    const n = road.stations.length;
    for (let i = 0; i < (road.closed ? n : n - 1); i++) {
      const a = road.stations[i];
      const b = road.stations[(i + 1) % n];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < road.halfWidth) return true;
    }
  }
  return false;
}

/** From pinned road polylines and authored lot decisions, build the undraped
 * canonical plan. Collinear station dissolution comes before the two
 * independent consumers: runtime DGM tessellation and offline footprint
 * audit. Neither tile clipping nor actual mesh emission occurs here. */
function createRoadSourcePlan(roads:readonly RoadPolyline[],heights:HeightSampler,madeGround?:MadeGroundPlan) {
  const prepared: PreparedRoad[] = [];
  for (const r of roads) {
    const p = prepareRoad(r, heights);
    if (p) prepared.push(p);
  }

  // Prepare joint geometry once; its actual faces are clipped by tile and
  // terrain triangles just like ribbon shoulders and asphalt.
  const joints = roadJoints(roads).map(joint=>fillJoint(joint,(x,z)=>heights.heightAt(x,z),{
    surface:ROAD_SURFACE_LIFT,kerbInner:CURB_INNER_LIFT_M,kerbOuter:CURB_OUTER_LIFT_M,kerbWidth:CURB_SHOULDER_WIDTH_M,
  }));
  type PatchKind='asphalt'|'shoulder'|'marking'|'gravel';
  type SourcePatch={kind:PatchKind,patch:RoadPatch};
  type JointPatch={kind:'asphalt'|'shoulder',points:[number,number,number][]};
  // Index original merged plan patches once, independently of view/LOD.
  // This removes repeated source-road scans from streaming, especially roads
  // crossing several chunks and the made-ground kerb tests.
  const patchGrid=new Map<string,SourcePatch[]>(),jointGrid=new Map<string,JointPatch[]>();
  function insert<T>(grid:Map<string,T[]>,points:readonly [number,number,number][],value:T){
    const xs=points.map(p=>p[0]),zs=points.map(p=>p[2]);
    for(let x=Math.floor(Math.min(...xs)/250);x<=Math.floor(Math.max(...xs)/250);x++)for(let z=Math.floor(Math.min(...zs)/250);z<=Math.floor(Math.max(...zs)/250);z++){
      const key=x+','+z,list=grid.get(key)??[];list.push(value);grid.set(key,list);
    }
  }
  const inLot=(...points:[number,number,number][])=>madeGround!==undefined&&points.every(p=>madeGround.isLot(p[0],p[2]));
  const register=(kind:PatchKind,patch:RoadPatch)=>insert(patchGrid,patch.p,{kind,patch});
  for(const fill of joints)for(const [kind,points] of [['asphalt',fill.asphalt],['shoulder',fill.shoulder]] as const)for(let i=0;i<points.length;i+=3){
    const triangle=points.slice(i,i+3);if(!inLot(...triangle))insert(jointGrid,triangle,{kind,points:triangle});
  }
    for (const road of prepared) {
      const isGravel = road.surface === 'gravel';
      const targetKind:PatchKind = isGravel ? 'gravel' : 'asphalt';
      const n = road.stations.length;
      const segCount = road.closed ? n : n - 1;

      // Preserve the exact old footprint/lot/kerb decisions at the original
      // stations, but merge contiguous included columns and dissolve strictly
      // collinear rows. Exact terrain clipping replaces vertex-only draping.
      type Run={kind:PatchKind,patch:RoadPatch};
      let active=new Map<string,Run>();
      const flush=(r:Run)=>register(r.kind,r.patch);
      for (let i = 0; i < segCount; i++) {
        const iNext = (i + 1) % n,stA=road.stations[i],stB=road.stations[iNext];
        const v0=stA.s/10,v1=(iNext===0?stA.s+Math.hypot(stB.x-stA.x,stB.z-stA.z):stB.s)/10;
        const next=new Map<string,Run>();
        const add=(key:string,kind:PatchKind,p:RoadPatch['p'],u0:number,u1:number)=>{
          const patch={p,u0,u1,v0,v1};const old=active.get(key),merged=old?mergeRoadPatches(old.patch,patch):null;
          if(old&&!merged)flush(old);
          next.set(key,{kind,patch:merged??patch});active.delete(key);
        };
        const rowA=road.ribbonVerts[i],rowB=road.ribbonVerts[iNext];
        let c=0;
        while(c<road.ribbonCols){
          const included=(k:number)=>{const a=rowA[k],b=rowA[k+1],d=rowB[k],e=rowB[k+1];return !!a&&!!b&&!!d&&!!e&&!inLot(a,b,d,e);};
          if(!included(c)){c++;continue;}
          const first=c++;while(c<road.ribbonCols&&included(c))c++;
          const p:RoadPatch['p']=[rowA[first]!,rowA[c]!,rowB[first]!,rowB[c]!];
          if(convexRoadPatch(p))add('ribbon:'+first+':'+c,targetKind,p,first/road.ribbonCols,c/road.ribbonCols);
          else for(let j=first;j<c;j++)add('ribbon:'+j+':'+(j+1),targetKind,[rowA[j]!,rowA[j+1]!,rowB[j]!,rowB[j+1]!],j/road.ribbonCols,(j+1)/road.ribbonCols);
        }
        const kerbEnds=(a:[number,number,number],b:[number,number,number])=>{
          const x=(a[0]+b[0])*.5,z=(a[2]+b[2])*.5;
          return madeGround!==undefined&&madeGround.covers(x,z)&&(madeGround.isLot(x,z)||onOtherRoad(prepared,road,x,z));
        };
        if(!isGravel&&road.leftOuter&&road.leftInner&&road.rightInner&&road.rightOuter){
          const loA=road.leftOuter[i],liA=road.leftInner[i],loB=road.leftOuter[iNext],liB=road.leftInner[iNext];
          if(loA&&liA&&loB&&liB&&!kerbEnds(loA,liB))add('left','shoulder',[loA,liA,loB,liB],0,1);
          const riA=road.rightInner[i],roA=road.rightOuter[i],riB=road.rightInner[iNext],roB=road.rightOuter[iNext];
          if(riA&&roA&&riB&&roB&&!kerbEnds(riA,roB))add('right','shoulder',[riA,roA,riB,roB],0,1);
        }
        for(const run of active.values())flush(run);active=next;
      }
      for(const run of active.values())flush(run);
      for(const d of road.dashes){
        const p:RoadPatch['p']=[d.p0,d.p1,d.p2,d.p3];
        if(inLot(d.p0))continue;
        register('marking',{p,u0:0,v0:0,u1:1,v1:1});
      }
    }
  return {patchGrid,jointGrid};
}

  function candidates<T>(grid:Map<string,T[]>,chunk:ChunkContext):Set<T>{
    const out=new Set<T>();
    for(let x=Math.floor(chunk.originX/250);x<Math.ceil((chunk.originX+chunk.size)/250);x++)for(let z=Math.floor(chunk.originZ/250);z<Math.ceil((chunk.originZ+chunk.size)/250);z++)for(const p of grid.get(x+','+z)??[])out.add(p);
    return out;
  }
interface RoadMeshTemplate {
  attributes: THREE.BufferGeometry['attributes'];
  index: THREE.BufferAttribute | null;
  boundingSphere: THREE.Sphere | null;
  userData: Record<string, unknown>;
  material: THREE.Material | THREE.Material[];
  name: string;
  receiveShadow: boolean;
}
interface RoadCpuCache {
  parts: RoadMeshTemplate[];
  bytes: number;
}
const ROAD_CACHE_BYTES = 8 * 1024 * 1024;
/** Upper bound on actual clipped polygon/merge-edge operations per streamed
 * road CPU slice. A wall clock guard also yields early on slower hosts. */
export const ROAD_SLICE_WORK_LIMIT = 512;
export const ROAD_SLICE_MS = 3;

interface MountedChunk {
  group: THREE.Group;
  stride: 1 | 4;
  geometries: THREE.BufferGeometry[];
}

/**
 * Renders paved asphalt roads and multi-column warm-earth gravel forest tracks on
 * stride-1 chunks only. Accepts either a polyline array or a full `campus-roads/0.1`
 * asset. Per v0.3 plan §2.2/§2.3, `parkingAreas` are not extruded as 3D curb slabs
 * so TrueDOP20 painted parking stalls remain visible; driving grip & lift for
 * parking polygons are handled by `RoadInfo.surfaceAt` and `withRoadSurface`.
 */
export function createRoadLayer(
  input: readonly RoadPolyline[] | CampusRoadsAsset,
  heights: HeightSampler,
  madeGround?: MadeGroundPlan,
  decorateGroundMaterial?: (material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial)=>void,
): ChunkLayer & { readonly warmupMaterials: readonly WarmupMaterialSpec[] } {
  const roads: readonly RoadPolyline[] = isCampusRoadsAsset(input) ? input.roads : input;
  const lotCuts:RoadExclusion[]=(madeGround?.lotRings??[]).flatMap(ring=>THREE.ShapeUtils.triangulateShape(ring.map(([x,z])=>new THREE.Vector2(x,z)),[]).map(t=>roadExclusion(t.map(i=>[ring[i][0],ring[i][1]] as [number,number]))));

  const {patchGrid,jointGrid}=createRoadSourcePlan(roads,heights,madeGround);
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

  const gravelMat = new THREE.MeshStandardMaterial({
    color: 0x9b8970,
    roughness: 0.94,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });

  for(const material of [asphaltMat,shoulderMat,gravelMat,markingMat])decorateGroundMaterial?.(material);
  const markingColor = markingMat.color.clone();
  let markingWet = 0, markingSnow = 0;
  const updateMarking = () => markingMat.color.copy(markingColor).multiplyScalar(1 - 0.34 * markingWet).lerp(snowColor, markingSnow * 0.28);
  const roadWeatherMaterials = [asphaltMat, shoulderMat, gravelMat].map(material => ({
    material, color: material.color.clone(), roughness: material.roughness,
  }));
  const snowColor = new THREE.Color(0.82, 0.87, 0.91);
  const mounted = new Map<string, MountedChunk>();
  // Keep only bounded CPU-side templates for resident chunks in stride 4.
  // GPU geometries still dispose immediately, and unmount releases the cache.
  const cpuCache = new Map<string, RoadCpuCache>();
  let cachedBytes = 0;
  function forgetCached(id: string): void {
    const saved = cpuCache.get(id);
    if (!saved) return;
    cachedBytes -= saved.bytes;
    cpuCache.delete(id);
  }
  function cacheChunk(id: string, entry: MountedChunk): void {
    forgetCached(id);
    const parts: RoadMeshTemplate[] = [];
    let bytes = 0;
    for (const object of entry.group.children) {
      if (!(object instanceof THREE.Mesh)) continue;
      const geometry = object.geometry;
      for (const attr of Object.values(geometry.attributes)) {
        bytes += (attr as THREE.BufferAttribute | THREE.InterleavedBufferAttribute).array.byteLength;
      }
      bytes += geometry.index?.array.byteLength ?? 0;
      parts.push({
        attributes: { ...geometry.attributes }, index: geometry.index,
        boundingSphere: geometry.boundingSphere, userData:{...geometry.userData}, material: object.material as THREE.Material | THREE.Material[],
        name: object.name, receiveShadow: object.receiveShadow,
      });
    }
    if (bytes > ROAD_CACHE_BYTES || !parts.length) return;
    while (cachedBytes + bytes > ROAD_CACHE_BYTES && cpuCache.size) {
      forgetCached(cpuCache.keys().next().value!);
    }
    cpuCache.set(id, { parts, bytes });
    cachedBytes += bytes;
  }
  function restoreChunk(id: string, consume = true): {meshes: THREE.Mesh[]; geometries: THREE.BufferGeometry[]} | null {
    const cached = cpuCache.get(id);
    if (!cached) return null;
    if(consume) forgetCached(id);
    const meshes: THREE.Mesh[] = [], geometries: THREE.BufferGeometry[] = [];
    for (const part of cached.parts) {
      const geometry = new THREE.BufferGeometry();
      for (const [name, attr] of Object.entries(part.attributes)) geometry.setAttribute(name, attr);
      geometry.setIndex(part.index);
      geometry.boundingSphere = part.boundingSphere;
      geometry.userData = {...part.userData};
      const mesh = new THREE.Mesh(geometry, part.material);
      mesh.name = part.name; mesh.receiveShadow = part.receiveShadow;
      meshes.push(mesh); geometries.push(geometry);
    }
    return { meshes, geometries };
  }

  type RoadMeshBuild = {meshes: THREE.Mesh[]; geometries: THREE.BufferGeometry[]};
  function* buildChunkMeshSteps(chunk: ChunkContext): Generator<void,RoadMeshBuild> {
    const asphaltAcc = createAccumulator();
    const shoulderAcc = createAccumulator();
    const markingAcc = createAccumulator();
    const gravelAcc = createAccumulator();
    const gravelCollector:RoadDrapeCollector=new Map();
    const sampler=new RoadDrapeSampler(heights);
    const exclude=lotCuts.filter(r=>r.maxX>=chunk.originX&&r.minX<=chunk.originX+chunk.size&&r.maxZ>=chunk.originZ&&r.minZ<=chunk.originZ+chunk.size);

    const accs={asphalt:asphaltAcc,shoulder:shoulderAcc,marking:markingAcc,gravel:gravelAcc};
    for(const {kind,patch} of candidates(patchGrid,chunk)){
      yield; // one source patch candidate, even if it is clipped away
      if(!patchOverlapsChunk(patch.p,chunk))continue;
      yield* drapeRoadPatchSteps(accs[kind],patch,sampler,chunk,kind==='gravel'?gravelCollector:undefined,exclude);
    }
    yield* flushRoadDrapeCollectorSteps(gravelAcc,gravelCollector,sampler);
    const asphaltJointStart=asphaltAcc.indices.length/3,shoulderJointStart=shoulderAcc.indices.length/3;
    for(const {kind,points} of candidates(jointGrid,chunk)){yield;if(patchOverlapsChunk(points,chunk))yield* drapeRoadTriangleSteps(accs[kind],points,sampler,chunk,exclude);}

    const meshes: THREE.Mesh[] = [];
    const geometries: THREE.BufferGeometry[] = [];
    let completed = false;
    try {
    yield;
    const gravelGeo = yield* buildGeometryFromAccumulator(gravelAcc);
    if (gravelGeo) {
      const m = new THREE.Mesh(gravelGeo, gravelMat);
      m.name = `road-gravel:${chunk.id}`;
      m.receiveShadow = true;
      meshes.push(m);
      geometries.push(gravelGeo);
    }

    yield;
    const shoulderGeo = yield* buildGeometryFromAccumulator(shoulderAcc);
    if (shoulderGeo) {
      shoulderGeo.userData.roadJointStart=shoulderJointStart;
      const m = new THREE.Mesh(shoulderGeo, shoulderMat);
      m.name = `road-shoulders:${chunk.id}`;
      m.receiveShadow = true;
      meshes.push(m);
      geometries.push(shoulderGeo);
    }

    yield;
    const asphaltGeo = yield* buildGeometryFromAccumulator(asphaltAcc);
    if (asphaltGeo) {
      asphaltGeo.userData.roadJointStart=asphaltJointStart;
      const m = new THREE.Mesh(asphaltGeo, asphaltMat);
      m.name = `road-asphalt:${chunk.id}`;
      m.receiveShadow = true;
      meshes.push(m);
      geometries.push(asphaltGeo);
    }

    yield;
    const markingGeo = yield* buildGeometryFromAccumulator(markingAcc);
    if (markingGeo) {
      const m = new THREE.Mesh(markingGeo, markingMat);
      m.name = `road-markings:${chunk.id}`;
      meshes.push(m);
      geometries.push(markingGeo);
    }

    completed = true;
    return { meshes, geometries };
    } finally { if (!completed) for (const geo of geometries) geo.dispose(); }
  }

  function buildChunkMeshes(chunk: ChunkContext): RoadMeshBuild {
    const build = buildChunkMeshSteps(chunk);
    for (;;) { const r = build.next(); if (r.done) return r.value; }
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
        const { meshes, geometries } = restoreChunk(chunk.id) ?? buildChunkMeshes(chunk);
        for (const m of meshes) entry.group.add(m);
        entry.geometries.push(...geometries);
      }
      entry.group.visible = entry.geometries.length > 0;
    } else {
      cacheChunk(chunk.id, entry);
      clearChunkGeometries(entry);
      entry.group.visible = false;
    }
  }

  return {
    id: 'roads',
    warmupMaterials: [{ material: markingMat }, ...[asphaltMat, shoulderMat, gravelMat].map(material => ({ material, receiveShadow: true }))],

    mount(chunk: ChunkContext): THREE.Object3D | null {
      if(![...candidates(patchGrid,chunk)].some(p=>patchOverlapsChunk(p.patch.p,chunk))&&![...candidates(jointGrid,chunk)].some(p=>patchOverlapsChunk(p.points,chunk)))return null;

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

    prepareStride(chunk: ChunkContext): ChunkLayerPreparation | null {
      const entry = mounted.get(chunk.id);
      if (!entry || chunk.stride !== 1 || entry.stride === 1) return null;
      // The template stays available until a promotion actually commits.
      let result: RoadMeshBuild | null = restoreChunk(chunk.id, false);
      const gen = result ? null : buildChunkMeshSteps(chunk);
      let active = true;
      return {
        step() {
          if (!active || result) return {done:true,work:0};
          const start = performance.now();
          let work = 0;
          while (work < ROAD_SLICE_WORK_LIMIT) {
            const next = gen!.next(); work++;
            if (next.done) { result = next.value; return {done:true,work}; }
            if (performance.now()-start >= ROAD_SLICE_MS) break;
          }
          return {done:false,work};
        },
        uploadObjects() { return result?.meshes ?? []; },
        commit() {
          if (!active || !result) throw new Error('Unready road preparation');
          if (mounted.get(chunk.id) !== entry || entry.stride !== 4) throw new Error('Stale road preparation');
          forgetCached(chunk.id);
          entry.stride = 1;
          entry.group.add(...result.meshes);
          entry.geometries.push(...result.geometries);
          entry.group.visible = entry.geometries.length > 0;
          result = null; active = false;
        },
        cancel() {
          if (!active) return;
          active = false;
          gen?.return(undefined as never);
          if (result) for (const geo of result.geometries) geo.dispose();
          result = null;
        },
      };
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
      forgetCached(chunkId);
      mounted.delete(chunkId);
    },

    setWeatherWetness(wet, snow): void {
      markingWet = wet; markingSnow = snow; updateMarking();
      for (const { material, color, roughness } of roadWeatherMaterials) {
        material.color.copy(color).multiplyScalar(1 - 0.34 * wet).lerp(snowColor, snow * 0.28);
        material.roughness = THREE.MathUtils.lerp(roughness, 0.42, wet);
      }
    },

    setLight({ roadPaint }): void {
      markingColor.set(roadPaint); updateMarking();
    },

    dispose(): void {
      for (const entry of mounted.values()) {
        clearChunkGeometries(entry);
      }
      mounted.clear();
      cpuCache.clear(); cachedBytes = 0;
      asphaltMat.dispose();
      shoulderMat.dispose();
      markingMat.dispose();
      gravelMat.dispose();
    },
  };
}

// Type-level check: createRoadLayer satisfies the CreateRoadLayer contract.
const _assertCreateRoadLayerContract: CreateRoadLayer = createRoadLayer;
void _assertCreateRoadLayerContract;
