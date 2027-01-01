import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import expectations from './building-acceptance-expectations.json';
import { buildingInteractionPoints, lod2Group, modelGroup, parseBuildingsData, toWorldXZ, type BuildingEntry } from '../../src/buildings3d/data.ts';
import { NEAR_DROP_MARGIN_M, NEAR_FETCH_MARGIN_M, SWITCH_HYSTERESIS } from '../../src/buildings3d/layer.ts';
import { createCollisionWorld } from '../../src/physics/index.ts';
import { createWorldRuntimeWithExtras, type FetchLike, type PilotManifest } from '../../src/world3d/index.ts';

const data = parseBuildingsData(raw);
const manifest = JSON.parse(fs.readFileSync('assets/world/campus/manifest.json', 'utf8')) as PilotManifest;
const BASE = 'http://acceptance.test/world/';
const assetMounts = { campus: 'assets/world/campus', derived: 'assets/world', textures: 'experiments/campus/fixtures/textures' };
const modelUrl = (file: string) => new URL(`derived/buildings/${file}`, BASE).href;
const delay = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function viewAt(b: BuildingEntry, d: number): [number, number] {
  const points = buildingInteractionPoints(b);
  const x = Math.max(...points.map(p => p[0]));
  const zs = points.map(p => p[1]);
  // For a far-safe multi-body outline, use a real extreme outline vertex.
  // The outward horizontal ray is exactly d metres from both the union and AABB;
  // the empty middle of a compound footprint is not an actual distance fixture.
  const z = b.farCollisionSafe === true && b.colliders.outlines.length > 1 &&
    !b.colliders.circles.length && !b.colliders.surfaces?.length && !b.colliders.volumes?.length
    ? points.find(p => p[0] === x)![1] : (Math.min(...zs) + Math.max(...zs)) / 2;
  return toWorldXZ(b, x + d, z);
}
function visible(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
function meshes(o: THREE.Object3D): number {
  let count = 0;
  o.traverse(child => { if (child instanceof THREE.Mesh && child.geometry.getAttribute('position')?.count > 0) count++; });
  return count;
}

// Only browser image decoding is stubbed. GLTFLoader, scene graph, streamed LoD2
// construction and physical collision queries are the production implementations.
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(THREE.TextureLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
    const texture = new THREE.Texture({ width: 512, height: 512 } as unknown as TexImageSource);
    queueMicrotask(() => onLoad?.(texture));
    return texture;
  });
  vi.stubGlobal('document', { createElement(tag: string) {
    if (tag === 'canvas') return { getContext: () => null };
    if (tag !== 'img') throw new Error(`Unexpected DOM element: ${tag}`);
    const img = { width: 512, height: 512, onload: null as null | (() => void), onerror: null as null | (() => void),
      decode: async () => {}, set src(url: string) { if (url) queueMicrotask(() => img.onload?.()); } };
    return img;
  } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function setup(entry: BuildingEntry, behavior: 'actual' | 'missing' | 'invalid' | 'invalid-near' = 'actual') {
  const requests: string[] = [];
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  let first = true;
  const farUrl = modelUrl(entry.distantGlb), nearUrl = modelUrl(entry.detailedGlb);
  const transport: FetchLike = async (url, init) => {
    init?.signal?.throwIfAborted();
    requests.push(url);
    if (url === farUrl && first) { first = false; await gate; }
    init?.signal?.throwIfAborted();
    if ((url === farUrl || url === nearUrl) && behavior === 'missing') return new Response(null, { status: 404 });
    if (((url === farUrl || url === nearUrl) && behavior === 'invalid') || (url === nearUrl && behavior === 'invalid-near')) {
      // A HTTP 200 response with a valid glTF header but no drawable mesh.
      return new Response(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{}] }));
    }
    const rel = new URL(url).pathname.replace(/^\/world\//, '');
    const slash = rel.indexOf('/');
    const prefix = rel.slice(0, slash) as keyof typeof assetMounts;
    if (!(prefix in assetMounts)) throw new Error(`Unexpected asset URL ${url}`);
    const disk = path.join(assetMounts[prefix], rel.slice(slash + 1));
    try { return new Response(new Uint8Array(fs.readFileSync(disk))); } catch { return new Response(null,{status:404}); }
  };
  vi.stubGlobal('fetch', transport);
  const world = await createWorldRuntimeWithExtras({ assetBase: BASE, manifestRel: 'campus/manifest.json', buildingsRel: 'derived/buildings/buildings.json', profile: 'desktop', maxAnisotropy: 1 }, { fetchImpl: transport });
  const physics = createCollisionWorld(world.heights);
  physics.add(world.colliders); physics.addFootprints(world.footprints);
  // Probe each actual source group independently to avoid coincident model and LoD2
  // outlines masking a wrongly enabled collider. Both probes use real collision code.
  const groups = [lod2Group(entry.id), modelGroup(entry.id)] as const;
  const probes = groups.map(group => {
    const w = createCollisionWorld(world.heights);
    const colliders = world.colliders.filter(c => c.group === group);
    const footprints = world.footprints.filter(f => f.group === group);
    expect(colliders.length, `${group} has actual colliders`).toBeGreaterThan(0);
    expect(footprints.length, `${group} has actual footprints`).toBeGreaterThan(0);
    w.add(colliders); w.addFootprints(footprints);
    const c = colliders.find(c => c.shape === 'segment' && Math.hypot(c.bx - c.ax, c.bz - c.az) > 0.1)!;
    if (!c || c.shape !== 'segment') throw new Error(`No nondegenerate test segment for ${group}`);
    const x = (c.ax + c.bx) / 2, z = (c.az + c.bz) / 2;
    return { group, w, blocked: () => w.resolveCircle(x,z,x,z,0.15)?.blocker?.startsWith('building:') ?? false,
      clear: () => w.isClear(x,z,0.15,100) };
  });
  const setGroupEnabled = vi.fn((group: string, enabled: boolean) => {
    physics.setGroupEnabled(group, enabled);
    for (const p of probes) p.w.setGroupEnabled(group, enabled);
  });
  world.bindBuildingColliders({ setGroupEnabled });
  const owner = manifest.chunks.find(c => c.id === entry.chunk)!;
  expect(owner).toBeDefined();
  const center: [number, number] = [owner.worldPosition[0] + manifest.chunkSize/2, owner.worldPosition[2] + manifest.chunkSize/2];
  const fallback = () => {
    const result: THREE.Object3D[] = [];
    world.root.traverse(o => { if (o.name.endsWith(`_lod2_${entry.id}`) && meshes(o) > 0) result.push(o); });
    return result;
  };
  const level = () => world.buildingLevels()[entry.id];
  const state = (wanted: 'near' | 'far' | null) => {
    expect(level()).toBe(wanted);
    const model = world.root.getObjectByName(`${entry.id}:${wanted ?? 'far'}`);
    const fallbackGroups = fallback();
    expect(fallbackGroups.length, `${entry.id} has nonempty actual LoD2 groups`).toBeGreaterThan(0);
    expect(fallbackGroups.every(o => visible(o) === (wanted === null))).toBe(true);
    for (const g of fallbackGroups) expect(world.occluders().includes(g)).toBe(wanted === null);
    if (wanted !== null) {
      expect(model && visible(model) && meshes(model) > 0).toBe(true);
      const other = world.root.getObjectByName(`${entry.id}:${wanted === 'far' ? 'near' : 'far'}`);
      if (other) expect(visible(other)).toBe(false);
    } else {
      for (const key of ['near','far']) {
        const o = world.root.getObjectByName(`${entry.id}:${key}`);
        if (o) expect(visible(o)).toBe(false);
      }
    }
    expect(probes.map(p => p.blocked())).toEqual([wanted === null, wanted !== null]);
    expect(probes.map(p => p.clear())).toEqual([wanted !== null, wanted === null]);
  };
  const idle = async () => { await vi.waitFor(() => expect(world.stats().pending).toBe(0), { timeout: 20000, interval: 20 }); };
  const view = (d: number) => world.updateView(...viewAt(entry, d));
  return { world, requests, farUrl, nearUrl, unblock, center, state, idle, view, level, probes, setGroupEnabled,
    async initial(distance: number) {
      view(distance); world.update(...center);
      await vi.waitFor(() => { expect(requests).toContain(farUrl); expect(fallback().length).toBeGreaterThan(0); }, { timeout: 20000, interval: 20 });
      state(null); unblock(); await idle();
    },
    async close() { unblock(); await delay(); world.dispose(); },
  };
}

