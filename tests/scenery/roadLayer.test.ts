import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createRoadLayer,
  GRAVEL_VISUAL_LIFT_M,
  loadCampusRoads,
  parseCampusRoadsAsset,
  SUPPORTED_ROADS_SCHEMA,
} from '../../src/layers/roadLayer.ts';
import type { CampusRoadsAsset, ChunkContext, RoadPolyline } from '../../src/contracts/app.ts';
import { GRAVEL_SURFACE_LIFT, ROAD_SURFACE_LIFT, type HeightSampler } from '../../src/contracts/world.ts';
import { createTerrainHeightSampler } from '../../src/world3d/heightSampler.ts';
import { decodeHeightsPack } from '../../src/world3d/loader.ts';
import type { PilotManifest } from '../../src/world3d/types.ts';
import { createFlatHeightSampler, createRampHeightSampler } from '../helpers/fakeWorld.ts';

// Both real-campus road tests use the same pinned height pack and roads.
// Decode/parse once, then give each test fresh arrays, manifest, sampler and
// road-layer objects so the cold preparation and disposal checks stay isolated.
function readRealRoadInputs() {
  const campusDir=path.resolve('assets/world/campus');
  const manifest=JSON.parse(fs.readFileSync(path.join(campusDir,'manifest.json'),'utf8')) as PilotManifest;
  const raw=fs.readFileSync(path.join(campusDir,manifest.heightsPack!.file));
  const terrains=decodeHeightsPack(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength),manifest.heightsPack!,manifest.chunks);
  const roads=parseCampusRoadsAsset(JSON.parse(fs.readFileSync('assets/world/roads.json','utf8')));
  return {manifest,terrains,roads};
}
let realRoadInputs: ReturnType<typeof readRealRoadInputs> | undefined;
function realRoadFixture() {
  const source=realRoadInputs ??= readRealRoadInputs();
  const manifest=structuredClone(source.manifest);
  const terrains=new Map([...source.terrains].map(([id,grid])=>[id,grid.slice()]));
  const heights=createTerrainHeightSampler(manifest.chunks,terrains,manifest.chunkSize);
  return {manifest,heights,roads:structuredClone(source.roads)};
}

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) out.push(obj);
  });
  return out;
}

/** Real DGM1 sampler for a single pilot chunk (c_2030_21596: x -500..-250, z -250..0). */
function createRealChunkDgm1Sampler(): HeightSampler {
  const raw = fs.readFileSync(
    path.resolve('experiments/campus/fixtures/pilot/chunks/c_2030_21596/terrain.i16'),
  );
  const view = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  const ox = -500;
  const oz = -250;
  const width = 101;
  const spacing = 2.5;
  const scale = 0.01;

  const hAt = (x: number, z: number): number | null => {
    const lx = x - ox;
    const lz = z - oz;
    if (lx < 0 || lx > 250 || lz < 0 || lz > 250) return null;
    const fx = Math.min(99.9999, lx / spacing);
    const fz = Math.min(99.9999, lz / spacing);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const h00 = view[iz * width + ix] * scale;
    const h10 = view[iz * width + ix + 1] * scale;
    const h01 = view[(iz + 1) * width + ix] * scale;
    const h11 = view[(iz + 1) * width + ix + 1] * scale;
    // SW-NE triangle interpolation
    if (tx + tz <= 1) {
      return h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    }
    return h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
  };

  return {
    heightAt: hAt,
    sample(x, z) {
      const y = hAt(x, z);
      if (y === null) return null;
      return {
        terrainY: y,
        driveY: y + ROAD_SURFACE_LIFT,
        normal: [0, 1, 0],
        grade: 0,
        kind: 'road',
        chunkId: 'c_2030_21596',
      };
    },
    contains(x, z, r) {
      return x - r >= ox && x + r <= ox + 250 && z - r >= oz && z + r <= oz + 250;
    },
  };
}

