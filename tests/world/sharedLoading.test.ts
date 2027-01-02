import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import rawBuildings from '../../assets/world/buildings/buildings.json';
import rawStation from '../../assets/world/station/station.json';
import { buildingInteractionPoints, parseBuildingsData, toWorldXZ, type BuildingEntry } from '../../src/buildings3d/data.ts';
import { createBuildingLayer, SWITCH_HYSTERESIS, type BuildingLayer } from '../../src/buildings3d/layer.ts';
import { createSharedMaterials, type SharedMaterialSet } from '../../src/buildings3d/materials.ts';
import { parseStationData } from '../../src/station3d/data.ts';
import { createStationLayer, type StationLayer } from '../../src/station3d/layer.ts';
import { prepareGlbModel, unpack } from '../../src/world3d/modelLoading.ts';

const BUILDING_DIR = path.resolve('assets/world/buildings');
const BUILDING_BASE = 'http://game.test/buildings/';
const buildingsData = parseBuildingsData(rawBuildings);
const informatik = buildingsData.buildings.find((b) => b.id === 'informatik')!;
const INFORMATIK_LIMIT = informatik.switchDistanceM;

const STATION_DIR = path.resolve('assets/world/station');
const STATION_BASE = 'http://game.test/station/';
const stationData = parseStationData(rawStation);
const [plaza, stops] = stationData.parts;
const STATION_LIMIT = plaza.switchDistanceM!.desktop;
const WEST = { id: 'c_2030_21596', originX: -500, originZ: -250, size: 250, stride: 1 as const };

function informatikAt(b: BuildingEntry, d: number): [number, number] {
  const outline = buildingInteractionPoints(b);
  return toWorldXZ(b, Math.max(...outline.map((p) => p[0])) + d, (Math.min(...outline.map((p) => p[1])) + Math.max(...outline.map((p) => p[1]))) / 2);
}

/** Camera `d` metres north of the plaza. */
const north = (d: number): [number, number] => [-251.85, plaza.box[1] - d];

type BuildingRespond = (file: string, signal: AbortSignal) => Response | Promise<Response> | undefined;

function buildingSetup(options: {
  respond?: BuildingRespond;
  missing?: (file: string) => boolean;
  profile?: 'desktop' | 'mobile';
} = {}) {
  const requests: string[] = [];
  const signals: AbortSignal[] = [];
  const shown: [string, boolean][] = [];
  let time = 0;
  const state = { respond: options.respond, missing: options.missing ?? (() => false) };
  const profile = options.profile ?? 'desktop';
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const file = url.slice(BUILDING_BASE.length);
    requests.push(file);
    const signal = init?.signal as AbortSignal;
    if (signal) signals.push(signal);
    const custom = await state.respond?.(file, signal);
    if (custom) return custom;
    if (state.missing(file)) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(fs.readFileSync(path.join(BUILDING_DIR, file))));
  };
  const loadImage = async () => ({ width: 512, height: 512 }) as unknown as TexImageSource;
  const dataUrl = `${BUILDING_BASE}buildings.json`;
  const materials = createSharedMaterials({ data: buildingsData, dataUrl, profile, maxAnisotropy: 1, loadImage });
  const layer = createBuildingLayer({
    data: { ...buildingsData, buildings: [informatik] },
    dataUrl, materials, profile, maxAnisotropy: 1, chunkSize: 250, fetchImpl, loadImage,
    onShown: (id, on) => shown.push([id, on]),
    now: () => time,
    nextFrame: (callback) => void setTimeout(callback, 0),
  });
  const chunk = { id: informatik.chunk, originX: -250, originZ: -250, size: 250, stride: 1 as const };
  const terrainMaterial = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
  layer.chunkBuilt({
    meta: { id: chunk.id, worldPosition: [-250, 0, -250], roofTexture: { boundsLocal: [0, 0, 250, 250] } } as never,
    terrainMaterial, roofTexture: new THREE.Texture(),
  });
  const root = layer.mount(chunk) as THREE.Group;
  const view = (d: number) => layer.updateView(...informatikAt(informatik, d));
  const idle = () => vi.waitFor(() => expect(layer.pending).toBe(0), { timeout: 5000 });
  const visible = () => root.children[0].children.filter((c) => c.visible).map((c) => c.name);
  const models = () => root.children[0].children.map((c) => c.name);
  return {
    layer, materials, requests, signals, shown, root, state, view, idle, visible, models,
    advance: (ms: number) => (time += ms),
  };
}

