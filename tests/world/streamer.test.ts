import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createRoadLayer, parseCampusRoadsAsset } from '../../src/layers/roadLayer.ts';
import { createFlatHeightSampler } from '../helpers/fakeWorld.ts';
import type { ChunkContext, ChunkLayer, QualityProfile } from '../../src/contracts/app.ts';
import {
  ChunkStreamer,
  decodeHeightsPack,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  budgetForProfile,
  distanceToChunkXZ,
  loadChunksResilient,
  validateManifest,
  validateTexturesManifest,
  type FacadeMaterialLibrary,
  type FetchLike,
  type GpuPreparer,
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
import { boxBuilding, campusFixture, campusHeight } from './campusFixture.ts';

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
    estimatedGpuBytes: 1024, setLight() {},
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
      keptLod2Ids: new Set(loadLocalPayload(chunk.id).buildings.buildings.map(b=>b.id)),
    });

    // Move to 300 m away (> highDetailRadiusM=250, <= loadRadiusM=350) -> stride 4
    streamer.update(50, -125);
    expect(strideUpdates).toHaveLength(1);
    expect(strideUpdates[0].stride).toBe(4);
    expect(strideUpdates[0].keptLod2Ids).toEqual(mounted[0].keptLod2Ids);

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

  it('M1: disposes resolved textures when a sibling sub-request fails, on every attempt', async () => {
    const chunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;
    const miniManifest: PilotManifest = { ...manifest, chunks: [chunk] };
    const facadeLib = makeFakeFacadeLib();

    const textures: ReturnType<typeof makeTrackedTexture>[] = [];
    let dataCalls = 0;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: miniManifest,
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      loadChunkDataFn: async () => {
        dataCalls++;
        throw new Error('HTTP 404 loading buildings.json');
      },
      loadTextureFn: async () => {
        textures.push(makeTrackedTexture());
        return { texture: textures[textures.length - 1].texture, gpuBytes: 50 };
      },
    });

    await expect(streamer.ensureLoaded(-375, -125)).rejects.toThrow(/HTTP 404/);
    await streamer.waitForIdle();
    await expect(streamer.ensureLoaded(-375, -125)).rejects.toThrow(/HTTP 404/);
    expect(streamer.loadedCount).toBe(0);
    expect(streamer.failedCount).toBe(1);
    // The second rejection is a fresh attempt, not the first one replayed.
    expect(dataCalls).toBe(2);
    expect(textures.map((t) => t.getDisposedCount())).toEqual([1, 1, 1, 1]);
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
      validateManifest({ ...manifest, schema: 'campus-tile/0.3' }),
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

/** A desktop or mobile streamer over the real manifest with a scripted loader. */
function makeHarness(
  options: {
    profile?: QualityProfile;
    chunks?: PilotManifest['chunks'];
    load?: (id: string) => Promise<LoadedChunkPayload>;
    preparer?: GpuPreparer;
    nextFrame?: (callback: () => void) => void;
    ensureTimeoutMs?: number;
  } = {},
) {
  const facadeLib = makeFakeFacadeLib();
  const calls = new Map<string, number>();
  const unmounted: string[] = [];
  const textures: ReturnType<typeof makeTrackedTexture>[] = [];
  const clock = { ms: 0 };
  const load = options.load ?? (async (id: string) => loadLocalPayload(id));
  const streamer = new ChunkStreamer({
    manifestUrl: '/world/pilot/manifest.json',
    manifest: options.chunks ? { ...manifest, chunks: options.chunks } : manifest,
    route,
    texturesManifest,
    facadeLib,
    profile: options.profile ?? 'desktop',
    maxAnisotropy: 2,
    now: () => clock.ms,
    preparer: options.preparer,
    nextFrame: options.nextFrame,
    ensureTimeoutMs: options.ensureTimeoutMs,
    loadChunkDataFn: async (_url, chunk) => {
      calls.set(chunk.id, (calls.get(chunk.id) ?? 0) + 1);
      return load(chunk.id);
    },
    loadTextureFn: async () => {
      textures.push(makeTrackedTexture());
      return { texture: textures[textures.length - 1].texture, gpuBytes: 64 };
    },
  });
  streamer.addLayer({
    id: 'probe',
    mount: () => null,
    setStride() {},
    unmount: (id) => void unmounted.push(id),
    dispose() {},
  });
  /** One frame at (x, z), then everything it started has finished. */
  const frame = async (x: number, z: number) => {
    streamer.update(x, z);
    await streamer.waitForIdle();
  };
  const dispose = () => {
    streamer.disposeAll();
    facadeLib.dispose();
  };
  return { streamer, calls, unmounted, textures, clock, frame, dispose };
}

const NWZ = { x: -375, z: -125 };
const nwzOnly = manifest.chunks.filter((c) => c.id === 'c_2030_21596');

/** Fails the first request for each chunk, then serves it. */
function failOnce() {
  const failed = new Set<string>();
  return async (id: string) => {
    if (failed.has(id)) return loadLocalPayload(id);
    failed.add(id);
    throw new Error('HTTP 503');
  };
}

describe('F1: a failed chunk request is recoverable', () => {
  it('ensureLoaded rejects, then a second call reloads the failed chunk', async () => {
    const h = makeHarness({ chunks: nwzOnly, load: failOnce() });

    await expect(h.streamer.ensureLoaded(NWZ.x, NWZ.z)).rejects.toThrow(/c_2030_21596: HTTP 503/);
    expect(h.streamer.failedCount).toBe(1);
    expect(h.streamer.loadedCount).toBe(0);

    // The clock has not moved: an explicit request does not wait for the backoff.
    await h.streamer.ensureLoaded(NWZ.x, NWZ.z);
    expect(h.streamer.getLoadedChunkIds()).toEqual(['c_2030_21596']);
    expect(h.streamer.failedCount).toBe(0);
    expect(h.calls.get('c_2030_21596')).toBe(2);
    h.dispose();
  });

  it('update() retries after the backoff, not every frame', async () => {
    const h = makeHarness({ chunks: nwzOnly, load: failOnce() });

    await h.frame(NWZ.x, NWZ.z);
    expect(h.streamer.failedCount).toBe(1);

    for (h.clock.ms = 16; h.clock.ms < RETRY_BASE_MS; h.clock.ms += 16) await h.frame(NWZ.x, NWZ.z);
    expect(h.calls.get('c_2030_21596')).toBe(1);

    h.clock.ms = RETRY_BASE_MS;
    await h.frame(NWZ.x, NWZ.z);
    expect(h.calls.get('c_2030_21596')).toBe(2);
    expect(h.streamer.getLoadedChunkIds()).toEqual(['c_2030_21596']);
    expect(h.streamer.failedCount).toBe(0);
    h.dispose();
  });

  it('doubles the delay up to the cap while the failure lasts', async () => {
    const h = makeHarness({
      chunks: nwzOnly,
      load: async () => {
        throw new Error('offline');
      },
    });
    await h.frame(NWZ.x, NWZ.z);

    const waits = [1, 2, 4, 8, 16, 30, 30].map((factor) => factor * RETRY_BASE_MS);
    expect(Math.max(...waits)).toBe(RETRY_MAX_MS);
    let calls = 1;
    for (const wait of waits) {
      h.clock.ms += wait - 1;
      await h.frame(NWZ.x, NWZ.z);
      expect(h.calls.get('c_2030_21596')).toBe(calls);
      h.clock.ms += 1;
      await h.frame(NWZ.x, NWZ.z);
      expect(h.calls.get('c_2030_21596')).toBe(++calls);
    }
    h.dispose();
  });

  it('also retries a failed chunk between the load and unload radius', async () => {
    const h = makeHarness({ chunks: nwzOnly, load: failOnce() });
    await h.frame(NWZ.x, NWZ.z);
    // 400 m east of the chunk: past the 350 m load radius, inside the 450 m unload radius.
    h.clock.ms = RETRY_BASE_MS;
    await h.frame(150, NWZ.z);
    expect(h.streamer.failedCount).toBe(0);
    expect(h.streamer.loadedCount).toBe(1);
    h.dispose();
  });

  it('forgets a failure once the chunk is beyond the unload radius', async () => {
    const h = makeHarness({ chunks: nwzOnly, load: failOnce() });
    await h.frame(NWZ.x, NWZ.z);
    await h.frame(5000, 5000);
    expect(h.streamer.failedCount).toBe(0);
    await h.frame(NWZ.x, NWZ.z);
    expect(h.streamer.loadedCount).toBe(1);
    h.dispose();
  });

  it('ignores the late failure of a cancelled request', async () => {
    const pending = createDeferred<LoadedChunkPayload>();
    const h = makeHarness({ chunks: nwzOnly, load: () => pending.promise });
    h.streamer.update(NWZ.x, NWZ.z);
    h.streamer.update(5000, 5000);
    pending.reject(new Error('late'));
    await h.streamer.waitForIdle();
    expect(h.streamer.failedCount).toBe(0);
    expect(h.streamer.loadedCount).toBe(0);
    expect(h.textures.every((t) => t.getDisposedCount() === 1)).toBe(true);
    h.dispose();
  });

  it('starts nothing and mounts nothing after disposeAll()', async () => {
    const pending = createDeferred<LoadedChunkPayload>();
    const h = makeHarness({ chunks: nwzOnly, load: () => pending.promise });
    const travel = h.streamer.ensureLoaded(NWZ.x, NWZ.z);
    h.streamer.disposeAll();
    await travel;

    h.streamer.update(NWZ.x, NWZ.z);
    await h.streamer.ensureLoaded(NWZ.x, NWZ.z);
    pending.resolve(loadLocalPayload('c_2030_21596'));
    await h.streamer.waitForIdle();

    expect(h.calls.get('c_2030_21596')).toBe(1);
    expect(h.streamer.loadedCount).toBe(0);
    expect(h.textures.every((t) => t.getDisposedCount() === 1)).toBe(true);
  });
});

