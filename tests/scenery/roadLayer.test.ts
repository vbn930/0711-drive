import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createRoadLayer,
  loadCampusRoads,
  parseCampusRoadsAsset,
  SUPPORTED_ROADS_SCHEMA,
} from '../../src/layers/roadLayer.ts';
import type { CampusRoadsAsset, ChunkContext, RoadPolyline } from '../../src/contracts/app.ts';
import { GRAVEL_SURFACE_LIFT, ROAD_SURFACE_LIFT, type HeightSampler } from '../../src/contracts/world.ts';
import { createFlatHeightSampler, createRampHeightSampler } from '../helpers/fakeWorld.ts';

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

    const disposeSpies = meshes.map((m) => vi.spyOn(m.geometry, 'dispose'));

    // Downgrade to stride 4 -> disposes chunk geometries and hides group
    layer.setStride({ ...chunk4, stride: 4 });
    expect(obj.visible).toBe(false);
    expect(collectMeshes(obj)).toHaveLength(0);
    for (const spy of disposeSpies) expect(spy).toHaveBeenCalledTimes(1);

    // Upgrade again and unmount -> disposes geometries
    layer.setStride({ ...chunk4, stride: 1 });
    const meshes2 = collectMeshes(obj);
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

  it('renders single-column gravel ribbons within 0.03..0.10 m on stride-1 only without shoulders, dashes, or extruded parking walls', () => {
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

    // Gravel ribbon sits at GRAVEL_SURFACE_LIFT (0.04 m) and uses far fewer triangles than equal-length paved road
    const gPos = gravelMesh!.geometry.getAttribute('position');
    for (let i = 0; i < gPos.count; i++) {
      const delta = gPos.getY(i) - heights.heightAt(gPos.getX(i), gPos.getZ(i))!;
      expect(delta).toBeCloseTo(GRAVEL_SURFACE_LIFT, 5);
    }
    const gravelTris = gravelMesh!.geometry.getIndex()!.count / 3;
    const pavedTris =
      (asphaltMesh!.geometry.getIndex()!.count +
        shoulderMesh!.geometry.getIndex()!.count +
        markingMesh!.geometry.getIndex()!.count) /
      3;
    // 100 m @ 2.5 m step = 40 quads = 80 tris vs ~1,400+ paved tris (> 90% savings)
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
});
