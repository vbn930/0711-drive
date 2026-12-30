import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ChunkContext, ChunkLayer, QualityProfile } from '../contracts/app.ts';
import { createChunkOrthoTexture, type GpuPreparer } from '../world3d/materials.ts';
import { resolveRelativeUrl, type FetchLike } from '../world3d/loader.ts';
import { onNextFrame, REQUEST_TIMEOUT_MS, RETRY_BASE_MS, RETRY_MAX_MS, type BuiltChunk } from '../world3d/streamer.ts';

import { buildingInteractionPoints, toModelXZ, type BuildingEntry, type BuildingsData, type GroundEntry } from './data.ts';
import { parseFarNight } from './farNight.ts';
import { GROUND_MATERIALS, type AerialRoof, type LoadImage, type SharedMaterialSet } from './materials.ts';

/** Back to the far model only this much beyond the switch distance, so it cannot flicker. */
export const SWITCH_HYSTERESIS = 1.1;
/** The near model is fetched this far before the switch and dropped this far after it. */
export const NEAR_FETCH_MARGIN_M = 60;
export const NEAR_DROP_MARGIN_M = 150;
/** Ground pictures are fetched this far before the made ground starts to show. */
const GROUND_FETCH_MARGIN_M = 60;
/** Made ground that arrives late fades in instead of jumping. */
const GROUND_FADE_IN_S = 0.6;
/** `ensureLoaded` waits for buildings within this distance, but never longer than the limit. */
const ENSURE_RADIUS_M = 300;
const ENSURE_TIMEOUT_MS = 5_000;
/** The chase camera stays within this distance of a car that has not moved. */
const START_RADIUS_M = 20;

type Level = 'near' | 'far';

const ALWAYS_AERIAL: AerialRoof['fade'] = { value: new THREE.Vector2(0, 0.01) };

/** One download with retries. `value` is set only once everything is on the GPU. */
interface Resource<T> {
  value: T | null;
  controller: AbortController | null;
  attempts: number;
  retryAt: number;
}

interface Slot {
  entry: BuildingEntry;
  group: THREE.Group;
  box: { minX: number; maxX: number; minZ: number; maxZ: number };
  roof: { texture: THREE.Texture; rect: AerialRoof['rect'] } | null;
  /** Camera distances over which the near roofs turn into the aerial image. */
  roofFade: THREE.IUniform<THREE.Vector2>;
  models: Record<Level, Resource<THREE.Group>>;
  shown: Level | null;
}

interface GroundSlot {
  entry: GroundEntry;
  mask: THREE.Texture;
  ready: THREE.IUniform<number>;
  resource: Resource<true>;
  bytes: number;
  box: { minX: number; maxX: number; minZ: number; maxZ: number };
}

interface Point {
  x: number;
  z: number;
}

export interface BuildingLayerOptions {
  data: BuildingsData;
  /** URL of buildings.json; every file is relative to it. */
  dataUrl: string;
  materials: SharedMaterialSet;
  profile: QualityProfile;
  maxAnisotropy: number;
  chunkSize: number;
  fetchImpl: FetchLike;
  /** A model replaces the LoD2 body (true), or the LoD2 body is needed again (false). */
  onShown(id: string, shown: boolean): void;
  loadImage?: LoadImage;
  now?: () => number;
  nextFrame?: (callback: () => void) => void;
  requestTimeoutMs?: number;
}

export interface BuildingLayer extends ChunkLayer {
  /** Hand over a new chunk's materials; call before it is mounted. */
  chunkBuilt(chunk: BuiltChunk): void;
  /** Call once per frame with the camera position. */
  updateView(x: number, z: number): void;
  /** Resolves when the buildings around a destination are ready or have failed. Never rejects. */
  ensureLoaded(x: number, z: number, signal?: AbortSignal): Promise<void>;
  /** Game startup: optional replacement models must not delay the first playable frame. */
  deferStart(): void;
  /** Called after the first interactive paint; resumes without waiting for car motion. */
  releaseStart(): void;
  setPreparer(preparer: GpuPreparer | null): void;
  setProfile(profile: QualityProfile): void;
  setViewDistanceScale(scale: number): void;
  occluders(): THREE.Object3D[];
  /** Level drawn for each mounted building; null while the LoD2 body stands in. */
  shownLevels(): Record<string, Level | null>;
  shownLevel(id: string): Level | null;
  readonly pending: number;
  readonly gpuTextureBytes: number;
}

const newResource = <T>(): Resource<T> => ({ value: null, controller: null, attempts: 0, retryAt: 0 });