type StationReply = void | number | ArrayBuffer | Response | Promise<void | number | ArrayBuffer | Response>;
type StationRespond = (file: string, signal: AbortSignal) => StationReply;

function stationSetup(options: { respond?: StationRespond } = {}) {
  const requests: string[] = [];
  const openings: number[] = [];
  const signals: AbortSignal[] = [];
  let time = 0;
  const state: { respond: StationRespond } = { respond: options.respond ?? (() => undefined) };
  const materials = createSharedMaterials({
    data: buildingsData, dataUrl: `${BUILDING_BASE}buildings.json`,
    profile: 'desktop', maxAnisotropy: 1,
    loadImage: async () => ({ width: 1, height: 1 }) as unknown as TexImageSource,
  });
  const layer = createStationLayer({
    data: stationData, dataUrl: `${STATION_BASE}station.json`, materials, profile: 'desktop',
    async fetchImpl(url, init) {
      const file = url.slice(STATION_BASE.length);
      requests.push(file);
      const signal = init?.signal as AbortSignal;
      if (signal) signals.push(signal);
      const reply = await state.respond(file, signal);
      if (reply instanceof Response) return reply;
      if (reply instanceof ArrayBuffer) return new Response(reply);
      if (typeof reply === 'number') return new Response(null, { status: reply });
      return new Response(new Uint8Array(fs.readFileSync(path.join(STATION_DIR, file))));
    },
    setOpenings(list) {
      openings.push(list.length);
      const shown = layer.root.children.filter((c) => c.visible).map((c) => c.name.split(':')[0]);
      const expected = stationData.parts.filter((p) => shown.includes(p.id)).flatMap((p) => p.openings);
      expect(list).toEqual(expected);
    },
    now: () => time,
    nextFrame: (callback) => void setTimeout(callback, 0),
  });
  const idle = () => vi.waitFor(() => expect(layer.pending).toBe(0), { timeout: 5000 });
  return {
    layer, materials, requests, openings, signals, state, idle,
    advance: (ms: number) => (time += ms),
  };
}

function disposeStation(t: { layer: StationLayer; materials: SharedMaterialSet }): void {
  t.layer.dispose();
  t.materials.dispose();
}

function disposeBuilding(t: { layer: BuildingLayer; materials: SharedMaterialSet }): void {
  t.layer.dispose();
  t.materials.dispose();
}

async function collapsedGlb(file: string): Promise<ArrayBuffer> {
  const buf = new Uint8Array(await unpack(new Response(new Uint8Array(fs.readFileSync(path.join(BUILDING_DIR, file))))));
  const view = new DataView(buf.buffer);
  const oldLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + oldLength)));
  for (const node of gltf.nodes) {
    delete node.matrix;
    node.scale = [0, 0, 0];
  }
  const json = new TextEncoder().encode(JSON.stringify(gltf));
  const paddedLength = json.length + (4 - json.length % 4) % 4;
  const tail = buf.subarray(20 + oldLength);
  const changed = new Uint8Array(20 + paddedLength + tail.length);
  changed.set(buf.subarray(0, 20));
  changed.fill(32, 20, 20 + paddedLength);
  changed.set(json, 20);
  changed.set(tail, 20 + paddedLength);
  const header = new DataView(changed.buffer);
  header.setUint32(8, changed.length, true);
  header.setUint32(12, paddedLength, true);
  return changed.buffer;
}

