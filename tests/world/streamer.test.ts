import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { ChunkContext, ChunkLayer, QualityProfile } from '../../src/contracts/app.ts';
import {
  ChunkStreamer,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  budgetForProfile,
  distanceToChunkXZ,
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

/** A desktop or mobile streamer over the real manifest with a scripted loader. */
function makeHarness(
  options: {
    profile?: QualityProfile;
    chunks?: PilotManifest['chunks'];
    load?: (id: string) => Promise<LoadedChunkPayload>;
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
