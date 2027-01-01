import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import rawBuildings from '../../assets/world/buildings/buildings.json';
import raw from '../../assets/world/station/station.json';
import { LIGHT } from '../../src/app/timeOfDay.ts';
import { parseBuildingsData } from '../../src/buildings3d/data.ts';
import { SWITCH_HYSTERESIS, unpack, hasDrawableTriangle } from '../../src/buildings3d/layer.ts';
import { createSharedMaterials } from '../../src/buildings3d/materials.ts';
import { parseStationData } from '../../src/station3d/data.ts';
import { createStationLayer } from '../../src/station3d/layer.ts';

const realSetTimeout = globalThis.setTimeout;
const realDelay = (ms: number) => new Promise<void>(resolve => { realSetTimeout(resolve, ms); });
const DIR = path.resolve('assets/world/station');
const BASE = 'http://game.test/station/';
const data = parseStationData(raw);
const [plaza, stops] = data.parts;
const WEST = { id: 'c_2030_21596', originX: -500, originZ: -250, size: 250, stride: 1 as const };
const EAST = { id: 'c_2031_21596', originX: -250, originZ: -250, size: 250, stride: 1 as const };
const LIMIT = plaza.switchDistanceM!.desktop;
const FAR_AWAY: [number, number] = [2000, 2000];
async function collapsedGlb(file: string, partially = false): Promise<ArrayBuffer> {
  const buf = new Uint8Array(await unpack(new Response(new Uint8Array(fs.readFileSync(path.join(DIR,file))))));
  const view = new DataView(buf.buffer);
  const oldLength = view.getUint32(12,true);
  const gltf = JSON.parse(new TextDecoder().decode(buf.subarray(20,20+oldLength)));
  const nodes = partially ? [gltf.nodes.find((n: { mesh?: number }) => n.mesh !== undefined)] : gltf.nodes;
  for (const n of nodes) { delete n.matrix; n.scale = [0,0,0]; }
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedLength = json.length + (4-json.length%4)%4;
  const tail = buf.subarray(20+oldLength);
  const changed = new Uint8Array(20+paddedLength+tail.length);
  changed.set(buf.subarray(0,20));
  changed.fill(32,20,20+paddedLength); changed.set(json,20); changed.set(tail,20+paddedLength);
  const header = new DataView(changed.buffer);
  header.setUint32(8,changed.length,true); header.setUint32(12,paddedLength,true);
  return changed.buffer;
}

/** Camera `d` metres north of the plaza. */
const north = (d: number): [number, number] => [-251.85, plaza.box[1] - d];

function setup(respond: (file: string) => Promise<void | ArrayBuffer> | void | number | ArrayBuffer = () => {}, requestTimeoutMs?: number, nextFrame: (callback: () => void) => void = (callback) => void setTimeout(callback, 0)) {
  const requests: string[] = [];
  const openings: number[] = [];
  const signals: AbortSignal[] = [];
  let time = 0;
  const state = { respond };
  const materials = createSharedMaterials({
    data: parseBuildingsData(rawBuildings), dataUrl: 'http://game.test/buildings/buildings.json',
    profile: 'desktop', maxAnisotropy: 1, loadImage: async () => ({ width: 1, height: 1 }) as unknown as TexImageSource,
  });
  const layer = createStationLayer({
    data, dataUrl: `${BASE}station.json`, materials, profile: 'desktop',
    async fetchImpl(url, init) {
      const file = url.slice(BASE.length);
      requests.push(file);
      if (init?.signal) signals.push(init.signal);
      const status = await state.respond(file);
      init?.signal?.throwIfAborted();
      if (status instanceof ArrayBuffer) return new Response(status);
      if (typeof status === 'number') return new Response(null, { status });
      return new Response(new Uint8Array(fs.readFileSync(path.join(DIR, file))));
    },
    setOpenings(list) {
      openings.push(list.length);
      // Never open without the model that fills the hole, never a model on closed ground.
      const shown = layer.root.children.filter((c) => c.visible).map((c) => c.name.split(':')[0]);
      const expected = data.parts.filter((p) => shown.includes(p.id)).flatMap((p) => p.openings);
      expect(list).toEqual(expected);
    },
    now: () => time, requestTimeoutMs,
    nextFrame,
  });
  const idle = () => vi.waitFor(() => expect(layer.pending).toBe(0), { timeout: 5000 });
  return { layer, materials, requests, openings, signals, state, idle, advance: (ms: number) => (time += ms) };
}