describe('F2: fast travel keeps the ground under the car until arrival', () => {
  // Guesthouse to Allmandring is over 600 m, well beyond both unload radii.
  const origin = { x: 9, z: -260 };
  const target = { x: -600, z: -74 };

  /** A harness that has settled at the origin, with a switch for later loads. */
  async function atOrigin(profile: QualityProfile) {
    const network = { mode: 'ok' as 'ok' | 'hold' | 'down' };
    const held = createDeferred<void>();
    const h = makeHarness({
      profile,
      load: async (id) => {
        if (network.mode === 'down') throw new Error('offline');
        if (network.mode === 'hold') await held.promise;
        return loadLocalPayload(id);
      },
    });
    await h.frame(origin.x, origin.z);
    const originIds = h.streamer.getLoadedChunkIds();
    expect(originIds.length).toBeGreaterThan(0);
    const expectOriginIntact = () => {
      expect(h.streamer.getLoadedChunkIds()).toEqual(expect.arrayContaining(originIds));
      expect(h.unmounted.filter((id) => originIds.includes(id))).toEqual([]);
      for (const id of originIds) expect(h.calls.get(id)).toBe(1);
    };
    // Hysteresis may keep extra chunks, but never one beyond the unload radius.
    const beyondUnload = (ids: string[], place: { x: number; z: number }) =>
      ids.filter((id) => {
        const meta = manifest.chunks.find((c) => c.id === id)!;
        const distance = distanceToChunkXZ(place.x, place.z, meta.worldPosition, manifest.chunkSize);
        return distance > budgetForProfile(profile).unloadRadiusM;
      });
    return { ...h, network, release: held.resolve, originIds, expectOriginIntact, beyondUnload };
  }

  describe.each(['desktop', 'mobile'] as const)('%s', (profile) => {
    it('while the travel is pending and after it is cancelled', async () => {
      const h = await atOrigin(profile);
      h.network.mode = 'hold';
      const travel = h.streamer.ensureLoaded(target.x, target.z);
      h.expectOriginIntact();
      for (let i = 0; i < 3; i++) h.streamer.update(origin.x, origin.z);
      h.expectOriginIntact();

      // Cancelled: the menu drops the result and the car never moves.
      h.release();
      await travel;
      await h.frame(origin.x, origin.z);
      h.expectOriginIntact();
      expect(h.beyondUnload(h.streamer.getLoadedChunkIds(), origin)).toEqual([]);
      h.dispose();
    });

    it('when the travel fails', async () => {
      const h = await atOrigin(profile);
      h.network.mode = 'down';
      const travel = h.streamer.ensureLoaded(target.x, target.z);
      h.expectOriginIntact();
      await expect(travel).rejects.toThrow(/offline/);
      await h.frame(origin.x, origin.z);
      h.expectOriginIntact();
      expect(h.streamer.getLoadedChunkIds()).toEqual(h.originIds);
      h.dispose();
    });

    it('and releases it after a successful arrival, without growing', async () => {
      const h = await atOrigin(profile);
      const residents: string[][] = [];
      for (let trip = 0; trip < 3; trip++) {
        for (const place of [target, origin]) {
          await h.streamer.ensureLoaded(place.x, place.z);
          await h.frame(place.x, place.z);
          residents.push(h.streamer.getLoadedChunkIds());
        }
      }
      const released = h.beyondUnload(h.originIds, target);
      expect(released.length).toBeGreaterThan(0);
      expect(residents[0].filter((id) => released.includes(id))).toEqual([]);
      residents.forEach((ids, i) => {
        expect(h.beyondUnload(ids, i % 2 === 0 ? target : origin)).toEqual([]);
      });
      // Further trips repeat the same two sets instead of accumulating.
      expect(residents.slice(4)).toEqual(residents.slice(2, 4));
      // Only the textures of resident chunks are still alive.
      const alive = h.textures.filter((t) => t.getDisposedCount() === 0).length;
      expect(alive).toBeLessThanOrEqual(2 * h.streamer.loadedCount);
      h.dispose();
      expect(h.textures.every((t) => t.getDisposedCount() === 1)).toBe(true);
    });
  });
});

