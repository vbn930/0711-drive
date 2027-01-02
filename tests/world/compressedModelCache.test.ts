import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import rawBuildings from '../../assets/world/buildings/buildings.json';
import { buildingInteractionPoints, parseBuildingsData, toWorldXZ } from '../../src/buildings3d/data.ts';
import { createBuildingLayer } from '../../src/buildings3d/layer.ts';
import { createSharedMaterials } from '../../src/buildings3d/materials.ts';
import { createSessionAssetCache } from '../../src/world3d/sessionAssetCache.ts';

// @ts-expect-error Vite world asset plugin is plain Node ESM without a .d.ts file.
import * as worldAssetsModule from '../../scripts/vite-world-assets.mjs';

const DIR = path.resolve('assets/world/buildings');
const BASE = 'http://game.test/buildings/';
const fsExtra = fs as unknown as {
  statSync(file: string): { size: number };
  mkdirSync(dir: string, options?: { recursive?: boolean }): void;
};
const writeBytes = fs.writeFileSync as unknown as (file: string, bytes: Uint8Array) => void;
const data = parseBuildingsData(rawBuildings);
const informatik = data.buildings.find((b) => b.id === 'informatik')!;

function meshStats(root: THREE.Object3D): { meshes: number; triangles: number } {
  let meshes = 0;
  let triangles = 0;
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    meshes++;
    const index = o.geometry.getIndex();
    const total = index?.count ?? o.geometry.getAttribute('position').count;
    triangles += Math.floor(total / 3);
  });
  return { meshes, triangles };
}

describe('compressed building model cache', () => {
  it('keeps a compressed GLB in the session cache and unpacks it again after remounting', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const requests: string[] = [];
    const transport = async (url: string) => {
      const file = url.slice(BASE.length);
      requests.push(file);
      return new Response(new Uint8Array(fs.readFileSync(path.join(DIR, file))));
    };
    const cache = createSessionAssetCache(transport);
    const loadImage = async () => ({ width: 512, height: 512 }) as unknown as TexImageSource;
    const dataUrl = `${BASE}buildings.json`;
    const materials = createSharedMaterials({ data, dataUrl, profile: 'desktop', maxAnisotropy: 1, loadImage });
    const layer = createBuildingLayer({
      data: { ...data, buildings: [informatik] },
      dataUrl, materials, profile: 'desktop', maxAnisotropy: 1, chunkSize: 250,
      fetchImpl: cache.fetch, loadImage, onShown: () => {},
      now: () => 0, nextFrame: (callback) => void setTimeout(callback, 0),
    });
    const chunk = { id: informatik.chunk, originX: -250, originZ: -250, size: 250, stride: 1 as const };
    const terrainMaterial = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
    layer.chunkBuilt({
      meta: { id: chunk.id, worldPosition: [-250, 0, -250], roofTexture: { boundsLocal: [0, 0, 250, 250] } } as never,
      terrainMaterial, roofTexture: new THREE.Texture(),
    });
    const idle = () => vi.waitFor(() => expect(layer.pending).toBe(0), { timeout: 5000 });
    try {
      let root = layer.mount(chunk) as THREE.Group;
      layer.updateView(...informatikFarView());
      await idle();
      const compressedBytes = fsExtra.statSync(path.join(DIR, informatik.distantGlb)).size;
      expect(requests).toEqual([informatik.distantGlb]);
      expect(cache.sizeBytes).toBe(compressedBytes);
      expect(layer.shownLevels().informatik).toBe('far');
      const first = meshStats(root);
      expect(first.meshes).toBeGreaterThan(0);
      expect(first.triangles).toBeGreaterThan(0);

      layer.unmount(chunk.id);
      expect(cache.sizeBytes).toBe(compressedBytes);
      root = layer.mount(chunk) as THREE.Group;
      layer.updateView(...informatikFarView());
      await idle();
      expect(requests).toEqual([informatik.distantGlb]);
      expect(cache.sizeBytes).toBe(compressedBytes);
      expect(layer.shownLevels().informatik).toBe('far');
      expect(meshStats(root)).toEqual(first);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      layer.dispose();
      materials.dispose();
      cache.dispose();
      warn.mockRestore();
    }
  });
});

function informatikFarView(): [number, number] {
  const outline = buildingInteractionPoints(informatik);
  const maxX = Math.max(...outline.map((p) => p[0]));
  const midZ = (Math.min(...outline.map((p) => p[1])) + Math.max(...outline.map((p) => p[1]))) / 2;
  return toWorldXZ(informatik, maxX + 400, midZ);
}

