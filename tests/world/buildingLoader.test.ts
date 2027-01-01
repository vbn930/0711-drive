import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import { parseBuildingsData, toWorldXZ } from '../../src/buildings3d/data.ts';
import { createBuildingLayer, unpack } from '../../src/buildings3d/layer.ts';
import { createSharedMaterials } from '../../src/buildings3d/materials.ts';

const data = parseBuildingsData(raw);
const entry = data.buildings.find((b) => b.id === 'informatik')!;
const DIR = path.resolve('assets/world/buildings');
const BASE = 'http://game.test/buildings/';
const modelBytes = () => new Uint8Array(fs.readFileSync(path.join(DIR, entry.distantGlb)));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hand-made building loading compatibility', () => {
  it('uses the bundled fallback on browsers without native gzip decompression', async () => {
    const expected = await unpack(new Response(modelBytes()));
    vi.stubGlobal('DecompressionStream', undefined);
    const actual = await unpack(new Response(modelBytes()));
    expect(new Uint8Array(actual).slice(0, 4)).toEqual(new Uint8Array([0x67, 0x6c, 0x54, 0x46]));
    expect(new Uint8Array(actual)).toEqual(new Uint8Array(expected));
  });

  it('passes through server-decoded data and short malformed payloads without a range error', async () => {
    const decoded = await unpack(new Response(modelBytes()));
    vi.stubGlobal('DecompressionStream', undefined);
    expect(new Uint8Array(await unpack(new Response(decoded)))).toEqual(new Uint8Array(decoded));
    expect(new Uint8Array(await unpack(new Response(new Uint8Array([1]))))).toEqual(new Uint8Array([1]));
  });

  it('times out a hung download, retries after backoff and discards a late result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const url = `${BASE}buildings.json`;
    const loadImage = async () => ({width: 512, height: 512}) as unknown as TexImageSource;
    const materials = createSharedMaterials({data, dataUrl: url, profile: 'desktop', maxAnisotropy: 1, loadImage});
    const aborts: AbortSignal[] = [];
    let completeFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { completeFirst = resolve; });
    let requests = 0;
    let now = 0;
    const shown: [string, boolean][] = [];
    const layer = createBuildingLayer({
      data, dataUrl: url, materials, profile: 'desktop', maxAnisotropy: 1, chunkSize: 250,
      fetchImpl: async (_url, init) => {
        if (init?.signal) aborts.push(init.signal);
        requests++;
        return requests === 1 ? first : new Response(modelBytes());
      },
      loadImage, onShown: (id, on) => shown.push([id, on]), now: () => now,
      nextFrame: (cb) => void setTimeout(cb, 0), requestTimeoutMs: 200,
    });
    try {
      const chunk = {id: entry.chunk, originX: -250, originZ: -250, size: 250, stride: 1 as const};
      layer.chunkBuilt({
        meta: {id: chunk.id, worldPosition: [-250, 0, -250], roofTexture: {boundsLocal: [0, 0, 250, 250]}} as never,
        terrainMaterial: new THREE.MeshStandardMaterial(), roofTexture: new THREE.Texture(),
      });
      const root = layer.mount(chunk) as THREE.Group;
      const view = toWorldXZ(entry, Math.max(...entry.colliders.outlines.flat().map((p) => p[0])) + 400, -40);
      layer.updateView(...view);
      expect(requests).toBe(1);
      expect(layer.pending).toBe(1);
      await vi.waitFor(() => expect(layer.pending).toBe(0), {timeout: 1000});
      expect(aborts[0].aborted).toBe(true);
      expect(warn).toHaveBeenCalled();
      expect(layer.shownLevels()).toEqual({informatik: null});
      now = 999;
      layer.updateView(...view);
      expect(requests).toBe(1);
      now = 1001;
      layer.updateView(...view);
      expect(requests).toBe(2);
      await vi.waitFor(() => expect(layer.pending).toBe(0), {timeout: 1000});
      expect(layer.shownLevels()).toEqual({informatik: 'far'});
      expect(shown).toEqual([['informatik', true]]);
      const accepted = root.children[0].children[0];
      expect(accepted.name).toBe('informatik:far');
      completeFirst(new Response(modelBytes()));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(root.children[0].children.map((o) => o.name)).toEqual(['informatik:far']);
      expect(root.children[0].children[0]).toBe(accepted);
      expect(layer.pending).toBe(0);
    } finally {
      layer.dispose();
    }
  });
});