describe('WP0 (W5-W7): mesh-build failures, request timeout/abort, and retry settle check', () => {
  it('W5 (N1): catches mesh-build exceptions, disposes textures, backs off, and rejects ensureLoaded', async () => {
    const facadeLib = makeFakeFacadeLib();
    const textures: ReturnType<typeof makeTrackedTexture>[] = [];
    const clock = { ms: 0 };
    let calls = 0;
    let corrupt = true;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: { ...manifest, chunks: nwzOnly },
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      now: () => clock.ms,
      loadChunkDataFn: async (_url, chunk) => {
        calls++;
        const payload = loadLocalPayload(chunk.id);
        if (corrupt) {
          return {
            ...payload,
            buildings: {
              ...payload.buildings,
              buildings: [
                {
                  ...payload.buildings.buildings[0],
                  surfaces: null as unknown as typeof payload.buildings.buildings[0]['surfaces'],
                },
              ],
            },
          };
        }
        return payload;
      },
      loadTextureFn: async () => {
        const tracked = makeTrackedTexture();
        textures.push(tracked);
        return { texture: tracked.texture, gpuBytes: 64 };
      },
    });

    // ensureLoaded rejects cleanly instead of hanging or throwing an unhandled error.
    await expect(
      Promise.race([
        streamer.ensureLoaded(NWZ.x, NWZ.z),
        new Promise((_, rej) => setTimeout(() => rej(new Error('W5 ensureLoaded hung')), 300)),
      ]),
    ).rejects.toThrow(/c_2030_21596:/);

    expect(streamer.loadedCount).toBe(0);
    expect(streamer.failedCount).toBe(1);
    expect(calls).toBe(1);
    expect(textures.length).toBe(2);
    expect(textures.every((t) => t.getDisposedCount() === 1)).toBe(true);

    // Repeated update() frames before backoff must not cause a request storm.
    for (clock.ms = 16; clock.ms < RETRY_BASE_MS; clock.ms += 16) {
      streamer.update(NWZ.x, NWZ.z);
      await streamer.waitForIdle();
    }
    expect(calls).toBe(1);

    // Once healthy and past backoff, update() retries and mounts normally.
    corrupt = false;
    clock.ms = RETRY_BASE_MS;
    streamer.update(NWZ.x, NWZ.z);
    await streamer.waitForIdle();
    expect(calls).toBe(2);
    expect(streamer.loadedCount).toBe(1);
    expect(streamer.failedCount).toBe(0);

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('W6 (N2): aborts hung chunk requests after timeout, disposes late textures, and recovers', async () => {
    const facadeLib = makeFakeFacadeLib();
    const signals: Array<AbortSignal | undefined> = [];
    const earlyTex = makeTrackedTexture();
    const lateRoofTex = makeTrackedTexture();
    const healthyTexA = makeTrackedTexture();
    const healthyTexB = makeTrackedTexture();
    const lateRoofDef = createDeferred<{ texture: THREE.Texture; gpuBytes: number }>();

    let attempt = 0;
    let texCalls = 0;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: { ...manifest, chunks: nwzOnly },
      route,
      texturesManifest,
      facadeLib,
      profile: 'mobile',
      maxAnisotropy: 2,
      requestTimeoutMs: 40,
      loadChunkDataFn: async (_url, chunk, signal) => {
        attempt++;
        signals.push(signal);
        if (attempt === 1) {
          // Simulates a hung request that ignores AbortSignal.
          return new Promise<LoadedChunkPayload>(() => {});
        }
        return loadLocalPayload(chunk.id);
      },
      loadTextureFn: async (_url, _profile, _aniso, signal) => {
        texCalls++;
        signals.push(signal);
        if (texCalls === 1) return { texture: earlyTex.texture, gpuBytes: 64 };
        if (texCalls === 2) return lateRoofDef.promise;
        const picked = texCalls === 3 ? healthyTexA : healthyTexB;
        return { texture: picked.texture, gpuBytes: 64 };
      },
    });

    await expect(
      Promise.race([
        streamer.ensureLoaded(NWZ.x, NWZ.z),
        new Promise((_, rej) => setTimeout(() => rej(new Error('W6 hung without timeout')), 300)),
      ]),
    ).rejects.toThrow(/timed out/i);

    expect(signals[0]?.aborted).toBe(true);
    expect(streamer.failedCount).toBe(1);
    expect(streamer.loadedCount).toBe(0);
    expect(earlyTex.getDisposedCount()).toBe(1);

    // A roof texture resolving after timeout must still be disposed immediately.
    lateRoofDef.resolve({ texture: lateRoofTex.texture, gpuBytes: 64 });
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(lateRoofTex.getDisposedCount()).toBe(1);

    // Next healthy travel clears the failure and loads the chunk.
    await streamer.ensureLoaded(NWZ.x, NWZ.z);
    expect(streamer.loadedCount).toBe(1);
    expect(streamer.failedCount).toBe(0);
    expect(healthyTexA.getDisposedCount()).toBe(0);
    expect(healthyTexB.getDisposedCount()).toBe(0);

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('W6 (N2): aborted or superseded chunk does not count as a failure and disposes late textures', async () => {
    const facadeLib = makeFakeFacadeLib();
    const firstSignals: Array<AbortSignal | undefined> = [];
    const lateOrtho1250 = createDeferred<{ texture: THREE.Texture; gpuBytes: number }>();
    const tracked1250 = makeTrackedTexture();
    const tracked512 = makeTrackedTexture();
    const trackedRoof1 = makeTrackedTexture();
    const trackedRoof2 = makeTrackedTexture();

    let dataCalls = 0;
    let roofCalls = 0;

    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: { ...manifest, chunks: nwzOnly },
      route,
      texturesManifest,
      facadeLib,
      profile: 'desktop',
      maxAnisotropy: 4,
      requestTimeoutMs: 5_000,
      loadChunkDataFn: async (_url, chunk, signal) => {
        dataCalls++;
        if (dataCalls === 1) {
          firstSignals.push(signal);
          return new Promise<LoadedChunkPayload>(() => {});
        }
        return loadLocalPayload(chunk.id);
      },
      loadTextureFn: async (url, _profile, _aniso, signal) => {
        if (url.includes('ortho_1250')) {
          firstSignals.push(signal);
          return lateOrtho1250.promise;
        }
        if (url.includes('ortho_512')) {
          return { texture: tracked512.texture, gpuBytes: 64 };
        }
        const picked = roofCalls++ === 0 ? trackedRoof1 : trackedRoof2;
        return { texture: picked.texture, gpuBytes: 64 };
      },
    });

    streamer.update(NWZ.x, NWZ.z);
    // Switching profile supersedes the in-flight ortho_1250 request.
    streamer.setProfile('mobile');
    expect(firstSignals[0]?.aborted).toBe(true);
    expect(streamer.failedCount).toBe(0);

    // Resolving the superseded texture later disposes it and never records a failure.
    lateOrtho1250.resolve({ texture: tracked1250.texture, gpuBytes: 128 });
    await new Promise<void>((r) => setTimeout(r, 10));
    expect(tracked1250.getDisposedCount()).toBe(1);
    expect(trackedRoof1.getDisposedCount()).toBe(1);
    expect(streamer.failedCount).toBe(0);

    // Mobile load succeeds cleanly.
    await streamer.ensureLoaded(NWZ.x, NWZ.z);
    expect(streamer.loadedCount).toBe(1);
    expect(streamer.failedCount).toBe(0);
    expect(streamer.getLoadedOrthoFile('c_2030_21596')).toBe('chunks/c_2030_21596/ortho_512.jpg');

    streamer.disposeAll();
    facadeLib.dispose();
  });

  it('W7 (N3): ensureLoaded waits for a retrying failed chunk while a sibling finishes loading', async () => {
    const seamChunks = manifest.chunks.filter(
      (c) => c.id === 'c_2030_21596' || c.id === 'c_2031_21596',
    );
    expect(seamChunks).toHaveLength(2);

    const retryADef = createDeferred<LoadedChunkPayload>();
    const loadBDef = createDeferred<LoadedChunkPayload>();
    let aAttempts = 0;

    const h = makeHarness({
      profile: 'mobile',
      chunks: seamChunks,
      load: async (id) => {
        if (id === 'c_2030_21596') {
          aAttempts++;
          if (aAttempts === 1) throw new Error('HTTP 503');
          return retryADef.promise;
        }
        return loadBDef.promise;
      },
    });

    // Point on the seam between c_2030_21596 and c_2031_21596 (0 m to both).
    const seam = { x: -250, z: -125 };
    let settledState: 'pending' | 'resolved' | 'rejected' = 'pending';
    const travel = h.streamer.ensureLoaded(seam.x, seam.z).then(
      () => {
        settledState = 'resolved';
      },
      () => {
        settledState = 'rejected';
      },
    );

    const flush = () => new Promise<void>((r) => setTimeout(r, 10));

    // Let A fail once while B is still in flight.
    await flush();
    expect(h.streamer.failedCount).toBe(1);
    expect(settledState).toBe('pending');

    // Backoff elapses and update() starts retrying A while B is still pending.
    h.clock.ms = RETRY_BASE_MS;
    h.streamer.update(seam.x, seam.z);
    expect(aAttempts).toBe(2);

    // B finishes loading while A is actively retrying (failed.has(A) && inFlight.has(A)).
    // Without `&& !this.inFlight.has(id)` at streamer.ts:283, ensureLoaded rejects here.
    loadBDef.resolve(loadLocalPayload('c_2031_21596'));
    await flush();
    expect(settledState).toBe('pending');

    // A's retry succeeds -> ensureLoaded resolves cleanly.
    retryADef.resolve(loadLocalPayload('c_2030_21596'));
    await travel;
    expect(settledState).toBe('resolved');
    expect(h.streamer.getLoadedChunkIds()).toEqual(['c_2030_21596', 'c_2031_21596']);
    expect(h.streamer.failedCount).toBe(0);
    h.dispose();
  });
});

