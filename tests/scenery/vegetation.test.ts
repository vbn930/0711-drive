import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createBroadleafTreeGeometry,
  createConiferTreeGeometry,
  createVegetationFromData,
  type VegetationAssetV2,
} from '../../src/layers/vegetationLayer.ts';
import { FAST_TRAVEL_POINTS } from '../../src/explore/fastTravel.ts';
import type { ChunkContext } from '../../src/contracts/app.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import { WORLD_CHUNK_COUNT } from '../../src/world/worldBounds.ts';
import { parseChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';
import type { CampusMapData } from '../../src/types/map.ts';
// @ts-expect-error Node-only input discovery helper is plain ESM
import { rawOsmAvailable, rawOsmPath } from '../helpers/rawOsm.mjs';
import { createRampHeightSampler } from '../helpers/fakeWorld.ts';
// @ts-expect-error build-vegetation.mjs is a plain ESM build script without .d.ts
import { buildVegetation, EXCLUSIONS, FAST_TRAVEL_SEEDS, latLonToWorld, MAX_TREES, MAX_TREES_PER_CHUNK, MAX_VEGETATION_BYTES, OSM_DEFAULT_HALF_WIDTH_M, OSM_LANE_WIDTH_M, OSM_RAIL_HALF_WIDTH_M, VEGETATION_SCHEMA } from '../../scripts/build-vegetation.mjs';

const VEGETATION_JSON_PATH = path.resolve('assets/world/vegetation.json');
const ROADS_JSON_PATH = path.resolve('assets/world/roads.json');
const MANIFEST_PATH = path.resolve('assets/world/campus/manifest.json');
const CAMPUS_MAP_PATH = path.resolve('src/data/campus-map.json');
const OSM_SOURCE_PATH = path.resolve('data/osm/SOURCE.json');

type TreeTuple = [number, number, number, number, 0 | 1];

interface CompactVegetationAssetV2 {
  schema: string;
  attribution: string;
  license: string;
  sourceSha256: string;
  trunkRadiusBaseM: number;
  tupleFields: string[];
  kindValues: ['broadleaf', 'conifer'];
  stats: {
    total: number;
    osmTree: number;
    osmTreeRow: number;
    woodFill: number;
    broadleaf: number;
    conifer: number;
    chunksWithTrees: number;
    maxPerChunk: number;
  };
  chunks: Record<string, TreeTuple[]>;
}

function pointToSegmentDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-12) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function pointToPolylineDist(px: number, pz: number, pts: [number, number][]): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = pointToSegmentDist(px, pz, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (d < best) best = d;
  }
  return best;
}

function pointInRing(px: number, pz: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-15) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