describe('Track C — Road Layer (S1)', () => {
  it('drapes every road vertex 0.04..0.10 m above sloped ramp terrain with polygonOffset', () => {
    const heights = createRampHeightSampler({ slopeX: 0.06, slopeZ: -0.04, baseY: 3.5 });
    const road: RoadPolyline = {
      name: 'Test Avenue',
      halfWidth: 3.8,
      closed: false,
      points: [
        [-40, -10],
        [0, 5],
        [40, 20],
      ],
    };

    const layer = createRoadLayer([road], heights);
    const chunk: ChunkContext = { id: 'c_test', originX: -125, originZ: -125, size: 250, stride: 1 };
    const obj = layer.mount(chunk);
    expect(obj).not.toBeNull();

    const meshes = collectMeshes(obj!);
    // Asphalt + curb shoulders + dashed centerline = at most 3 draw calls per chunk
    expect(meshes.length).toBeGreaterThanOrEqual(2);
    expect(meshes.length).toBeLessThanOrEqual(3);

    let totalVertices = 0;
    for (const mesh of meshes) {
      const mat = mesh.material as THREE.Material;
      expect(mat.polygonOffset).toBe(true);

      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const terrainY = heights.heightAt(vx, vz)!;
        const delta = vy - terrainY;
        expect(delta).toBeGreaterThanOrEqual(0.04);
        expect(delta).toBeLessThanOrEqual(0.1);
        totalVertices++;
      }
    }
    expect(totalVertices).toBeGreaterThan(100);
    layer.dispose();
  });

  it('winds every ribbon triangle upward so it is not backface-culled from above', () => {
    // A closed ring visits every heading, so a direction-dependent winding cannot pass.
    const road: RoadPolyline = {
      name: 'Ring',
      halfWidth: 3.8,
      closed: true,
      points: Array.from({ length: 24 }, (_, i): [number, number] => {
        const a = (i / 24) * Math.PI * 2;
        return [Math.cos(a) * 60, Math.sin(a) * 60];
      }),
    };

    const layer = createRoadLayer([road], createFlatHeightSampler({ y: 2 }));
    const obj = layer.mount({ id: 'c_ring', originX: -125, originZ: -125, size: 250, stride: 1 });
    const meshes = collectMeshes(obj!);
    expect(meshes).toHaveLength(3);

    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute('position');
      const index = mesh.geometry.getIndex()!;
      let downward = 0;
      for (let i = 0; i < index.count; i += 3) {
        a.fromBufferAttribute(pos, index.getX(i));
        b.fromBufferAttribute(pos, index.getX(i + 1));
        c.fromBufferAttribute(pos, index.getX(i + 2));
        if (b.sub(a).cross(c.sub(a)).y <= 0) downward += 1;
      }
      expect(downward, mesh.name).toBe(0);
    }
    layer.dispose();
  });

  it('conforms to real DGM1 pilot terrain elevation within 0.04..0.10 m', () => {
    const heights = createRealChunkDgm1Sampler();
    const road: RoadPolyline = {
      name: 'Pfaffenwaldring DGM1 Sample',
      halfWidth: 3.8,
      closed: false,
      points: [
        [-455, -230],
        [-440, -180],
        [-380, -120],
        [-300, -110],
      ],
    };

    const layer = createRoadLayer([road], heights);
    const chunk: ChunkContext = {
      id: 'c_2030_21596',
      originX: -500,
      originZ: -250,
      size: 250,
      stride: 1,
    };
    const obj = layer.mount(chunk);
    expect(obj).not.toBeNull();

    const meshes = collectMeshes(obj!);
    expect(meshes.length).toBe(3);

    for (const mesh of meshes) {
      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const terrainY = heights.heightAt(vx, vz)!;
        expect(vy - terrainY).toBeGreaterThanOrEqual(0.04);
        expect(vy - terrainY).toBeLessThanOrEqual(0.1);
      }
    }
    layer.dispose();
  });

  it('keeps road ribbons continuous across chunk borders with zero gap', () => {
    const heights = createRampHeightSampler({ slopeX: 0.05, slopeZ: 0.02, baseY: 1.0 });
    const road: RoadPolyline = {
      name: 'Cross-Border Road',
      halfWidth: 3.5,
      closed: false,
      points: [
        [-30, 50],
        [30, 50],
      ],
    };

    const layer = createRoadLayer([road], heights);
    const chunkLeft: ChunkContext = { id: 'c_left', originX: -250, originZ: 0, size: 250, stride: 1 };
    const chunkRight: ChunkContext = { id: 'c_right', originX: 0, originZ: 0, size: 250, stride: 1 };

    const leftObj = layer.mount(chunkLeft)!;
    const rightObj = layer.mount(chunkRight)!;
    expect(leftObj).not.toBeNull();
    expect(rightObj).not.toBeNull();

    const leftAsphalt = collectMeshes(leftObj).find((m) => m.name.startsWith('road-asphalt:'))!;
    const rightAsphalt = collectMeshes(rightObj).find((m) => m.name.startsWith('road-asphalt:'))!;
    expect(leftAsphalt).toBeDefined();
    expect(rightAsphalt).toBeDefined();

    // Find max-X edge vertices in left chunk and min-X edge vertices in right chunk
    const collectEdgeVerts = (geo: THREE.BufferGeometry, mode: 'max' | 'min') => {
      const pos = geo.getAttribute('position');
      let extremeX = mode === 'max' ? -Infinity : Infinity;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        if (mode === 'max' ? x > extremeX : x < extremeX) extremeX = x;
      }
      const edge: [number, number, number][] = [];
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(pos.getX(i) - extremeX) < 1e-4) {
          edge.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
        }
      }
      return edge;
    };

    const leftEdge = collectEdgeVerts(leftAsphalt.geometry, 'max');
    const rightEdge = collectEdgeVerts(rightAsphalt.geometry, 'min');
    expect(leftEdge.length).toBeGreaterThan(0);
    expect(rightEdge.length).toBeGreaterThan(0);
    // Actual mesh ownership must end at the tile boundary. A neighboring
    // stride-4 tile has no drawn road ribbon and must not receive overhangs.
    for (const mesh of collectMeshes(leftObj)) {
      const p=mesh.geometry.getAttribute('position');
      for(let i=0;i<p.count;i++)expect(p.getX(i)).toBeLessThanOrEqual(0);
    }
    for (const mesh of collectMeshes(rightObj)) {
      const p=mesh.geometry.getAttribute('position');
      for(let i=0;i<p.count;i++)expect(p.getX(i)).toBeGreaterThanOrEqual(0);
    }

    // Every vertex on left chunk's eastern edge must coincide with a vertex on right chunk's western edge
    for (const [lx, ly, lz] of leftEdge) {
      let bestDist = Infinity;
      for (const [rx, ry, rz] of rightEdge) {
        const d = Math.hypot(lx - rx, ly - ry, lz - rz);
        if (d < bestDist) bestDist = d;
      }
      expect(bestDist).toBeLessThan(1e-5);
    }

    layer.dispose();
  });

  it('shows roads only on stride-1 chunks and disposes GPU geometries on stride-4, unmount, and dispose', () => {
    const heights = createFlatHeightSampler({ y: 2 });
    const road: RoadPolyline = {
      name: 'Stride Test Road',
      halfWidth: 3.5,
      closed: false,
      points: [
        [10, 10],
        [80, 10],
      ],
    };

    const layer = createRoadLayer([road], heights);
    const chunk4: ChunkContext = { id: 'c_0_0', originX: 0, originZ: 0, size: 250, stride: 4 };
    const obj = layer.mount(chunk4)!;
    expect(obj).not.toBeNull();
    expect(obj.visible).toBe(false);
    expect(collectMeshes(obj)).toHaveLength(0);

    // Upgrade to stride 1
    layer.setStride({ ...chunk4, stride: 1 });
    expect(obj.visible).toBe(true);
    const meshes = collectMeshes(obj);
    expect(meshes.length).toBe(3);

    const originalArrays = meshes.map(m=>m.geometry.getAttribute('position').array);
    const disposeSpies = meshes.map((m) => vi.spyOn(m.geometry, 'dispose'));

    // Downgrade to stride 4 -> disposes chunk geometries and hides group
    layer.setStride({ ...chunk4, stride: 4 });
    expect(obj.visible).toBe(false);
    expect(collectMeshes(obj)).toHaveLength(0);
    for (const spy of disposeSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Upgrade again and unmount -> disposes geometries
    layer.setStride({ ...chunk4, stride: 1 });
    const meshes2 = collectMeshes(obj);
    // Geometry/GPU allocations are new, CPU-side typed vertex data is reused.
    expect(meshes2.map(m=>m.name)).toEqual(meshes.map(m=>m.name));
    for (let i=0;i<meshes2.length;i++) {
      expect(meshes2[i].geometry).not.toBe(meshes[i].geometry);
      expect(meshes2[i].geometry.getAttribute('position').array).toBe(originalArrays[i]);
    }
    const unmountSpies = meshes2.map((m) => vi.spyOn(m.geometry, 'dispose'));
    const matSpies = meshes2.map((m) => vi.spyOn(m.material as THREE.Material, 'dispose'));

    layer.unmount('c_0_0');
    for (const spy of unmountSpies) expect(spy).toHaveBeenCalledTimes(1);
    for (const spy of matSpies) expect(spy).not.toHaveBeenCalled();

    // Layer dispose -> disposes shared materials
    layer.dispose();
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('Track C — Campus Roads v0.1 Asset & Gravel Ribbons (S3)', () => {
  const sampleAsset: CampusRoadsAsset = {
    schema: SUPPORTED_ROADS_SCHEMA,
    attribution: '© OpenStreetMap contributors',
    license: 'ODbL 1.0',
    sourceSha256: 'deadbeef',
    roads: [
      {
        name: 'Nobelstraße',
        halfWidth: 4.0,
        closed: false,
        surface: 'road',
        points: [
          [10, 40],
          [110, 40],
        ],
      },
      {
        name: 'Pfaffenwald Track',
        halfWidth: 1.75,
        closed: false,
        surface: 'gravel',
        points: [
          [10, 100],
          [110, 100],
        ],
      },
    ],
    parkingAreas: [
      [140, 20, 190, 20, 190, 70, 140, 70],
    ],
    edgeBarriers: [
      { x: 246, z: 40, nx: 1, nz: 0, width: 8 },
    ],
  };

  it('parses and fetches campus-roads/0.1 assets and rejects unknown schemas', async () => {
    const parsed = parseCampusRoadsAsset(sampleAsset);
    expect(parsed.schema).toBe(SUPPORTED_ROADS_SCHEMA);
    expect(parsed.roads).toHaveLength(2);
    expect(parsed.parkingAreas).toHaveLength(1);
    expect(parsed.edgeBarriers).toHaveLength(1);

    expect(() => parseCampusRoadsAsset({ schema: 'campus-roads/9.9', roads: [] })).toThrow();

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('http://localhost/world/derived/roads.json');
      return new Response(JSON.stringify(sampleAsset), { status: 200 });
    });
    const loaded = await loadCampusRoads('http://localhost/world/', mockFetch as unknown as typeof fetch);
    expect(loaded.roads[1].surface).toBe('gravel');
  });

  it('renders multi-column gravel ribbons within 0.03..0.10 m on stride-1 only without shoulders, dashes, or extruded parking walls', () => {
    const heights = createRampHeightSampler({ slopeX: 0.05, slopeZ: -0.03, baseY: 2.0 });
    const layer = createRoadLayer(sampleAsset, heights);

    // Chunk containing paved road, gravel track, and parking polygon
    const chunk: ChunkContext = { id: 'c_mix', originX: 0, originZ: 0, size: 250, stride: 1 };
    const group = layer.mount(chunk)!;
    expect(group).not.toBeNull();

    const meshes = collectMeshes(group);
    const gravelMesh = meshes.find((m) => m.name === 'road-gravel:c_mix');
    const asphaltMesh = meshes.find((m) => m.name === 'road-asphalt:c_mix');
    const shoulderMesh = meshes.find((m) => m.name === 'road-shoulders:c_mix');
    const markingMesh = meshes.find((m) => m.name === 'road-markings:c_mix');
    expect(gravelMesh).toBeDefined();
    expect(asphaltMesh).toBeDefined();
    expect(shoulderMesh).toBeDefined();
    expect(markingMesh).toBeDefined();
    // Parking polygons are NOT extruded as 3D meshes (TrueDOP20 drape per §2.2/§2.3)
    expect(meshes).toHaveLength(4);

    // Verify all vertices on paved & gravel ribbons lie 0.03..0.10 m above terrain and face +Y
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (const mesh of meshes) {
      expect((mesh.material as THREE.Material).polygonOffset).toBe(true);
      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const vz = pos.getZ(i);
        const delta = vy - heights.heightAt(vx, vz)!;
        expect(delta).toBeGreaterThanOrEqual(0.03);
        expect(delta).toBeLessThanOrEqual(0.1);
      }
      const idx = mesh.geometry.getIndex()!;
      for (let i = 0; i < idx.count; i += 3) {
        a.fromBufferAttribute(pos, idx.getX(i));
        b.fromBufferAttribute(pos, idx.getX(i + 1));
        c.fromBufferAttribute(pos, idx.getX(i + 2));
        expect(b.sub(a).cross(c.sub(a)).y).toBeGreaterThan(0);
      }
    }

    // Gravel ribbon sits at GRAVEL_VISUAL_LIFT_M (0.055 m, 1.5 cm above GRAVEL_SURFACE_LIFT so tyres stay grounded
    // and the +0.02 m contact shadow stays above the ribbon) and uses far fewer triangles than equal-length paved road
    expect(GRAVEL_VISUAL_LIFT_M - GRAVEL_SURFACE_LIFT).toBeLessThanOrEqual(0.02);
    const gPos = gravelMesh!.geometry.getAttribute('position');
    for (let i = 0; i < gPos.count; i++) {
      const delta = gPos.getY(i) - heights.heightAt(gPos.getX(i), gPos.getZ(i))!;
      expect(delta).toBeCloseTo(GRAVEL_VISUAL_LIFT_M, 5);
    }
    const gravelTris = gravelMesh!.geometry.getIndex()!.count / 3;
    const pavedTris =
      (asphaltMesh!.geometry.getIndex()!.count +
        shoulderMesh!.geometry.getIndex()!.count +
        markingMesh!.geometry.getIndex()!.count) /
      3;
    // 100 m @ 2.5 m step with 3 cols = 240 tris vs ~1,400+ paved tris (> 80% savings)
    expect(gravelTris).toBeLessThan(pavedTris * 0.4);

    // Gravel-only chunk emits strictly 1 draw call (no shoulders or dashes)
    const gravelOnlyLayer = createRoadLayer([sampleAsset.roads[1]], heights);
    const gGroup = gravelOnlyLayer.mount(chunk)!;
    expect(collectMeshes(gGroup)).toHaveLength(1);
    expect(collectMeshes(gGroup)[0].name).toBe('road-gravel:c_mix');

    // Stride-4 hides and disposes gravel geometry too
    const gravelGeoSpy = vi.spyOn(gravelMesh!.geometry, 'dispose');
    const gravelMatSpy = vi.spyOn(gravelMesh!.material as THREE.Material, 'dispose');
    layer.setStride({ ...chunk, stride: 4 });
    expect(group.visible).toBe(false);
    expect(collectMeshes(group)).toHaveLength(0);
    expect(gravelGeoSpy).toHaveBeenCalledTimes(1);

    layer.dispose();
    expect(gravelMatSpy).toHaveBeenCalledTimes(1);
    gravelOnlyLayer.dispose();
  });

  it('G1: keeps terrain protrusion > 2 cm under 0.5 % of gravel ribbon area across real roads.json and 56-chunk DGM1', () => {
    const {manifest,heights:realHeights,roads:realRoads}=realRoadFixture();

    const layer = createRoadLayer(realRoads, realHeights);
    // 28-point barycentric grid per triangle (order 6: i + j <= 6)
    const bary: [number, number, number][] = [];
    for (let i = 0; i <= 6; i++) {
      for (let j = 0; j <= 6 - i; j++) {
        bary.push([i / 6, j / 6, (6 - i - j) / 6]);
      }
    }

    let gravelArea = 0;
    let gravelAbove2cm = 0;
    let gravelAbove5cm = 0;
    let worstChunkTris = 0;

    for (const ch of manifest.chunks) {
      const ctx: ChunkContext = {
        id: ch.id,
        originX: ch.worldPosition[0],
        originZ: ch.worldPosition[2],
        size: manifest.chunkSize,
        stride: 1,
      };
      const grp = layer.mount(ctx);
      if (!grp) continue;
      for (const mesh of collectMeshes(grp)) {
        if (!mesh.name.startsWith('road-gravel:')) continue;
        const pos = mesh.geometry.getAttribute('position');
        const idx = mesh.geometry.getIndex()!;
        const tris = idx.count / 3;
        if (tris > worstChunkTris) worstChunkTris = tris;

        for (let t = 0; t < idx.count; t += 3) {
          const i0 = idx.getX(t);
          const i1 = idx.getX(t + 1);
          const i2 = idx.getX(t + 2);
          const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
          const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
          const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
          const triArea = 0.5 * Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az));
          const sampleArea = triArea / bary.length;
          gravelArea += triArea;
          for (const [u, v, w] of bary) {
            const px = u * ax + v * bx + w * cx;
            const py = u * ay + v * by + w * cy;
            const pz = u * az + v * bz + w * cz;
            const ty = realHeights.heightAt(px, pz);
            if (ty === null) continue;
            const diff = ty - py;
            if (diff > 0.02) gravelAbove2cm += sampleArea;
            if (diff > 0.05) gravelAbove5cm += sampleArea;
          }
        }
      }
      layer.unmount(ch.id);
    }
    layer.dispose();

    expect(gravelArea).toBeGreaterThan(40_000);
    const pctAbove2cm = (gravelAbove2cm / gravelArea) * 100;
    const pctAbove5cm = (gravelAbove5cm / gravelArea) * 100;
    expect(pctAbove2cm).toBeLessThanOrEqual(0.5);
    expect(pctAbove5cm).toBeLessThanOrEqual(0.2);
    expect(worstChunkTris).toBeLessThanOrEqual(3000);
  }, 30_000); // Builds all real road chunks and samples every gravel triangle at 28 points; can exceed 5 s on a busy PC.
});

