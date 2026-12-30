import { describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../../src/world3d/loader.ts';
import { createSessionAssetCache, SESSION_ASSET_CACHE_BYTES } from '../../src/world3d/sessionAssetCache.ts';

const MiB = 1024 * 1024;
const A = 'https://world.test/a';
const B = 'https://world.test/b';
const C = 'https://world.test/c';

function delayedTransport() {
  const requests: { signal: AbortSignal; respond(response: Response): void }[] = [];
  const transport = vi.fn<FetchLike>((_url, init) => new Promise(resolve => {
    requests.push({ signal: init!.signal!, respond: resolve });
  }));
  return { requests, transport };
}

describe('world session asset cache', () => {
  it('fetches on miss and serves independent, immutable copies on hit', async () => {
    const transport = vi.fn<FetchLike>(async () => new Response(new Uint8Array([42]), {
      headers: { 'Content-Type': 'image/jpeg' },
    }));
    const cache = createSessionAssetCache(transport);
    new Uint8Array(await (await cache.fetch(A)).arrayBuffer())[0] = 0;
    const hit = await cache.fetch(A);
    expect(hit.headers.get('Content-Type')).toBe('image/jpeg');
    expect(new Uint8Array(await (await hit.blob()).arrayBuffer())[0]).toBe(42);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(cache.sizeBytes).toBe(1);
  });

  it('keeps every asset of a full tour in cache so none is fetched a second time', async () => {
    const block = new Blob([new Uint8Array(MiB)]);
    const transport = vi.fn<FetchLike>(async () => new Response(block));
    const cache = createSessionAssetCache(transport);
    const tour = Array.from({ length: 23 }, (_, i) => `https://world.test/tour/chunk-${i}/ortho_512.jpg`);
    for (const url of tour) await (await cache.fetch(url)).arrayBuffer();
    for (const url of tour) {
      await (await cache.fetch(url)).arrayBuffer();
      const fetches = transport.mock.calls.filter(([called]) => called === url).length;
      expect(fetches, `${url} transferred again in a tour`).toBe(1);
    }
    expect(cache.sizeBytes).toBe(23 * MiB);
  });

  it('evicts the least recently used bytes at capacity and skips larger assets', async () => {
    const capacity = SESSION_ASSET_CACHE_BYTES;
    const block = new Blob([new Uint8Array(capacity / 2)]);
    const oversized = new Blob([block, block, 'x']);
    const transport = vi.fn<FetchLike>(async (url) => new Response(url === A + '/large' ? oversized : block));
    const cache = createSessionAssetCache(transport);
    await cache.fetch(A);
    await cache.fetch(B);
    expect(cache.sizeBytes).toBe(capacity);
    await cache.fetch(A);
    await cache.fetch(C);
    await cache.fetch(A + '/large');
    await cache.fetch(A);
    await cache.fetch(C);
    await cache.fetch(B);
    expect(transport.mock.calls.map(([url]) => url)).toEqual([A, B, C, A + '/large', B]);
    expect(cache.sizeBytes).toBe(capacity);
    expect(cache.distinctBytes).toBe(capacity + capacity / 2);
    expect(cache.assetSizes().map(({ url }) => url)).toEqual([A, B, C]);
  });

  it('retries HTTP failures, rejected fetches and interrupted response bodies', async () => {
    const transport = vi.fn<FetchLike>()
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.error(new Error('connection lost')); },
      })))
      .mockResolvedValueOnce(new Response('available'));
    const cache = createSessionAssetCache(transport);
    const missing = await cache.fetch(A);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('missing');
    await expect(cache.fetch(A)).rejects.toThrow('offline');
    await expect(cache.fetch(A)).rejects.toThrow('connection lost');
    expect(cache.sizeBytes).toBe(0);
    expect(await (await cache.fetch(A)).text()).toBe('available');
    expect(await (await cache.fetch(A)).text()).toBe('available');
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('shares in-flight bytes without letting an abort interrupt other readers', async () => {
    const { requests, transport } = delayedTransport();
    const cache = createSessionAssetCache(transport);
    const caller = new AbortController();
    const one = cache.fetch(A, { signal: caller.signal });
    const two = cache.fetch(A);
    const three = cache.fetch(A);
    await Promise.resolve();
    caller.abort();
    await expect(one).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests[0].signal.aborted).toBe(false);
    requests[0].respond(new Response('shared'));
    expect(await (await two).text()).toBe('shared');
    expect(await (await three).text()).toBe('shared');
    await expect(cache.fetch(A, { signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('abandons a download when its last reader aborts and starts a fresh request', async () => {
    const { requests, transport } = delayedTransport();
    const cache = createSessionAssetCache(transport);
    const caller = new AbortController();
    const abandoned = cache.fetch(A, { signal: caller.signal });
    await Promise.resolve();
    caller.abort();
    const retry = cache.fetch(A);
    await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].respond(new Response('stale'));
    requests[1].respond(new Response('fresh'));
    expect(await (await retry).text()).toBe('fresh');
    expect(await (await cache.fetch(A)).text()).toBe('fresh');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('disposes resident bytes and cancels pending readers without affecting another world', async () => {
    const { requests, transport } = delayedTransport();
    const cache = createSessionAssetCache(transport);
    const other = createSessionAssetCache(async () => new Response('other world'));
    const resident = cache.fetch(A);
    await Promise.resolve();
    requests[0].respond(new Response('cached'));
    await resident;
    await other.fetch(A);
    const inFlight = cache.fetch(B);
    await Promise.resolve();
    cache.dispose();
    expect(cache.sizeBytes).toBe(0);
    expect(requests[1].signal.aborted).toBe(true);
    requests[1].respond(new Response('late'));
    await expect(inFlight).rejects.toMatchObject({ name: 'AbortError' });
    await expect(cache.fetch(A)).rejects.toMatchObject({ name: 'AbortError' });
    expect(cache.sizeBytes).toBe(0);
    expect(await (await other.fetch(A)).text()).toBe('other world');
  });
});