function boxOf(points: readonly (readonly [number, number])[]) {
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/** Unpacks gzip, unless a server that knows the file already did. */
export async function unpack(res: Response): Promise<ArrayBuffer> {
  const packed = await res.arrayBuffer();
  const bytes = new Uint8Array(packed);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return packed;
  if (typeof DecompressionStream === 'function') {
    return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  // Older WebGL2-capable browsers lack Compression Streams. Three already
  // includes fflate (MIT): load the small fallback only when necessary.
  const { gunzipSync } = await import('three/examples/jsm/libs/fflate.module.js');
  return new Uint8Array(gunzipSync(bytes)).buffer;
}

function distanceToBox(box: Slot['box'], x: number, z: number): number {
  return Math.hypot(Math.max(box.minX - x, 0, x - box.maxX), Math.max(box.minZ - z, 0, z - box.maxZ));
}

/** A safe far mesh permits proximity to actual separate bodies, rather than a
 * large empty region in the shared rectangular bounds. Complex/unsafe
 * colliders retain the conservative footprint box (including bridges). */
export function buildingLodDistance(entry: BuildingEntry, profile: QualityProfile, box: Slot['box'], x: number, z: number): number {
  if (profile !== 'mobile' || entry.farCollisionSafe !== true || entry.colliders.outlines.length < 2 ||
      entry.colliders.circles.length || entry.colliders.surfaces?.length || entry.colliders.volumes?.length) {
    return distanceToBox(box, x, z);
  }
  let bestSquared = Infinity;
  for (const ring of entry.colliders.outlines) {
    let inside = false;
    for (let i=0, j=ring.length-1;i<ring.length;j=i++) {
      const [ax,az]=ring[j], [bx,bz]=ring[i];
      if ((az>z)!==(bz>z) && x < ax+(bx-ax)*(z-az)/(bz-az)) inside=!inside;
      const dx=bx-ax, dz=bz-az, length=dx*dx+dz*dz;
      const t=length>0?Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/length)):0;
      const sx=x-ax-t*dx, sz=z-az-t*dz;
      bestSquared=Math.min(bestSquared,sx*sx+sz*sz);
    }
    if (inside) return 0;
  }
  return Math.sqrt(bestSquared);
}

/** A corrupt export must not hide a usable LoD2 body. Count alone is not enough. */
export function hasDrawableTriangle(mesh: THREE.Mesh): boolean {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  if (!position || position.count < 3) return false;
  const index = geometry.getIndex();
  const total = index?.count ?? position.count;
  const start = geometry.drawRange.start;
  const end = Math.min(total, start + geometry.drawRange.count);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = start; i + 2 < end; i += 3) {
    const ia = index ? index.getX(i) : i, ib = index ? index.getX(i + 1) : i + 1, ic = index ? index.getX(i + 2) : i + 2;
    if (ia < 0 || ib < 0 || ic < 0 || ia >= position.count || ib >= position.count || ic >= position.count) continue;
    a.fromBufferAttribute(position, ia).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(position, ib).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(position, ic).applyMatrix4(mesh.matrixWorld);
    const areaSquared = b.sub(a).cross(c.sub(a)).lengthSq();
    if (Number.isFinite(areaSquared) && areaSquared > 0) return true;
  }
  return false;
}

