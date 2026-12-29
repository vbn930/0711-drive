import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import { buildingInteractionPoints, parseBuildingsData, toWorldXZ, type BuildingEntry } from '../../src/buildings3d/data.ts';
import { createBuildingLayer, unpack, NEAR_DROP_MARGIN_M, SWITCH_HYSTERESIS } from '../../src/buildings3d/layer.ts';
import { createSharedMaterials } from '../../src/buildings3d/materials.ts';

const DIR = path.resolve('assets/world/buildings');
const BASE = 'http://game.test/buildings/';
const data = parseBuildingsData(raw);
const informatik = data.buildings.find((b) => b.id === 'informatik')!;
const entry = informatik;
const informatikChunk = { id: entry.chunk, originX: -250, originZ: -250, size: 250, stride: 1 as const };

/** Camera position `d` metres east of the building's box. */
function eastOf(b: BuildingEntry, d: number): [number, number] {
  const outline = buildingInteractionPoints(b);
  return toWorldXZ(b, Math.max(...outline.map((p) => p[0])) + d, (Math.min(...outline.map(p=>p[1]))+Math.max(...outline.map(p=>p[1])))/2);
}

function nonIndexedGlb(positions: number[], mixed = false): Uint8Array {
  const floats = new Float32Array(positions);
  const bin = new Uint8Array(floats.buffer);
  const binPadded = bin.length + (4 - (bin.length % 4)) % 4;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  }
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: mixed ? [0, 1] : [0] }],
    nodes: [{ mesh: 0 }, ...(mixed ? [{ mesh: 0, scale: [0, 0, 0] }] : [])],
    materials: [{ name: 'render' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max }],
  };
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPadded = json.length + (4 - (json.length % 4)) % 4;
  const total = 12 + 8 + jsonPadded + 8 + binPadded;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonPadded, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonPadded);
  out.set(json, 20);
  const binHeader = 20 + jsonPadded;
  view.setUint32(binHeader, binPadded, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out;
}

