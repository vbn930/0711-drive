import { describe, expect, it } from 'vitest';
import {
  decodeHeightsPack,
  decodeHeightsPackI16,
  loadBootTerrains,
  sha256Hex,
  type FetchLike,
  type HeightsPackMeta,
  type ChunkManifest,
} from '../../src/world3d/index.ts';
import { campusFixture, campusHeight } from './campusFixture.ts';

describe('heights pack version binding and byte order', () => {
  it('rejects an old same-size file under a new manifest digest and one flipped bit', () => {
    const campus = campusFixture();
    const pack = campus.manifest.heightsPack!;
    const old = campus.heights.slice(0);
    const oldBytes = new Uint8Array(old);
    oldBytes[0] ^= 0x01;
    expect(() => decodeHeightsPack(old, pack, campus.manifest.chunks)).toThrow(/SHA-256 mismatch/);

    const flipped = campus.heights.slice(0);
    const flippedBytes = new Uint8Array(flipped);
    flippedBytes[flippedBytes.length - 1] ^= 0x80;
    expect(() => decodeHeightsPack(flipped, pack, campus.manifest.chunks)).toThrow(/SHA-256 mismatch/);
  });

  it('rejects a shortened file before decoding', () => {
    const campus = campusFixture();
    const pack = campus.manifest.heightsPack!;
    expect(() =>
      decodeHeightsPack(campus.heights.slice(0, campus.heights.byteLength - 2), pack, campus.manifest.chunks),
    ).toThrow(/expected .* bytes/);
  });

  it('reloads once beyond the cache on mismatch and returns the good pack', async () => {
    const campus = campusFixture();
    const pack = campus.manifest.heightsPack!;
    const corrupt = campus.heights.slice(0);
    new Uint8Array(corrupt)[17] ^= 0x04;
    const baseFetch = campus.fetchImpl;
    const requests: Array<{ url: string; cache?: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.includes('heights.bin')) {
        requests.push({ url, cache: init?.cache });
        const body = url.includes(`?v=${pack.sha256}`) ? campus.heights.slice(0) : corrupt;
        return new Response(body, { status: 200 });
      }
      return baseFetch(url, init);
    };
    const terrains = await loadBootTerrains('/world/campus/manifest.json', campus.manifest, fetchImpl);
    expect(terrains.size).toBe(campus.manifest.chunks.length);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual({ url: '/world/campus/heights.bin', cache: undefined });
    expect(requests[1].url).toBe(`/world/campus/heights.bin?v=${pack.sha256}`);
    expect(requests[1].cache).toBe('reload');
    const chunk = campus.manifest.chunks[0];
    const expected = campusHeight(chunk.worldPosition[0], chunk.worldPosition[2]);
    expect(terrains.get(chunk.id)![0]).toBeCloseTo(expected, 4);
  });

  it('reports a clear error after the retry still mismatches', async () => {
    const campus = campusFixture();
    const pack = campus.manifest.heightsPack!;
    const corrupt = campus.heights.slice(0, campus.heights.byteLength - 2);
    const baseFetch = campus.fetchImpl;
    let heightRequests = 0;
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.includes('heights.bin')) {
        heightRequests++;
        return new Response(corrupt.slice(0), { status: 200 });
      }
      return baseFetch(url, init);
    };
    await expect(
      loadBootTerrains('/world/campus/manifest.json', campus.manifest, fetchImpl),
    ).rejects.toThrow(/failed SHA-256 check after reload.*expected [0-9a-f]{64}.*first response/);
    expect(heightRequests).toBe(2);
    expect(pack.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads legacy int16 records as explicit little-endian, including signed extrema', () => {
    const bytes = new Uint8Array([0x01, 0x00, 0xff, 0xff, 0x00, 0x80, 0xff, 0x7f]);
    const pack: HeightsPackMeta = {
      file: 'heights.bin',
      encoding: 'int16-le',
      chunkCount: 1,
      gridWidth: 2,
      gridHeight: 2,
      spacing: 2.5,
      scale: 0.01,
      offset: 0,
      chunkOrder: ['c_0_0'],
      bytes: bytes.byteLength,
      sha256: sha256Hex(bytes),
    };
    const chunks = [{ id: 'c_0_0', terrain: { width: 2, height: 2, spacing: 2.5, byteOffset: 0 } }] as unknown as ChunkManifest[];
    const decoded = decodeHeightsPackI16(bytes.buffer as ArrayBuffer, pack, chunks);
    expect(Array.from(decoded.get('c_0_0')!)).toEqual([1, -1, -32768, 32767]);
  });
});