describe('Track A — Compact v0.3 Vegetation Builder (S2)', () => {
  const committedRaw = fs.readFileSync(VEGETATION_JSON_PATH, 'utf8');
  const asset = JSON.parse(committedRaw) as CompactVegetationAssetV2;

  it.skipIf(!rawOsmAvailable())('produces byte-for-byte deterministic compact v2 output within 160 KiB matching assets/world/vegetation.json', () => {
    const run1 = buildVegetation({ write: false });
    const run2 = buildVegetation({ write: false });
    expect(run1.json).toBe(run2.json);
    expect(run1.json).toBe(committedRaw);
  }, 30_000); // Builds the full 56-chunk vegetation asset twice; can exceed 5 s on a busy PC.

  it('committed vegetation stays within 160 KiB with ODbL provenance', () => {
    expect(new TextEncoder().encode(committedRaw).byteLength).toBeLessThanOrEqual(MAX_VEGETATION_BYTES);

    const osmSource = JSON.parse(fs.readFileSync(OSM_SOURCE_PATH, 'utf8')) as { rawXmlSha256: string };
    expect(asset.schema).toBe(VEGETATION_SCHEMA);
    expect(asset.license).toBe('ODbL 1.0');
    expect(asset.attribution).toContain('OpenStreetMap');
    expect(asset.sourceSha256.toUpperCase()).toBe(osmSource.rawXmlSha256.toUpperCase());

    const worldNotice = fs.readFileSync(path.resolve('assets/world/ODbL-NOTICE.md'), 'utf8');
    const osmNotice = fs.readFileSync(path.resolve('data/osm/ODbL-NOTICE.md'), 'utf8');
    expect(worldNotice).toContain('© OpenStreetMap contributors');
    expect(worldNotice).toContain('dl-de/by-2-0');
    expect(osmNotice).toContain('© OpenStreetMap contributors');
  });

  it('respects 5,500 total cap, 240/chunk cap, chunk bounds, and road/track/building/seed clearances across all chunks', () => {
    expect(FAST_TRAVEL_SEEDS).toEqual(FAST_TRAVEL_POINTS.map((p) => [p.seed.x, p.seed.z]));
    expect(asset.stats.total).toBeGreaterThan(2000);
    expect(asset.stats.total).toBeLessThanOrEqual(MAX_TREES);
    expect(asset.stats.maxPerChunk).toBeLessThanOrEqual(MAX_TREES_PER_CHUNK);

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      chunkSize: number;
      chunks: Array<{ id: string; worldPosition: [number, number, number]; buildings: { file: string } }>;
    };
    expect(manifest.chunks.length).toBe(WORLD_CHUNK_COUNT);
    expect(Object.keys(asset.chunks).length).toBe(WORLD_CHUNK_COUNT);
    const chunkMap = new Map(manifest.chunks.map((c) => [c.id, c]));

    const roadsAsset = JSON.parse(fs.readFileSync(ROADS_JSON_PATH, 'utf8')) as {
      roads: Array<{ points: [number, number][]; halfWidth: number; closed: boolean; surface?: 'road' | 'gravel' }>;
    };
    const indexedRoads = roadsAsset.roads.map((r) => {
      const pts = r.closed ? [...r.points, r.points[0]] : r.points;
      const minClearance =
        r.surface === 'gravel'
          ? Math.max(EXCLUSIONS.trackBufferM, r.halfWidth + 0.5) - 0.12
          : r.halfWidth + EXCLUSIONS.roadBufferM - 0.12;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of pts) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      return {
        pts,
        minClearance,
        minX: minX - minClearance - 1,
        maxX: maxX + minClearance + 1,
        minZ: minZ - minClearance - 1,
        maxZ: maxZ + minClearance + 1,
      };
    });

    const campusMap = toWorldMap(JSON.parse(fs.readFileSync(CAMPUS_MAP_PATH, 'utf8')) as CampusMapData);
    const loopPts = campusMap.loop.points;
    const spurPts = campusMap.spur.points;
    const minLoopDist = campusMap.meta.mainRoadHalfWidth + EXCLUSIONS.roadBufferM - 0.12;
    const minSpurDist = campusMap.meta.spurRoadHalfWidth + EXCLUSIONS.roadBufferM - 0.12;

    // Load all chunk LoD2 ground rings
    const campusDir = path.dirname(MANIFEST_PATH);
    const groundRings: Array<{ ring: [number, number][]; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
    for (const ch of manifest.chunks) {
      const bData = parseChunkBuildings(fs.readFileSync(path.join(campusDir, ch.buildings.file), 'utf8')) as {
        buildings: Array<{ surfaces: Array<{ kind: string; rings: number[][] }> }>;
      };
      const [ox, , oz] = ch.worldPosition;
      for (const b of bData.buildings) {
        for (const s of b.surfaces) {
          if (s.kind !== 'ground') continue;
          const flat = s.rings[0];
          if (!flat || flat.length < 9) continue;
          const ring: [number, number][] = [];
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (let i = 0; i < flat.length; i += 3) {
            const x = ox + flat[i];
            const z = oz + flat[i + 2];
            ring.push([x, z]);
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
          groundRings.push({ ring, minX: minX - 2.2, maxX: maxX + 2.2, minZ: minZ - 2.2, maxZ: maxZ + 2.2 });
        }
      }
    }

    const offset = (x: number, z: number, h: number, fwd: number, right: number): [number, number] => [
      x + Math.sin(h) * fwd - Math.cos(h) * right,
      z + Math.cos(h) * fwd + Math.sin(h) * right,
    ];
    const verge = (idx: number): [number, number] => {
      const a = loopPts[idx];
      const b = loopPts[idx + 1];
      const h = Math.atan2(b[0] - a[0], b[1] - a[1]);
      return offset((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, h, 0, campusMap.meta.mainRoadHalfWidth + 0.75);
    };
    const parkedSlots: [number, number][] = [
      campusMap.spawn.position,
      offset(campusMap.spawn.position[0], campusMap.spawn.position[1], campusMap.spawn.heading, 1.6, 2.65),
      verge(18),
      verge(46),
      verge(61),
    ];

    let checked = 0;
    for (const [cid, list] of Object.entries(asset.chunks)) {
      const ch = chunkMap.get(cid);
      expect(ch).toBeDefined();
      expect(list.length).toBeLessThanOrEqual(MAX_TREES_PER_CHUNK);
      const [ox, , oz] = ch!.worldPosition;

      for (const tuple of list) {
        expect(tuple.length).toBe(5);
        const [x, z, rCm, hDm, kindBit] = tuple;
        expect(rCm).toBeGreaterThanOrEqual(20);
        expect(rCm).toBeLessThanOrEqual(60);
        expect(hDm).toBeGreaterThanOrEqual(25);
        expect(hDm).toBeLessThanOrEqual(300);
        expect(kindBit === 0 || kindBit === 1).toBe(true);
        checked++;

        // Inside chunk bounds (0.1 m rounding tolerance)
        expect(x).toBeGreaterThanOrEqual(ox - 0.1);
        expect(x).toBeLessThanOrEqual(ox + manifest.chunkSize + 0.1);
        expect(z).toBeGreaterThanOrEqual(oz - 0.1);
        expect(z).toBeLessThanOrEqual(oz + manifest.chunkSize + 0.1);

        // Outside loop & spur roads + 2.5 m
        expect(pointToPolylineDist(x, z, loopPts)).toBeGreaterThanOrEqual(minLoopDist);
        expect(pointToPolylineDist(x, z, spurPts)).toBeGreaterThanOrEqual(minSpurDist);

        // Outside every paved road & gravel forest track in roads.json
        for (const r of indexedRoads) {
          if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
          expect(pointToPolylineDist(x, z, r.pts)).toBeGreaterThanOrEqual(r.minClearance);
        }

        // Outside parked-car slots (6 m)
        for (const [px, pz] of parkedSlots) {
          expect(Math.hypot(x - px, z - pz)).toBeGreaterThanOrEqual(EXCLUSIONS.parkedCarRadiusM - 0.12);
        }

        // Outside all 14 fast-travel seeds (8 m)
        for (const [fx, fz] of FAST_TRAVEL_SEEDS as [number, number][]) {
          expect(Math.hypot(x - fx, z - fz)).toBeGreaterThanOrEqual(EXCLUSIONS.fastTravelRadiusM - 0.12);
        }

        // Outside LoD2 buildings + 2 m
        for (const g of groundRings) {
          if (x < g.minX || x > g.maxX || z < g.minZ || z > g.maxZ) continue;
          expect(pointInRing(x, z, g.ring)).toBe(false);
          for (let i = 0, j = g.ring.length - 1; i < g.ring.length; j = i++) {
            const d = pointToSegmentDist(x, z, g.ring[j][0], g.ring[j][1], g.ring[i][0], g.ring[i][1]);
            expect(d).toBeGreaterThanOrEqual(EXCLUSIONS.buildingBufferM - 0.12);
          }
        }
      }
    }
    expect(checked).toBe(asset.stats.total);
  }, 30_000); // Checks every tree against roads, buildings and seeds across 56 chunks; can exceed 5 s on a busy PC.

  it.skipIf(!rawOsmAvailable())('keeps every tree trunk off OSM carriageways and rail tracks, width-aware', () => {
    const xml = fs.readFileSync(rawOsmPath()!, 'utf8');
    const nodes = new Map<string, [number, number]>();
    for (const m of xml.matchAll(/<node\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/node>)/g)) {
      const id = /\bid="(\d+)"/.exec(m[1])?.[1];
      const lat = /\blat="([^"]+)"/.exec(m[1])?.[1];
      const lon = /\blon="([^"]+)"/.exec(m[1])?.[1];
      if (id && lat && lon) nodes.set(id, [Number(lat), Number(lon)]);
    }
    const RAILWAYS = new Set(['rail', 'light_rail', 'tram', 'narrow_gauge', 'subway', 'monorail', 'funicular']);
    const CELL = 128;
    const grid = new Map<string, Array<{ ax: number; az: number; bx: number; bz: number; half: number }>>();
    const lead = (value: string | undefined) => {
      const match = value ? /^(\d+(?:\.\d+)?)/.exec(value.trim()) : null;
      return match && Number(match[1]) > 0 ? Number(match[1]) : null;
    };
    const addSegment = (ax: number, az: number, bx: number, bz: number, half: number) => {
      const reach = half + 0.7;
      const gx0 = Math.floor((Math.min(ax, bx) - reach) / CELL);
      const gx1 = Math.floor((Math.max(ax, bx) + reach) / CELL);
      const gz0 = Math.floor((Math.min(az, bz) - reach) / CELL);
      const gz1 = Math.floor((Math.max(az, bz) + reach) / CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          const list = grid.get(key);
          const item = { ax, az, bx, bz, half };
          if (list) list.push(item); else grid.set(key, [item]);
        }
      }
    };
    let wayCount = 0;
    for (const m of xml.matchAll(/<way\s+[^>]*?\bid="(\d+)"[^>]*>([\s\S]*?)<\/way>/g)) {
      const tags: Record<string, string> = {};
      for (const t of m[2].matchAll(/<tag\s+k="([^"]+)"\s+v="([^"]*)"\s*\/>/g)) tags[t[1]] = t[2];
      if (!tags.highway && !(tags.railway && RAILWAYS.has(tags.railway))) continue;
      const pts: [number, number][] = [];
      for (const nd of m[2].matchAll(/<nd\s+ref="(\d+)"\s*\/>/g)) {
        const node = nodes.get(nd[1]);
        if (node) pts.push(latLonToWorld(node[0], node[1]) as [number, number]);
      }
      if (pts.length < 2) continue;
      const width = lead(tags.width);
      const lanes = lead(tags.lanes);
      let half: number;
      if (tags.highway) {
        half = width !== null ? width / 2
          : lanes !== null ? (lanes * OSM_LANE_WIDTH_M) / 2
          : (OSM_DEFAULT_HALF_WIDTH_M as Record<string, number>)[tags.highway] ?? 2.5;
      } else {
        half = Math.max(OSM_RAIL_HALF_WIDTH_M, width !== null ? width / 2 : OSM_RAIL_HALF_WIDTH_M);
      }
      for (let i = 1; i < pts.length; i++) {
        addSegment(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], half);
      }
      wayCount++;
    }
    expect(wayCount).toBeGreaterThan(200);
    const hits: string[] = [];
    for (const list of Object.values(asset.chunks)) {
      for (const tuple of list) {
        const [x, z, rCm] = tuple;
        for (const seg of grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
          const dx = seg.bx - seg.ax;
          const dz = seg.bz - seg.az;
          const lenSq = dx * dx + dz * dz;
          const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((x - seg.ax) * dx + (z - seg.az) * dz) / lenSq)) : 0;
          const distance = Math.hypot(x - (seg.ax + t * dx), z - (seg.az + t * dz));
          if (distance <= seg.half + rCm / 100) {
            hits.push(`${x},${z} d=${distance.toFixed(2)} half=${seg.half.toFixed(2)}`);
            break;
          }
        }
      }
    }
    expect(hits.slice(0, 10), `${hits.length} trees on OSM carriageways/tracks`).toEqual([]);
  });

  it('meets <= 32 triangles/tree, <= 2 draw calls/chunk, terrain seating <= 0.05 m, mobile window budget, and clean dispose()', () => {
    const broadleafGeo = createBroadleafTreeGeometry();
    const coniferGeo = createConiferTreeGeometry();
    const broadleafTris = broadleafGeo.getAttribute('position').count / 3;
    const coniferTris = coniferGeo.getAttribute('position').count / 3;
    expect(broadleafTris).toBeLessThanOrEqual(32);
    expect(coniferTris).toBeLessThanOrEqual(32);
    const position = broadleafGeo.getAttribute('position');
    const ys = Array.from({ length: position.count }, (_, i) => position.getY(i));
    expect(Math.max(...ys.slice(0, 30))).toBeGreaterThan(Math.min(...ys.slice(30)));
    broadleafGeo.dispose();
    coniferGeo.dispose();

    const heights = createRampHeightSampler({ slopeX: 0.03, slopeZ: -0.02, baseY: 4.0 });
    const bundle = createVegetationFromData(asset as unknown as VegetationAssetV2, heights, 'mobile');

    expect(bundle.colliders.length).toBe(asset.stats.total);
    for (const col of bundle.colliders) {
      expect(col.shape).toBe('circle');
      expect(col.kind).toBe('tree');
      if (col.shape === 'circle') {
        expect(col.radius).toBeGreaterThan(0.2);
        expect(col.radius).toBeLessThan(0.6);
      }
    }

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      chunkSize: number;
      chunks: Array<{ id: string; worldPosition: [number, number, number] }>;
    };

    const chunkTris: number[] = [];
    let maxDrawsPerChunk = 0;
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();

    const mountedGroups: Array<{ id: string; meshes: THREE.InstancedMesh[] }> = [];
    for (const ch of manifest.chunks) {
      const ctx: ChunkContext = {
        id: ch.id,
        originX: ch.worldPosition[0],
        originZ: ch.worldPosition[2],
        size: manifest.chunkSize,
        stride: 1,
      };
      const obj = bundle.layer.mount(ctx);
      if (!obj) {
        chunkTris.push(0);
        continue;
      }

      const instMeshes: THREE.InstancedMesh[] = [];
      obj.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) instMeshes.push(o);
      });
      expect(instMeshes.length).toBeLessThanOrEqual(2);
      if (instMeshes.length > maxDrawsPerChunk) maxDrawsPerChunk = instMeshes.length;

      let trisThisChunk = 0;
      for (const inst of instMeshes) {
        const trisPerInst = inst.geometry.getAttribute('position').count / 3;
        trisThisChunk += trisPerInst * inst.count;
        expect(inst.castShadow).toBe(false);
        expect(inst.receiveShadow).toBe(false);

        for (let i = 0; i < inst.count; i++) {
          inst.getMatrixAt(i, mat4);
          pos.setFromMatrixPosition(mat4);
          const terrainY = heights.heightAt(pos.x, pos.z)!;
          expect(Math.abs(pos.y - terrainY)).toBeLessThanOrEqual(0.05);
        }
      }
      chunkTris.push(trisThisChunk);
      mountedGroups.push({ id: ch.id, meshes: instMeshes });
    }

    expect(maxDrawsPerChunk).toBeLessThanOrEqual(2);
    // Worst-case mobile resident window (4 stride-1 + 8 stride-4 at 50% thinning) stays well under 60k tris
    const sortedTris = [...chunkTris].sort((a, b) => b - a);
    const worstMobileTreeTris =
      sortedTris.slice(0, 4).reduce((a, b) => a + b, 0) +
      sortedTris.slice(4, 12).reduce((a, b) => a + b * 0.5, 0);
    expect(worstMobileTreeTris).toBeLessThanOrEqual(60_000);

    const sampleChunk = mountedGroups[0];
    const instSpies = sampleChunk.meshes.map((m) => vi.spyOn(m, 'dispose'));
    const sharedGeoSpy = vi.spyOn(sampleChunk.meshes[0].geometry, 'dispose');
    const sharedMatSpy = vi.spyOn(sampleChunk.meshes[0].material as THREE.Material, 'dispose');

    bundle.layer.unmount(sampleChunk.id);
    for (const s of instSpies) expect(s).toHaveBeenCalledTimes(1);
    expect(sharedGeoSpy).not.toHaveBeenCalled();
    expect(sharedMatSpy).not.toHaveBeenCalled();

    bundle.layer.dispose();
    expect(sharedGeoSpy).toHaveBeenCalledTimes(1);
    expect(sharedMatSpy).toHaveBeenCalledTimes(1);
  });
});