/** A layer with one object per chunk; `hidden` ids ask for their own invisibility. */
function objectLayer(id = 'objects', ownHidden: (chunkId: string) => boolean = () => false) {
  const objects = new Map<string, THREE.Object3D>();
  const layer: ChunkLayer = {
    id,
    mount(ctx) {
      const g = new THREE.Group();
      g.name = `${id}:${ctx.id}`;
      g.visible = !ownHidden(ctx.id);
      objects.set(ctx.id, g);
      return g;
    },
    setStride() {},
    unmount: (chunkId) => void objects.delete(chunkId),
    dispose() {},
  };
  return { layer, objects };
}

/** What the renderer would draw: the object and all its ancestors are visible. */
function drawn(object: THREE.Object3D | undefined): boolean {
  for (let o: THREE.Object3D | null = object ?? null; o; o = o.parent) {
    if (!o.visible) return false;
  }
  return object !== undefined;
}

const metaOf = (id: string) => manifest.chunks.find((c) => c.id === id)!;
const distanceFrom = (id: string, at: { x: number; z: number }) =>
  distanceToChunkXZ(at.x, at.z, metaOf(id).worldPosition, manifest.chunkSize);

function strideOf(streamer: ChunkStreamer, id: string): 1 | 4 {
  const mesh = streamer.root.getObjectByName(`${id}_terrain`) as THREE.Mesh;
  // A stride-4 grid has 26 x 26 vertices plus skirts; stride 1 has 101 x 101.
  return mesh.geometry.getAttribute('position').count > 5_000 ? 1 : 4;
}

describe('Mobile repeated short arrivals preserve the streaming triangle budget', () => {
  it('updates the LOD of a delayed in-flight tile retained in the hysteresis band', async () => {
    const id = 'c_2030_21596';
    const gate = createDeferred<void>();
    const h = makeHarness({
      profile: 'mobile',
      chunks: [metaOf(id)],
      nextFrame: cb => setTimeout(cb, 0),
      load: async chunkId => { await gate.promise; return loadLocalPayload(chunkId); },
    });
    const from = { x: -185, z: -45 }, to = { x: 9, z: -260 };
    const budget = budgetForProfile('mobile');
    expect(distanceFrom(id, from)).toBeLessThan(budget.highDetailRadiusM);
    expect(distanceFrom(id, to)).toBeGreaterThan(budget.loadRadiusM);
    expect(distanceFrom(id, to)).toBeLessThan(budget.unloadRadiusM);
    try {
      h.streamer.update(from.x, from.z);
      expect(h.streamer.inFlightCount).toBe(1);
      h.streamer.update(to.x, to.z); // no new load requested merely for hysteresis
      gate.resolve();
      await h.streamer.waitForIdle();
      expect(h.calls.get(id)).toBe(1);
      expect(h.streamer.getLoadedChunkIds()).toEqual([id]);
      expect(strideOf(h.streamer, id)).toBe(4);
      expect(drawn(h.streamer.root.getObjectByName(id + '_terrain'))).toBe(true);
    } finally {
      h.dispose();
    }
    expect(h.textures.every(texture => texture.getDisposedCount() === 1)).toBe(true);
  });

  it('downgrades retained departure tiles and disposes their fine geometry on each short arrival', async () => {
    const roads = parseCampusRoadsAsset(JSON.parse(fs.readFileSync(path.resolve('assets/world/roads.json'), 'utf8')));
    const h = makeHarness({ profile: 'mobile', nextFrame: cb => setTimeout(cb, 0) });
    h.streamer.addLayer(createRoadLayer(roads, createFlatHeightSampler()));
    const budget = budgetForProfile('mobile');

    // Real fast-travel seeds in the pilot fixture, all successive hops < 500 m.
    // Revisit the same neighbourhood so old near tiles enter the unload-only band.
    const poses = [
      { x: -185, z: -45 }, { x: 9, z: -260 }, { x: -285, z: -188 },
      { x: -426, z: -543 }, { x: -447, z: -245 }, { x: -185, z: -45 },
      { x: 9, z: -260 }, { x: -285, z: -188 }, { x: -185, z: -45 },
    ];
    const stale: string[] = [];
    const staleRoads: string[] = [];
    let peakTerrain = 0;
    let peakGround = 0;
    let retainedFine = 0;
    let disposedFine = 0;

    function sample(at: { x: number; z: number }, label: string) {
      // Count visible terrain and road triangles, an unculled subset of the
      // full scene. The end-to-end regression separately counts WebGL's actual
      // rendered triangles, including buildings, props and the car.
      let triangles = 0, roadTriangles = 0;
      h.streamer.root.traverseVisible(object => {
        if (!(object instanceof THREE.Mesh)) return;
        const count = (object.geometry.index?.count ?? object.geometry.getAttribute('position').count) / 3;
        if (/_(terrain|departure-preview)$/.test(object.name)) triangles += count;
        else if (object.name.startsWith('road-')) roadTriangles += count;
      });
      peakTerrain = Math.max(peakTerrain, triangles);
      peakGround = Math.max(peakGround, triangles + roadTriangles);
      for (const id of h.streamer.getLoadedChunkIds()) {
        if (distanceFrom(id, at) <= budget.highDetailRadiusM) continue;
        const mesh = h.streamer.root.getObjectByName(id + '_terrain') as THREE.Mesh;
        if (drawn(mesh) && strideOf(h.streamer, id) === 1) stale.push(label + ':' + id);
        const road = h.streamer.root.getObjectByName('roads:' + id);
        if (drawn(road) && road!.children.length) staleRoads.push(label + ':' + id);
      }
    }

    try {
      await h.frame(poses[0].x, poses[0].z);
      sample(poses[0], 'start');
      for (let i = 1; i < poses.length; i++) {
        const from = poses[i - 1], to = poses[i];
        expect(Math.hypot(to.x - from.x, to.z - from.z)).toBeLessThan(500);
        const fine = h.streamer.getLoadedChunkIds().filter(id =>
          strideOf(h.streamer, id) === 1 && distanceFrom(id, to) > budget.loadRadiusM &&
          distanceFrom(id, to) <= budget.unloadRadiusM);
        for (const id of fine) {
          const mesh = h.streamer.root.getObjectByName(id + '_terrain') as THREE.Mesh;
          retainedFine++;
          mesh.geometry.addEventListener('dispose', () => disposedFine++);
        }

        // Match arrival: pin target while the departure still renders, then
        // synchronously move focus before the next frame is drawn.
        const release = h.streamer.pin(to.x, to.z);
        try {
          await h.streamer.ensureLoaded(to.x, to.z);
          sample(from, `departure-${i}`);
        } finally {
          release();
        }
        h.streamer.update(to.x, to.z);
        sample(to, `arrival-${i}`);
        await h.streamer.waitForIdle();
        sample(to, `settled-${i}`);
        expect(h.streamer.failedCount).toBe(0);
      }

      console.log('SHORT_HOP_STREAMER', JSON.stringify({ peakTerrain, peakGround, retainedFine, disposedFine, stale, staleRoads }));
      expect(retainedFine).toBeGreaterThan(0);
      expect(stale, 'no departure-only near terrain may render from a far tile').toEqual([]);
      expect(staleRoads, 'no near road geometry may render from a far tile').toEqual([]);
      expect(disposedFine, 'hysteresis retains the tile, not its fine geometry').toBe(retainedFine);
      expect(peakGround).toBeLessThanOrEqual(250_000);
    } finally {
      h.dispose();
    }
    expect(h.streamer.loadedCount).toBe(0);
    expect(h.streamer.preparingCount).toBe(0);
    expect(h.textures.every(texture => texture.getDisposedCount() === 1)).toBe(true);
  }, 30_000);
});