describe('Cold road preparation work limit',()=>{
  it('slices actual heavy road mesh work, preserves exact buffers and hides all unfinished geometry',()=>{
    const {manifest,heights:heights0,roads}=realRoadFixture();
    let sampleCalls=0;
    const heights:HeightSampler={heightAt:(x,z)=>heights0.heightAt(x,z),contains:(x,z,r)=>heights0.contains(x,z,r),sample(x,z){sampleCalls++;return heights0.sample(x,z);}};
    const layer=createRoadLayer(roads,heights),meta=manifest.chunks.find(c=>c.id==='c_2030_21595')!;
    const chunk:ChunkContext={id:meta.id,originX:meta.worldPosition[0],originZ:meta.worldPosition[2],size:manifest.chunkSize,stride:1};
    const far=layer.mount({...chunk,stride:4})!;expect(far.children).toHaveLength(0);
    const prep=layer.prepareStride?.(chunk);expect(prep).toBeDefined();expect(prep).not.toBeNull();
    let steps=0,totalWork=0,totalSamples=0;
    for(;;){
      sampleCalls=0;
      const r=prep!.step();steps++;totalWork+=r.work;totalSamples+=sampleCalls;
      expect(r.work).toBeLessThanOrEqual(512); // actual polygon/merge-edge work, not time
      expect(sampleCalls).toBeLessThanOrEqual(4096); // actual underlying DGM sample operations
      expect(far.children).toHaveLength(0);
      if(r.done)break;
    }
    expect(steps).toBeGreaterThan(2);expect(totalWork).toBeGreaterThan(512);expect(totalSamples).toBeGreaterThan(2048);
    prep!.commit();
    const snapshot=(o:THREE.Object3D)=>collectMeshes(o).map(m=>({name:m.name,positions:[...m.geometry.getAttribute('position').array],indices:[...m.geometry.index!.array]}));
    const sliced=snapshot(far);
    // A cached near template remains valid if a promotion is cancelled
    // before commit (e.g. the driver changes direction while it uploads).
    layer.setStride({...chunk,stride:4});
    const cachedAttempt=layer.prepareStride?.(chunk)!;
    expect(cachedAttempt.step()).toEqual({done:true,work:0});
    cachedAttempt.cancel();
    expect(far.children).toHaveLength(0);
    const retry=layer.prepareStride?.(chunk)!;
    expect(retry.step()).toEqual({done:true,work:0});
    retry.commit();
    expect(snapshot(far)).toEqual(sliced);
    layer.unmount(chunk.id);
    const synchronous=layer.mount(chunk)!;
    expect(snapshot(synchronous)).toEqual(sliced);
    layer.unmount(chunk.id);
    // Cold abort rather than cache reuse: a half-prepared mesh cannot mount later.
    const empty=layer.mount({...chunk,stride:4})!;
    const interrupted=layer.prepareStride?.(chunk)!;interrupted.step();interrupted.cancel();
    expect(interrupted.step().done).toBe(true);
    expect(empty.children).toHaveLength(0);
    expect(()=>interrupted.commit()).toThrow();
    layer.unmount(chunk.id);layer.dispose();
  },30_000);
});