export function createBuildingLayer(options: BuildingLayerOptions): BuildingLayer {
  const { data, dataUrl, materials, maxAnisotropy, chunkSize, fetchImpl, onShown } = options;
  const now = options.now ?? (() => performance.now());
  const nextFrame = options.nextFrame ?? onNextFrame;
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  let profile = options.profile;
  const loadImage: LoadImage =
    options.loadImage ??
    (async (url, signal) =>
      (await createChunkOrthoTexture(url, profile, maxAnisotropy, signal)).texture.image as TexImageSource);
  const loader = new GLTFLoader();
  const slots = new Map<string, Slot>();
  const grounds = new Map<string, GroundSlot>();
  const roofs = new Map<string, NonNullable<Slot['roof']>>();
  /** Destinations being prepared: they fetch like the camera, but do not decide what is drawn. */
  const pins = new Set<Point>();
  const waiters = new Set<() => void>();
  let camera: Point | null = null;
  /** Where the game starts, until the camera leaves it or the player travels; `undefined` before that. */
  let startPoint: Point | null | undefined;
  let deferAllFlaggedAtStart = false;
  let preparer: GpuPreparer | null = null;
  let scale = 1;
  let pending = 0;
  let lastViewAt = now();

  const frame = () => new Promise<void>((resolve) => nextFrame(resolve));
  const switchDistance = (entry: BuildingEntry) =>
    (profile === 'mobile' ? entry.switchDistanceMobileM : entry.switchDistanceM) * scale;
  const slotDistance = (slot: Slot, p: Point) => buildingLodDistance(slot.entry, profile, slot.box, ...toModelXZ(slot.entry, p.x, p.z));

  /** Runs `load` unless it is running, done or waiting after a failure. */
  function start<T>(resource: Resource<T>, what: string, load: (signal: AbortSignal, progress: () => void) => Promise<T>, discard: (v: T) => void): void {
    if (resource.value !== null || resource.controller || now() < resource.retryAt) return;
    const controller = new AbortController();
    resource.controller = controller;
    pending++;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (resource.controller === controller) resource.controller = null;
      pending--;
      if (camera) refresh();
      for (const check of [...waiters]) check();
    };
    const fail = (err: unknown) => {
      resource.attempts++;
      resource.retryAt = resource.attempts >= 3
        ? Infinity
        : now() + Math.min(RETRY_BASE_MS * 2 ** (resource.attempts - 1), RETRY_MAX_MS);
      console.warn(`Could not load ${what}; the LGL data stays visible`, err);
    };
    const timeout = () => {
      fail(new Error(`Timed out after ${requestTimeoutMs}ms`));
      controller.abort();
      finish();
    };
    let timer: ReturnType<typeof setTimeout>;
    // Bound a stalled stage without charging completed stages and GPU slices
    // against the same deadline. A mounted resource gets two retries.
    const progress = () => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(timeout, requestTimeoutMs);
    };
    progress();
    // Drop/unmount can abort even if a decoder or injected fetch ignores its signal.
    // Wait a microtask so slot removal/replacement is complete before refresh.
    controller.signal.addEventListener('abort', () => queueMicrotask(finish), { once: true });
    load(controller.signal, progress)
      .then((value) => {
        if (controller.signal.aborted) {
          discard(value);
          return;
        }
        resource.value = value;
        resource.attempts = 0;
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) fail(err);
      })
      .finally(finish);
  }

  function disposeModel(model: THREE.Group): void {
    model.removeFromParent();
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      if (o.userData.ownMaterial) (o.material as THREE.Material).dispose();
    });
  }

  async function loadModel(slot: Slot, level: Level, signal: AbortSignal, progress: () => void): Promise<THREE.Group> {
    const { entry } = slot;
    const url = resolveRelativeUrl(dataUrl, level === 'near' ? entry.detailedGlb : entry.distantGlb);
    const res = await fetchImpl(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    progress();
    const buffer = await unpack(res);
    signal.throwIfAborted();
    progress();
    const gltf = await loader.parseAsync(buffer, '');
    const model = new THREE.Group();
    const farNight = level === 'far' ? parseFarNight(gltf.parser.json.extras?.farNight) : null;
    model.name = `${entry.id}:${level}`;
    model.add(gltf.scene);
    const meshes: THREE.Mesh[] = [];
    try {
      const names = new Set<string>();
      gltf.scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        meshes.push(o);
        const parsed = o.material as THREE.Material;
        const name = parsed.name;
        parsed.dispose();
        names.add(name);
        o.material = materials.get(name);
        const aerial = level === 'far' ? name === 'render' : name.startsWith('roof_');
        if (aerial && slot.roof) {
          const fade = level === 'far' ? ALWAYS_AERIAL : slot.roofFade;
          o.material = materials.roofVariant(name, { ...slot.roof, minY: entry.roofMinY, fade });
          o.userData.ownMaterial = true;
        }
        if (farNight && !GROUND_MATERIALS.includes(name as never) && !name.startsWith('roof_')) {
          o.material = materials.farNightVariant(o.material as THREE.MeshStandardMaterial, farNight, !!o.userData.ownMaterial);
          o.userData.ownMaterial = true;
        }
      });
      // Reject empty exports and wholly collapsed components. A mesh with some
      // zero-area triangles can still be valid (committed assets contain them).
      model.updateMatrixWorld(true);
      if (meshes.length === 0 || !meshes.every(hasDrawableTriangle)) {
        throw new Error(`No drawable mesh in one or more components of ${url}`);
      }
      signal.throwIfAborted();
      progress();
      await materials.ensure(names);
      progress();
      for (const mesh of meshes) {
        await frame();
        signal.throwIfAborted();
        preparer?.uploadObjects([mesh]);
        progress();
      }
      signal.throwIfAborted();
      model.visible = false;
      slot.group.add(model);
      return model;
    } catch (err) {
      disposeModel(model);
      throw err;
    }
  }

  function dropModel(slot: Slot, level: Level): void {
    const resource = slot.models[level];
    resource.controller?.abort();
    resource.controller = null;
    if (resource.value) disposeModel(resource.value);
    slot.models[level] = newResource();
  }

  function show(slot: Slot, level: Level | null): void {
    if (slot.shown === level) return;
    const before = slot.shown;
    slot.shown = level;
    for (const key of ['near', 'far'] as const) {
      const model = slot.models[key].value;
      if (model) model.visible = key === level;
    }
    if ((before === null) !== (level === null)) onShown(slot.entry.id, level !== null);
  }

  /** Keep optional models out of the initial blocking download, even if a
   *  desktop camera is already inside their switch distance. LoD2 remains
   *  coherent while an optional model is not yet ready. */
  const heldBack = (slot: Slot): boolean =>
    !!slot.entry.fetchAfterStart && (deferAllFlaggedAtStart ||
      (!!startPoint && slotDistance(slot, startPoint) > switchDistance(slot.entry)));

  function refreshBuilding(slot: Slot, view: Point): void {
    if (heldBack(slot)) return;
    const { near, far } = slot.models;
    const limit = switchDistance(slot.entry);
    // The aerial image takes over before the far model does, so the switch does not show.
    slot.roofFade.value.set(limit * 0.35, limit * 0.9);
    const d = slotDistance(slot, view);
    const reach = Math.min(d, ...[...pins].map((p) => slotDistance(slot, p)));
    start(far, `${slot.entry.id} (far)`, (signal, progress) => loadModel(slot, 'far', signal, progress), disposeModel);
    // The small far model first: it is what most of the approach shows.
    if (reach <= limit + NEAR_FETCH_MARGIN_M && !far.controller) {
      start(near, `${slot.entry.id} (near)`, (signal, progress) => loadModel(slot, 'near', signal, progress), disposeModel);
    } else if (reach > limit + NEAR_DROP_MARGIN_M && slot.shown !== 'near') {
      if (near.value || near.controller || near.attempts) dropModel(slot, 'near');
    }
    const wantNear = d <= (slot.shown === 'near' ? limit * SWITCH_HYSTERESIS : limit);
    // Some far models omit car-height columns or replace detailed walls. If
    // near is unavailable in the interaction range, keep the coherent LoD2
    // body/colliders instead of drawing far with invisible near barriers.
    const farUsable = far.value && !(wantNear && slot.entry.farCollisionSafe === false);
    show(slot, wantNear && near.value ? 'near' : farUsable ? 'far' : null);
  }

  function refreshGround(slot: GroundSlot, view: Point): void {
    const reach = Math.min(...[view, ...pins].map((p) => distanceToBox(slot.box, p.x, p.z)));
    if (reach > data.groundFadeM[profile][1] + GROUND_FETCH_MARGIN_M) return;
    start(slot.resource, `ground of ${slot.entry.chunk}`, async (signal, progress) => {
      const [image] = await Promise.all([
        loadImage(resolveRelativeUrl(dataUrl, slot.entry.mask), signal),
        materials.ensure(GROUND_MATERIALS),
      ]);
      progress();
      await frame();
      signal.throwIfAborted();
      slot.mask.image = image;
      slot.mask.needsUpdate = true;
      const { width, height } = image as { width: number; height: number };
      slot.bytes = Math.round((width * height * 16) / 3);
      preparer?.uploadTexture(slot.mask);
      return true as const;
    }, () => {});
  }

  function refresh(): void {
    if (!camera) return;
    if (startPoint && Math.hypot(camera.x - startPoint.x, camera.z - startPoint.z) > START_RADIUS_M) {
      startPoint = null;
      deferAllFlaggedAtStart = false;
    }
    for (const slot of slots.values()) refreshBuilding(slot, camera);
    for (const slot of grounds.values()) refreshGround(slot, camera);
  }

  const settled = (r: Resource<unknown>) => r.value !== null || (r.attempts > 0 && !r.controller);

  return {
    id: 'buildings',

    chunkBuilt({ meta, terrainMaterial, roofTexture }) {
      const [x, , z] = meta.worldPosition;
      const [x0, z0, x1, z1] = meta.roofTexture.boundsLocal;
      roofs.set(meta.id, { texture: roofTexture, rect: [x + x0, z + z0, x1 - x0, z1 - z0] });
      const entry = data.ground.find((g) => g.chunk === meta.id);
      if (!entry) return;
      const mask = new THREE.Texture();
      mask.flipY = false;
      const { ready } = materials.addGround(terrainMaterial, mask, chunkSize);
      grounds.set(meta.id, { entry, mask, ready, resource: newResource(), bytes: 0, box: boxOf(entry.area) });
    },

    mount(chunk: ChunkContext) {
      const entries = data.buildings.filter((b) => b.chunk === chunk.id);
      if (entries.length === 0) return null;
      const root = new THREE.Group();
      root.name = `buildings:${chunk.id}`;
      for (const entry of entries) {
        const group = new THREE.Group();
        group.name = entry.id;
        group.position.set(...entry.worldPosition);
        group.rotation.y = entry.rotationYRad;
        root.add(group);
        slots.set(entry.id, {
          entry,
          group,
          box: boxOf(buildingInteractionPoints(entry)),
          roof: roofs.get(chunk.id) ?? null,
          roofFade: { value: new THREE.Vector2() },
          models: { near: newResource(), far: newResource() },
          shown: null,
        });
      }
      refresh();
      return root;
    },

    setStride() {},

    unmount(chunkId) {
      for (const [id, slot] of slots) {
        if (slot.entry.chunk !== chunkId) continue;
        show(slot, null);
        dropModel(slot, 'near');
        dropModel(slot, 'far');
        slots.delete(id);
      }
      const ground = grounds.get(chunkId);
      ground?.resource.controller?.abort();
      ground?.mask.dispose();
      grounds.delete(chunkId);
      roofs.delete(chunkId);
      for (const check of [...waiters]) check();
    },

    updateView(x, z) {
      const t = now();
      const step = Math.min(0.1, (t - lastViewAt) / 1000) / GROUND_FADE_IN_S;
      lastViewAt = t;
      camera = { x, z };
      refresh();
      for (const slot of grounds.values()) {
        if (slot.resource.value) slot.ready.value = Math.min(1, slot.ready.value + step);
      }
    },

    ensureLoaded(x, z, signal) {
      if (signal?.aborted) return Promise.resolve();
      const pin = { x, z };
      pins.add(pin);
      if (startPoint === undefined) startPoint = pin;
      else {
        startPoint = null;
        deferAllFlaggedAtStart = false;
      }
      camera ??= pin;
      refresh();
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', finish);
          waiters.delete(check);
          pins.delete(pin);
          // Nothing of the new place has been seen yet, so its ground need not fade in.
          for (const slot of grounds.values()) if (slot.resource.value) slot.ready.value = 1;
          resolve();
        };
        const check = () => {
          for (const slot of slots.values()) {
            const d = slotDistance(slot, pin);
            if (d > ENSURE_RADIUS_M || heldBack(slot)) continue;
            if (!settled(slot.models.far)) return;
            if (d <= switchDistance(slot.entry) && !settled(slot.models.near)) return;
          }
          for (const slot of grounds.values()) {
            if (distanceToBox(slot.box, x, z) <= data.groundFadeM[profile][1] && !settled(slot.resource)) return;
          }
          finish();
        };
        const timer = setTimeout(finish, ENSURE_TIMEOUT_MS);
        signal?.addEventListener('abort', finish, { once: true });
        waiters.add(check);
        check();
      });
    },

    deferStart() {
      if (startPoint === undefined) deferAllFlaggedAtStart = true;
    },

    releaseStart() {
      startPoint = null;
      deferAllFlaggedAtStart = false;
      refresh();
    },

    setPreparer(next) {
      preparer = next;
      materials.setPreparer(next);
    },

    setProfile(next) {
      profile = next;
    },

    setViewDistanceScale(next) {
      scale = next;
    },

    occluders() {
      const out: THREE.Object3D[] = [];
      for (const slot of slots.values()) {
        // Raycasts ignore `visible`. The far model has few triangles and the same outline.
        if (!slot.shown || !slot.group.parent?.parent?.visible) continue;
        const model = slot.models.far.value ?? slot.models.near.value;
        if (model) out.push(model);
      }
      return out;
    },

    shownLevel: id => {
      const slot = slots.get(id);
      return slot?.group.parent?.parent?.visible ? slot.shown : null;
    },
    shownLevels: () => Object.fromEntries([...slots].map(([id, slot]) => [id, slot.shown])),

    get pending() {
      return pending;
    },

    get gpuTextureBytes() {
      let total = materials.gpuTextureBytes;
      for (const slot of grounds.values()) total += slot.bytes;
      return total;
    },

    dispose() {
      for (const slot of [...slots.values()]) this.unmount(slot.entry.chunk);
      for (const id of [...grounds.keys()]) this.unmount(id);
      for (const check of [...waiters]) check();
      materials.dispose();
    },
  };
}