describe('W9: chunks held only by a fast-travel pin stay hidden until the teleport', () => {
  const origin = { x: 9, z: -260 };
  const target = { x: -600, z: -74 };

  describe.each(['desktop', 'mobile'] as const)('%s', (profile) => {
    it('hides destination-only chunks and their layers, then swaps in one update()', async () => {
      const budget = budgetForProfile(profile);
      const held = new Map<string, ReturnType<typeof createDeferred<void>>>();
      let hold = false;
      const h = makeHarness({
        profile,
        load: async (id) => {
          if (hold) {
            const gate = createDeferred<void>();
            held.set(id, gate);
            await gate.promise;
          }
          return loadLocalPayload(id);
        },
      });
      const { layer, objects } = objectLayer();
      h.streamer.addLayer(layer);
      await h.frame(origin.x, origin.z);
      const originIds = h.streamer.getLoadedChunkIds();

      hold = true;
      const travel = h.streamer.ensureLoaded(target.x, target.z);
      const newIds = [...held.keys()];
      const hiddenIds = newIds.filter((id) => distanceFrom(id, origin) > budget.unloadRadiusM);
      expect(hiddenIds.length).toBeGreaterThan(0);
      // Hold one required destination chunk back, so the travel is still pending.
      const last = hiddenIds.find((id) => distanceFrom(id, target) <= budget.highDetailRadiusM)!;
      expect(last).toBeDefined();
      for (const id of newIds) if (id !== last) held.get(id)!.resolve();
      // Give the 1-chunk-per-frame build queue enough ticks to build the unheld destination chunks.
      for (let i = 0; i < 30; i++) {
        if (hiddenIds.every((id) => id === last || h.streamer.root.getObjectByName(id))) break;
        await new Promise<void>((r) => setTimeout(r, 15));
      }
      h.streamer.update(origin.x, origin.z); // frames while the menu is still up
      for (const id of hiddenIds) {
        if (id === last) continue;
        expect(h.streamer.root.getObjectByName(id)?.visible, id).toBe(false);
      }
      held.get(last)!.resolve();

      const state = (id: string) => [
        drawn(h.streamer.root.getObjectByName(id)),
        drawn(objects.get(id)),
      ];
      await travel;
      await h.streamer.waitForIdle();
      // As the menu does: place() runs straight after ensureLoaded, with no frame between.
      for (const id of originIds) expect(state(id), id).toEqual([true, true]);
      for (const id of hiddenIds) {
        expect(h.streamer.root.getObjectByName(id), id).toBeDefined();
        expect(state(id), id).toEqual([false, false]);
      }
      const occluderChunks = () =>
        new Set(h.streamer.occluders().map((o) => o.parent!.name));
      for (const id of hiddenIds) expect(occluderChunks().has(id)).toBe(false);

      // The teleport frame: no await between update() and the checks.
      h.streamer.update(target.x, target.z);
      const after = h.streamer.getLoadedChunkIds();
      for (const id of hiddenIds) expect(state(id), id).toEqual([true, true]);
      for (const id of after) {
        expect(distanceFrom(id, target)).toBeLessThanOrEqual(budget.unloadRadiusM);
      }
      expect(originIds.filter((id) => distanceFrom(id, target) > budget.unloadRadiusM)).not.toEqual([]);
      expect(h.streamer.root.getObjectByName(originIds.find((id) => !after.includes(id))!)).toBeUndefined();
      expect(occluderChunks().size).toBeGreaterThan(0);
      h.dispose();
    });
  });

  it('a pending target adds no detail to what the car sees; hidden chunks get theirs', async () => {
    const car = { x: -145, z: -66 };
    const target = { x: -450, z: -66 };
    const gate = createDeferred<void>();
    let hold = false;
    const h = makeHarness({
      profile: 'mobile',
      load: async (id) => {
        if (hold) await gate.promise;
        return loadLocalPayload(id);
      },
    });
    const { highDetailRadiusM, unloadRadiusM } = budgetForProfile('mobile');
    const expectedAt = (id: string, at: { x: number; z: number }) =>
      distanceFrom(id, at) <= highDetailRadiusM ? 1 : 4;

    await h.frame(car.x, car.z);
    // In view of the car and also under the target.
    const shared = 'c_2030_21596';
    expect(distanceFrom(shared, target)).toBe(0);
    expect(distanceFrom(shared, car)).toBeGreaterThan(highDetailRadiusM);
    expect(distanceFrom(shared, car)).toBeLessThanOrEqual(unloadRadiusM);

    hold = true;
    const travel = h.streamer.ensureLoaded(target.x, target.z);
    h.streamer.update(car.x, car.z);
    expect(h.streamer.inFlightCount).toBeGreaterThan(0);
    expect(strideOf(h.streamer, shared)).toBe(4);

    gate.resolve();
    await travel;
    const hidden = h.streamer
      .getLoadedChunkIds()
      .filter((id) => distanceFrom(id, car) > unloadRadiusM);
    expect(hidden.some((id) => expectedAt(id, target) === 1)).toBe(true);
    for (const id of hidden) expect(strideOf(h.streamer, id), id).toBe(expectedAt(id, target));

    h.streamer.update(target.x, target.z);
    expect(strideOf(h.streamer, shared)).toBe(1);
    h.dispose();
  });

  it('keeps a layer object hidden that hid itself, and hides layers added during a travel', async () => {
    const h = makeHarness({ profile: 'mobile' });
    const own = objectLayer('own', () => true);
    h.streamer.addLayer(own.layer);
    await h.frame(origin.x, origin.z);
    await h.streamer.ensureLoaded(target.x, target.z);
    const late = objectLayer('late');
    h.streamer.addLayer(late.layer);

    const hidden = h.streamer
      .getLoadedChunkIds()
      .filter((id) => distanceFrom(id, origin) > budgetForProfile('mobile').unloadRadiusM);
    expect(hidden.length).toBeGreaterThan(0);
    for (const id of hidden) expect(drawn(late.objects.get(id))).toBe(false);

    h.streamer.update(target.x, target.z);
    for (const id of hidden) {
      expect(drawn(late.objects.get(id))).toBe(true);
      expect(own.objects.get(id)!.visible).toBe(false);
    }
    h.dispose();
  });
});