describe('station manifest', () => {
  it('rejects duplicate parts, empty parts, inverted boxes and invalid distance thresholds', () => {
    const changed = () => structuredClone(raw);
    let x = changed(); x.parts.push(structuredClone(x.parts[0]));
    expect(() => parseStationData(x)).toThrow('duplicate part');
    x = changed(); x.parts = [];
    expect(() => parseStationData(x)).toThrow('missing section');
    x = changed(); x.parts[0].box[0] = x.parts[0].box[2] + 1;
    expect(() => parseStationData(x)).toThrow('inverted box');
    x = changed(); (x.parts[0] as any).switchDistanceM = { mobile:60 };
    expect(() => parseStationData(x)).toThrow('switch distance');
    x = changed(); (x.parts[0] as any).hideDistanceM = {desktop:-1};
    expect(() => parseStationData(x)).toThrow('hide distance');
    x = changed(); (x.parts[0] as any).switchDistanceM.desktop = NaN;
    expect(() => parseStationData(x)).toThrow('switch distance');
    expect(parseStationData(raw).parts).toHaveLength(2);
  });
});

describe('station layer', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  it('opens the ground only together with the finished model', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const t = setup(() => gate);
    t.layer.mount(WEST);
    t.layer.mount(EAST);
    for (let i = 0; i < 5; i++) t.layer.updateView(...north(10));
    expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
    expect(t.openings).toEqual([]);
    release();
    await t.idle();
    t.layer.updateView(...north(10));
    await t.idle();
    expect(t.layer.shownLevels()).toEqual({ plaza: 'near', stops: 'near' });
    expect(t.openings.at(-1)).toBe(plaza.openings.length + stops.openings.length);
    expect(warn).not.toHaveBeenCalled();
  });

  it('starts with the far plaza and switches with hysteresis without cutting the ground again', async () => {
    const t = setup();
    t.layer.mount(EAST);
    t.layer.updateView(...north(LIMIT + 70));
    await t.idle();
    expect(t.requests).not.toContain(plaza.near);
    expect(t.layer.shownLevels().plaza).toBe('far');
    t.layer.updateView(...north(LIMIT + 1));
    await t.idle();
    const cuts = t.openings.length;
    const levels = (...ds: number[]) => ds.map((d) => (t.layer.updateView(...north(d)), t.layer.shownLevels().plaza));
    expect(levels(LIMIT + 1, LIMIT - 1, LIMIT + 1, LIMIT * SWITCH_HYSTERESIS - 1)).toEqual(['far', 'near', 'near', 'near']);
    expect(levels(LIMIT * SWITCH_HYSTERESIS + 1, LIMIT + 1, LIMIT - 1)).toEqual(['far', 'far', 'near']);
    expect(t.openings).toHaveLength(cuts);
    t.layer.setProfile('mobile');
    expect(levels(LIMIT - 1, 59)).toEqual(['far', 'near']);
  });

  it('keeps the ground closed after a failure, retries, and opens it when a model comes late', async () => {
    const t = setup(() => 404);
    t.layer.mount(WEST);
    t.layer.updateView(...north(5));
    await t.idle();
    expect(t.openings).toEqual([]);
    expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
    expect(t.layer.occluders()).toEqual([]);
    const first = t.requests.length;
    t.layer.updateView(...north(5));
    expect(t.requests).toHaveLength(first);
    t.state.respond = () => {};
    t.advance(1_001);
    t.layer.updateView(...north(5));
    await t.idle();
    t.layer.updateView(...north(5));
    await t.idle();
    expect(t.layer.shownLevels()).toEqual({ plaza: 'near', stops: 'near' });
    expect(t.layer.occluders()).toHaveLength(2);
  });

  it('gives up a download that never ends, keeps the ground closed and tries again', async () => {
    // Keep the 30 ms deadline exact, independent of CPU scheduling/GLB decoding.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = setup(() => new Promise<void>(() => {}), 30, queueMicrotask);
    try {
      t.layer.mount(WEST); t.layer.updateView(...north(5));
      expect(t.layer.pending).toBeGreaterThan(0);
      const first = t.signals.slice();
      await vi.advanceTimersByTimeAsync(29);
      expect(first.every(s => !s.aborted)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(first.every(s => s.aborted)).toBe(true);
      expect(warn).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30);
      expect(t.layer.pending).toBe(0);
      expect(t.openings).toEqual([]);
      expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
      expect(t.signals.every(s => s.aborted)).toBe(true);
      const n = t.requests.length;
      t.state.respond = () => {};
      t.advance(999); t.layer.updateView(...north(5));
      expect(t.requests).toHaveLength(n);
      t.advance(2); t.layer.updateView(...north(5));
      expect(t.requests.length).toBeGreaterThan(n);
      // Decode real GLB without advancing the fake download clock.
      const started = Date.now();
      while (t.layer.pending > 0 && Date.now() - started < 3500) await realDelay(5);
      expect(t.layer.pending).toBe(0);
      t.layer.updateView(...north(5));
      expect(t.layer.shownLevels().plaza).not.toBeNull();
      expect(t.openings.at(-1)).toBeGreaterThan(0);
    } finally { t.layer.dispose(); vi.useRealTimers(); }
  });

  it('does not wait for a hanging download after its chunk is gone', async () => {
    const t = setup(() => new Promise<void>(() => {}));
    t.layer.mount(WEST);
    t.layer.updateView(...north(5));
    t.layer.unmount(WEST.id);
    await t.idle();
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the ground closed for an empty model file', async () => {
    const json = '{"asset":{"version":"2.0"},"scene":0,"scenes":[{}]}'.padEnd(52);
    const glb = new DataView(new ArrayBuffer(20 + json.length));
    [0x46546c67, 2, glb.byteLength, json.length, 0x4e4f534a].forEach((v, i) => glb.setUint32(i * 4, v, true));
    [...json].forEach((c, i) => glb.setUint8(20 + i, c.charCodeAt(0)));
    const t = setup(() => glb.buffer as ArrayBuffer);
    t.layer.mount(WEST);
    t.layer.updateView(...north(5));
    await t.idle();
    expect(t.openings).toEqual([]);
    expect(String(warn.mock.calls[0]?.[1])).toContain('No drawable mesh');
  });

  it('detects an actual non-indexed triangle and rejects a collapsed one', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0],3));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.updateMatrixWorld(true);
    expect(hasDrawableTriangle(mesh)).toBe(true);
    mesh.scale.set(0,0,0); mesh.updateMatrixWorld(true);
    expect(hasDrawableTriangle(mesh)).toBe(false);
    geometry.dispose(); mesh.material.dispose();
  });

  it('accepts each component of every shipped building and station GLB', async () => {
    const files = [
      ...data.parts.flatMap((p) => [p.near, ...(p.far ? [p.far] : [])].map((file) => path.join(DIR, file))),
      ...parseBuildingsData(rawBuildings).buildings.flatMap((b) =>
        [b.detailedGlb, b.distantGlb].map((file) => path.resolve('assets/world/buildings', file))),
    ];
    const expected=data.parts.reduce((n,p)=>n+(p.far?2:1),0)+2*parseBuildingsData(rawBuildings).buildings.length;
    expect(new Set(files).size).toBe(expected);
    for (const file of files) {
      const buffer = await unpack(new Response(new Uint8Array(fs.readFileSync(file))));
      const { scene } = await new GLTFLoader().parseAsync(buffer, '');
      scene.updateMatrixWorld(true);
      let count = 0;
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        count++;
        expect(hasDrawableTriangle(o), `${file}: ${o.name}`).toBe(true);
        o.geometry.dispose();
      });
      expect(count).toBeGreaterThan(0);
    }
  });

  it('keeps ground closed if every mesh of a parsed model collapses to zero area', async () => {
    const t = setup(collapsedGlb);
    t.layer.mount(WEST);
    t.layer.updateView(...north(5));
    await t.idle();
    expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
    expect(t.openings).toEqual([]);
    expect(t.layer.root.children).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
  });

  it('keeps ground closed when a single mesh of an otherwise drawable station model collapses', async () => {
    const t = setup((file) => collapsedGlb(file, true));
    try {
      t.layer.mount(WEST);
      t.layer.updateView(...north(5));
      await t.idle();
      expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
      expect(t.openings).toEqual([]);
      expect(warn).toHaveBeenCalled();
    } finally { t.layer.dispose(); t.materials.dispose(); }
  });

  it('does not prefetch at a fast-travel destination until the car leaves its arrival radius', async () => {
    const t = setup();
    t.layer.updateView(...FAR_AWAY);
    t.layer.mount(WEST); t.layer.mount(EAST);
    await t.layer.ensureLoaded(...north(LIMIT-30));
    const before = [...t.requests];
    t.layer.updateView(...north(LIMIT-30), true);
    expect(t.requests).toEqual(before);
    t.layer.updateView(...north(LIMIT-9));
    await t.idle();
    expect(t.requests.length).toBeGreaterThan(before.length);
  });

  it('suppresses prefetch at the actual arrival even when the clear pose moved more than 20 m', async () => {
    const t = setup();
    try {
      t.layer.updateView(...FAR_AWAY);
      t.layer.mount(WEST);
      await t.layer.ensureLoaded(...north(LIMIT + 30));
      expect(t.requests).not.toContain(plaza.near);
      // The second clear-pose search can land 25 m away from the pin.
      t.layer.updateView(...north(LIMIT + 5), true);
      await t.idle();
      expect(t.requests).not.toContain(plaza.near);
      t.layer.updateView(...north(LIMIT - 16));
      await t.idle();
      expect(t.requests).toContain(plaza.near);
    } finally { t.layer.dispose(); t.materials.dispose(); }
  });

  it('does not suppress prefetch if a loaded destination was cancelled and later approached by driving', async () => {
    const t = setup();
    try {
      t.layer.updateView(...FAR_AWAY);
      t.layer.mount(WEST);
      await t.layer.ensureLoaded(...north(LIMIT + 30));
      expect(t.requests).not.toContain(plaza.near);
      t.layer.updateView(...FAR_AWAY);
      t.layer.updateView(...north(LIMIT + 75));
      t.layer.updateView(...north(LIMIT + 49));
      await t.idle();
      expect(t.requests).toContain(plaza.near);
    } finally { t.layer.dispose(); t.materials.dispose(); }
  });

  it('does not enlarge the prefetch range at the old camera while another destination is loading', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const t = setup((file) => file === stops.near ? gate : undefined);
    t.layer.updateView(...north(LIMIT + 30));
    t.layer.mount(WEST);
    // Pin near stops but outside the plaza's near-prefetch range.
    const destination = t.layer.ensureLoaded(-100, 30);
    try {
      await vi.waitFor(() => {
        expect(t.layer.shownLevels().plaza).toBe('far');
        expect(t.requests).toContain(stops.near);
      });
      expect(t.layer.pending).toBeGreaterThan(0);
      t.layer.updateView(...north(LIMIT + 30));
      expect(t.requests).not.toContain(plaza.near);
    } finally { release(); await destination; t.layer.dispose(); t.materials.dispose(); }
  });

  it('loads the LOD required by each of two concurrent arrivals', async () => {
    let releaseNear!: () => void;
    const loadingNear = new Promise<void>((resolve) => { releaseNear = resolve; });
    const t = setup((file) => file === plaza.near ? loadingNear : undefined);
    t.layer.updateView(...FAR_AWAY);
    t.layer.mount(WEST);
    const nearArrival = t.layer.ensureLoaded(...north(LIMIT - 30));
    const farArrival = t.layer.ensureLoaded(...north(LIMIT + 30));
    try {
      expect(t.requests).toContain(plaza.near);
      expect(t.requests).toContain(plaza.far);
      await farArrival;
      t.layer.updateView(...north(LIMIT + 30), true);
      expect(t.layer.shownLevels().plaza).toBe('far');
    } finally {
      releaseNear();
      await nearArrival;
      t.layer.dispose();
      t.materials.dispose();
    }
  });

  it('releases pending arrivals on disposal and ignores later completions', async () => {
    let release!: () => void;
    const loading = new Promise<void>((resolve) => { release = resolve; });
    const t = setup(() => loading);
    t.layer.mount(WEST);
    const arrival = t.layer.ensureLoaded(...north(5));
    expect(t.requests.length).toBeGreaterThan(0);
    t.layer.dispose();
    t.layer.dispose();
    await arrival;
    expect(t.signals.every((signal) => signal.aborted)).toBe(true);
    release();
    await t.idle();

    const requested = [...t.requests];
    t.layer.mount(WEST);
    await t.layer.ensureLoaded(...north(5));
    expect(t.requests).toEqual(requested);
    expect(t.layer.root.children).toHaveLength(0);
    expect(t.openings).toEqual([]);
    t.materials.dispose();
  });

  it('shows one plaza model when the other is missing', async () => {
    for (const [missing, level] of [[plaza.near, 'far'], [plaza.far!, 'near']] as const) {
      const t = setup((file) => (file === missing ? 404 : undefined));
      t.layer.mount(WEST);
      t.layer.updateView(...north(5));
      await t.idle();
      expect(t.layer.shownLevels().plaza).toBe(level);
    }
  });

  it('closes the ground out of sight and opens it again on return', async () => {
    const t = setup();
    t.layer.mount(WEST);
    t.layer.updateView(...north(5));
    await t.idle();
    t.layer.updateView(...FAR_AWAY);
    expect(t.openings.at(-1)).toBe(0);
    expect(t.layer.root.children.every((c) => !c.visible)).toBe(true);
    t.layer.updateView(...north(5));
    await t.idle();
    expect(t.openings.at(-1)).toBe(plaza.openings.length + stops.openings.length);
  });

  it('stays while one of its two chunks is loaded and frees everything with the last', async () => {
    const t = setup();
    for (let round = 0; round < 3; round++) {
      t.layer.mount(WEST);
      t.layer.mount(EAST);
      t.layer.updateView(...north(5));
      await t.idle();
      expect(t.layer.shownLevels().plaza).toBe('near');
      const freed: string[] = [];
      let meshes = 0;
      t.layer.root.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        meshes++;
        o.geometry.addEventListener('dispose', () => freed.push(o.name));
      });
      t.layer.unmount(WEST.id);
      expect(t.layer.shownLevels().plaza).toBe('near');
      expect(freed).toEqual([]);
      t.layer.unmount(EAST.id);
      expect(t.openings.at(-1)).toBe(0);
      expect(freed).toHaveLength(meshes);
      expect(meshes).toBeGreaterThan(15);
      expect(t.layer.root.children).toHaveLength(0);
    }
  });

  it('stops downloads when the car leaves while they run', async () => {
    const t = setup(() => new Promise((resolve) => setTimeout(resolve, 20)));
    t.layer.mount(WEST);
    t.layer.updateView(...north(5));
    t.layer.unmount(WEST.id);
    expect(t.signals.length).toBeGreaterThan(0);
    expect(t.signals.every((s) => s.aborted)).toBe(true);
    await t.idle();
    expect(t.openings).toEqual([]);
    expect(t.layer.root.children).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('prepares a fast-travel destination without showing it, then shows it at once', async () => {
    const t = setup();
    t.layer.updateView(...FAR_AWAY);
    t.layer.mount(WEST);
    t.layer.mount(EAST);
    await t.layer.ensureLoaded(...north(5));
    expect(t.openings).toEqual([]);
    t.layer.updateView(...north(5), true);
    expect(t.layer.shownLevels()).toEqual({ plaza: 'near', stops: 'near' });
    expect(t.openings).toEqual([plaza.openings.length + stops.openings.length]);
    // Nothing more is downloaded until the car drives off.
    expect(t.requests.sort()).toEqual([plaza.near, stops.near].sort());
    t.layer.updateView(...north(100));
    await t.idle();
    expect(t.requests).toContain(plaza.far);
  });

  it('does not hold up fast travel when the models fail or never come', async () => {
    const failed = setup(() => 500);
    failed.layer.mount(WEST);
    await failed.layer.ensureLoaded(...north(5));
    expect(failed.openings).toEqual([]);

    vi.useFakeTimers();
    try {
      const hung = setup(() => new Promise<void>(() => {}));
      hung.layer.mount(WEST);
      const wait = hung.layer.ensureLoaded(...north(5));
      await vi.advanceTimersByTimeAsync(5_000);
      await wait;
      expect(hung.openings).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('disposes shared images exactly once and rejects reuse', async () => {
    const { materials } = setup();
    const map = materials.get('glass').map!;
    const release = vi.fn();
    map.addEventListener('dispose',release);
    await materials.ensure(['glass','glass_roof']);
    expect(materials.gpuTextureBytes).toBeGreaterThan(0);
    materials.dispose(); materials.dispose();
    expect(release).toHaveBeenCalledTimes(1);
    expect(materials.gpuTextureBytes).toBe(0);
    await expect(materials.ensure(['glass'])).rejects.toThrow('disposed');
  });

  it('lights windows and lamps at night without another texture or program', () => {
    const { materials } = setup();
    const names = ['glass', 'window_frame', 'metal_panel', 'glass_roof', 'far_windows'];
    const versions = names.map((n) => materials.get(n).version);
    const bytes = materials.gpuTextureBytes;
    materials.setLight(LIGHT.night);
    expect(names.every((n) => materials.get(n).emissiveIntensity > 0)).toBe(true);
    expect(names.every((n) => materials.get(n).emissiveMap === null)).toBe(true);
    expect(materials.get('glass_roof').map).toBe(materials.get('glass').map);
    materials.setLight(LIGHT.day);
    expect(names.every((n) => materials.get(n).emissiveIntensity === 0)).toBe(true);
    expect(names.map((n) => materials.get(n).version)).toEqual(versions);
    expect(materials.gpuTextureBytes).toBe(bytes);
  });
});
