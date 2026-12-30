import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  createGpuPreparer,
  createHorizonApron,
  createTerrainHeightSampler,
  createWorldRuntimeWithExtras,
  decodeHeightsPack,
  HORIZON_DROP_M,
  HORIZON_EXTENT_M,
  HORIZON_LIP_M,
} from '../../src/world3d/index.ts';
import { CAMPUS_WORLD_BOUNDS as B, WORLD_CHUNK_COUNT } from '../../src/world/worldBounds.ts';
import { campusFixture } from './campusFixture.ts';
import { loadAllRealTerrains, manifest } from './fixtures.ts';

interface Triangle {
  p: THREE.Vector3[];
  normal: THREE.Vector3;
  normalY: number;
}

function triangles(mesh: THREE.Mesh): Triangle[] {
  const pos = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.getIndex()!.array;
  const out: Triangle[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const p = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(pos, index[i + k]));
    const normal = new THREE.Vector3()
      .subVectors(p[1], p[0])
      .cross(new THREE.Vector3().subVectors(p[2], p[0]));
    out.push({ p, normal, normalY: normal.y });
  }
  return out;
}

/** How many apron triangles lie over (or under) the world point. */
function covering(list: Triangle[], x: number, z: number): number {
  return list.filter(({ p }) => {
    const sides = [0, 1, 2].map((i) => {
      const a = p[i];
      const b = p[(i + 1) % 3];
      return Math.sign((b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x));
    });
    return sides.every((s) => s > 0) || sides.every((s) => s < 0);
  }).length;
}

function campusApron() {
  const campus = campusFixture();
  const terrains = decodeHeightsPack(
    campus.heights,
    campus.manifest.heightsPack!,
    campus.manifest.chunks,
  );
  const sampler = createTerrainHeightSampler(campus.manifest.chunks, terrains, 250);
  return { apron: createHorizonApron(campus.manifest.chunks, terrains, 250), sampler };
}

describe('W11: horizon apron', () => {
  it('joins the terrain edge and sinks 6 m over 1,200 m outside the rectangle', () => {
    const { apron, sampler } = campusApron();
    expect(apron.mesh.name).toBe('world-horizon');
    expect(apron.mesh.children).toHaveLength(0);
    expect(Array.isArray(apron.mesh.material)).toBe(false);

    const list = triangles(apron.mesh);
    expect(list.length).toBeLessThan(3_300);
    // Ground faces up; the only other faces are the upright lip along the edge.
    const lip = list.filter((t) => Math.abs(t.normalY) < 1e-6);
    expect(list.every((t) => t.normalY > 0 || Math.abs(t.normalY) < 1e-6)).toBe(true);
    let lipLength = 0;
    for (const { p, normal } of lip) {
      // It faces the tiles, from the rectangle's rim.
      const centre = new THREE.Vector3((p[0].x + p[1].x + p[2].x) / 3, 0, (p[0].z + p[1].z + p[2].z) / 3);
      expect(normal.x * (-625 - centre.x) + normal.z * (-250 - centre.z)).toBeGreaterThan(0);
      lipLength += normal.length() / HORIZON_LIP_M / 2;
    }
    // Two triangles per segment, so their areas add up to perimeter x depth.
    expect(lipLength).toBeCloseTo(2 * (B.maxX - B.minX + B.maxZ - B.minZ), 0);

    let inner = 0;
    let outer = 0;
    for (const t of list) {
      for (const v of t.p) {
        // Nothing over the tiles.
        expect(v.x > B.minX && v.x < B.maxX && v.z > B.minZ && v.z < B.maxZ).toBe(false);
        const x = Math.min(Math.max(v.x, B.minX), B.maxX);
        const z = Math.min(Math.max(v.z, B.minZ), B.maxZ);
        const offset = Math.max(Math.abs(v.x - x), Math.abs(v.z - z));
        if (offset === 0) {
          inner++;
          const below = sampler.heightAt(x, z)! - v.y;
          expect(Math.min(Math.abs(below), Math.abs(below - HORIZON_LIP_M))).toBeLessThan(1e-3);
        } else {
          outer++;
          expect(offset).toBeCloseTo(HORIZON_EXTENT_M, 6);
        }
      }
    }
    expect(inner).toBeGreaterThan(0);
    expect(outer).toBeGreaterThan(0);

    // Every side and every corner is covered, once.
    const midZ = (B.minZ + B.maxZ) / 2;
    for (const [x, z] of [
      // North, east, south, west (off the 10 m edge grid), then the corners.
      [B.minX + 897, B.minZ - 450], [B.maxX + 453, B.minZ + 947],
      [B.minX + 897, B.maxZ + 550], [B.minX - 500, B.minZ + 947],
      [B.maxX + 551, B.minZ - 557], [B.maxX + 551, B.maxZ + 557],
      [B.minX - 601, B.maxZ + 557], [B.minX - 601, B.minZ - 557],
    ]) {
      expect(covering(list, x, z), `${x},${z}`).toBe(1);
    }
    expect(covering(list, B.minX + 900, midZ - 50)).toBe(0);

    // The rim lies 6 m below the edge point it starts from.
    const rimX = B.minX + 500;
    const rim = list.flatMap((t) => t.p).find((v) => v.z === B.minZ - HORIZON_EXTENT_M && v.x === rimX)!;
    expect(rim.y).toBeCloseTo(sampler.heightAt(rimX, B.minZ)! - HORIZON_DROP_M, 3);
    apron.dispose();
  });

  it('fills the missing v0.2 south-east cell and leaves the loaded tiles clear', () => {
    const apron = createHorizonApron(manifest.chunks, loadAllRealTerrains(), manifest.chunkSize);
    const list = triangles(apron.mesh);
    expect(list.every((t) => t.normalY > -1e-6)).toBe(true);
    // The patch has its own lip on the two sides that touch a tile (west, north).
    const lipArea = (x: number, z: number) =>
      list.filter(
        ({ p, normalY }) =>
          Math.abs(normalY) < 1e-6 && p.every((v) => (x === 0 ? v.x === 0 : v.z === 0) && v.x >= 0 && v.x <= 250 && v.z >= 0 && v.z <= z),
      ).length;
    expect(lipArea(0, 250)).toBe(50);
    expect(lipArea(250, 0)).toBe(50);
    for (const [x, z] of [[3, 2], [126, 123], [247, 244]]) {
      expect(covering(list, x, z), `${x},${z}`).toBe(1);
    }
    expect(covering(list, -123, 121)).toBe(0);
    expect(covering(list, 123, -121)).toBe(0);
    apron.dispose();
  });

  it('boots a campus runtime from one heights.bin request and disposes the apron', async () => {
    const campus = campusFixture();
    const runtime = await createWorldRuntimeWithExtras(
      {
        assetBase: 'http://test.local/world/',
        manifestRel: 'campus/manifest.json',
        profile: 'mobile',
        maxAnisotropy: 2,
      },
      { fetchImpl: campus.fetchImpl },
    );
    expect(campus.requests.filter((u) => u.endsWith('heights.bin'))).toHaveLength(1);
    expect(campus.requests.filter((u) => u.endsWith('terrain.i16'))).toHaveLength(0);
    expect(runtime.stats().chunksTotal).toBe(WORLD_CHUNK_COUNT);
    expect(runtime.heights.sample(-1400, 700)).not.toBeNull();

    const found: THREE.Mesh[] = [];
    runtime.root.traverse((o) => {
      if (o.name === 'world-horizon') found.push(o as THREE.Mesh);
    });
    expect(found).toHaveLength(1);
    let disposed = 0;
    found[0].geometry.addEventListener('dispose', () => disposed++);
    (found[0].material as THREE.Material).addEventListener('dispose', () => disposed++);
    runtime.dispose();
    expect(disposed).toBe(2);
    expect(runtime.root.getObjectByName('world-horizon')).toBeUndefined();
  });
});