describe('GPU preparation of hidden chunks', () => {
  const origin = { x: 9, z: -260 };
  const target = { x: -600, z: -74 };

  function makePreparer(fail = false) {
    const log: string[] = [];
    const uploaded = new Set<string>();
    const textures = new Set<THREE.Texture>();
    const preparer: GpuPreparer = {
      uploadTexture(texture) {
        textures.add(texture);
        log.push('texture');
      },
      uploadObjects(objects) {
        if (fail) throw new Error('context lost');
        const [group, layers] = objects;
        expect(objects).toHaveLength(2);
        expect(layers.name).toBe(`${group.name}_layers`);
        expect(group.visible).toBe(false);
        uploaded.add(group.name);
        log.push(group.name);
        // Use up the frame budget, so each frame takes a single step.
        const until = performance.now() + 5;
        while (performance.now() < until);
      },
      dispose() {},
    };
    return { preparer, log, uploaded, textures };
  }

  function frames() {
    const queue: Array<() => void> = [];
    return {
      nextFrame: (callback: () => void) => void queue.push(callback),
      queue,
      run: () => queue.shift()?.(),
    };
  }

  const settle = () => new Promise<void>((r) => setTimeout(r, 5));

  async function travelling(fail = false) {
    const gpu = makePreparer(fail);
    const clock = frames();
    const h = makeHarness({ profile: 'mobile', preparer: gpu.preparer, nextFrame: clock.nextFrame });
    h.streamer.update(origin.x, origin.z);
    // Drain builds and GPU prepare slices at origin before starting the travel.
    for (let i = 0; i < 40; i++) {
      await settle();
      if (clock.queue.length === 0 && h.streamer.inFlightCount === 0) break;
      clock.run();
    }
    await h.streamer.waitForIdle();
    const originIds = new Set(h.streamer.getLoadedChunkIds());
    gpu.log.length = 0;
    gpu.uploaded.clear();
    gpu.textures.clear();

    let resolved = false;
    const travel = h.streamer.ensureLoaded(target.x, target.z).then(() => {
      resolved = true;
    });
    // Drain only the 1-chunk-per-frame builds for the destination chunks, stopping before GPU upload runs.
    for (let i = 0; i < 40; i++) {
      await settle();
      if (h.streamer.inFlightCount === 0) break;
      clock.run();
    }
    await h.streamer.waitForIdle();
    await settle();
    // Under R4 every newly loaded chunk (both far destination and newly loaded intermediate chunks) uploads in slices.
    const hidden = h.streamer.getLoadedChunkIds().filter((id) => !originIds.has(id));
    expect(hidden.length).toBeGreaterThan(1);
    return { h, gpu, clock, travel, hidden, isResolved: () => resolved };
  }

  it('uploads exactly the hidden chunks over several frames before ensureLoaded resolves', async () => {
    const t = await travelling();
    expect(t.isResolved()).toBe(false);
    expect(t.gpu.log).toEqual([]);

    let count = 0;
    while (t.clock.queue.length > 0) {
      t.clock.run();
      count++;
      await settle();
      if (t.gpu.uploaded.size < t.hidden.length) expect(t.isResolved()).toBe(false);
    }
    await t.travel;
    expect([...t.gpu.uploaded].sort()).toEqual(t.hidden);
    expect(count).toBeGreaterThanOrEqual(t.hidden.length);
    expect(t.gpu.textures.size).toBeGreaterThanOrEqual(t.hidden.length);
    t.h.dispose();
  });

  it('does not hang fast travel when preparation throws', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const t = await travelling(true);
      while (t.clock.queue.length > 0) t.clock.run();
      await t.travel;
      expect(t.isResolved()).toBe(true);
      t.h.dispose();
    } finally {
      console.warn = warn;
    }
  });

  it('shows immediate ground under car without waiting and clears preparation on dispose', async () => {
    const t = await travelling();
    // Moving directly onto target must immediately reveal the chunk under the car so ground is never missing.
    t.h.streamer.update(target.x, target.z);
    const underCarId = t.hidden.find((id) => distanceFrom(id, target) === 0)!;
    expect(underCarId).toBeDefined();
    expect(t.h.streamer.root.getObjectByName(underCarId)?.visible).toBe(true);
    while (t.clock.queue.length > 0) t.clock.run();
    await t.travel;
    // The chunk directly under the car did not wait on sliced GPU upload.
    expect(t.gpu.uploaded.has(underCarId)).toBe(false);
    t.h.dispose();

    const second = await travelling();
    second.h.dispose();
    await second.travel;
    while (second.clock.queue.length > 0) second.clock.run();
    expect(second.gpu.log).toEqual([]);
  });

  it('R4: builds at most one chunk per frame and keeps new driving chunks invisible until sliced upload finishes', async () => {
    const gpu = makePreparer();
    const clock = frames();
    const h = makeHarness({ profile: 'desktop', preparer: gpu.preparer, nextFrame: clock.nextFrame });

    // Start at spawn (-145, -66): multiple chunks within loadRadiusM=350m finish fetching together.
    h.streamer.update(-145, -66);
    await settle();

    // Only chunks directly under/beside the car (<= 40m) may build immediately; distant chunks wait in buildQueue.
    const immediateLoaded = h.streamer.loadedCount;
    expect(immediateLoaded).toBeGreaterThanOrEqual(1);
    expect(h.streamer.inFlightCount).toBeGreaterThan(0);

    // Every subsequent frame builds at most 1 chunk.
    let prevLoaded = immediateLoaded;
    let maxBuiltInOneFrame = 0;
    const newlyBuiltIds: string[] = [];
    while (h.streamer.inFlightCount > 0 && clock.queue.length > 0) {
      const beforeIds = new Set(h.streamer.getLoadedChunkIds());
      clock.run();
      await settle();
      const delta = h.streamer.loadedCount - prevLoaded;
      maxBuiltInOneFrame = Math.max(maxBuiltInOneFrame, delta);
      prevLoaded = h.streamer.loadedCount;
      for (const id of h.streamer.getLoadedChunkIds()) {
        if (!beforeIds.has(id)) {
          newlyBuiltIds.push(id);
          // A newly built chunk outside immediate ground radius stays invisible until uploaded in slices.
          expect(h.streamer.root.getObjectByName(id)?.visible, id).toBe(false);
        }
      }
    }
    expect(maxBuiltInOneFrame).toBeLessThanOrEqual(1);
    expect(newlyBuiltIds.length).toBeGreaterThan(0);

    // Drain sliced GPU upload; once uploaded, those driving chunks become visible.
    while (clock.queue.length > 0) {
      clock.run();
      await settle();
    }
    for (const id of newlyBuiltIds) {
      expect(gpu.uploaded.has(id), id).toBe(true);
      expect(h.streamer.root.getObjectByName(id)?.visible, id).toBe(true);
    }
    h.dispose();
  });
});

describe('R8: a layer that fails to mount backs off exponentially instead of retrying every second', () => {
  it('makes 6 requests over 60 simulated seconds when a layer always throws on mount', async () => {
    const h = makeHarness({ chunks: nwzOnly });
    h.streamer.addLayer({
      id: 'broken-layer',
      mount() {
        throw new Error('layer mount boom');
      },
      setStride() {},
      unmount() {},
      dispose() {},
    });

    for (let t = 0; t <= 60_000; t += 1_000) {
      h.clock.ms = t;
      await h.frame(NWZ.x, NWZ.z);
    }

    // Attempts at t=0, 1s, 3s, 7s, 15s, 31s -> 6 total (next retry at 61s).
    expect(h.calls.get('c_2030_21596')).toBe(6);
    expect(h.streamer.failedCount).toBe(1);
    expect(h.streamer.loadedCount).toBe(0);
    h.dispose();
  });
});

describe('R10: building geometries are disposed when a chunk unloads', () => {
  it('calls dispose() on every roof and wall geometry of an unloaded chunk', async () => {
    const h = makeHarness({ chunks: nwzOnly });
    await h.streamer.ensureLoaded(NWZ.x, NWZ.z);

    const buildingMeshes = h.streamer.occluders() as THREE.Mesh[];
    expect(buildingMeshes.length).toBeGreaterThan(1);

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const trackedGeos = new Set<THREE.BufferGeometry>();
    for (const mesh of buildingMeshes) {
      const geo = mesh.geometry;
      trackedGeos.add(geo);
      geo.addEventListener('dispose', () => disposedGeos.add(geo));
    }
    expect(trackedGeos.size).toBeGreaterThan(1);

    // Move beyond unloadRadiusM -> chunk unloads and frees every building geometry.
    h.streamer.update(5000, 5000);
    expect(h.streamer.loadedCount).toBe(0);
    expect(disposedGeos.size).toBe(trackedGeos.size);

    h.dispose();
  });
});

describe('build error path: a layer whose mount() throws half way', () => {
  it('unmounts that layer too, so what it had created is released', async () => {
    let disposedGeometries = 0;
    const partial = new Map<string, THREE.BufferGeometry>();
    const unmounted: string[] = [];
    let broken = true;
    const layer: ChunkLayer = {
      id: 'partial',
      mount(ctx) {
        const geometry = new THREE.BufferGeometry();
        geometry.addEventListener('dispose', () => disposedGeometries++);
        partial.set(ctx.id, geometry);
        if (broken) throw new Error('mount failed');
        return new THREE.Mesh(geometry);
      },
      setStride() {},
      unmount(chunkId) {
        unmounted.push(chunkId);
        partial.get(chunkId)?.dispose();
        partial.delete(chunkId);
      },
      dispose() {},
    };
    const before = objectLayer('before');
    const h = makeHarness({ chunks: nwzOnly });
    h.streamer.addLayer(before.layer);
    h.streamer.addLayer(layer);

    await expect(h.streamer.ensureLoaded(NWZ.x, NWZ.z)).rejects.toThrow(/mount failed/);
    expect(unmounted).toEqual(['c_2030_21596']);
    expect(partial.size).toBe(0);
    expect(disposedGeometries).toBe(1);
    expect(before.objects.size).toBe(0);
    expect(h.streamer.root.getObjectByName('before:c_2030_21596')).toBeUndefined();
    expect(h.streamer.root.getObjectByName('c_2030_21596')).toBeUndefined();
    expect(h.streamer.root.getObjectByName('c_2030_21596_layers')).toBeUndefined();

    broken = false;
    await h.streamer.ensureLoaded(NWZ.x, NWZ.z);
    expect(h.streamer.getLoadedChunkIds()).toEqual(['c_2030_21596']);
    expect(disposedGeometries).toBe(1);
    h.dispose();
  });
});

