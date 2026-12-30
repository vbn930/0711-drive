import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import raw from '../../assets/world/station/station.json';
import { parseStationData } from '../../src/station3d/data.ts';
import { buildTerrainGeometry, ChunkStreamer, cutGroundOpenings } from '../../src/world3d/index.ts';
import { allCampusTerrains, campusManifest, heights } from '../integration/realWorld.ts';
import { route, texturesManifest } from './fixtures.ts';

const openings = parseStationData(raw).parts.flatMap((p) => p.openings);
const chunks = campusManifest.chunks.filter((c) => ['c_2030_21596', 'c_2031_21596'].includes(c.id));

const ringArea = (ring: readonly number[]) => {
  let area = 0;
  for (let i = 0; i < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    area += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  }
  return Math.abs(area) / 2;
};
const inRing = (ring: readonly number[], x: number, z: number) => {
  let odd = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z &&
        x < ring[i] + ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1])) odd = !odd;
  }
  return odd;
};

const terrain = (chunk: (typeof chunks)[number], stride: 1 | 4) => {
  const { width, height, spacing } = chunk.terrain;
  return buildTerrainGeometry(allCampusTerrains.get(chunk.id)!, width, height, spacing, stride);
};
/** Area seen from above; skirts are vertical and count nothing. */
function topArea(geometry: THREE.BufferGeometry): number {
  const p = geometry.getAttribute('position').array;
  const index = geometry.getIndex()!.array;
  let area = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3];
    area += Math.abs((p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c] - p[a])) / 2;
  }
  return area;
}
const heightFrom = (geometry: THREE.BufferGeometry, chunk: (typeof chunks)[number], x: number, z: number) => {
  const [ox, , oz] = chunk.worldPosition;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const ray = new THREE.Raycaster(new THREE.Vector3(x - ox, 500, z - oz), new THREE.Vector3(0, -1, 0));
  return ray.intersectObject(mesh)[0]?.point.y ?? null;
};

describe('ground openings', () => {
  it.each([1, 4] as const)('removes exactly the openings and keeps heights and aerial image (stride %i)', (stride) => {
    let removed = 0;
    for (const chunk of chunks) {
      const plain = terrain(chunk, stride);
      const cut = terrain(chunk, stride);
      expect(cutGroundOpenings(cut, openings, chunk.worldPosition[0], chunk.worldPosition[2])).toBe(true);
      removed += topArea(plain) - topArea(cut);
      const [ox] = chunk.worldPosition;
      for (let x = -275; x < -80; x += 7.3) {
        for (let z = -230; z < -1; z += 6.7) {
          if (x <= ox + 0.1 || x >= ox + 249.9) continue;
          const y = heightFrom(cut, chunk, x, z);
          if (openings.some((ring) => inRing(ring, x, z))) expect(y).toBeNull();
          else expect(y!).toBeCloseTo(heightFrom(plain, chunk, x, z)!, 4);
        }
      }
      // New corners carry the picture position that belongs to their place.
      const position = cut.getAttribute('position');
      const uv = cut.getAttribute('uv');
      for (let i = plain.getAttribute('position').count; i < position.count; i++) {
        expect(uv.getX(i)).toBeCloseTo(position.getX(i) / 250, 4);
        expect(uv.getY(i)).toBeCloseTo(1 - position.getZ(i) / 250, 4);
      }
    }
    // The trench and the service stair overlap the round plaza a little.
    const total = openings.reduce((sum, ring) => sum + ringArea(ring), 0);
    expect(removed).toBeGreaterThan(total - 6);
    expect(removed).toBeLessThan(total + 0.1);
  }, 30_000); // Builds terrain grids and raycasts across 56 chunks; can exceed 5 s on a busy PC.

  it('leaves a chunk without an opening untouched', () => {
    const chunk = campusManifest.chunks.find((c) => c.id === 'c_2029_21596')!;
    const geometry = terrain(chunk, 1);
    const index = geometry.getIndex();
    expect(cutGroundOpenings(geometry, openings, chunk.worldPosition[0], chunk.worldPosition[2])).toBe(false);
    expect(geometry.getIndex()).toBe(index);
  });

  it('is closed until asked, and follows loading, detail changes and reloading of chunks', async () => {
    const facadeLib = { materials: new Map(), estimatedGpuBytes: 0, setLight() {}, dispose() {} };
    const streamer = new ChunkStreamer({
      manifestUrl: '/world/manifest.json', manifest: campusManifest, route, texturesManifest, facadeLib,
      profile: 'mobile', maxAnisotropy: 1, preloadedTerrains: allCampusTerrains,
      loadChunkDataFn: async (_url, chunk) => ({
        terrainHeights: allCampusTerrains.get(chunk.id)!,
        buildings: { schema: '', chunk: chunk.id, buildings: [] } as never,
        bytesLoaded: 0,
      }),
      loadTextureFn: async () => ({ texture: new THREE.Texture(), gpuBytes: 1 }),
      nextFrame: (callback) => void setTimeout(callback, 0),
    });
    const mesh = (id: string) => streamer.root.getObjectByName(`${id}_terrain`) as THREE.Mesh;
    const open = () => {
      streamer.root.updateMatrixWorld(true);
      return !chunks.some((c) => {
        const m = mesh(c.id);
        return m && heightFrom(m.geometry, c, -251.85, -207.35) !== null;
      });
    };
    await streamer.ensureLoaded(-185, -45);
    streamer.update(-185, -45);
    expect(open()).toBe(false);

    const before = chunks.map((c) => mesh(c.id).geometry);
    const other = mesh('c_2031_21597')?.geometry;
    let freed = 0;
    for (const g of before) g.addEventListener('dispose', () => freed++);
    const make = vi.spyOn(streamer as unknown as { makeTerrain: (...args: any[]) => THREE.BufferGeometry }, 'makeTerrain');
    streamer.setGroundOpenings(openings);
    expect(make).toHaveBeenCalledTimes(2);
    expect(open()).toBe(true);
    expect(freed).toBe(2);
    expect(mesh('c_2031_21597')?.geometry).toBe(other);

    // Additional hole wholly in the east chunk: do not recreate the unchanged west mesh.
    const west = mesh('c_2030_21596').geometry;
    const extra = [-220,-120,-215,-120,-215,-115,-220,-115];
    make.mockClear();
    streamer.setGroundOpenings([...openings.map((ring) => [...ring]), extra]);
    expect(make).toHaveBeenCalledTimes(1);
    expect(mesh('c_2030_21596').geometry).toBe(west);
    const east = mesh('c_2031_21596').geometry;
    make.mockClear();
    streamer.setGroundOpenings([...openings, extra]);
    expect(make).not.toHaveBeenCalled();
    expect(mesh('c_2031_21596').geometry).toBe(east);


    // Far: coarse ground. Near again: fine ground. The opening stays through both.
    streamer.update(-185, 150);
    expect(open()).toBe(true);
    streamer.update(-185, -45);
    expect(open()).toBe(true);

    // Gone and back: a chunk built later is cut from the start.
    streamer.update(-1400, 0);
    expect(mesh('c_2030_21596')).toBeUndefined();
    await streamer.ensureLoaded(-185, -45);
    expect(open()).toBe(true);

    make.mockClear();
    streamer.setGroundOpenings([]);
    expect(make).toHaveBeenCalledTimes(2);
    expect(open()).toBe(false);
    expect(heights.heightAt(-251.85, -207.35)).not.toBeNull();
    streamer.disposeAll();
  });
});