function setup(options: {
  building?: BuildingEntry;
  buildings?: BuildingEntry[];
  profile?: 'desktop' | 'mobile';
  missing?: (url: string) => boolean;
  empty?: (url: string) => boolean;
  collapsed?: (url: string) => boolean;
  override?: (url: string) => Uint8Array | null;
} = {}) {
  const entries = options.buildings ?? [options.building ?? informatik];
  const entry = options.building ?? entries[0];
  const chunk = { ...informatikChunk, id: entries[0].chunk };
  const requests: string[] = [];
  const images: string[] = [];
  const shown: [string, boolean][] = [];
  const signals: AbortSignal[] = [];
  let time = 0;
  const state = { missing: options.missing ?? (() => false) };
  const profile = options.profile ?? 'desktop';
  const fetchImpl = async (url: string, init?: RequestInit) => {
    requests.push(url.slice(BASE.length));
    if (init?.signal) signals.push(init.signal);
    if (state.missing(url)) return new Response(null, { status: 404 });
    // Valid glTF 2.0 without a drawable mesh (e.g. exporter regression).
    if (options.empty?.(url)) {
      return new Response(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{}] }));
    }
    if (options.collapsed?.(url)) {
      const buf = new Uint8Array(await unpack(new Response(new Uint8Array(fs.readFileSync(path.join(DIR, url.slice(BASE.length)))))));
      const view = new DataView(buf.buffer);
      const oldLength = view.getUint32(12,true);
      const gltf = JSON.parse(new TextDecoder().decode(buf.subarray(20,20+oldLength)));
      for (const n of gltf.nodes) { delete n.matrix; n.scale = [0,0,0]; }
      const json = new TextEncoder().encode(JSON.stringify(gltf));
      const paddedLength = json.length + (4-json.length%4)%4;
      const tail = buf.subarray(20+oldLength);
      const changed = new Uint8Array(20+paddedLength+tail.length);
      changed.set(buf.subarray(0,20));
      changed.fill(32,20,20+paddedLength); changed.set(json,20); changed.set(tail,20+paddedLength);
      const header = new DataView(changed.buffer);
      header.setUint32(8,changed.length,true); header.setUint32(12,paddedLength,true);
      return new Response(changed);
    }
    const overridden = options.override?.(url);
    if (overridden) return new Response(overridden);
    return new Response(new Uint8Array(fs.readFileSync(path.join(DIR, url.slice(BASE.length)))));
  };
  const loadImage = async (url: string) => {
    images.push(url.slice(BASE.length));
    return { width: 512, height: 512 } as unknown as TexImageSource;
  };
  const dataUrl = `${BASE}buildings.json`;
  const materials = createSharedMaterials({ data, dataUrl, profile, maxAnisotropy: 1, loadImage });
  const layer = createBuildingLayer({
    // Per-building tests isolate one entry; the shared-chunk test passes both explicitly.
    data: { ...data, buildings: entries },
    dataUrl, materials, profile, maxAnisotropy: 1, chunkSize: 250, fetchImpl, loadImage,
    onShown: (id, on) => shown.push([id, on]),
    now: () => time,
    nextFrame: (callback) => void setTimeout(callback, 0),
  });
  const terrainMaterial = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
  layer.chunkBuilt({
    meta: { id: chunk.id, worldPosition: [-250, 0, -250], roofTexture: { boundsLocal: [0, 0, 250, 250] } } as never,
    terrainMaterial,
    roofTexture: new THREE.Texture(),
  });
  const root = layer.mount(chunk) as THREE.Group;
  // The streamer puts layer objects below a root that is hidden with its chunk.
  const layerRoot = new THREE.Group();
  layerRoot.add(root);
  const view = (d: number) => layer.updateView(...eastOf(entry, d));
  const idle = () => vi.waitFor(() => expect(layer.pending).toBe(0));
  const visible = () => root.children[0].children.filter((c) => c.visible).map((c) => c.name);
  return { layer, materials, requests, images, shown, signals, root, layerRoot, view, idle, visible, state, advance: (ms: number) => (time += ms) };
}