describe('passages that reach past the chunk owning the building', () => {
  it('take their clearance from the ground under them, not from the chunk edge', async () => {
    const campus = campusFixture();
    const terrains = decodeHeightsPack(
      campus.heights,
      campus.manifest.heightsPack!,
      campus.manifest.chunks,
    );
    const owner = campus.manifest.chunks.find((c) => c.id === 'c_2029_21594')!;
    const [wx, , wz] = owner.worldPosition;
    // A building 75 m north of its chunk, with a road along x through it.
    const roadZ = -60;
    const streamer = new ChunkStreamer({
      manifestUrl: '/world/campus/manifest.json',
      manifest: { ...campus.manifest, chunks: campus.manifest.chunks },
      route: {
        ...campus.route,
        passThrough: [
          {
            buildingId: 'NORTH',
            assumedClearanceM: 4,
            corridorHalfWidthM: 4,
            centerline: [
              [wx, wz + roadZ],
              [wx + 250, wz + roadZ],
            ],
          },
        ],
      },
      texturesManifest,
      facadeLib: makeFakeFacadeLib(),
      profile: 'mobile',
      maxAnisotropy: 2,
      preloadedTerrains: terrains,
      loadChunkDataFn: async (_url, chunk) => ({
        terrainHeights: terrains.get(chunk.id)!,
        buildings: {
          schema: 'campus-tile/0.2',
          chunk: chunk.id,
          buildings: chunk.id === owner.id ? [boxBuilding('NORTH', 40, -75, 70, -45, 0, 90)] : [],
        },
        bytesLoaded: 0,
      }),
      loadTextureFn: async () => ({ texture: new THREE.Texture(), gpuBytes: 1 }),
    });
    await streamer.ensureLoaded(wx + 55, wz + roadZ);

    const ceiling: number[] = [];
    for (const mesh of streamer.occluders() as THREE.Mesh[]) {
      const pos = mesh.geometry.getAttribute('position');
      const normal = mesh.geometry.getAttribute('normal');
      for (let i = 0; i < pos.count; i++) {
        if (normal.getY(i) < -0.99) {
          const under = campusHeight(wx + pos.getX(i), wz + pos.getZ(i));
          ceiling.push(pos.getY(i) - under);
        }
      }
    }
    expect(ceiling.length).toBeGreaterThan(0);
    for (const clearance of ceiling) expect(clearance).toBeCloseTo(4, 1);
    streamer.disposeAll();
  });
});

describe('campus-tile/0.2 and replacements in the streamer', () => {
  it('accepts a 0.2 manifest and leaves replaced LoD2 buildings out of the chunk', async () => {
    expect(validateManifest({ ...manifest, schema: 'campus-tile/0.2' }).schema).toBe('campus-tile/0.2');
    const ids = loadLocalPayload('c_2030_21596').buildings.buildings.map((b) => b.id);
    const vertices = async (chunk: PilotManifest['chunks'][number]) => {
      const h = makeHarness({ chunks: [chunk] });
      let kept:ReadonlySet<string>|undefined;
      h.streamer.addLayer({id:'lod2-host-test',mount(ctx){kept=ctx.keptLod2Ids;return null;},setStride(){},unmount(){},dispose(){}});
      await h.streamer.ensureLoaded(NWZ.x, NWZ.z);
      expect(kept).toEqual(new Set(chunk.replacements?.length?[]:ids));
      const count = h.streamer
        .occluders()
        .reduce((n, m) => n + (m as THREE.Mesh).geometry.getAttribute('position').count, 0);
      h.dispose();
      return count;
    };
    const ref = {
      id: 'nwz-glb',
      hideLod2Ids: ids,
      worldPosition: [0, 0, 0] as [number, number, number],
      rotationYRad: 0,
      detailedGlb: 'a.glb',
      distantGlb: 'b.glb',
      switchDistanceM: 80,
    };
    expect(await vertices(nwzOnly[0])).toBeGreaterThan(0);
    expect(await vertices({ ...nwzOnly[0], replacements: [ref] })).toBe(0);
  });
});

describe('Road layer CPU preparation is atomic and abortable',()=>{
  it('keeps visible coarse terrain while pending, runs one step per frame, commits then cancels on exit',async()=>{
    const chunk=manifest.chunks.find(c=>c.id==='c_2030_21596')!, id=chunk.id;
    const facade=makeFakeFacadeLib(),frames:Array<()=>void>=[], events:string[]=[];
    const streamer=new ChunkStreamer({manifestUrl:'/world/pilot/manifest.json',manifest:{...manifest,chunks:[chunk]},route,texturesManifest,facadeLib:facade,profile:'mobile',maxAnisotropy:2,loadChunkDataFn:async(_url,c)=>loadLocalPayload(c.id),loadTextureFn:async()=>({texture:new THREE.Texture(),gpuBytes:64}),nextFrame:fn=>void frames.push(fn)});
    let serial=0;
    const layer:ChunkLayer={
      id:'sliced-test',
      mount(ctx){events.push('mount:'+ctx.stride);return new THREE.Group()},
      setStride(ctx){events.push('stride:'+ctx.stride)},
      prepareStride(){const n=++serial;let i=0;return{step(){events.push('step:'+n+':'+(++i));return {done:i===3,work:32}},commit(){events.push('commit:'+n)},cancel(){events.push('cancel:'+n)}}},
      unmount(){events.push('unmount')},dispose(){},
    };
    streamer.addLayer(layer);streamer.update(-375,-125);
    for(let i=0;i<50&&!streamer.getLoadedChunkIds().includes(id);i++){
      await new Promise(r=>setTimeout(r,5)); if(!streamer.getLoadedChunkIds().includes(id))frames.shift()?.();
    }
    expect(streamer.getLoadedChunkIds()).toContain(id);expect(events).toEqual(['mount:4']);expect(strideOf(streamer,id)).toBe(4);
    expect(drawn(streamer.root.getObjectByName(id))).toBe(true);
    // Driving (no arrival wait) keeps one small road preparation step per frame.
    for(let i=1;i<=3;i++){
      const count=events.length;frames.shift()?.();
      expect(events.length).toBe(count+1);expect(events.at(-1)).toBe('step:1:'+i);
      expect(strideOf(streamer,id)).toBe(4);expect(drawn(streamer.root.getObjectByName(id))).toBe(true);
    }
    frames.shift()?.();expect(strideOf(streamer,id)).toBe(4); // prepared terrain, no swap yet
    frames.shift()?.();
    expect(strideOf(streamer,id)).toBe(1);expect(events.slice(-2)).toEqual(['commit:1','stride:1']);
    streamer.update(-625,-125);expect(strideOf(streamer,id)).toBe(4);
    streamer.update(-375,-125);frames.shift()?.();expect(events.at(-1)).toBe('step:2:1');expect(strideOf(streamer,id)).toBe(4);
    streamer.update(5000,5000);expect(events.slice(-2)).toEqual(['cancel:2','unmount']);
    while(frames.length)frames.shift()?.();expect(events.includes('commit:2')).toBe(false);
    streamer.disposeAll();facade.dispose();
  });
  it('restores the original visible geometry and layer stride after a failed promotion',async()=>{
    const chunk=manifest.chunks.find(c=>c.id==='c_2030_21596')!, id=chunk.id;
    const facade=makeFakeFacadeLib(),frames:Array<()=>void>=[], events:string[]=[];
    const streamer=new ChunkStreamer({manifestUrl:'/world/pilot/manifest.json',manifest:{...manifest,chunks:[chunk]},route,texturesManifest,facadeLib:facade,profile:'mobile',maxAnisotropy:2,loadChunkDataFn:async(_url,c)=>loadLocalPayload(c.id),loadTextureFn:async()=>({texture:new THREE.Texture(),gpuBytes:64}),nextFrame:fn=>void frames.push(fn)});
    let stride=4;
    streamer.addLayer({id:'failed-road',mount(){return new THREE.Group()},setStride(ctx){stride=ctx.stride;events.push('restore:'+stride)},prepareStride(){return{step(){return{done:true,work:1}},commit(){stride=1;throw Error('injected road commit failure')},cancel(){events.push('cancel')}}},unmount(){},dispose(){}});
    streamer.update(-375,-125);
    for(let i=0;i<50&&!streamer.getLoadedChunkIds().includes(id);i++){
      await new Promise(r=>setTimeout(r,5));if(!streamer.getLoadedChunkIds().includes(id))frames.shift()?.();
    }
    const mesh=streamer.root.getObjectByName(id+'_terrain') as THREE.Mesh;
    const original=mesh.geometry;let disposed=false;original.addEventListener('dispose',()=>{disposed=true});
    frames.shift()?.();frames.shift()?.();frames.shift()?.();
    expect(strideOf(streamer,id)).toBe(4);expect(stride).toBe(4);expect(mesh.geometry).toBe(original);expect(disposed).toBe(false);expect(drawn(mesh)).toBe(true);expect(events).toEqual(['restore:4','cancel']);
    streamer.disposeAll();facade.dispose();
  });

  it('uses the faster scheduler only for bounded CPU slices, never terrain, uploads or commit',async()=>{
    const chunk=manifest.chunks.find(c=>c.id==='c_2030_21596')!, id=chunk.id;
    const facade=makeFakeFacadeLib(),normal:Array<()=>void>=[],cpu:Array<()=>void>=[],events:string[]=[];
    const gpu:GpuPreparer={uploadTexture(){events.push('texture')},uploadObjects(objects){expect(objects).toHaveLength(1);events.push('upload')},dispose(){}};
    const streamer=new ChunkStreamer({manifestUrl:'/world/pilot/manifest.json',manifest:{...manifest,chunks:[chunk]},route,texturesManifest,facadeLib:facade,profile:'mobile',maxAnisotropy:2,loadChunkDataFn:async(_url,c)=>loadLocalPayload(c.id),loadTextureFn:async()=>({texture:new THREE.Texture(),gpuBytes:64}),preparer:gpu,nextFrame:fn=>void normal.push(fn),nextRoadCpuFrame:fn=>void cpu.push(fn)});
    let steps=0;
    streamer.addLayer({id:'sliced-test',mount(){return new THREE.Group()},setStride(){},prepareStride(){return{step(){events.push('cpu');return{done:++steps===2,work:32}},uploadObjects(){return [new THREE.Group(),new THREE.Group()]},commit(){events.push('commit')},cancel(){events.push('cancel')}}},unmount(){},dispose(){}});
    streamer.update(-375,-125);
    for(let i=0;i<50&&!streamer.getLoadedChunkIds().includes(id);i++){
      await new Promise(r=>setTimeout(r,5));if(!streamer.getLoadedChunkIds().includes(id))normal.shift()?.();
    }
    expect(strideOf(streamer,id)).toBe(4);expect(cpu).toHaveLength(1);expect(normal).toHaveLength(0);
    cpu.shift()?.();expect(events).toEqual(['cpu']);expect(cpu).toHaveLength(1);
    cpu.shift()?.();expect(events).toEqual(['cpu','cpu']);expect(cpu).toHaveLength(0);expect(normal).toHaveLength(1);
    normal.shift()?.();expect(events).toEqual(['cpu','cpu']); // detached terrain preparation
    for(let i=1;i<=3;i++){
      normal.shift()?.();expect(cpu).toHaveLength(0);expect(events.filter(e=>e==='upload')).toHaveLength(i);expect(strideOf(streamer,id)).toBe(4);
    }
    normal.shift()?.();expect(events.at(-1)).toBe('commit');expect(strideOf(streamer,id)).toBe(1);
    streamer.disposeAll();facade.dispose();
  });

});