type Middleware = (req: { url: string; method: string; headers: Record<string, string> }, res: CaptureResponse, next: () => void) => void;
type WorldAssetsPlugin = {
  configResolved(config: { root: string; build: { outDir: string } }): void;
  configureServer(server: { middlewares: { use(fn: Middleware): void } }): void;
  configurePreviewServer(server: { middlewares: { use(fn: Middleware): void } }): void;
};
const { worldAssetsPlugin } = worldAssetsModule as { worldAssetsPlugin(mounts?: unknown): WorldAssetsPlugin };

type Listener = (...args: unknown[]) => void;

function bytesOf(chunk: unknown): Uint8Array {
  if (typeof chunk === 'string') return new TextEncoder().encode(chunk);
  const array = chunk as ArrayLike<number> | null;
  if (array && typeof array.length === 'number') return Uint8Array.from(array);
  return new Uint8Array();
}

/** Minimal response writable: enough for stream.pipe() and sendWorldFile(). */
class CaptureResponse {
  statusCode = 0;
  readonly headers: Record<string, string | number> = {};
  private readonly chunks: Uint8Array[] = [];
  private readonly listeners = new Map<string, Set<Listener>>();
  setHeader(name: string, value: string | number): this { this.headers[name.toLowerCase()] = value; return this; }
  getHeader(name: string): string | number | undefined { return this.headers[name.toLowerCase()]; }
  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }
  once(event: string, listener: Listener): this {
    const wrap: Listener = (...args) => { this.removeListener(event, wrap); listener(...args); };
    return this.on(event, wrap);
  }
  removeListener(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  listenerCount(event: string): number { return this.listeners.get(event)?.size ?? 0; }
  emit(event: string, ...args: unknown[]): boolean {
    const set = this.listeners.get(event);
    if (!set?.size) return false;
    for (const listener of [...set]) listener(...args);
    return true;
  }
  write(chunk: unknown, encoding?: unknown, callback?: unknown): boolean {
    this.chunks.push(bytesOf(chunk));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  }
  end(chunk?: unknown, encoding?: unknown, callback?: unknown): this {
    if (chunk !== undefined && typeof chunk !== 'function') this.chunks.push(bytesOf(chunk));
    const done = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    this.emit('finish');
    this.emit('close');
    return this;
  }
  body(): Uint8Array {
    const out = new Uint8Array(this.chunks.reduce((n, chunk) => n + chunk.length, 0));
    let offset = 0;
    for (const chunk of this.chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
  }
}

async function serve(plugin: WorldAssetsPlugin, mode: 'dev' | 'preview', url: string): Promise<CaptureResponse> {
  let middleware: Middleware | undefined;
  const server = { middlewares: { use(fn: Middleware) { middleware = fn; } } };
  if (mode === 'dev') plugin.configureServer(server);
  else plugin.configurePreviewServer(server);
  if (!middleware) throw new Error(`no ${mode} middleware registered`);
  const res = new CaptureResponse();
  let nextCalled = false;
  const finished = new Promise<void>((resolve) => { res.on('finish', () => resolve()); });
  middleware({ url, method: 'GET', headers: { 'accept-encoding': 'gzip' } }, res, () => { nextCalled = true; });
  if (!nextCalled) await finished;
  expect(nextCalled).toBe(false);
  return res;
}

describe('precompressed model serving', () => {
  it('serves model .glb.gz files byte-for-byte in dev and preview without Content-Encoding', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '0711-world-assets-'));
    try {
      const source = path.join(root, 'assets', 'world', 'model.glb.gz');
      const preview = path.join(root, 'dist', 'world', 'model.glb.gz');
      fsExtra.mkdirSync(path.dirname(source), { recursive: true });
      fsExtra.mkdirSync(path.dirname(preview), { recursive: true });
      const bytes = fs.readFileSync(path.join(DIR, informatik.distantGlb));
      writeBytes(source, bytes);
      writeBytes(preview, bytes);

      for (const mode of ['dev', 'preview'] as const) {
        const plugin = worldAssetsPlugin([{ urlPrefix: 'world', sourceRel: 'assets/world' }]);
        plugin.configResolved({ root, build: { outDir: 'dist' } });
        const res = await serve(plugin, mode, '/world/model.glb.gz');
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('application/gzip');
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(res.headers['content-length']).toBe(String(bytes.length));
        expect(Array.from(res.body())).toEqual(Array.from(bytes));
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps gzip wire encoding for packed terrain .bin in preview', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '0711-world-assets-'));
    try {
      const preview = path.join(root, 'dist', 'world', 'terrain.bin');
      fsExtra.mkdirSync(path.dirname(preview), { recursive: true });
      const raw = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      writeBytes(preview, raw);
      const plugin = worldAssetsPlugin([{ urlPrefix: 'world', sourceRel: 'assets/world' }]);
      plugin.configResolved({ root, build: { outDir: 'dist' } });
      const res = await serve(plugin, 'preview', '/world/terrain.bin');
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(res.body()[0]).toBe(0x1f);
      expect(res.body()[1]).toBe(0x8b);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
