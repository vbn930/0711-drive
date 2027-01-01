import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { QUALITY, type ChunkContext, type ChunkLayer, type QualityProfile } from '../contracts/app.ts';
import { NEAR_DROP_MARGIN_M, NEAR_FETCH_MARGIN_M, SWITCH_HYSTERESIS, unpack, hasDrawableTriangle } from '../buildings3d/layer.ts';
import { GROUND_MATERIALS, type SharedMaterialSet } from '../buildings3d/materials.ts';
import { resolveRelativeUrl, type FetchLike } from '../world3d/loader.ts';
import type { GpuPreparer } from '../world3d/materials.ts';
import type { GroundOpening } from '../world3d/openings.ts';
import { onNextFrame, REQUEST_TIMEOUT_MS, RETRY_BASE_MS, RETRY_MAX_MS } from '../world3d/streamer.ts';
import type { StationData, StationPart } from './data.ts';

/** `ensureLoaded` waits this long for the models of a destination; without them the ground stays closed. */
const ENSURE_TIMEOUT_MS = 5_000;

/** Suppress prefetch until the camera has moved this far from the actual arrival. */
const ARRIVAL_RADIUS_M = 20;

export type StationLevel = 'near' | 'far';

interface Model {
  file: string;
  /** Set only once every mesh and picture is on the GPU. */
  value: THREE.Group | null;
  controller: AbortController | null;
  attempts: number;
  retryAt: number;
}

interface Part {
  data: StationPart;
  models: Partial<Record<StationLevel, Model>>;
  shown: StationLevel | null;
  /** Invisible walls for the camera ray. */
  walls: THREE.Mesh | null;
}

interface Point {
  x: number;
  z: number;
}

export interface StationLayerOptions {
  data: StationData;
  /** URL of station.json; the models are relative to it. */
  dataUrl: string;
  materials: SharedMaterialSet;
  profile: QualityProfile;
  fetchImpl: FetchLike;
  /** Opens the ground under exactly the parts that are drawn. Called in the same step that shows or hides them. */
  setOpenings(openings: readonly GroundOpening[]): void;
  now?: () => number;
  nextFrame?: (callback: () => void) => void;
  requestTimeoutMs?: number;
}

export interface StationLayer extends ChunkLayer {
  /** Holds the models; the station lies on two chunks, so it belongs to neither. */
  readonly root: THREE.Group;
  /** Call once per frame with the camera position; mark actual spawn/teleport, not a pending request. */
  updateView(x: number, z: number, arrived?: boolean): void;
  /** Resolves when the parts seen from a destination are ready or have failed. Never rejects. */
  ensureLoaded(x: number, z: number, signal?: AbortSignal): Promise<void>;
  setPreparer(preparer: GpuPreparer | null): void;
  setProfile(profile: QualityProfile): void;
  setViewDistanceScale(scale: number): void;
  occluders(): THREE.Object3D[];
  /** What is drawn of each part; null means closed ground. */
  shownLevels(): Record<string, StationLevel | null>;
  shownLevel(id: string): StationLevel | null;
  readonly pending: number;
}

function distanceTo([x0, z0, x1, z1]: StationPart['box'], p: Point): number {
  return Math.hypot(Math.max(x0 - p.x, 0, p.x - x1), Math.max(z0 - p.z, 0, p.z - z1));
}

