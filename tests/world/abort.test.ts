import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ChunkStreamer,
  createChunkOrthoTexture,
  loadChunkData,
  type FetchLike,
  type ImageLoadIO,
} from '../../src/world3d/index.ts';
import { manifest, route, texturesManifest } from './fixtures.ts';

const chunk = manifest.chunks.find((c) => c.id === 'c_2030_21596')!;

/** A fetch that answers only by rejecting when its signal aborts. */
function hangingFetch() {
  const calls: Array<{ url: string; signal?: AbortSignal | null }> = [];
  const fetchImpl: FetchLike = (url, init) => {
    calls.push({ url, signal: init?.signal });
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    });
  };
  return { calls, fetchImpl };
}

/** An image element whose load is finished by the test. */
function fakeImageIO(fetchImpl: FetchLike) {
  const images: Array<HTMLImageElement & { srcLog: string[] }> = [];
  const revoked: string[] = [];
  const io: ImageLoadIO = {
    fetchImpl,
    createImage() {
      const srcLog: string[] = [];
      const image = {
        width: 512,
        height: 512,
        onload: null,
        onerror: null,
        srcLog,
        set src(value: string) {
          srcLog.push(value);
        },
        decode: async () => {},
      } as unknown as HTMLImageElement & { srcLog: string[] };
      images.push(image);
      return image;
    },
    createObjectURL: () => 'blob:test',
    revokeObjectURL: (url) => void revoked.push(url),
  };
  return { io, images, revoked };
}

const ok: FetchLike = async () => new Response('bytes');
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
const load = (io: ImageLoadIO, signal?: AbortSignal) =>
  createChunkOrthoTexture('/ortho.jpg', 'desktop', 8, signal, io);

describe('abort wiring through loader.ts', () => {
  it('passes the signal to both chunk requests, so aborting cancels them', async () => {
    const { calls, fetchImpl } = hangingFetch();
    const controller = new AbortController();
    const pending = loadChunkData('/world/pilot/manifest.json', chunk, fetchImpl, controller.signal);
    expect(calls.map((c) => c.signal)).toEqual([controller.signal, controller.signal]);
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
  });

  it('a timed-out chunk aborts the buildings request the streamer started', async () => {
    const { calls, fetchImpl } = hangingFetch();
    const streamer = new ChunkStreamer({
      manifestUrl: '/world/pilot/manifest.json',
      manifest: { ...manifest, chunks: [chunk] },
      route,
      texturesManifest,
      facadeLib: { materials: new Map(), estimatedGpuBytes: 0, setLight() {}, dispose() {} },
      profile: 'mobile',
      maxAnisotropy: 2,
      requestTimeoutMs: 20,
      fetchImpl,
      preloadedTerrains: new Map([[chunk.id, new Float32Array(101 * 101)]]),
      loadTextureFn: async () => ({ texture: new THREE.Texture(), gpuBytes: 1 }),
    });
    await expect(streamer.ensureLoaded(-375, -125)).rejects.toThrow(/timed out/);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('buildings.json');
    expect(calls[0].signal?.aborted).toBe(true);
    streamer.disposeAll();
  });
});

describe('abortable chunk textures (materials.ts)', () => {
  it('builds a texture from the fetched bytes and releases the object URL', async () => {
    const t = fakeImageIO(ok);
    const pending = load(t.io, new AbortController().signal);
    await tick();
    t.images[0].onload!(new Event('load'));
    const { texture, gpuBytes } = await pending;
    expect(texture.image).toBe(t.images[0]);
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(texture.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(texture.anisotropy).toBe(4);
    expect(gpuBytes).toBe(Math.round(512 * 512 * 4 * (4 / 3)));
    expect(t.revoked).toEqual(['blob:test']);
  });

  it('aborting during the download cancels the request', async () => {
    const { calls, fetchImpl } = hangingFetch();
    const t = fakeImageIO(fetchImpl);
    const controller = new AbortController();
    const pending = load(t.io, controller.signal);
    expect(calls[0].signal).toBe(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(t.images).toHaveLength(0);
  });

  it('aborting during the decode drops the image; a late load is ignored', async () => {
    const t = fakeImageIO(ok);
    const controller = new AbortController();
    const pending = load(t.io, controller.signal);
    await tick();
    const image = t.images[0];
    const onload = image.onload!;
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(image.srcLog).toEqual(['blob:test', '']);
    expect(image.onload).toBeNull();
    onload.call(image, new Event('load'));
    expect(t.revoked).toEqual(['blob:test']);
  });

  it('requests nothing for an aborted signal, and reports HTTP errors', async () => {
    const { calls, fetchImpl } = hangingFetch();
    const controller = new AbortController();
    controller.abort();
    await expect(load(fakeImageIO(fetchImpl).io, controller.signal)).rejects.toThrow(/abort/i);
    expect(calls).toHaveLength(0);

    const missing = fakeImageIO(async () => new Response('', { status: 404 }));
    await expect(load(missing.io)).rejects.toThrow(/HTTP 404 loading \/ortho.jpg/);
  });
});