describe('characterisation: building and station loading', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warn.mockRestore(); });

  describe('buildings', () => {
    it('loads the far model first, then the near model, with hysteresis and no repeated requests', async () => {
      const t = buildingSetup();
      try {
        t.view(400);
        await t.idle();
        expect(t.requests).toEqual([informatik.distantGlb]);
        expect(t.visible()).toEqual(['informatik:far']);

        // Just outside the near-fetch margin: no near request.
        t.view(INFORMATIK_LIMIT + 61);
        await t.idle();
        expect(t.requests).toEqual([informatik.distantGlb]);

        // Inside the near-fetch margin the near model is prepared but far stays shown.
        t.view(INFORMATIK_LIMIT + 59);
        await t.idle();
        expect(t.requests).toEqual([informatik.distantGlb, informatik.detailedGlb]);
        expect(t.visible()).toEqual(['informatik:far']);

        t.view(INFORMATIK_LIMIT - 1);
        expect(t.layer.shownLevels().informatik).toBe('near');
        expect(t.visible()).toEqual(['informatik:near']);

        t.view(INFORMATIK_LIMIT * SWITCH_HYSTERESIS);
        expect(t.layer.shownLevels().informatik).toBe('near');
        t.view(INFORMATIK_LIMIT * SWITCH_HYSTERESIS + 1);
        expect(t.layer.shownLevels().informatik).toBe('far');
        expect(t.visible()).toEqual(['informatik:far']);
        expect(t.models()).toEqual(['informatik:far', 'informatik:near']);

        t.view(INFORMATIK_LIMIT - 1);
        expect(t.layer.shownLevels().informatik).toBe('near');
        expect(t.requests).toEqual([informatik.distantGlb, informatik.detailedGlb]);
        expect(t.shown).toEqual([['informatik', true]]);
      } finally { disposeBuilding(t); }
    });

    it('retries a failed model with growing pauses and gives up after the third failure', async () => {
      const t = buildingSetup({ missing: () => true });
      try {
        t.view(400);
        await t.idle();
        expect(t.requests).toEqual([informatik.distantGlb]);

        t.advance(999);
        t.view(400);
        expect(t.requests).toHaveLength(1);
        t.advance(1);
        t.view(400);
        await t.idle();
        expect(t.requests).toHaveLength(2);

        t.advance(1_999);
        t.view(400);
        expect(t.requests).toHaveLength(2);
        t.advance(1);
        t.view(400);
        await t.idle();
        expect(t.requests).toHaveLength(3);
        expect(warn).toHaveBeenCalledTimes(3);

        t.advance(300_000);
        t.view(400);
        await t.idle();
        expect(t.requests).toHaveLength(3);
        expect(t.layer.shownLevels().informatik).toBeNull();
      } finally { disposeBuilding(t); }
    });

    it('keeps the LoD2 body when model files are missing and recovers when they return', async () => {
      const t = buildingSetup({ missing: (file) => file.endsWith('.glb.gz') });
      try {
        t.view(50);
        await t.idle();
        expect(t.requests).toHaveLength(2);
        expect(t.layer.shownLevels().informatik).toBeNull();
        expect(t.visible()).toEqual([]);
        expect(t.shown).toEqual([]);

        // Still waiting in backoff: no extra requests.
        t.view(50);
        expect(t.requests).toHaveLength(2);

        t.state.missing = () => false;
        t.advance(1_001);
        t.view(50);
        await t.idle();
        expect(t.requests).toHaveLength(4);
        expect(t.visible()).toEqual(['informatik:near']);
        expect(t.shown).toEqual([['informatik', true]]);
      } finally { disposeBuilding(t); }
    });

    it('aborts downloads on dispose, releases waiters and drops a model that arrives late', async () => {
      let release!: (response: Response) => void;
      const answer = new Promise<Response>((resolve) => { release = resolve; });
      const t = buildingSetup({ respond: (file) => file === informatik.distantGlb ? answer : undefined });
      const arrival = t.layer.ensureLoaded(...informatikAt(informatik, 200));
      try {
        t.view(400);
        expect(t.requests).toEqual([informatik.distantGlb]);
        expect(t.layer.pending).toBeGreaterThan(0);

        t.layer.dispose();
        await expect(arrival).resolves.toBeUndefined();
        expect(t.signals.length).toBeGreaterThan(0);
        expect(t.signals.every((signal) => signal.aborted)).toBe(true);
        await t.idle();
        expect(t.layer.shownLevels()).toEqual({});

        release(new Response(new Uint8Array(fs.readFileSync(path.join(BUILDING_DIR, informatik.distantGlb)))));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(t.layer.pending).toBe(0);
        expect(t.layer.shownLevels()).toEqual({});
        expect(t.root.children[0].children).toHaveLength(0);
        expect(t.shown).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        t.materials.dispose();
      }
    });
  });

  describe('station', () => {
    it('loads far then near with hysteresis and keeps the ground cuts stable across the switch', async () => {
      const t = stationSetup();
      try {
        t.layer.mount(WEST);
        t.layer.updateView(...north(STATION_LIMIT + 70));
        await t.idle();
        expect(t.requests).not.toContain(plaza.near);
        expect(t.requests).toContain(plaza.far);
        expect(t.layer.shownLevels().plaza).toBe('far');
        t.layer.updateView(...north(STATION_LIMIT + 1));
        await t.idle();
        expect(t.layer.shownLevels().plaza).toBe('far');
        t.layer.updateView(...north(STATION_LIMIT - 1));
        expect(t.layer.shownLevels().plaza).toBe('near');
        const cuts = t.openings.length;

        t.layer.updateView(...north(STATION_LIMIT * SWITCH_HYSTERESIS - 1));
        expect(t.layer.shownLevels().plaza).toBe('near');
        t.layer.updateView(...north(STATION_LIMIT * SWITCH_HYSTERESIS + 1));
        expect(t.layer.shownLevels().plaza).toBe('far');
        t.layer.updateView(...north(STATION_LIMIT - 1));
        expect(t.layer.shownLevels().plaza).toBe('near');
        expect(t.openings).toHaveLength(cuts);
        expect(t.openings.at(-1)).toBe(plaza.openings.length + stops.openings.length);
        expect(t.requests.filter((file) => file === plaza.near)).toHaveLength(1);
        expect(t.requests.filter((file) => file === plaza.far)).toHaveLength(1);
      } finally { disposeStation(t); }
    });

    it('retries failures without the building three-attempt limit and recovers when files return', async () => {
      const t = stationSetup({ respond: () => 404 });
      try {
        t.layer.mount(WEST);
        const view = () => t.layer.updateView(...north(5));
        view();
        await t.idle();
        expect(t.layer.shownLevels().plaza).toBeNull();
        expect(t.openings).toEqual([]);
        const plazaNearCount = () => t.requests.filter((file) => file === plaza.near).length;
        expect(plazaNearCount()).toBe(1);

        t.advance(1_001); view(); await t.idle();
        expect(plazaNearCount()).toBe(2);
        t.advance(2_001); view(); await t.idle();
        expect(plazaNearCount()).toBe(3);
        t.advance(4_001); view(); await t.idle();
        expect(plazaNearCount()).toBe(4);
        expect(warn.mock.calls.length).toBeGreaterThanOrEqual(4);

        // Another retry still comes after the exponential delay.
        t.advance(8_001);
        t.state.respond = () => undefined;
        view();
        await t.idle();
        expect(t.requests.length).toBeGreaterThan(0);
        expect(t.layer.shownLevels().plaza).toBe('near');
        expect(t.openings.at(-1)).toBe(plaza.openings.length + stops.openings.length);
      } finally { disposeStation(t); }
    });

    it('keeps the ground closed when files are lost and opens it when a retry succeeds', async () => {
      const t = stationSetup({ respond: () => 404 });
      try {
        t.layer.mount(WEST);
        t.layer.updateView(...north(5));
        await t.idle();
        expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
        expect(t.openings).toEqual([]);
        expect(t.layer.occluders()).toEqual([]);

        t.state.respond = () => undefined;
        t.advance(1_001);
        t.layer.updateView(...north(5));
        await t.idle();
        expect(t.layer.shownLevels()).toEqual({ plaza: 'near', stops: 'near' });
        expect(t.openings.at(-1)).toBe(plaza.openings.length + stops.openings.length);
        expect(t.layer.occluders()).toHaveLength(2);
      } finally { disposeStation(t); }
    });

    it('aborts downloads on dispose, releases arrivals and ignores models that arrive late', async () => {
      let release!: (response: Response) => void;
      const answer = new Promise<Response>((resolve) => { release = resolve; });
      const t = stationSetup({ respond: (file) => file === plaza.near ? answer : undefined });
      t.layer.mount(WEST);
      const arrival = t.layer.ensureLoaded(...north(5));
      try {
        t.layer.updateView(...north(5));
        expect(t.requests).toContain(plaza.near);
        expect(t.layer.pending).toBeGreaterThan(0);

        t.layer.dispose();
        await expect(arrival).resolves.toBeUndefined();
        expect(t.signals.length).toBeGreaterThan(0);
        expect(t.signals.every((signal) => signal.aborted)).toBe(true);
        await t.idle();

        release(new Response(new Uint8Array(fs.readFileSync(path.join(STATION_DIR, plaza.near)))));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(t.layer.pending).toBe(0);
        expect(t.layer.root.children).toHaveLength(0);
        expect(t.openings).toEqual([]);
        expect(t.layer.shownLevels()).toEqual({ plaza: null, stops: null });
      } finally {
        t.materials.dispose();
      }
    });
  });

  describe('shared loading invariants', () => {
    it('pins literal hysteresis 1.1 and the literal 140/154 m and 150/165 m switch boundaries', async () => {
      expect(SWITCH_HYSTERESIS).toBe(1.1);

      const building = buildingSetup();
      try {
        building.view(400);
        await building.idle();
        building.view(100);
        await building.idle();
        expect(building.layer.shownLevels().informatik).toBe('near');
        building.view(153.9);
        expect(building.layer.shownLevels().informatik).toBe('near');
        building.view(154.1);
        expect(building.layer.shownLevels().informatik).toBe('far');
        building.view(140.1);
        expect(building.layer.shownLevels().informatik).toBe('far');
        building.view(139.9);
        expect(building.layer.shownLevels().informatik).toBe('near');
      } finally { disposeBuilding(building); }

      const station = stationSetup();
      try {
        station.layer.mount(WEST);
        station.layer.updateView(...north(220));
        await station.idle();
        station.layer.updateView(...north(100));
        await station.idle();
        expect(station.layer.shownLevels().plaza).toBe('near');
        station.layer.updateView(...north(164.9));
        expect(station.layer.shownLevels().plaza).toBe('near');
        station.layer.updateView(...north(165.1));
        expect(station.layer.shownLevels().plaza).toBe('far');
        station.layer.updateView(...north(150.1));
        expect(station.layer.shownLevels().plaza).toBe('far');
        station.layer.updateView(...north(149.9));
        expect(station.layer.shownLevels().plaza).toBe('near');
      } finally { disposeStation(station); }
    });

    it('disposes geometry and own materials but not shared materials when loading fails after createModel', async () => {
      const bytes = await collapsedGlb(informatik.distantGlb);
      const own = new THREE.MeshStandardMaterial({ name: 'own' });
      const shared = new THREE.MeshStandardMaterial({ name: 'shared' });
      let ownDisposed = 0;
      let sharedDisposed = 0;
      own.addEventListener('dispose', () => { ownDisposed++; });
      shared.addEventListener('dispose', () => { sharedDisposed++; });
      const geometries = new Set<THREE.BufferGeometry>();
      const disposed = new Set<THREE.BufferGeometry>();
      let model: THREE.Group | null = null;
      let first = true;
      const ensure = vi.fn(async () => {});
      const frame = vi.fn(async () => {});
      const upload = vi.fn();
      const attach = vi.fn();
      const loader = new GLTFLoader();
      await expect(prepareGlbModel({
        url: `http://game.test/buildings/${informatik.distantGlb}`,
        fetchImpl: async () => new Response(new Uint8Array(bytes)),
        loader,
        materials: { ensure },
        signal: new AbortController().signal,
        progress: () => {},
        frame,
        upload,
        createModel(gltf) {
          const group = new THREE.Group();
          group.name = 'failed';
          group.add(gltf.scene);
          model = group;
          return group;
        },
        bindMesh(mesh) {
          geometries.add(mesh.geometry);
          mesh.geometry.addEventListener('dispose', () => { disposed.add(mesh.geometry); });
          if (first) {
            first = false;
            mesh.material = own;
            mesh.userData.ownMaterial = true;
            return own.name;
          }
          mesh.material = shared;
          return shared.name;
        },
        attach,
      })).rejects.toThrow('No drawable mesh');
      expect(model).not.toBeNull();
      expect(model!.parent).toBeNull();
      expect(geometries.size).toBeGreaterThan(1);
      expect(disposed.size).toBe(geometries.size);
      for (const geometry of geometries) expect(disposed.has(geometry)).toBe(true);
      expect(ownDisposed).toBe(1);
      expect(sharedDisposed).toBe(0);
      expect(ensure).not.toHaveBeenCalled();
      expect(frame).not.toHaveBeenCalled();
      expect(upload).not.toHaveBeenCalled();
      expect(attach).not.toHaveBeenCalled();
    });

    it('starts no material work and disposes geometry when aborted between parse and ensure/upload', async () => {
      const bytes = fs.readFileSync(path.join(BUILDING_DIR, informatik.distantGlb));
      const loader = new GLTFLoader();
      const parse = loader.parseAsync.bind(loader);
      const controller = new AbortController();
      const parseSpy = vi.spyOn(loader, 'parseAsync').mockImplementation(async (data, path) => {
        const gltf = await parse(data, path);
        controller.abort();
        return gltf;
      });
      const geometries = new Set<THREE.BufferGeometry>();
      const disposed = new Set<THREE.BufferGeometry>();
      const ensure = vi.fn(async () => {});
      const frame = vi.fn(async () => {});
      const upload = vi.fn();
      const attach = vi.fn();
      try {
        await expect(prepareGlbModel({
          url: `http://game.test/buildings/${informatik.distantGlb}`,
          fetchImpl: async () => new Response(new Uint8Array(bytes)),
          loader,
          materials: { ensure },
          signal: controller.signal,
          progress: () => {},
          frame,
          upload,
          createModel(gltf) {
            const group = new THREE.Group();
            group.name = 'aborted';
            group.add(gltf.scene);
            return group;
          },
          bindMesh(mesh) {
            geometries.add(mesh.geometry);
            mesh.geometry.addEventListener('dispose', () => { disposed.add(mesh.geometry); });
            return (mesh.material as THREE.Material).name;
          },
          attach,
        })).rejects.toThrow();
        expect(controller.signal.aborted).toBe(true);
        expect(geometries.size).toBeGreaterThan(0);
        expect(disposed.size).toBe(geometries.size);
        for (const geometry of geometries) expect(disposed.has(geometry)).toBe(true);
        expect(ensure).not.toHaveBeenCalled();
        expect(frame).not.toHaveBeenCalled();
        expect(upload).not.toHaveBeenCalled();
        expect(attach).not.toHaveBeenCalled();
      } finally {
        parseSpy.mockRestore();
      }
    });
  });
});