describe('building layer', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  it('keeps the LoD2 body until the far model is ready and fetches the near one only when close', async () => {
    const t = setup();
    t.view(400);
    expect(t.shown).toEqual([]);
    expect(t.layer.shownLevels()).toEqual({ informatik: null });
    await t.idle();
    expect(t.shown).toEqual([['informatik', true]]);
    expect(t.visible()).toEqual(['informatik:far']);
    expect(t.requests).toEqual([entry.distantGlb]);
    t.view(100);
    // The far model stays until the near one is complete.
    expect(t.visible()).toEqual(['informatik:far']);
    await t.idle();
    expect(t.visible()).toEqual(['informatik:near']);
    expect(t.shown).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps LoD2 when a parsed GLB contains both drawable and fully collapsed meshes', async () => {
    const t = setup({ override: () => nonIndexedGlb([0,0,0, 1,0,0, 0,1,0], true) });
    try {
      t.view(400);
      await t.idle();
      expect(t.shown).toEqual([]);
      expect(t.layer.shownLevels()).toEqual({ informatik: null });
      expect(warn).toHaveBeenCalled();
    } finally { t.layer.dispose(); t.materials.dispose(); }
  });

  it('switches with hysteresis, so standing at the limit does not flicker', async () => {
    const t = setup();
    const limit = entry.switchDistanceM;
    t.view(limit + 10);
    await t.idle();
    const levels = (...distances: number[]) => distances.map((d) => (t.view(d), t.layer.shownLevels().informatik));
    expect(levels(limit + 1, limit - 1, limit + 1, limit - 1, limit * SWITCH_HYSTERESIS - 1))
      .toEqual(['far', 'near', 'near', 'near', 'near']);
    expect(levels(limit * SWITCH_HYSTERESIS + 1, limit * SWITCH_HYSTERESIS - 1, limit + 1, limit - 1))
      .toEqual(['far', 'far', 'far', 'near']);
  });

  it('uses the shorter phone distance and follows the view distance scale', async () => {
    const t = setup();
    const between = (entry.switchDistanceMobileM + entry.switchDistanceM) / 2;
    t.view(between);
    await t.idle();
    expect(t.layer.shownLevels().informatik).toBe('near');
    t.layer.setProfile('mobile');
    t.view(between);
    expect(t.layer.shownLevels().informatik).toBe('far');
    t.layer.setProfile('desktop');
    t.layer.setViewDistanceScale(0.5);
    t.view(between);
    expect(t.layer.shownLevels().informatik).toBe('far');
  });

  it('keeps LoD2 when both files are missing and retries with growing pauses', async () => {
    const t = setup({ missing: (url) => url.endsWith('.glb.gz') });
    t.view(50);
    await t.idle();
    expect(t.shown).toEqual([]);
    expect(t.visible()).toEqual([]);
    expect(t.layer.occluders()).toEqual([]);
    const first = t.requests.length;
    expect(first).toBe(2);
    t.view(50);
    expect(t.requests).toHaveLength(first);
    t.advance(1_001);
    t.view(50);
    await t.idle();
    expect(t.requests).toHaveLength(first + 2);
    t.advance(1_001);
    t.view(50);
    expect(t.requests).toHaveLength(first + 2);
    t.state.missing = () => false;
    t.advance(1_001);
    t.view(50);
    await t.idle();
    expect(t.visible()).toEqual(['informatik:near']);
  });

  it('keeps LoD2 when a successful far response contains no drawable model', async () => {
    const t = setup({ empty: (url) => url.endsWith(entry.distantGlb) });
    t.view(400);
    await t.idle();
    expect(t.visible()).toEqual([]);
    expect(t.shown).toEqual([]);
    expect(t.layer.shownLevels().informatik).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('keeps LoD2 when a far export has only collapsed triangles', async () => {
    const t = setup({ collapsed: (url) => url.endsWith(entry.distantGlb) });
    t.view(400); await t.idle();
    expect(t.visible()).toEqual([]);
    expect(t.shown).toEqual([]);
    expect(t.layer.shownLevels().informatik).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('accepts a valid non-indexed mesh and rejects a zero-area non-indexed mesh', async () => {
    const valid = setup({
      override: (url) => (url.endsWith(entry.distantGlb) ? nonIndexedGlb([0, 0, 0, 1, 0, 0, 0, 1, 0]) : null),
    });
    valid.view(400);
    await valid.idle();
    expect(valid.visible()).toEqual(['informatik:far']);
    expect(valid.shown).toEqual([['informatik', true]]);
    expect(valid.layer.shownLevels().informatik).toBe('far');
    expect(warn).not.toHaveBeenCalled();

    const degenerate = setup({
      override: (url) => (url.endsWith(entry.distantGlb) ? nonIndexedGlb([0, 0, 0, 1, 0, 0, 2, 0, 0]) : null),
    });
    degenerate.view(400);
    await degenerate.idle();
    expect(degenerate.visible()).toEqual([]);
    expect(degenerate.shown).toEqual([]);
    expect(degenerate.layer.shownLevels().informatik).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('keeps the drawable far model when the near response contains no geometry', async () => {
    const t = setup({ empty: (url) => url.endsWith(entry.detailedGlb) });
    t.view(20);
    await t.idle();
    expect(t.visible()).toEqual(['informatik:far']);
    expect(t.shown).toEqual([['informatik', true]]);
    expect(warn).toHaveBeenCalled();
  });

  it('stays on the far model when only the near file is missing', async () => {
    const t = setup({ missing: (url) => url.endsWith(entry.detailedGlb) });
    t.view(20);
    await t.idle();
    expect(t.visible()).toEqual(['informatik:far']);
    expect(t.shown).toEqual([['informatik', true]]);
  });

  it('brings LoD2 back and frees everything on unload, and mounts again', async () => {
    const t = setup();
    t.view(50);
    await t.idle();
    const disposed: string[] = [];
    t.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.addEventListener('dispose', () => disposed.push(o.name));
    });
    let meshes = 0;
    t.root.traverse((o) => { if (o instanceof THREE.Mesh) meshes++; });
    expect(meshes).toBeGreaterThan(4);
    t.layer.unmount(entry.chunk);
    expect(disposed).toHaveLength(meshes);
    expect(t.shown).toEqual([['informatik', true], ['informatik', false]]);
    expect(t.layer.shownLevels()).toEqual({});
    t.layer.mount(informatikChunk);
    await t.idle();
    expect(t.shown.at(-1)).toEqual(['informatik', true]);
    // The shared pictures are downloaded once for the whole session.
    expect(new Set(t.images.filter((f) => f.startsWith('materials/'))).size)
      .toBe(t.images.filter((f) => f.startsWith('materials/')).length);
  });

  it('stops downloads when the chunk goes while they run', async () => {
    const t = setup();
    t.view(50);
    t.layer.unmount(entry.chunk);
    expect(t.signals.length).toBeGreaterThan(0);
    expect(t.signals.every((s) => s.aborted)).toBe(true);
    await t.idle();
    expect(t.shown).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('drops the near model far behind the car', async () => {
    const t = setup();
    t.view(50);
    await t.idle();
    expect(t.root.children[0].children).toHaveLength(2);
    t.view(entry.switchDistanceM + NEAR_DROP_MARGIN_M + 1);
    t.view(entry.switchDistanceM + NEAR_DROP_MARGIN_M + 1);
    expect(t.root.children[0].children.map((c) => c.name)).toEqual(['informatik:far']);
  });

  it('prepares a destination without changing what the camera sees', async () => {
    const t = setup();
    t.view(400);
    await t.idle();
    await t.layer.ensureLoaded(...eastOf(entry, 20));
    expect(t.requests).toContain(entry.detailedGlb);
    expect(t.visible()).toEqual(['informatik:far']);
    t.view(20);
    expect(t.visible()).toEqual(['informatik:near']);
  });

  it('does not hold up a journey when files are missing', async () => {
    const t = setup({ missing: () => true });
    await expect(t.layer.ensureLoaded(...eastOf(entry, 20))).resolves.toBeUndefined();
  });

  it('stops retrying a failed fallback after three attempts per mount', async () => {
    const t = setup({ missing: () => true });
    for (let attempt = 0; attempt < 4; attempt++) {
      t.view(400);
      await t.idle();
      t.advance(30_001);
    }
    expect(t.requests).toEqual(Array(3).fill(entry.distantGlb));
    expect(t.layer.shownLevels()).toEqual({ informatik: null });
  });

  it('gives the camera the simple far model, and nothing while the chunk is hidden', async () => {
    const t = setup();
    t.view(20);
    await t.idle();
    expect(t.layer.occluders().map((o) => o.name)).toEqual(['informatik:far']);
    t.layerRoot.visible = false;
    expect(t.layer.occluders()).toEqual([]);
  });

  it('binds every model to the shared set and counts its texture memory', async () => {
    const t = setup();
    expect(t.layer.gpuTextureBytes).toBe(0);
    t.view(20);
    await t.idle();
    const shared = new Set(Object.keys(data.materials).map((name) => t.materials.get(name)));
    t.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (o.userData.ownMaterial) expect((o.material as THREE.MeshStandardMaterial).map).toBe(t.materials.get((o.material as THREE.Material).name).map);
      else expect(shared.has(o.material as THREE.MeshStandardMaterial)).toBe(true);
    });
    expect(t.layer.gpuTextureBytes).toBeGreaterThan(1e6);
  });

  describe.each(data.buildings.filter((b) => b !== informatik))('$id', (building) => {
  it.each([
    ['are missing', { missing: () => true }],
    ['are empty', { empty: () => true }],
    ['are collapsed', { collapsed: () => true }],
  ] as const)('keeps the LoD2 body when both models %s', async (_name, broken) => {
    const t = setup({ building, ...broken });
    t.view(20);
    await t.idle();
    t.view(20);
    await t.idle();
    expect(t.shown).toEqual([]);
    expect(t.layer.shownLevels()).toEqual({ [building.id]: null });
  });

  it('shows far and near and gives LoD2 back when its chunk goes', async () => {
    const t = setup({ building });
    t.view(building.switchDistanceM + 80);
    await t.idle();
    expect(t.requests).toEqual([building.distantGlb]);
    expect(t.visible()).toEqual([`${building.id}:far`]);
    t.view(20);
    if (building.farCollisionSafe === false) expect(t.layer.shownLevels()).toEqual({[building.id]:null});
    await t.idle();
    expect(t.visible()).toEqual([`${building.id}:near`]);
    t.layer.unmount(building.chunk);
    expect(t.shown).toEqual(building.farCollisionSafe === false
      ? [[building.id,true],[building.id,false],[building.id,true],[building.id,false]]
      : [[building.id,true],[building.id,false]]);
  });
  });

  it('loads Mensa and ETI together from shared chunk c_2030_21597', async () => {
    const m = data.buildings.find((b) => b.id === 'mensa')!;
    const e = data.buildings.find((b) => b.id === 'eti')!;
    const t = setup({ buildings: [m, e], profile: 'desktop' });
    try {
      expect(t.root.children.map((c) => c.name).sort()).toEqual(['eti', 'mensa']);
      t.layer.updateView(100000, 100000);
      await t.idle();
      expect(t.layer.shownLevels()).toEqual({ mensa: 'far', eti: 'far' });
      expect(t.requests).toEqual(expect.arrayContaining([m.distantGlb, e.distantGlb]));
      t.view(5); // east of the Mensa box, also inside ETI's switch range
      await t.idle();
      expect(t.layer.shownLevels()).toEqual({ mensa: 'near', eti: 'near' });
      expect(t.requests).toEqual(expect.arrayContaining([m.detailedGlb, e.detailedGlb]));
      const group = (id: string) => t.root.children.find((c) => c.name === id)!;
      expect(group('mensa').children.filter((c) => c.visible).map((c) => c.name)).toEqual(['mensa:near']);
      expect(group('eti').children.filter((c) => c.visible).map((c) => c.name)).toEqual(['eti:near']);
      t.layer.unmount(m.chunk);
      expect(t.layer.shownLevels()).toEqual({});
      expect(t.shown).toEqual(expect.arrayContaining([['mensa', false], ['eti', false]]));
      expect(t.root.getObjectByName('mensa:near')).toBeUndefined();
      expect(t.root.getObjectByName('eti:near')).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally { t.layer.dispose(); t.materials.dispose(); }
  });

  describe.each(['desktop', 'mobile'] as const)('Mensa actual asset, %s', (profile) => {
    const m = data.buildings.find(b => b.id === 'mensa')!;
    it('does not request model at boot, loads on travel, restores fallback if near fails and recovers', async () => {
      const t = setup({ building: m, profile, missing: (url) => url.endsWith(m.detailedGlb) });
      try {
        await t.layer.ensureLoaded(-145.0853, -66.0045);
        expect(t.requests).toEqual([]);
        expect(t.shown).toEqual([]);
        const farPos = eastOf(m, m.switchDistanceM+80);
        t.layer.updateView(...farPos);
        await t.idle();
        expect(t.visible()).toEqual(['mensa:far']);
        t.view(5);
        await t.idle();
        expect(t.layer.shownLevels()).toEqual({mensa:null});
        expect(t.shown.at(-1)).toEqual(['mensa',false]);
        t.state.missing = () => false;
        t.advance(30_001);
        t.view(5);
        await t.idle();
        expect(t.visible()).toEqual(['mensa:near']);
        expect(t.shown.at(-1)).toEqual(['mensa',true]);
        t.layer.unmount(m.chunk);
        expect(t.shown.at(-1)).toEqual(['mensa',false]);
        expect(t.layer.shownLevels()).toEqual({});
      } finally { t.layer.dispose(); }
    });
    it('fast-travels to the actual Mensa from a stationary boot', async () => {
      const t=setup({ building:m, profile });
      try {
        await t.layer.ensureLoaded(-145.0853,-66.0045);
        expect(t.requests).toEqual([]);
        await t.layer.ensureLoaded(-447,-245);
        expect(t.requests).toEqual([m.distantGlb,m.detailedGlb]);
        t.layer.updateView(-447,-245);
        await t.idle();
        expect(t.visible()).toEqual(['mensa:near']);
      } finally { t.layer.dispose(); }
    });
    it('cancels actual Mensa download when leaving the chunk', async () => {
      const t = setup({ building:m, profile });
      try {
        await t.layer.ensureLoaded(-145.0853,-66.0045);
        t.layer.updateView(...eastOf(m,5));
        t.layer.unmount(m.chunk);
        expect(t.signals.length).toBeGreaterThan(0);
        expect(t.signals.every(s=>s.aborted)).toBe(true);
        await t.idle();
        expect(t.shown).toEqual([]);
        expect(t.layer.shownLevels()).toEqual({});
      } finally { t.layer.dispose(); }
    });
  });
  describe('a building kept out of the first download', () => {
    const held = { ...informatik, fetchAfterStart: true };
    const far = informatik.switchDistanceM + 80;

    it('is not fetched or waited for at the start, and comes once the car has driven off', async () => {
      const t = setup({ building: held });
      await t.layer.ensureLoaded(...eastOf(held, far));
      t.view(far - 15);
      await t.idle();
      expect(t.requests).toEqual([]);
      expect(t.layer.shownLevels()).toEqual({ informatik: null });
      t.view(far - 25);
      await t.idle();
      expect(t.visible()).toEqual(['informatik:far']);
      // Back at the start it stays.
      t.view(far);
      await t.idle();
      expect(t.visible()).toEqual(['informatik:far']);
    });

    it.each(['desktop', 'mobile'] as const)('deferred startup is playable beside an optional model, even on %s and without motion', async (profile) => {
      const t = setup({ building: { ...held, farCollisionSafe: false }, profile });
      t.layer.deferStart();
      await t.layer.ensureLoaded(...eastOf(held, 20));
      t.view(20);
      await t.idle();
      expect(t.requests).toEqual([]);
      expect(t.layer.shownLevels()).toEqual({ informatik: null });
      expect(t.shown).toEqual([]);
      t.layer.releaseStart();
      await t.idle();
      expect(t.requests).toEqual([held.distantGlb, held.detailedGlb]);
      expect(t.visible()).toEqual(['informatik:near']);
      expect(t.shown).toEqual([['informatik', true]]);
      t.layer.dispose();
    });

    it('is fetched for fast travel from the start, and at a start right beside it', async () => {
      const travel = setup({ building: held });
      await travel.layer.ensureLoaded(...eastOf(held, far));
      await travel.layer.ensureLoaded(...eastOf(held, 20));
      expect(travel.requests).toEqual([held.distantGlb, held.detailedGlb]);
      const beside = setup({ building: held });
      await beside.layer.ensureLoaded(...eastOf(held, 20));
      expect(beside.requests).toEqual([held.distantGlb, held.detailedGlb]);
    });
  });
});