describe('createGpuPreparer', () => {
  it('disposes the PMREM render target when the returned environment texture is disposed', () => {
    const rt = new THREE.WebGLRenderTarget(128,64), released = vi.fn();
    rt.addEventListener('dispose', released);
    const gen = vi.spyOn(THREE.PMREMGenerator.prototype, 'fromEquirectangular').mockReturnValue(rt);
    const p = createGpuPreparer({compile(){}} as unknown as THREE.WebGLRenderer, new THREE.Scene());
    try {
      const tex = p.createEnvironment!(new THREE.Texture());
      tex.dispose(); tex.dispose();
      expect(released).toHaveBeenCalledTimes(1);
    } finally { p.dispose(); gen.mockRestore(); }
  });
  it('draws hidden objects once off screen and leaves them and the renderer as they were', () => {
    const map = new THREE.Texture();
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map }));
    const own = new THREE.Group();
    own.visible = false;
    const group = new THREE.Group();
    group.visible = false;
    group.add(mesh, own);
    const parent = new THREE.Group();
    parent.add(group);

    const screenTarget = null;
    let target: THREE.WebGLRenderTarget | null = screenTarget;
    const drawn: unknown[] = [];
    const initialised: THREE.Texture[] = [];
    const compiled: THREE.Object3D[] = [];
    const info = { render: { calls: 7, triangles: 900, points: 0, lines: 0, frame: 3 } };
    const scene = new THREE.Scene();
    const renderer = {
      info,
      getRenderTarget: () => target,
      setRenderTarget: (t: THREE.WebGLRenderTarget | null) => void (target = t),
      initTexture: (t: THREE.Texture) => void initialised.push(t),
      compile: (object: THREE.Object3D, _camera: THREE.Camera, targetScene: THREE.Scene) => {
        expect(targetScene).toBe(scene);
        expect(target).toBeNull();
        compiled.push(object);
      },
      render: (warm: THREE.Scene) => {
        expect(target).not.toBeNull();
        expect(warm.overrideMaterial).not.toBeNull();
        drawn.push(...warm.children);
        expect(group.visible).toBe(true);
        expect(own.visible).toBe(false);
        expect(mesh.frustumCulled).toBe(false);
        info.render.calls += 1;
        info.render.triangles += 50;
      },
    };

    const preparer = createGpuPreparer(renderer as unknown as THREE.WebGLRenderer, scene);
    preparer.uploadObjects([group]);
    expect(drawn).toEqual([group]);
    expect(compiled).toEqual([group]);
    expect(initialised).toEqual([map]);
    expect(group.parent).toBe(parent);
    expect(group.visible).toBe(false);
    expect(mesh.frustumCulled).toBe(true);
    expect(target).toBe(screenTarget);
    expect(info.render).toEqual({ calls: 7, triangles: 900, points: 0, lines: 0, frame: 3 });
    preparer.dispose();
  });
});