describe('Start and arrival wait bounds', () => {
  const settleTurn = () => new Promise<void>((r) => setTimeout(r, 0));

  async function drainFrames(queue: Array<() => void>, isDone: () => boolean, maxFrames: number) {
    let frames = 0;
    while (!isDone() && frames < maxFrames) {
      await settleTurn();
      const next = queue.shift();
      if (next) {
        next();
        frames++;
      } else {
        await new Promise<void>((r) => setTimeout(r, 1));
      }
    }
    return frames;
  }

  it('finishes near-radius road slices in far fewer frames while the start waits', async () => {
    const roads = parseCampusRoadsAsset(JSON.parse(fs.readFileSync(path.resolve('assets/world/roads.json'), 'utf8')));
    const roadLayer = createRoadLayer(roads, createFlatHeightSampler());
    const queue: Array<() => void> = [];
    const h = makeHarness({ profile: 'desktop', nextFrame: (cb) => void queue.push(cb) });
    h.streamer.addLayer(roadLayer);
    let resolved = false;
    let failure: unknown;
    const ready = h.streamer.ensureLoaded(-145, -66).then(() => { resolved = true; }, (err) => { failure = err; });
    try {
      const frames = await drainFrames(queue, () => resolved, 600);
      expect(failure).toBeUndefined();
      expect(resolved, `frames ${frames}`).toBe(true);
      expect(frames, `frames ${frames}`).toBeLessThan(80);
      expect(h.streamer.isReady(-145, -66)).toBe(true);
    } finally {
      h.dispose();
    }
    await ready.catch(() => {});
  });

  it('keeps a required 249 m tile resident when detail scale shrinks during an arrival', async () => {
    const queue: Array<() => void> = [];
    const h = makeHarness({ profile: 'desktop', nextFrame: (cb) => void queue.push(cb) });
    let resolved = false;
    let failure: unknown;
    const ready = h.streamer.ensureLoaded(-249, -249).then(() => { resolved = true; }, (err) => { failure = err; });
    // Shrinks unload radius to 248 m while the pin's near radius stays 250 m.
    h.streamer.setViewDistanceScale(0.55);
    try {
      const frames = await drainFrames(queue, () => resolved, 400);
      expect(failure).toBeUndefined();
      expect(resolved, `frames ${frames}`).toBe(true);
      expect(h.calls.get('c_2032_21596')).toBe(1);
      expect(h.calls.get('c_2031_21595')).toBe(1);
      expect(h.streamer.getLoadedChunkIds()).toContain('c_2032_21596');
    } finally {
      h.dispose();
    }
    await ready.catch(() => {});
  });

  it('cancels an arrival, releases its pin and accepts a new trip at once', async () => {
    const chunkA = manifest.chunks.find((c) => c.id === 'c_2029_21596')!;
    const chunkB = manifest.chunks.find((c) => c.id === 'c_2032_21596')!;
    const pendingA = createDeferred<LoadedChunkPayload>();
    const queue: Array<() => void> = [];
    const h = makeHarness({
      chunks: [chunkA, chunkB],
      load: (id) => id === chunkA.id ? pendingA.promise : Promise.resolve(loadLocalPayload(id)),
      nextFrame: (cb) => void queue.push(cb),
      ensureTimeoutMs: 60_000,
    });
    const abort = new AbortController();
    const first = h.streamer.ensureLoaded(-625, -125, abort.signal);
    await settleTurn();
    expect(h.calls.get(chunkA.id)).toBe(1);
    abort.abort();
    await expect(first).rejects.toThrow(/Arrival cancelled/);
    await settleTurn();
    expect(h.streamer.inFlightCount).toBe(0);
    let resolved = false;
    const second = h.streamer.ensureLoaded(125, -125).then(() => { resolved = true; });
    try {
      await drainFrames(queue, () => resolved, 200);
      expect(resolved).toBe(true);
      expect(h.streamer.getLoadedChunkIds()).toContain(chunkB.id);
      expect(h.calls.get(chunkA.id)).toBe(1);
    } finally {
      h.dispose();
    }
    await second.catch(() => {});
    pendingA.resolve(loadLocalPayload(chunkA.id));
  });

  it('bounds a hung arrival with an error instead of waiting forever', async () => {
    const h = makeHarness({
      chunks: nwzOnly,
      load: () => new Promise<LoadedChunkPayload>(() => {}),
      nextFrame: () => {},
      ensureTimeoutMs: 20,
    });
    try {
      await expect(h.streamer.ensureLoaded(NWZ.x, NWZ.z)).rejects.toThrow(/timed out after 20 ms/);
      expect(h.streamer.inFlightCount).toBe(0);
    } finally {
      h.dispose();
    }
  });
});