function wallMesh(walls: StationData['cameraWalls'][string] | undefined): THREE.Mesh | null {
  if (!walls?.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(walls.flatMap(([x0, z0, x1, z1, foot, top]) => [
    x0, foot, z0, x1, foot, z1, x1, top, z1,
    x0, foot, z0, x1, top, z1, x0, top, z0,
  ]), 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
}

export function createStationLayer(options: StationLayerOptions): StationLayer {
  const { data, dataUrl, materials, fetchImpl, setOpenings } = options;
  const now = options.now ?? (() => performance.now());
  const nextFrame = options.nextFrame ?? onNextFrame;
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const frame = () => new Promise<void>((resolve) => nextFrame(resolve));
  const loader = new GLTFLoader();
  const root = new THREE.Group();
  root.name = 'station';
  const mounted = new Set<string>();
  const pins = new Set<Point>();
  const waiters = new Set<() => void>();
  let profile = options.profile;
  let scale = 1;
  let camera: Point | null = null;
  /** Where the last start or fast travel ended, until the camera leaves it. */
  let arrival: Point | null = null;
  let preparer: GpuPreparer | null = null;
  let pending = 0;
  let disposed = false;

  const newModel = (file: string): Model => ({ file, value: null, controller: null, attempts: 0, retryAt: 0 });
  const parts = data.parts.map((part): Part => ({
    data: part,
    models: { near: newModel(part.near), ...(part.far && { far: newModel(part.far) }) },
    shown: null,
    walls: wallMesh(data.cameraWalls[part.id]),
  }));

  const hideDistance = ({ data: d }: Part) => (d.hideDistanceM?.[profile] ?? QUALITY[profile].fogFarM) * scale;
  const switchDistance = ({ data: d }: Part) => (d.far ? d.switchDistanceM![profile] * scale : Infinity);

  function disposeModel(model: THREE.Group): void {
    model.removeFromParent();
    model.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
  }

  async function load(part: Part, level: StationLevel, signal: AbortSignal, progress: () => void): Promise<THREE.Group> {
    const url = resolveRelativeUrl(dataUrl, part.models[level]!.file);
    const res = await fetchImpl(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    progress();
    const buffer = await unpack(res);
    signal.throwIfAborted();
    progress();
    const gltf = await loader.parseAsync(buffer, '');
    const model = new THREE.Group();
    model.name = `${part.data.id}:${level}`;
    model.position.set(...part.data.position);
    model.add(gltf.scene);
    const meshes: THREE.Mesh[] = [];
    try {
      gltf.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        meshes.push(o);
        const parsed = o.material as THREE.Material;
        o.material = materials.get(parsed.name);
        parsed.dispose();
        // Cars throw their shadow on the pavement as they do on the road beside it.
        o.receiveShadow = (GROUND_MATERIALS as readonly string[]).includes(parsed.name);
      });
      // A wholly collapsed component may leave the opened ground unsupported.
      model.updateMatrixWorld(true);
      if (meshes.length === 0 || !meshes.every(hasDrawableTriangle)) {
        throw new Error(`No drawable mesh in one or more components of ${url}`);
      }
      signal.throwIfAborted();
      progress();
      await materials.ensure(new Set(meshes.map((m) => (m.material as THREE.Material).name)));
      progress();
      for (const mesh of meshes) {
        await frame();
        signal.throwIfAborted();
        preparer?.uploadObjects([mesh]);
        progress();
      }
      signal.throwIfAborted();
      model.visible = false;
      root.add(model);
      return model;
    } catch (err) {
      disposeModel(model);
      throw err;
    }
  }

  function start(part: Part, level: StationLevel): void {
    const model = part.models[level];
    if (!model || model.value || model.controller || now() < model.retryAt) return;
    const controller = new AbortController();
    model.controller = controller;
    pending++;
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (model.controller === controller) model.controller = null;
      pending--;
      refresh();
      for (const check of [...waiters]) check();
    };
    const fail = (err: unknown) => {
      model.retryAt = now() + Math.min(RETRY_BASE_MS * 2 ** model.attempts, RETRY_MAX_MS);
      model.attempts++;
      console.warn(`Could not load the station (${part.data.id}, ${level}); the ground stays closed without it`, err);
    };
    // The deadline is for one stalled step, not for the whole load.
    const progress = () => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        fail(new Error(`Timed out after ${requestTimeoutMs} ms`));
        controller.abort();
      }, requestTimeoutMs);
    };
    progress();
    // A download or decoder may ignore the signal. The microtask lets a drop finish first.
    controller.signal.addEventListener('abort', () => queueMicrotask(finish), { once: true });
    load(part, level, controller.signal, progress)
      .then((value) => {
        if (controller.signal.aborted) {
          disposeModel(value);
          return;
        }
        model.value = value;
        model.attempts = 0;
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) fail(err);
      })
      .finally(finish);
  }

  function drop(part: Part, level: StationLevel): void {
    const model = part.models[level];
    if (!model) return;
    model.controller?.abort();
    if (model.value) disposeModel(model.value);
    part.models[level] = newModel(model.file);
  }

  function choose(part: Part, d: number): StationLevel | null {
    // The hiding distance has the same hysteresis as the switch: the ground is cut again each time.
    if (d > hideDistance(part) * (part.shown ? 1 : 1 / SWITCH_HYSTERESIS)) return null;
    const { near, far } = part.models;
    const limit = switchDistance(part) * (part.shown === 'near' ? SWITCH_HYSTERESIS : 1);
    if (d <= limit && near!.value) return 'near';
    if (far?.value) return 'far';
    // A lost far model must not close the plaza while the near one is still there.
    return near!.value ? 'near' : null;
  }

  /** Shows the right models and opens the ground under exactly those, in one step. */
  function show(levels: (StationLevel | null)[]): void {
    let changed = false;
    parts.forEach((part, i) => {
      const level = levels[i];
      if (part.shown === level) return;
      changed ||= (part.shown === null) !== (level === null);
      part.shown = level;
      for (const key of ['near', 'far'] as const) {
        const model = part.models[key]?.value;
        if (model) model.visible = key === level;
      }
    });
    if (changed) setOpenings(parts.filter((p) => p.shown).flatMap((p) => p.data.openings));
  }

  function refresh(): void {
    if (disposed || !camera || mounted.size === 0) return;
    const view = camera;
    // At the start and after fast travel nothing is fetched in advance until the car has driven off.
    if (arrival && Math.hypot(view.x - arrival.x, view.z - arrival.z) > ARRIVAL_RADIUS_M) arrival = null;
    const margin = arrival || pins.size > 0 ? 0 : NEAR_FETCH_MARGIN_M;
    show(parts.map((part) => choose(part, distanceTo(part.data.box, view))));
    for (const part of parts) {
      const distances = [view, ...pins].map((p) => distanceTo(part.data.box, p));
      const reach = Math.min(...distances);
      const hide = hideDistance(part);
      const limit = Math.min(switchDistance(part), hide);
      const nearFailed = part.models.near!.attempts > 0;
      if (distances.some((d) => d <= hide + margin && (d > limit - margin || nearFailed))) start(part, 'far');
      // The small far model first: it is what most of the approach shows.
      if (reach <= limit + margin && !part.models.far?.controller) start(part, 'near');
      else if (reach > limit + NEAR_DROP_MARGIN_M && part.shown !== 'near') drop(part, 'near');
    }
  }

  const settled = (m: Model | undefined) => !m || m.value !== null || (m.attempts > 0 && !m.controller);

  return {
    id: 'station',
    root,

    mount(chunk: ChunkContext) {
      if (disposed) return null;
      if (data.chunks.includes(chunk.id)) mounted.add(chunk.id);
      return null;
    },

    setStride() {},

    unmount(chunkId) {
      if (!mounted.delete(chunkId) || mounted.size > 0) return;
      show(parts.map(() => null));
      for (const part of parts) {
        drop(part, 'near');
        drop(part, 'far');
      }
      for (const check of [...waiters]) check();
    },

    updateView(x, z, arrived = false) {
      camera = { x, z };
      if (arrived) arrival = camera;
      refresh();
    },

    ensureLoaded(x, z, signal) {
      if (disposed || signal?.aborted) return Promise.resolve();
      const pin = { x, z };
      pins.add(pin);
      camera ??= pin;
      refresh();
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', finish);
          waiters.delete(check);
          pins.delete(pin);
          resolve();
        };
        const check = () => {
          if (mounted.size > 0) {
            for (const part of parts) {
              const d = distanceTo(part.data.box, pin);
              if (d > hideDistance(part)) continue;
              const { near, far } = part.models;
              if (d > switchDistance(part) || (near!.attempts > 0 && !near!.value)) {
                if (!settled(far)) return;
              } else if (!settled(near)) return;
            }
          }
          finish();
        };
        const timer = setTimeout(finish, ENSURE_TIMEOUT_MS);
        signal?.addEventListener('abort', finish, { once: true });
        waiters.add(check);
        check();
      });
    },

    setPreparer(next) {
      preparer = next;
    },

    setProfile(next) {
      profile = next;
    },

    setViewDistanceScale(next) {
      scale = next;
    },

    occluders: () => parts.flatMap((p) => (p.shown && p.walls ? [p.walls] : [])),

    shownLevel: id => {
      for (const part of parts) if (part.data.id === id) return part.shown;
      return null;
    },
    shownLevels: () => Object.fromEntries(parts.map((p) => [p.data.id, p.shown])),

    get pending() {
      return pending;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of [...mounted]) this.unmount(id);
      arrival = null;
      preparer = null;
      for (const { walls } of parts) {
        walls?.geometry.dispose();
        (walls?.material as THREE.Material | undefined)?.dispose();
      }
      root.removeFromParent();
    },
  };
}