describe('manifest-wide building acceptance lifecycle', () => {
  it('requires an independent expectation for every manifest entry, no extras', () => {
    expect(data.buildings.length).toBeGreaterThan(0);
    expect(Object.keys(expectations).sort()).toEqual(data.buildings.map(b => b.id).sort());
  });
  for (const entry of data.buildings) {
    it(`${entry.id}: actual far/near, both thresholds, hysteresis, drop and remount restore actual fallback/colliders`, async () => {
      const t = await setup(entry);
      try {
        const limit = entry.switchDistanceM;
        await t.initial(limit + NEAR_FETCH_MARGIN_M + 10);
        t.state('far');
        expect(t.requests.filter(url => url === t.nearUrl)).toHaveLength(0);
        t.view(limit - 1); await t.idle(); t.state('near');
        t.view(limit + 1); t.state('near');
        t.view(limit * SWITCH_HYSTERESIS - 1); t.state('near');
        t.view(limit * SWITCH_HYSTERESIS + 1); t.state('far');
        t.view(limit + 1); t.state('far');
        t.view(limit - 1); t.state('near');
        const firstNear = t.world.root.getObjectByName(`${entry.id}:near`);
        const nearLoads = t.requests.filter(url => url === t.nearUrl).length;
        t.view(limit + NEAR_DROP_MARGIN_M + 1); t.state('far');
        t.view(limit + NEAR_DROP_MARGIN_M + 1);
        expect(t.world.root.getObjectByName(`${entry.id}:near`)).toBeUndefined();
        t.view(limit - 1); await t.idle(); t.state('near');
        expect(t.world.root.getObjectByName(`${entry.id}:near`)).not.toBe(firstNear);
        expect(t.requests.filter(url => url === t.nearUrl)).toHaveLength(nearLoads);
        const mobile = entry.switchDistanceMobileM;
        t.world.setProfile('mobile'); t.world.update(...t.center); t.view(mobile + NEAR_FETCH_MARGIN_M + 10); await t.idle(); t.state('far');
        t.view(mobile - 1); await t.idle(); t.state('near');
        t.view(mobile + 1); t.state('near');
        t.view(mobile * SWITCH_HYSTERESIS + 1); t.state('far');
        t.view(mobile + 1); t.state('far');
        t.view(mobile - 1); t.state('near');
        const old = t.world.root.getObjectByName(`${entry.id}:near`);
        expect(old).toBeDefined();
        t.world.update(100000,100000); await t.idle();
        expect(t.level()).toBeUndefined();
        expect(t.world.root.getObjectByName(`${entry.id}:near`)).toBeUndefined();
        expect(t.probes.map(p => p.blocked())).toEqual([true,false]);
        const farLoads = t.requests.filter(url => url === t.farUrl).length;
        t.world.update(...t.center); await t.idle(); t.state('near');
        expect(t.world.root.getObjectByName(`${entry.id}:near`)).not.toBe(old);
        expect(t.requests.filter(url => url === t.farUrl)).toHaveLength(farLoads);
      } finally { await t.close(); }
    }, 90000);
    for (const mode of ['missing','invalid','invalid-near'] as const) {
      it(`${entry.id}: ${mode} data preserves drawable fallback and physical groups`, async () => {
        const t = await setup(entry, mode);
        try {
          await t.initial(0);
          expect(t.requests).toContain(t.nearUrl);
          if (mode === 'invalid-near' && entry.farCollisionSafe === false) {
            // Unsafe far geometry must not be used in the interaction range.
            t.state(null);
            t.view(entry.switchDistanceM * SWITCH_HYSTERESIS + 5);
            t.state('far');
          } else t.state(mode === 'invalid-near' ? 'far' : null);
          expect(console.warn).toHaveBeenCalled();
        } finally { await t.close(); }
      }, 90000);
    }
  }
});
