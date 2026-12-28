import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createRoadLayer } from '../../src/layers/roadLayer.ts';
import type { ChunkContext, RoadPolyline } from '../../src/contracts/app.ts';
import { ROAD_SURFACE_LIFT, type HeightSampler } from '../../src/contracts/world.ts';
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
