import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { ChunkContext, ChunkLayer } from '../../src/contracts/app.ts';
import {
  ChunkStreamer,
  loadChunksResilient,
  validateManifest,
  validateTexturesManifest,
  type FacadeMaterialLibrary,
  type FetchLike,
  type LoadedChunkPayload,
  type PilotManifest,
} from '../../src/world3d/index.ts';
import {
  joinPilotPath,
  loadLocalPayload,
  manifest,
  readBinaryFile,
  route,
  texturesManifest,
} from './fixtures.ts';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeFacadeLib(): FacadeMaterialLibrary {
  const materials = new Map<string, THREE.MeshStandardMaterial>();
  for (const key of Object.keys(texturesManifest.textures)) {
    materials.set(key, new THREE.MeshStandardMaterial());
  }
  return {
    materials,
    estimatedGpuBytes: 1024,
    dispose() {
      for (const m of materials.values()) m.dispose();
    },
  };
}

function makeTrackedTexture() {
  const texture = new THREE.Texture();
  let disposed = 0;
  const origDispose = texture.dispose.bind(texture);
  texture.dispose = () => {
    disposed++;
    origDispose();
  };
  return { texture, getDisposedCount: () => disposed };
}

describe('W4: ChunkStreamer hysteresis, ensureLoaded, layers, mobile profile, and M1 races', () => {
  it('streams with load/unload hysteresis, resolves ensureLoaded, and exposes occluders', async () => {
    const facadeLib = makeFakeFacadeLib();
    const requestedUrls: string[] = [];

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'desktop',
      maxAnisotropy: 4,
      loadChunkDataFn: async (_url, chunk) => loadLocalPayload(chunk.id),
      loadTextureFn: async (url) => {
        requestedUrls.push(url);
        return { texture: new THREE.Texture(), gpuBytes: 128 };
      },
    });

    // ensureLoaded at spawn (-145, -66)
    await streamer.ensureLoaded(-145, -66);
    expect(streamer.loadedCount).toBeGreaterThan(0);
    expect(streamer.getLoadedChunkIds()).toContain('c_2031_21596');
    expect(streamer.occluders().length).toBeGreaterThan(0);

    // Move far away beyond unloadRadiusM (450 m) -> all chunks unload
    streamer.update(5000, 5000);
    expect(streamer.loadedCount).toBe(0);
    expect(streamer.occluders().length).toBe(0);

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('keeps an ensureLoaded target resident while update() follows the car elsewhere', async () => {
    const facadeLib = makeFakeFacadeLib();
    const gate = createDeferred<void>();
    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      loadChunkDataFn: async (_url, chunk) => {
        await gate.promise;
        return loadLocalPayload(chunk.id);
      },
      loadTextureFn: async () => ({ texture: new THREE.Texture(), gpuBytes: 64 }),
    });

    // Fast travel: target on Allmandring while the car stays at spawn, > 450 m away.
    let resolved = false;
    const travel = streamer.ensureLoaded(-600, -74).then(() => {
      resolved = true;
    });
    streamer.update(-145, -66); // a frame at the old car position
    gate.resolve();
    await streamer.waitForIdle();
    await travel;
    expect(resolved).toBe(true);
    expect(streamer.getLoadedChunkIds()).toContain('c_2029_21596');

    // Once resolved the pin is gone and the old area unloads normally.
    streamer.update(-145, -66);
    expect(streamer.getLoadedChunkIds()).not.toContain('c_2029_21596');

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('never requests ortho_1250 on mobile profile across all 19 chunks', async () => {
    const facadeLib = makeFakeFacadeLib();
    const requestedUrls: string[] = [];

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      loadChunkDataFn: async (_url, chunk) => loadLocalPayload(chunk.id),
      loadTextureFn: async (url) => {
        requestedUrls.push(url);
        return { texture: new THREE.Texture(), gpuBytes: 64 };
      },
    });

    // Focus directly on c_2030_21596 (which has ortho_1250 in manifest)
    await streamer.ensureLoaded(-375, -125);
    await streamer.waitForIdle();

    expect(streamer.getLoadedOrthoFile('c_2030_21596')).toBe(
      'chunks/c_2030_21596/ortho_512.jpg',
    );
    expect(requestedUrls.some((u) => u.includes('ortho_1250'))).toBe(false);

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('hosts ChunkLayers: mount, retroactive addLayer, setStride, unmount, and dispose', async () => {
    const chunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;
    const miniManifest: PilotManifest = { ...manifest, chunks: [chunk] };
    const facadeLib = makeFakeFacadeLib();

    const mounted: ChunkContext[] = [];
    const strideUpdates: ChunkContext[] = [];
    const unmounted: string[] = [];
    let disposed = 0;

    const layer: ChunkLayer = {
      id: 'test-layer',
      mount(ctx) {
        mounted.push(ctx);
        const g = new THREE.Group();
        g.name = `layer_${ctx.id}`;
        return g;
      },
      setStride(ctx) {
        strideUpdates.push(ctx);
      },
      unmount(chunkId) {
        unmounted.push(chunkId);
      },
      dispose() {
        disposed++;
      },
    };

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: miniManifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'desktop',
      maxAnisotropy: 4,
      loadChunkDataFn: async (_url, c) => loadLocalPayload(c.id),
      loadTextureFn: async () => ({ texture: new THREE.Texture(), gpuBytes: 64 }),
    });

    // Load chunk at stride 1 (inside chunk)
    await streamer.ensureLoaded(-375, -125);
    // Retroactively add layer -> mounts immediately
    streamer.addLayer(layer);
    expect(mounted).toHaveLength(1);
    expect(mounted[0]).toEqual({
      id: 'c_2030_21596',
      originX: -500,
      originZ: -250,
      size: 250,
      stride: 1,
    });

    // Move to 300 m away (> highDetailRadiusM=250, <= loadRadiusM=350) -> stride 4
    streamer.update(50, -125);
    expect(strideUpdates).toHaveLength(1);
    expect(strideUpdates[0].stride).toBe(4);

    // Move beyond unloadRadiusM=450 -> unmount
    streamer.update(500, -125);
    expect(unmounted).toEqual(['c_2030_21596']);

    streamer.disposeAll();
    expect(disposed).toBe(1);
    facadeLib.dispose();
  });

  it('M1: invalidates in-flight ortho_1250 load when switching desktop -> mobile and disposes superseded textures', async () => {
    const nwzChunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;
    const miniManifest: PilotManifest = { ...manifest, chunks: [nwzChunk] };
    const facadeLib = makeFakeFacadeLib();

    const firstDataDef = createDeferred<LoadedChunkPayload>();
    const firstTerrainTex = makeTrackedTexture();
    const firstRoofTex = makeTrackedTexture();
    const secondTerrainTex = makeTrackedTexture();
    const secondRoofTex = makeTrackedTexture();

    let dataCalls = 0;
    const requestedTexUrls: string[] = [];

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: miniManifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'desktop',
      maxAnisotropy: 4,
      loadChunkDataFn: async () => {
        dataCalls++;
        if (dataCalls === 1) return firstDataDef.promise;
        return loadLocalPayload('c_2030_21596');
      },
      loadTextureFn: async (url) => {
        requestedTexUrls.push(url);
        if (url.includes('ortho_1250')) {
          return { texture: firstTerrainTex.texture, gpuBytes: 100 };
        }
        if (url.includes('ortho_512')) {
          return { texture: secondTerrainTex.texture, gpuBytes: 50 };
        }
        if (requestedTexUrls.filter((u) => u.includes('ortho_roof')).length === 1) {
          return { texture: firstRoofTex.texture, gpuBytes: 60 };
        }
        return { texture: secondRoofTex.texture, gpuBytes: 60 };
      },
    });

    streamer.update(-375, -125);
    expect(requestedTexUrls.some((u) => u.includes('ortho_1250'))).toBe(true);

    streamer.setProfile('mobile');
    streamer.update(-375, -125);

    firstDataDef.resolve(loadLocalPayload('c_2030_21596'));
    await streamer.waitForIdle();

    expect(streamer.loadedCount).toBe(1);
    expect(streamer.getLoadedOrthoFile('c_2030_21596')).toBe(
      'chunks/c_2030_21596/ortho_512.jpg',
    );
    expect(firstTerrainTex.getDisposedCount()).toBe(1);
    expect(firstRoofTex.getDisposedCount()).toBe(1);
    expect(secondTerrainTex.getDisposedCount()).toBe(0);

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('M1: discards in-flight completions and disposes textures after disposeAll()', async () => {
    const chunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;
    const miniManifest: PilotManifest = { ...manifest, chunks: [chunk] };
    const facadeLib = makeFakeFacadeLib();

    const dataDef = createDeferred<LoadedChunkPayload>();
    const texA = makeTrackedTexture();
    const texB = makeTrackedTexture();
    let texIdx = 0;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: miniManifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      loadChunkDataFn: () => dataDef.promise,
      loadTextureFn: async () => {
        const picked = texIdx++ === 0 ? texA : texB;
        return { texture: picked.texture, gpuBytes: 50 };
      },
    });

    streamer.update(-375, -125);
    streamer.disposeAll();
    dataDef.resolve(loadLocalPayload('c_2030_21596'));
    await streamer.waitForIdle();

    expect(streamer.loadedCount).toBe(0);
    expect(texA.getDisposedCount()).toBe(1);
    expect(texB.getDisposedCount()).toBe(1);
    facadeLib.dispose();
  });

  it('M1: disposes resolved textures when a sibling sub-request fails (Promise.allSettled)', async () => {
    const chunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;
    const miniManifest: PilotManifest = { ...manifest, chunks: [chunk] };
    const facadeLib = makeFakeFacadeLib();

    const texTerrain = makeTrackedTexture();
    const texRoof = makeTrackedTexture();
    let texIdx = 0;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: miniManifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      loadChunkDataFn: async () => {
        throw new Error('HTTP 404 loading buildings.json');
      },
      loadTextureFn: async () => {
        const picked = texIdx++ === 0 ? texTerrain : texRoof;
        return { texture: picked.texture, gpuBytes: 50 };
      },
    });

    await expect(streamer.ensureLoaded(-375, -125)).rejects.toThrow(/HTTP 404/);
    await streamer.waitForIdle();
    await expect(streamer.ensureLoaded(-375, -125)).rejects.toThrow(/HTTP 404/);
    expect(streamer.loadedCount).toBe(0);
    expect(streamer.failedCount).toBe(1);
    expect(texTerrain.getDisposedCount()).toBe(1);
    expect(texRoof.getDisposedCount()).toBe(1);
    facadeLib.dispose();
  });

  it('M1: uncancels an in-flight chunk on rapid out-and-back without re-fetching', async () => {
    const chunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;
    const miniManifest: PilotManifest = { ...manifest, chunks: [chunk] };
    const facadeLib = makeFakeFacadeLib();

    const dataDef = createDeferred<LoadedChunkPayload>();
    const texTerrain = makeTrackedTexture();
    const texRoof = makeTrackedTexture();
    let dataCalls = 0;
    let texIdx = 0;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: miniManifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      loadChunkDataFn: () => {
        dataCalls++;
        return dataDef.promise;
      },
      loadTextureFn: async () => {
        const picked = texIdx++ === 0 ? texTerrain : texRoof;
        return { texture: picked.texture, gpuBytes: 50 };
      },
    });

    streamer.update(-375, -125);
    streamer.update(5000, 5000);
    streamer.update(-375, -125);

    dataDef.resolve(loadLocalPayload('c_2030_21596'));
    await streamer.waitForIdle();

    expect(dataCalls).toBe(1);
    expect(streamer.loadedCount).toBe(1);
    expect(texTerrain.getDisposedCount()).toBe(0);
    expect(texRoof.getDisposedCount()).toBe(0);

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('rejects unknown schema versions and continues resiliently on 404 chunk loads', async () => {
    expect(() =>
      validateManifest({ ...manifest, schema: 'campus-tile/0.2' }),
    ).toThrow(/Unsupported campus-tile schema/);
    expect(() =>
      validateTexturesManifest({
        ...texturesManifest,
        schema: 'campus-textures/0.9',
      }),
    ).toThrow(/Unsupported campus-textures schema/);

    const sampleChunks = manifest.chunks.slice(0, 3);
    const brokenId = sampleChunks[1].id;

    const mockFetch: FetchLike = async (url: string) => {
      if (url.includes(brokenId)) {
        return new Response('Not Found', { status: 404 });
      }
      const rel = url.replace(/^\/world\/pilot\//, '');
      const bytes = readBinaryFile(joinPilotPath(rel));
      return new Response(bytes as BodyInit, { status: 200 });
    };

    const result = await loadChunksResilient(
      '/world/pilot/manifest.json',
      sampleChunks,
      mockFetch,
    );
    expect(result.loaded.size).toBe(2);
    expect(result.failed.size).toBe(1);
    expect(result.failed.has(brokenId)).toBe(true);
  });
});
