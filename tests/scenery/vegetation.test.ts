import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createBroadleafTreeGeometry,
  createConiferTreeGeometry,
  createVegetationFromData,
  type VegetationAsset,
} from '../../src/layers/vegetationLayer.ts';
import type { ChunkContext } from '../../src/contracts/app.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { createRampHeightSampler } from '../helpers/fakeWorld.ts';
// @ts-expect-error build-vegetation.mjs is a plain ESM build script
import { buildVegetation, EXCLUSIONS, FAST_TRAVEL_SEEDS, MAX_TREES } from '../../scripts/build-vegetation.mjs';

const VEGETATION_JSON_PATH = path.resolve('assets/world/vegetation.json');
const MANIFEST_PATH = path.resolve('experiments/campus/fixtures/pilot/manifest.json');
const CAMPUS_MAP_PATH = path.resolve('src/data/campus-map.json');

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

describe('Track C — Vegetation Builder & Instanced Tree Layer (S2)', () => {
  const committedRaw = fs.readFileSync(VEGETATION_JSON_PATH, 'utf8');
  const asset = JSON.parse(committedRaw) as VegetationAsset;

  it('produces byte-for-byte deterministic output matching assets/world/vegetation.json', () => {
    const run1 = buildVegetation({ write: false });
    const run2 = buildVegetation({ write: false });
    expect(run1.json).toBe(run2.json);
    expect(run1.json).toBe(committedRaw);
  });

  it('respects total tree cap, chunk bounds, and all road/building/bay/seed exclusions', () => {
    expect(asset.stats.total).toBeGreaterThan(400);
    expect(asset.stats.total).toBeLessThanOrEqual(MAX_TREES);

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      chunkSize: number;
      chunks: Array<{ id: string; worldPosition: [number, number, number]; buildings: { file: string } }>;
    };
    const chunkMap = new Map(manifest.chunks.map((c) => [c.id, c]));

    const campusMap = toWorldMap(JSON.parse(fs.readFileSync(CAMPUS_MAP_PATH, 'utf8')) as CampusMapData);
    const loopPts = campusMap.loop.points;
    const spurPts = campusMap.spur.points;
    const minLoopDist = campusMap.meta.mainRoadHalfWidth + EXCLUSIONS.roadBufferM - 0.02;
    const minSpurDist = campusMap.meta.spurRoadHalfWidth + EXCLUSIONS.roadBufferM - 0.02;

    // Load all LoD2 ground rings
    const pilotDir = path.dirname(MANIFEST_PATH);
    const groundRings: Array<{ ring: [number, number][]; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
    for (const ch of manifest.chunks) {
      const bData = JSON.parse(fs.readFileSync(path.join(pilotDir, ch.buildings.file), 'utf8')) as {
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
          groundRings.push({ ring, minX: minX - 2, maxX: maxX + 2, minZ: minZ - 2, maxZ: maxZ + 2 });
        }
      }
    }

    // Parked-car slots in world coords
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
      const [ox, , oz] = ch!.worldPosition;

      for (const t of list) {
        checked++;
        // Inside chunk bounds (allowing 0.01 rounding tolerance)
        expect(t.x).toBeGreaterThanOrEqual(ox - 0.01);
        expect(t.x).toBeLessThanOrEqual(ox + manifest.chunkSize + 0.01);
        expect(t.z).toBeGreaterThanOrEqual(oz - 0.01);
        expect(t.z).toBeLessThanOrEqual(oz + manifest.chunkSize + 0.01);

        // Outside loop & spur roads + 2.5 m buffer
        expect(pointToPolylineDist(t.x, t.z, loopPts)).toBeGreaterThanOrEqual(minLoopDist);
        expect(pointToPolylineDist(t.x, t.z, spurPts)).toBeGreaterThanOrEqual(minSpurDist);

        // Outside parked-car slots (6 m)
        for (const [px, pz] of parkedSlots) {
          expect(Math.hypot(t.x - px, t.z - pz)).toBeGreaterThanOrEqual(EXCLUSIONS.parkedCarRadiusM - 0.02);
        }

        // Outside fast travel seeds (8 m)
        for (const [fx, fz] of FAST_TRAVEL_SEEDS as [number, number][]) {
          expect(Math.hypot(t.x - fx, t.z - fz)).toBeGreaterThanOrEqual(EXCLUSIONS.fastTravelRadiusM - 0.02);
        }

        // Outside LoD2 buildings + 2 m
        for (const g of groundRings) {
          if (t.x < g.minX || t.x > g.maxX || t.z < g.minZ || t.z > g.maxZ) continue;
          expect(pointInRing(t.x, t.z, g.ring)).toBe(false);
          for (let i = 0, j = g.ring.length - 1; i < g.ring.length; j = i++) {
            const d = pointToSegmentDist(t.x, t.z, g.ring[j][0], g.ring[j][1], g.ring[i][0], g.ring[i][1]);
            expect(d).toBeGreaterThanOrEqual(EXCLUSIONS.buildingBufferM - 0.02);
          }
        }
      }
    }
    expect(checked).toBe(asset.stats.total);
  });

  it('meets <= 32 triangles/tree, <= 2 draw calls/chunk, terrain seating <= 0.05 m, and clean dispose()', () => {
    const broadleafGeo = createBroadleafTreeGeometry();
    const coniferGeo = createConiferTreeGeometry();
    const broadleafTris = broadleafGeo.getAttribute('position').count / 3;
    const coniferTris = coniferGeo.getAttribute('position').count / 3;
    expect(broadleafTris).toBeLessThanOrEqual(32);
    expect(coniferTris).toBeLessThanOrEqual(32);
    // The first ten triangles form the trunk. Its top should enter the crown.
    const position = broadleafGeo.getAttribute('position');
    const ys = Array.from({ length: position.count }, (_, i) => position.getY(i));
    expect(Math.max(...ys.slice(0, 30))).toBeGreaterThan(Math.min(...ys.slice(30)));
    broadleafGeo.dispose();
    coniferGeo.dispose();

    const heights = createRampHeightSampler({ slopeX: 0.03, slopeZ: -0.02, baseY: 4.0 });
    const bundle = createVegetationFromData(asset, heights, 'mobile');

    // Trunk colliders exposed for every tree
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

    let totalTrianglesCampusWide = 0;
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
      if (!obj) continue;

      const instMeshes: THREE.InstancedMesh[] = [];
      obj.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) instMeshes.push(o);
      });
      expect(instMeshes.length).toBeLessThanOrEqual(2);
      if (instMeshes.length > maxDrawsPerChunk) maxDrawsPerChunk = instMeshes.length;

      for (const inst of instMeshes) {
        const trisPerInst = inst.geometry.getAttribute('position').count / 3;
        totalTrianglesCampusWide += trisPerInst * inst.count;
        // Mobile shadows disabled
        expect(inst.castShadow).toBe(false);
        expect(inst.receiveShadow).toBe(false);

        for (let i = 0; i < inst.count; i++) {
          inst.getMatrixAt(i, mat4);
          pos.setFromMatrixPosition(mat4);
          const terrainY = heights.heightAt(pos.x, pos.z)!;
          expect(Math.abs(pos.y - terrainY)).toBeLessThanOrEqual(0.05);
        }
      }
      mountedGroups.push({ id: ch.id, meshes: instMeshes });
    }

    expect(maxDrawsPerChunk).toBeLessThanOrEqual(2);
    // Even entire campus tree triangles stay well below the 60k mobile tree budget
    expect(totalTrianglesCampusWide).toBeLessThanOrEqual(60_000);

    // Verify unmount disposes per-chunk InstancedMesh without disposing shared geometry/material
    const sampleChunk = mountedGroups[0];
    const instSpies = sampleChunk.meshes.map((m) => vi.spyOn(m, 'dispose'));
    const sharedGeoSpy = vi.spyOn(sampleChunk.meshes[0].geometry, 'dispose');
    const sharedMatSpy = vi.spyOn(sampleChunk.meshes[0].material as THREE.Material, 'dispose');

    bundle.layer.unmount(sampleChunk.id);
    for (const s of instSpies) expect(s).toHaveBeenCalledTimes(1);
    expect(sharedGeoSpy).not.toHaveBeenCalled();
    expect(sharedMatSpy).not.toHaveBeenCalled();

    // Layer dispose frees shared geometry and material
    bundle.layer.dispose();
    expect(sharedGeoSpy).toHaveBeenCalledTimes(1);
    expect(sharedMatSpy).toHaveBeenCalledTimes(1);
  });
});
