import * as THREE from 'three';
import type { LightPreset } from '../app/timeOfDay.ts';
import {
  QUALITY,
  type ChunkContext,
  type ChunkLayer,
  type ChunkLayerPreparation,
  type QualityProfile,
  type StreamMotion,
} from '../contracts/app.ts';
import {
  buildChunkBuildingGeometries,
  collectHiddenBuildingIds,
  collectProtectedHouseWallIds,
  splitReplacedBuildings,
} from './buildings.ts';
import { distanceToChunkXZ } from './coords.ts';
import {
  loadChunkBuildings,
  loadChunkData,
  resolveRelativeUrl,
  type FetchLike,
  type LoadedChunkPayload,
} from './loader.ts';
import {
  createChunkOrthoTexture,
  type FacadeMaterialLibrary,
  type GpuPreparer,
} from './materials.ts';
import { cutGroundOpenings, type GroundOpening } from './openings.ts';
import { buildTerrainGeometry, sampleTerrainHeight, terrainDetailGrid } from './terrain.ts';
import type {
  BuildingData,
  BuildingReplacementRef,
  ChunkManifest,
  PassThroughSpec,
  PilotManifest,
  RouteFile,
  TexturesManifest,
  Vec3,
} from './types.ts';

interface LoadedChunkRecord {
  meta: ChunkManifest;
  group: THREE.Group;
  terrainHeights: Float32Array;
  terrainMesh: THREE.Mesh;
  terrainStride: 1 | 4;
  /** Coarse departure-view mesh held only while the pin prepares overlapping near terrain. */
  departurePreview?: THREE.Mesh;
  departureRoadVisible?: boolean;
  orthoRel: string;
  terrainTexture: THREE.Texture;
  roofTexture: THREE.Texture | null;
  roofTextureShared: boolean;
  buildingMeshes: THREE.Object3D[];
  keptLod2Ids: ReadonlySet<string>;
  /** LoD2 bodies shown until their replacement model is ready, by replacement id. */
  fallbacks: Map<string, THREE.Group>;
  ownedMaterials: THREE.Material[];
  ownedGeometries: THREE.BufferGeometry[];
  gpuTextureBytes: number;
  /** Parent of this chunk's layer objects, so hiding leaves their own flags alone. */
  layerRoot: THREE.Group;
  /** True once initial GPU upload has finished (or when no preparer is set). */
  prepared: boolean;
  /** Hidden either because it is pinned far from the car or still uploading in slices. */
  hidden: boolean;
}

/** A failed chunk waits 1 s before update() retries it, doubling up to 30 s. */
export const RETRY_BASE_MS = 1_000;
export const RETRY_MAX_MS = 30_000;
/** Default timeout before a hung chunk request aborts and enters retry backoff. */
export const REQUEST_TIMEOUT_MS = 25_000;
/** GPU preparation stops after this much of a frame, but always does one step. */
export const PREPARE_BUDGET_MS = 4;
/** Chunks within this distance of the car reveal immediately so ground is never missing. */
export const IMMEDIATE_GROUND_RADIUS_M = 40;
/** Fallback when no animation frame arrives (background tab). */
const PREPARE_FALLBACK_MS = 100;
/** A road due within one second of travelling must finish before the next render. */
const ROAD_URGENT_SECONDS = 1;
const VEHICLE_EDGE_MARGIN_M = 3;
/** CPU-only road slices have an explicit time/work cap; do not make a slow
 * renderer wait 100ms between each of hundreds of slices. GPU work keeps
 * the original animation-frame scheduler and fallback. */
export const ROAD_CPU_FALLBACK_MS = 16;
/** Behind the loading screen nobody sees a single road slice; finish an arrival's
 * road work in batches instead of waiting one animation frame per slice.
 * Driving (no arrival/loading target) keeps one slice per frame. */
export const ARRIVAL_LOD_SLICES_PER_FRAME = 32;
/** Whole arrival wait limit; a hung destination rejects instead of hanging the loading screen. */
export const ENSURE_TIMEOUT_MS = 30_000;

function arrivalAbortError(): Error {
  const err = new Error('Arrival cancelled');
  err.name = 'AbortError';
  return err;
}

export function onNextFrame(callback: () => void, fallbackMs = PREPARE_FALLBACK_MS): void {
  let done = false;
  let timer: ReturnType<typeof setTimeout>;
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    callback();
  };
  if (typeof requestAnimationFrame === 'function') {
    timer = setTimeout(run, fallbackMs);
    requestAnimationFrame(run);
    return;
  }
  timer = setTimeout(run, 0);
}

interface PendingChunkBuild {
  meta: ChunkManifest;
  orthoRel: string;
  loadToken: number;
  entry: InFlightLoad;
  payload: LoadedChunkPayload;
  terrainTex: { texture: THREE.Texture; gpuBytes: number };
  roofTex: { texture: THREE.Texture; gpuBytes: number } | null;
  roofSameAsTerrain: boolean;
  disposeResolvedTextures: () => void;
  isSupersededOrCancelled: () => boolean;
  finish: () => void;
}

interface ChunkFailure {
  message: string;
  attempts: number;
  retryAt: number;
}

interface InFlightLoad {
  token: number;
  /** Latest requested LOD, even while the payload/texture promises are pending. */
  stride: 1 | 4;
  orthoRel: string;
  cancelled: boolean;
  controller: AbortController;
}

export interface StreamerBudget {
  loadRadiusM: number;
  unloadRadiusM: number;
  highDetailRadiusM: number;
  useHighResOrtho: boolean;
}

export function budgetForProfile(profile: QualityProfile): StreamerBudget {
  const q = QUALITY[profile];
  return {
    loadRadiusM: q.loadRadiusM,
    unloadRadiusM: q.unloadRadiusM,
    highDetailRadiusM: q.highDetailRadiusM,
    useHighResOrtho: q.useHighResOrtho,
  };
}

export type LoadChunkDataFn = (
  manifestUrl: string,
  chunk: ChunkManifest,
  signal?: AbortSignal,
) => Promise<LoadedChunkPayload>;

export type LoadTextureFn = (
  url: string,
  profile: QualityProfile,
  maxAnisotropy: number,
  signal?: AbortSignal,
) => Promise<{ texture: THREE.Texture; gpuBytes: number }>;

/** What a new chunk offers to layers that draw with its aerial images. */
export interface BuiltChunk {
  meta: ChunkManifest;
  terrainMaterial: THREE.MeshStandardMaterial;
  roofTexture: THREE.Texture;
}

export interface ChunkStreamerOptions {
  manifestUrl: string;
  manifest: PilotManifest;
  route: RouteFile;
  texturesManifest: TexturesManifest;
  facadeLib: FacadeMaterialLibrary;
  profile: QualityProfile;
  maxAnisotropy: number;
  preloadedTerrains?: ReadonlyMap<string, Float32Array>;
  fetchImpl?: FetchLike;
  loadChunkDataFn?: LoadChunkDataFn;
  loadTextureFn?: LoadTextureFn;
  onChunksChanged?: () => void;
  /** Clock for retry backoff, in ms. */
  now?: () => number;
  /** Timeout per chunk load in ms before aborting (default REQUEST_TIMEOUT_MS). */
  requestTimeoutMs?: number;
  /** Whole arrival wait timeout in ms (default ENSURE_TIMEOUT_MS). */
  ensureTimeoutMs?: number;
  /** Uploads hidden chunks ahead of a teleport; see `setGpuPreparer`. */
  preparer?: GpuPreparer;
  /** Replacements drawn by the building layer; their LoD2 bodies follow `setReplacementShown`. */
  managedReplacements?: readonly BuildingReplacementRef[];
  /** Changes the LoD2 buildings of a chunk (in chunk coordinates) before they are drawn. */
  correctBuildings?: (chunk: ChunkManifest, buildings: readonly BuildingData[]) => BuildingData[];
  /** Called for each new chunk before its layers are mounted. */
  onChunkBuilt?: (chunk: BuiltChunk) => void;
  /** Runs one preparation slice later (default: next animation frame). */
  nextFrame?: (callback: () => void) => void;
  /** Optional deterministic scheduler for CPU-only road preparation. */
  nextRoadCpuFrame?: (callback: () => void) => void;
}

export class ChunkStreamer {
  readonly root = new THREE.Group();
  private readonly chunksRoot = new THREE.Group();
  private readonly layersRoot = new THREE.Group();

  private readonly loaded = new Map<string, LoadedChunkRecord>();
  private readonly inFlight = new Map<string, InFlightLoad>();
  private readonly failed = new Map<string, ChunkFailure>();
  private readonly idleWaiters: Array<() => void> = [];
  private readonly settleWaiters: Array<() => void> = [];
  /** Targets of pending ensureLoaded calls; their chunks stay resident. */
  private readonly pins = new Set<{ x: number; z: number; nearRadiusM: number }>();
  /** Last update() position (the car); its chunks stay resident while a target loads. */
  private focus: { x: number; z: number } | null = null;
  private drivingMotion?: StreamMotion;

  /** Fetched chunks waiting to be built (at most one chunk per frame). */
  private readonly buildQueue = new Map<string, PendingChunkBuild>();
  /** Remaining upload steps of unprepared/hidden chunks, per chunk id. */
  private readonly prepareQueue = new Map<string, Array<() => void>>();
  /** CPU-only layer promotions. Keep old far terrain and layers until every
   * preparation is ready and the near meshes can be installed atomically. */
  private readonly lodQueue = new Map<string, {steps: ChunkLayerPreparation[]; index: number; terrain?: THREE.BufferGeometry; uploads?: THREE.Object3D[]; uploadIndex: number}>();
  private preparer: GpuPreparer | null;
  private pumpScheduled = false;
  private readonly nextFrame: (callback: () => void) => void;
  private readonly nextRoadCpuFrame: (callback: () => void) => void;

  private readonly layers: ChunkLayer[] = [];
  private readonly layerObjects = new Map<string, Map<string, THREE.Object3D>>();

  private readonly manifestUrl: string;
  private readonly manifest: PilotManifest;
  private readonly route: RouteFile;
  private readonly texturesManifest: TexturesManifest;
  private readonly facadeLib: FacadeMaterialLibrary;
  private readonly maxAnisotropy: number;
  private readonly preloadedTerrains?: ReadonlyMap<string, Float32Array>;
  private readonly fetchImpl?: FetchLike;
  private readonly loadChunkDataFn?: LoadChunkDataFn;
  private readonly loadTextureFn: LoadTextureFn;
  private readonly onChunksChanged?: () => void;
  private readonly managedReplacements: readonly BuildingReplacementRef[];
  private readonly correctBuildings?: ChunkStreamerOptions['correctBuildings'];
  private readonly onChunkBuilt?: (chunk: BuiltChunk) => void;
  private openings: readonly GroundOpening[] = [];
  private readonly shownReplacements = new Set<string>();
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;
  private readonly ensureTimeoutMs: number;

  private profile: QualityProfile;
  private viewDistanceScale = 1;
  private disposed = false;
  private nextLoadToken = 0;
  private activeLoads = 0;

  constructor(options: ChunkStreamerOptions) {
    this.manifestUrl = options.manifestUrl;
    this.manifest = options.manifest;
    this.route = options.route;
    this.texturesManifest = options.texturesManifest;
    this.facadeLib = options.facadeLib;
    this.profile = options.profile;
    this.maxAnisotropy = options.maxAnisotropy;
    this.preloadedTerrains = options.preloadedTerrains;
    this.fetchImpl = options.fetchImpl;
    this.loadChunkDataFn = options.loadChunkDataFn;
    this.loadTextureFn = options.loadTextureFn ?? createChunkOrthoTexture;
    this.onChunksChanged = options.onChunksChanged;
    this.managedReplacements = options.managedReplacements ?? [];
    this.correctBuildings = options.correctBuildings;
    this.onChunkBuilt = options.onChunkBuilt;
    this.now = options.now ?? (() => performance.now());
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    this.ensureTimeoutMs = options.ensureTimeoutMs ?? ENSURE_TIMEOUT_MS;
    this.preparer = options.preparer ?? null;
    this.nextFrame = options.nextFrame ?? onNextFrame;
    this.nextRoadCpuFrame = options.nextRoadCpuFrame ?? options.nextFrame ?? ((callback) => onNextFrame(callback, ROAD_CPU_FALLBACK_MS));

    this.root.name = 'world-root';
    this.chunksRoot.name = 'world-chunks';
    this.layersRoot.name = 'world-layers';
    this.root.add(this.chunksRoot);
    this.root.add(this.layersRoot);
  }

  get loadedCount(): number {
    return this.loaded.size;
  }

  get totalCount(): number {
    return this.manifest.chunks.length;
  }

  get failedCount(): number {
    return this.failed.size;
  }

  get inFlightCount(): number {
    return this.activeLoads;
  }

  get preparingCount(): number {
    return this.prepareQueue.size + this.lodQueue.size;
  }

  get gpuTextureEstimateBytes(): number {
    let total = this.facadeLib.estimatedGpuBytes;
    for (const rec of this.loaded.values()) {
      total += rec.gpuTextureBytes;
    }
    return total;
  }

  getLoadedChunkIds(): string[] {
    return Array.from(this.loaded.keys()).sort();
  }

  getLoadedOrthoFile(chunkId: string): string | null {
    return this.loaded.get(chunkId)?.orthoRel ?? null;
  }

  addLayer(layer: ChunkLayer): void {
    this.layers.push(layer);
    this.layerObjects.set(layer.id, new Map());
    for (const rec of this.loaded.values()) {
      this.mountLayerOnChunk(layer, rec);
      if (rec.hidden) this.queuePrepare(rec);
    }
  }

  setWeatherWetness(wet: number, snow: number): void {
    for (const layer of this.layers) layer.setWeatherWetness?.(wet, snow);
  }

  setLight(light: LightPreset): void {
    for (const layer of this.layers) layer.setLight?.(light);
  }

  /**
   * With a preparer, newly built chunks stay invisible while textures and
   * geometry upload in frame-budgeted slices, and `ensureLoaded` resolves only
   * after required chunks are uploaded.
   */
  setGpuPreparer(preparer: GpuPreparer | null): void {
    this.preparer = preparer;
    if (!preparer) {
      this.prepareQueue.clear();
      for (const rec of this.loaded.values()) {
        if (!rec.prepared) {
          rec.prepared = true;
          this.applyVisibility(rec);
        }
      }
      this.notifyStateChanged();
      return;
    }
    for (const rec of this.loaded.values()) {
      if (rec.hidden) this.queuePrepare(rec);
    }
  }

  /**
   * Scale streaming radii (used by automatic quality alongside fog distance).
   * Clamped so chunks under and near the car always remain resident.
   */
  setViewDistanceScale(scale: number): void {
    const clamped = Math.max(0.55, Math.min(1, Number.isFinite(scale) ? scale : 1));
    if (Math.abs(clamped - this.viewDistanceScale) < 1e-3) return;
    this.viewDistanceScale = clamped;
    this.reconcile();
  }

  private effectiveBudget(): StreamerBudget {
    const base = budgetForProfile(this.profile);
    if (this.viewDistanceScale >= 0.999) return base;
    const s = this.viewDistanceScale;
    return {
      loadRadiusM: Math.max(150, Math.round(base.loadRadiusM * s)),
      unloadRadiusM: Math.max(220, Math.round(base.unloadRadiusM * s)),
      highDetailRadiusM: Math.max(80, Math.round(base.highDetailRadiusM * s)),
      useHighResOrtho: base.useHighResOrtho,
    };
  }

  occluders(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const rec of this.loaded.values()) {
      // Raycasts ignore `visible`, so hidden chunks are left out here.
      if (rec.hidden) continue;
      for (const mesh of rec.buildingMeshes) {
        out.push(mesh);
      }
      for (const fallback of rec.fallbacks.values()) {
        if (fallback.visible) out.push(fallback);
      }
    }
    return out;
  }

  /** Hides the LoD2 bodies a replacement model stands for, or brings them back. */
  setReplacementShown(id: string, shown: boolean): void {
    if (shown) this.shownReplacements.add(id);
    else this.shownReplacements.delete(id);
    for (const rec of this.loaded.values()) {
      const fallback = rec.fallbacks.get(id);
      if (fallback) fallback.visible = !shown;
    }
  }

  setProfile(profile: QualityProfile): void {
    if (this.profile === profile) return;
    this.profile = profile;
    const budget = this.effectiveBudget();

    // Unload resident multi-ortho chunks whose selected tier changed
    for (const [id, rec] of Array.from(this.loaded.entries())) {
      if (rec.meta.ortho.length > 1) {
        const desired = this.selectOrthoFile(rec.meta, budget);
        if (rec.orthoRel !== desired) {
          this.unloadChunk(id);
        }
      }
    }

    // Invalidate in-flight multi-ortho loads so ortho_1250 cannot mount on mobile (M1)
    for (const [id, entry] of Array.from(this.inFlight.entries())) {
      const meta = this.manifest.chunks.find((c) => c.id === id);
      if (!meta || meta.ortho.length <= 1) continue;
      const desired = this.selectOrthoFile(meta, budget);
      if (entry.orthoRel !== desired) {
        entry.cancelled = true;
        this.inFlight.delete(id);
        entry.controller.abort();
        this.discardQueuedBuild(id);
      }
    }
  }

  waitForIdle(timeoutMs = 15_000): Promise<void> {
    if (this.activeLoads === 0 && this.lodQueue.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.idleWaiters.push(done);
    });
  }

  /**
   * Resolves when every chunk within `highDetailRadiusM` of `(x, z)` is mounted
   * (and hidden chunks are uploaded, if a preparer is set) or the streamer was
   * disposed. A missing destination rejects fast travel. Each call retries
   * chunks that failed earlier. The chunks around the last update() position
   * stay resident meanwhile; destination chunks out of its reach stay hidden
   * until update() moves there.
   */
  private nearChunkIds(x: number, z: number): string[] {
    const budget = this.effectiveBudget();
    return this.manifest.chunks
      .filter(
        (meta) =>
          distanceToChunkXZ(
            x,
            z,
            meta.worldPosition,
            this.manifest.chunkSize,
          ) <= budget.highDetailRadiusM,
      )
      .map((meta) => meta.id);
  }

  /** True when every chunk around `(x, z)` is mounted, prepared and its roads
   * (stride-1 layer geometry) are finished, so arriving there need not wait. */
  isReady(x: number, z: number): boolean {
    if (this.disposed) return true;
    return this.nearChunkIds(x, z).every((id) => {
      const rec = this.loaded.get(id);
      return rec !== undefined && rec.terrainStride === 1 && rec.prepared && !this.lodQueue.has(id);
    });
  }

  ensureLoaded(x: number, z: number, signal?: AbortSignal): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (signal?.aborted) return Promise.reject(arrivalAbortError());
    const requiredIds = this.nearChunkIds(x, z);
    for (const id of requiredIds) this.failed.delete(id);

    // Pin before reconciling: the frame loop keeps calling update() at the car
    // while this waits, and neither position may lose its chunks.
    const pin = { x, z, nearRadiusM: this.effectiveBudget().highDetailRadiusM };
    this.pins.add(pin);
    this.reconcile();

    return new Promise<void>((resolve, reject) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        signal?.removeEventListener('abort', onAbort);
        this.pins.delete(pin);
        const idx = this.settleWaiters.indexOf(check);
        if (idx >= 0) this.settleWaiters.splice(idx, 1);
      };
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };
      const settled = (id: string) => {
        const rec = this.loaded.get(id);
        return (rec !== undefined && rec.terrainStride === 1 && rec.prepared && !this.lodQueue.has(id)) || (this.failed.has(id) && !this.inFlight.has(id));
      };
      const check = () => {
        if (done) return;
        if (!this.disposed && !(requiredIds.every(settled) && this.prepareQueue.size === 0 && this.lodQueue.size === 0)) {
          return;
        }
        const missing = this.disposed ? undefined : requiredIds.find((id) => this.loaded.get(id)?.terrainStride !== 1 || this.failed.has(id));
        finish(missing ? new Error(`Could not load ${missing}: ${this.failed.get(missing)?.message}`) : undefined);
      };
      const onAbort = () => {
        finish(arrivalAbortError());
        this.reconcile(true);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        finish(new Error(`Arrival at (${x}, ${z}) timed out after ${this.ensureTimeoutMs} ms`));
        this.reconcile(true);
      }, this.ensureTimeoutMs);
      this.settleWaiters.push(check);
      check();
    });
  }

  /** Keeps the chunks around a point resident until the returned function is called. */
  pin(x: number, z: number): () => void {
    const pin = { x, z, nearRadiusM: this.effectiveBudget().highDetailRadiusM };
    this.pins.add(pin);
    return () => void this.pins.delete(pin);
  }

  private notifyStateChanged(): void {
    const waiters = [...this.settleWaiters];
    for (const fn of waiters) fn();
    if (this.activeLoads === 0 && this.lodQueue.size === 0) {
      while (this.idleWaiters.length > 0) {
        const fn = this.idleWaiters.shift();
        fn?.();
      }
    }
  }

  /**
   * Stream chunks around focus point `(focusX, focusZ)` with hysteresis and LOD switching.
   */
  update(focusX: number, focusZ: number, motion?: StreamMotion): void {
    this.focus = { x: focusX, z: focusZ };
    this.drivingMotion = motion;
    this.reconcile();
  }

  /** Bring residency in line with the car position and the pinned targets.
   * With `abortUnneeded`, in-flight requests no longer wanted are aborted too
   * (arrival cancellation/timeout); normal focus moves keep them for rapid
   * out-and-back reuse (M1). */
  private reconcile(abortUnneeded = false): void {
    if (this.disposed) return;
    const budget = this.effectiveBudget();
    const points = this.focus ? [this.focus, ...this.pins] : [...this.pins];
    const distanceToPoint = (p: { x: number; z: number }, meta: ChunkManifest): number =>
      distanceToChunkXZ(p.x, p.z, meta.worldPosition, this.manifest.chunkSize);
    const distanceTo = (meta: ChunkManifest): number =>
      Math.min(...points.map((p) => distanceToPoint(p, meta)));
    // A pin keeps at least its own near radius resident even when a detail
    // scale change shrinks the unload radius below it.
    const keepResident = (meta: ChunkManifest): boolean =>
      (this.focus !== null && distanceToPoint(this.focus, meta) <= budget.unloadRadiusM) ||
      [...this.pins].some((p) => distanceToPoint(p, meta) <= Math.max(budget.unloadRadiusM, p.nearRadiusM));

    // 1. Unload far chunks
    for (const [id, rec] of Array.from(this.loaded.entries())) {
      if (!keepResident(rec.meta)) {
        this.unloadChunk(id);
      }
    }
    for (const [id, entry] of this.inFlight.entries()) {
      const meta = this.manifest.chunks.find((c) => c.id === id);
      if (!meta) continue;
      if (!keepResident(meta)) {
        entry.cancelled = true;
        if (abortUnneeded) entry.controller.abort();
      }
    }
    // A failure nothing needs any more is forgotten, like an unloaded chunk.
    for (const id of Array.from(this.failed.keys())) {
      const meta = this.manifest.chunks.find((c) => c.id === id);
      if (meta && !keepResident(meta)) this.failed.delete(id);
    }

    // 2. Sort candidate chunks nearest-first and load / update LOD
    const candidates = this.manifest.chunks
      .map((meta) => ({ meta, dist: distanceTo(meta) }))
      .sort((a, b) => a.dist - b.dist);

    for (const { meta, dist } of candidates) {
      // Hysteresis gates starting a new fetch, NOT the LOD of a retained tile.
      // Short travels can move an old near tile directly into the unload-only
      // band. Reconcile its LOD (including in-flight/queued work) before the
      // next rendered frame instead of keeping its expensive near geometry.
      // A failed chunk inside the unload radius is retried too.
      const arrivalNear = this.isNearArrival(meta, budget);
      const shouldLoad = dist <= budget.loadRadiusM || arrivalNear || this.failed.has(meta.id);
      const existing = this.loaded.get(meta.id);
      const active = this.inFlight.get(meta.id);
      if (!shouldLoad && !(keepResident(meta) && (existing || active))) continue;

      // Arrival detail is measured from the arrival, even when its tile is
      // already visible at coarse LOD from the departing car. Keep that fine
      // target-only geometry hidden until the arrival update.
      const fromCar = this.focus ? this.distanceToFocus(meta) : dist;
      const lodDistance = fromCar > budget.unloadRadiusM ? dist : fromCar;
      const desiredStride: 1 | 4 = arrivalNear || lodDistance <= budget.highDetailRadiusM ? 1 : 4;
      const desiredOrthoRel = this.selectOrthoFile(meta, budget);

      if (existing) {
        this.applyVisibility(existing);
        this.requestTerrainLod(existing, desiredStride, arrivalNear && fromCar > budget.highDetailRadiusM);
        continue;
      }

      if (active) {
        if (active.orthoRel === desiredOrthoRel && !active.controller.signal.aborted) {
          // Rapid out-and-back: keep matching in-flight fetch (M1). Use one
          // up-to-date stride for both unfinished fetches and queued builds.
          active.cancelled = false;
          active.stride = desiredStride;
          continue;
        }
        active.cancelled = true;
        active.controller.abort();
        this.discardQueuedBuild(meta.id);
      } else {
        const failure = this.failed.get(meta.id);
        if (failure && this.now() < failure.retryAt) continue;
      }

      if (shouldLoad) void this.loadChunk(meta, desiredStride, desiredOrthoRel);
    }

    // Reconcile visibility for every resident chunk (including hidden pins).
    for (const rec of this.loaded.values()) this.applyVisibility(rec);
    // If a chunk directly under the car is already downloaded and queued, build it now.
    this.flushImmediateCarBuild();
    this.flushUrgentRoads();
  }

  private distanceToFocus(meta: ChunkManifest): number {
    const { x, z } = this.focus!;
    return distanceToChunkXZ(x, z, meta.worldPosition, this.manifest.chunkSize);
  }

  private isNearArrival(meta: ChunkManifest, budget = this.effectiveBudget()): boolean {
    return [...this.pins].some(p => distanceToChunkXZ(p.x,p.z,meta.worldPosition,this.manifest.chunkSize) <= Math.max(p.nearRadiusM,budget.highDetailRadiusM));
  }

  private urgentRoad(meta: ChunkManifest): boolean {
    if (!this.focus || !this.drivingMotion) return false;
    const speed = Math.hypot(this.drivingMotion.vx,this.drivingMotion.vz);
    const reach = (Number.isFinite(speed) ? speed : 0)*ROAD_URGENT_SECONDS + VEHICLE_EDGE_MARGIN_M;
    return this.distanceToFocus(meta) <= reach;
  }

  private isNearCar(meta: ChunkManifest): boolean {
    return this.focus !== null && this.distanceToFocus(meta) <= IMMEDIATE_GROUND_RADIUS_M;
  }

  /**
   * Hide chunks that are either far from the car (fast-travel pin) or still
   * waiting for their sliced GPU upload. Ground under or right beside the car
   * is revealed immediately so it can never be missing.
   */
  private applyVisibility(rec: LoadedChunkRecord): void {
    const farFromFocus =
      this.focus !== null &&
      this.distanceToFocus(rec.meta) > this.effectiveBudget().unloadRadiusM;
    if (this.isNearCar(rec.meta) && !rec.prepared) {
      rec.prepared = true;
      this.prepareQueue.delete(rec.meta.id);
    }
    const preview = rec.departurePreview !== undefined && rec.terrainStride === 1 &&
      this.focus !== null && this.distanceToFocus(rec.meta) > this.effectiveBudget().highDetailRadiusM;
    const road = this.layerObjects.get('roads')?.get(rec.meta.id);
    // Keep existing coarse departure terrain and prop visibility; the actual
    // prepared near terrain and road stay out of the departing view's budget.
    // The preview survives the pin release until the same synchronous arrival
    // update (or a cancellation's downgrade), so there is no intervening hole.
    rec.terrainMesh.visible = !preview;
    if (preview) {
      if(road && rec.departureRoadVisible===undefined){
        rec.departureRoadVisible=road.visible;road.visible=false;
      }
    } else {
      if(road&&rec.departureRoadVisible!==undefined&&rec.terrainStride===1)road.visible=rec.departureRoadVisible;
      rec.departureRoadVisible=undefined;
      if(rec.departurePreview){
        rec.departurePreview.removeFromParent();rec.departurePreview.geometry.dispose();rec.departurePreview=undefined;
      }
    }
    rec.hidden = farFromFocus || !rec.prepared;
    rec.group.visible = !rec.hidden;
    rec.layerRoot.visible = !rec.hidden;
  }

  private queuePrepare(rec: LoadedChunkRecord): void {
    const preparer = this.preparer;
    if (!preparer) {
      rec.prepared = true;
      return;
    }
    if (this.isNearCar(rec.meta)) {
      rec.prepared = true;
      this.prepareQueue.delete(rec.meta.id);
      return;
    }
    if (!rec.hidden) return;
    const textures = [rec.terrainTexture, ...(rec.roofTexture ? [rec.roofTexture] : [])];
    this.prepareQueue.set(rec.meta.id, [
      ...textures.map((texture) => () => preparer.uploadTexture(texture)),
      () => preparer.uploadObjects([rec.group, rec.layerRoot]),
    ]);
    this.scheduleWork();
  }

  private scheduleWork(): void {
    if (this.pumpScheduled || this.disposed) return;
    if (this.buildQueue.size === 0 && this.prepareQueue.size === 0 && this.lodQueue.size === 0) return;
    this.pumpScheduled = true;
    const cpuOnly = this.buildQueue.size === 0 && this.hasRoadCpuWork();
    const next = cpuOnly ? this.nextRoadCpuFrame : this.nextFrame;
    next(() => this.runFrameWork(cpuOnly));
  }

  private pickNextPendingBuild(): PendingChunkBuild | null {
    let best: PendingChunkBuild | null = null;
    let bestDist = Infinity;
    const points = this.focus ? [this.focus, ...this.pins] : [...this.pins];
    for (const [id, item] of Array.from(this.buildQueue.entries())) {
      if (item.isSupersededOrCancelled() || this.loaded.has(id)) {
        this.buildQueue.delete(id);
        item.disposeResolvedTextures();
        item.finish();
        continue;
      }
      const dist =
        points.length > 0
          ? Math.min(
              ...points.map((p) =>
                distanceToChunkXZ(p.x, p.z, item.meta.worldPosition, this.manifest.chunkSize),
              ),
            )
          : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = item;
      }
    }
    return best;
  }

  private flushImmediateCarBuild(): void {
    if (!this.focus || this.buildQueue.size === 0) return;
    for (const [id, item] of Array.from(this.buildQueue.entries())) {
      if (item.isSupersededOrCancelled() || this.loaded.has(id)) {
        this.buildQueue.delete(id);
        item.disposeResolvedTextures();
        item.finish();
        continue;
      }
      if (this.isNearCar(item.meta) || this.urgentRoad(item.meta)) {
        this.buildQueue.delete(id);
        this.buildAndMountChunk(item);
      }
    }
  }

  private discardQueuedBuild(id: string): void {
    const item = this.buildQueue.get(id);
    if (!item) return;
    this.buildQueue.delete(id);
    item.disposeResolvedTextures();
    item.finish();
  }

  private runFrameWork(cpuOnly = false): void {
    this.pumpScheduled = false;
    if (this.disposed) return;

    // A faster CPU timer must never execute a newly queued build, terrain
    // generation or GPU upload. Reclassify on the ordinary frame scheduler.
    if (cpuOnly && (this.buildQueue.size > 0 || !this.hasRoadCpuWork())) {
      this.scheduleWork();
      this.notifyStateChanged();
      return;
    }

    // Build at most one downloaded chunk per frame to avoid multi-chunk build spikes (R4).
    const nextBuild = this.pickNextPendingBuild();
    if (nextBuild) {
      this.buildQueue.delete(nextBuild.meta.id);
      this.buildAndMountChunk(nextBuild);
      if (this.buildQueue.size > 0 || this.prepareQueue.size > 0 || this.lodQueue.size > 0) {
        this.scheduleWork();
      }
      return;
    }

    if (this.lodQueue.size > 0) {
      this.runLodSlice();
      return;
    }
    this.runPrepareSlice();
  }

  private runPrepareSlice(): void {
    const start = performance.now();
    for (const [id, steps] of this.prepareQueue) {
      do {
        try {
          steps.shift()?.();
        } catch (err) {
          // Preparation only moves work earlier: the first render still uploads.
          console.warn(`Could not prepare chunk ${id}`, err);
          steps.length = 0;
        }
      } while (steps.length > 0 && performance.now() - start < PREPARE_BUDGET_MS);
      if (steps.length === 0) {
        this.prepareQueue.delete(id);
        const rec = this.loaded.get(id);
        if (rec) {
          rec.prepared = true;
          this.applyVisibility(rec);
        }
      }
      if (performance.now() - start >= PREPARE_BUDGET_MS) break;
    }
    if (this.buildQueue.size > 0 || this.prepareQueue.size > 0 || this.lodQueue.size > 0) {
      this.scheduleWork();
    } else {
      this.notifyStateChanged();
    }
  }

  private selectOrthoFile(meta: ChunkManifest, budget: StreamerBudget): string {
    if (budget.useHighResOrtho) {
      const best = [...meta.ortho].sort((a, b) => b.size - a.size)[0];
      return best.file;
    }
    const base = [...meta.ortho].sort((a, b) => a.size - b.size)[0];
    return base.file;
  }

  private recordFailure(chunkId: string, reason: unknown): void {
    const msg = reason instanceof Error ? reason.message : String(reason);
    const attempts = (this.failed.get(chunkId)?.attempts ?? 0) + 1;
    const delay = Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
    this.failed.set(chunkId, { message: msg, attempts, retryAt: this.now() + delay });
  }

  private async fetchChunkPayload(
    meta: ChunkManifest,
    signal: AbortSignal,
  ): Promise<LoadedChunkPayload> {
    if (this.loadChunkDataFn) {
      return this.loadChunkDataFn(this.manifestUrl, meta, signal);
    }
    const fetchImpl = this.fetchImpl ?? fetch.bind(globalThis);
    const preloaded = this.preloadedTerrains?.get(meta.id);
    if (preloaded) {
      const buildings = await loadChunkBuildings(
        this.manifestUrl,
        meta,
        fetchImpl,
        signal,
      );
      return {
        terrainHeights: preloaded,
        buildings,
        bytesLoaded: meta.buildings.bytes,
      };
    }
    return loadChunkData(this.manifestUrl, meta, fetchImpl, signal);
  }

  private makeChunkContext(rec: LoadedChunkRecord): ChunkContext {
    return {
      id: rec.meta.id,
      originX: rec.meta.worldPosition[0],
      originZ: rec.meta.worldPosition[2],
      size: this.manifest.chunkSize,
      stride: rec.terrainStride,
      terrainDetail:rec.meta.terrain.detail,
      keptLod2Ids:rec.keptLod2Ids,
    };
  }

  /**
   * Ground height in a chunk's local frame. LoD2 buildings (and the passages
   * through them) may reach past the chunk that owns them, so points outside
   * are sampled from the neighbour's boot-loaded terrain.
   */
  private localTerrainY(
    meta: ChunkManifest,
    heights: Float32Array,
    lx: number,
    lz: number,
  ): number {
    const size = this.manifest.chunkSize;
    let owner = meta;
    let grid = heights;
    let x = lx;
    let z = lz;
    if (lx < 0 || lx > size || lz < 0 || lz > size) {
      const wx = meta.worldPosition[0] + lx;
      const wz = meta.worldPosition[2] + lz;
      const other = this.manifest.chunks.find(
        (c) => distanceToChunkXZ(wx, wz, c.worldPosition, size) === 0,
      );
      const otherGrid = other && this.preloadedTerrains?.get(other.id);
      // Without a neighbour the nearest own edge height stands in.
      if (other && otherGrid) {
        owner = other;
        grid = otherGrid;
        x = wx - other.worldPosition[0];
        z = wz - other.worldPosition[2];
      }
    }
    const { width, height, spacing } = owner.terrain;
    return sampleTerrainHeight(grid, width, height, spacing, x, z,terrainDetailGrid(owner.terrain.detail));
  }

  private mountLayerOnChunk(layer: ChunkLayer, rec: LoadedChunkRecord): void {
    const obj = layer.mount(this.makeChunkContext(rec));
    if (!obj) return;
    let map = this.layerObjects.get(layer.id);
    if (!map) {
      map = new Map();
      this.layerObjects.set(layer.id, map);
    }
    map.set(rec.meta.id, obj);
    rec.layerRoot.add(obj);
  }

  /** Drop one layer's object and state for a chunk. */
  private unmountLayerFromChunk(layer: ChunkLayer, chunkId: string): void {
    const map = this.layerObjects.get(layer.id);
    map?.get(chunkId)?.removeFromParent();
    map?.delete(chunkId);
    layer.unmount(chunkId);
  }

  private async loadChunk(
    meta: ChunkManifest,
    stride: 1 | 4,
    orthoRel: string,
  ): Promise<void> {
    const loadToken = ++this.nextLoadToken;
    const controller = new AbortController();
    const { signal } = controller;
    const entry: InFlightLoad = {
      token: loadToken,
      stride,
      orthoRel,
      cancelled: false,
      controller,
    };
    this.inFlight.set(meta.id, entry);
    this.activeLoads++;

    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let removeAbortListener: (() => void) | undefined;

    let abandoned = false;
    let handedOffToBuild = false;
    let terrainTexObj: { texture: THREE.Texture; gpuBytes: number } | null = null;
    let terrainTexDisposed = false;
    let roofTexObj: { texture: THREE.Texture; gpuBytes: number } | null = null;
    let roofTexDisposed = false;

    const disposeResolvedTextures = () => {
      abandoned = true;
      if (terrainTexObj && !terrainTexDisposed) {
        terrainTexDisposed = true;
        terrainTexObj.texture.dispose();
      }
      if (roofTexObj && !roofTexDisposed) {
        roofTexDisposed = true;
        roofTexObj.texture.dispose();
      }
    };

    const isSupersededOrCancelled = () =>
      this.disposed ||
      entry.cancelled ||
      this.inFlight.get(meta.id)?.token !== loadToken;

    try {
      const orthoUrl = resolveRelativeUrl(this.manifestUrl, orthoRel);
      const roofRel = meta.roofTexture.file;
      const roofSameAsTerrain = roofRel === orthoRel;
      const roofUrl = resolveRelativeUrl(this.manifestUrl, roofRel);

      const payloadP = this.fetchChunkPayload(meta, signal);
      payloadP.catch(() => {});

      const terrainTexP = this.loadTextureFn(
        orthoUrl,
        this.profile,
        this.maxAnisotropy,
        signal,
      ).then((res) => {
        terrainTexObj = res;
        if (abandoned && !terrainTexDisposed) {
          terrainTexDisposed = true;
          res.texture.dispose();
        }
        return res;
      });
      terrainTexP.catch(() => {});

      const roofTexP: Promise<{ texture: THREE.Texture; gpuBytes: number } | null> =
        roofSameAsTerrain || meta.buildings.count === 0
          ? Promise.resolve(null)
          : this.loadTextureFn(
              roofUrl,
              this.profile,
              this.maxAnisotropy,
              signal,
            ).then((res) => {
              roofTexObj = res;
              if (abandoned && !roofTexDisposed) {
                roofTexDisposed = true;
                res.texture.dispose();
              }
              return res;
            });
      roofTexP.catch(() => {});

      const abortOrTimeout = new Promise<never>((_, reject) => {
        const onAbort = () => {
          disposeResolvedTextures();
          reject(
            timedOut
              ? new Error(
                  `Chunk ${meta.id} timed out after ${this.requestTimeoutMs} ms`,
                )
              : new Error(`Chunk ${meta.id} aborted`),
          );
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener('abort', onAbort);
        if (Number.isFinite(this.requestTimeoutMs) && this.requestTimeoutMs > 0) {
          timeoutId = setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, this.requestTimeoutMs);
        }
      });

      let settled: [
        PromiseSettledResult<LoadedChunkPayload>,
        PromiseSettledResult<{ texture: THREE.Texture; gpuBytes: number }>,
        PromiseSettledResult<{ texture: THREE.Texture; gpuBytes: number } | null>,
      ];
      try {
        settled = await Promise.race([
          Promise.allSettled([payloadP, terrainTexP, roofTexP]),
          abortOrTimeout,
        ]);
      } catch (abortErr) {
        disposeResolvedTextures();
        if (timedOut && !isSupersededOrCancelled()) {
          this.recordFailure(meta.id, abortErr);
        }
        return;
      }

      const [payloadRes, terrainTexRes, roofTexRes] = settled;

      if (
        payloadRes.status === 'rejected' ||
        terrainTexRes.status === 'rejected' ||
        roofTexRes.status === 'rejected'
      ) {
        disposeResolvedTextures();
        if (!isSupersededOrCancelled()) {
          const reason =
            payloadRes.status === 'rejected'
              ? payloadRes.reason
              : terrainTexRes.status === 'rejected'
                ? terrainTexRes.reason
                : roofTexRes.status === 'rejected'
                  ? roofTexRes.reason
                  : 'unknown error';
          this.recordFailure(meta.id, reason);
        }
        return;
      }

      if (isSupersededOrCancelled() || this.loaded.has(meta.id)) {
        disposeResolvedTextures();
        return;
      }

      const payload = payloadRes.value;
      const terrainTex = terrainTexRes.value;
      const roofTex = roofTexRes.value;

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (this.inFlight.get(meta.id)?.token === loadToken) {
          this.inFlight.delete(meta.id);
        }
        this.activeLoads--;
        this.notifyStateChanged();
      };

      const pending: PendingChunkBuild = {
        meta,
        orthoRel,
        loadToken,
        entry,
        payload,
        terrainTex,
        roofTex,
        roofSameAsTerrain,
        disposeResolvedTextures,
        isSupersededOrCancelled,
        finish,
      };

      // Hand off cleanup to buildAndMountChunk / discardQueuedBuild.
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
        timeoutId = undefined;
      }
      removeAbortListener?.();
      removeAbortListener = undefined;

      handedOffToBuild = true;
      if (this.isNearCar(meta)) {
        // Ground directly under or beside the car builds immediately.
        this.buildAndMountChunk(pending);
      } else {
        this.buildQueue.set(meta.id, pending);
        this.scheduleWork();
      }
      return;
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      removeAbortListener?.();
      if (!handedOffToBuild) {
        if (this.inFlight.get(meta.id)?.token === loadToken) {
          this.inFlight.delete(meta.id);
        }
        this.activeLoads--;
        this.notifyStateChanged();
      }
    }
  }

  private buildAndMountChunk(pending: PendingChunkBuild): void {
    const {
      meta,
      entry,
      orthoRel,
      payload,
      terrainTex,
      roofTex,
      roofSameAsTerrain,
      disposeResolvedTextures,
      isSupersededOrCancelled,
      finish,
    } = pending;
    const stride = entry.stride;

    try {
      if (isSupersededOrCancelled() || this.loaded.has(meta.id)) {
        disposeResolvedTextures();
        return;
      }

      const group = new THREE.Group();
      group.name = meta.id;
      group.position.set(
        meta.worldPosition[0],
        meta.worldPosition[1],
        meta.worldPosition[2],
      );

      let terrainGeo: THREE.BufferGeometry | null = null;
      const ownedGeometries: THREE.BufferGeometry[] = [];
      const ownedMaterials: THREE.Material[] = [];
      const buildingMeshes: THREE.Object3D[] = [];
      /** Layers whose mount() was called, including one that threw half way. */
      const mountedLayers: ChunkLayer[] = [];
      const layerRoot = new THREE.Group();
      layerRoot.name = `${meta.id}_layers`;
      let addedToScene = false;

      try {
        // Terrain mesh
        const initialStride = stride === 1 && this.layers.some(layer => layer.prepareStride) ? 4 : stride;
        terrainGeo = this.makeTerrain(meta, payload.terrainHeights, initialStride);
        const terrainMat = new THREE.MeshStandardMaterial({
          map: terrainTex.texture,
          roughness: 0.94,
          metalness: 0.0,
        });
        ownedMaterials.push(terrainMat);
        const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
        terrainMesh.name = `${meta.id}_terrain`;
        terrainMesh.receiveShadow = true;
        group.add(terrainMesh);

        // Buildings (1 roof + <=6 wall draw calls)
        const [wx, , wz] = meta.worldPosition;
        const loopLocal: Vec3[] = this.route.loop.map((p) => [
          p[0] - wx,
          p[1],
          p[2] - wz,
        ]);

        const passThroughSpecs: PassThroughSpec[] = this.route.passThrough ?? [];
        const { kept, replaced } = splitReplacedBuildings(
          this.correctBuildings?.(meta, payload.buildings.buildings) ?? payload.buildings.buildings,
          this.managedReplacements,
          [wx, wz],
        );
        const hiddenBuildingIds=collectHiddenBuildingIds(this.manifest.replacements,meta.replacements,payload.buildings.replacements);
        const protectedHouseWallIds = collectProtectedHouseWallIds(this.managedReplacements, this.manifest.replacements, meta.replacements, payload.buildings.replacements);
        const buildGeometries = (buildings: BuildingData[]) => buildChunkBuildingGeometries({
          buildings,
          roofBoundsLocal: meta.roofTexture.boundsLocal,
          texturesManifest: this.texturesManifest,
          passThroughSpecs,
          loopLocal,
          originXZ: [wx, wz],
          hiddenBuildingIds,
          protectedHouseWallIds,
          sampleTerrainLocalY: (lx, lz) =>
            this.localTerrainY(meta, payload.terrainHeights, lx, lz),
        });

        const activeRoofTexture = roofSameAsTerrain
          ? terrainTex.texture
          : roofTex?.texture ?? terrainTex.texture;

        let roofMat: THREE.MeshStandardMaterial | null = null;
        const addBuildings = (buildings: BuildingData[], parent: THREE.Group, name: string): THREE.Mesh[] => {
          const built = buildGeometries(buildings);
          const meshes: THREE.Mesh[] = [];
          if (built.roofGeometry) {
            ownedGeometries.push(built.roofGeometry);
            if (!roofMat) {
              roofMat = new THREE.MeshStandardMaterial({
                map: activeRoofTexture,
                roughness: 0.88,
                metalness: 0.04,
                side: THREE.FrontSide,
              });
              ownedMaterials.push(roofMat);
            }
            const roofMesh = new THREE.Mesh(built.roofGeometry, roofMat);
            roofMesh.name = `${name}_roofs`;
            roofMesh.castShadow = false;
            roofMesh.receiveShadow = true;
            meshes.push(roofMesh);
          }
          for (const [texKey, wallGeo] of built.wallGeometries.entries()) {
            const sharedMat =
              this.facadeLib.materials.get(texKey) ??
              this.facadeLib.materials.get('facade_tiles');
            if (!sharedMat) {
              wallGeo.dispose();
              continue;
            }
            ownedGeometries.push(wallGeo);
            const wallMesh = new THREE.Mesh(wallGeo, sharedMat);
            wallMesh.name = `${name}_walls_${texKey}`;
            meshes.push(wallMesh);
          }
          if (meshes.length > 0) parent.add(...meshes);
          return meshes;
        };

        buildingMeshes.push(...addBuildings(kept, group, meta.id));
        const fallbacks = new Map<string, THREE.Group>();
        for (const [id, buildings] of replaced) {
          const fallback = new THREE.Group();
          fallback.name = `${meta.id}_lod2_${id}`;
          addBuildings(buildings, fallback, fallback.name);
          fallback.visible = !this.shownReplacements.has(id);
          group.add(fallback);
          fallbacks.set(id, fallback);
        }
        this.onChunkBuilt?.({ meta, terrainMaterial: terrainMat, roofTexture: activeRoofTexture });

        const rec: LoadedChunkRecord = {
          meta,
          group,
          terrainHeights: payload.terrainHeights,
          terrainMesh,
          terrainStride: initialStride,
          orthoRel,
          terrainTexture: terrainTex.texture,
          roofTexture: roofSameAsTerrain ? null : roofTex?.texture ?? null,
          roofTextureShared: roofSameAsTerrain || !roofTex,
          buildingMeshes,
          keptLod2Ids:new Set(kept.filter(b=>!hiddenBuildingIds.has(b.id)).map(b=>b.id)),
          fallbacks,
          ownedMaterials,
          ownedGeometries,
          gpuTextureBytes:
            terrainTex.gpuBytes + (roofTex ? roofTex.gpuBytes : 0),
          layerRoot,
          prepared: !this.preparer,
          hidden: false,
        };

        this.applyVisibility(rec);
        this.chunksRoot.add(group);
        this.layersRoot.add(layerRoot);
        addedToScene = true;
        this.loaded.set(meta.id, rec);

        for (const layer of this.layers) {
          mountedLayers.push(layer);
          this.mountLayerOnChunk(layer, rec);
        }

        // Clear retry backoff only after all layers have mounted cleanly (R8).
        this.failed.delete(meta.id);
        this.requestTerrainLod(rec, stride);
        if(this.urgentRoad(rec.meta)) while(this.lodQueue.has(rec.meta.id)) this.advanceLod(rec.meta.id);

        this.queuePrepare(rec);
        this.onChunksChanged?.();
      } catch (buildErr) {
        for (const layer of mountedLayers) {
          try {
            this.unmountLayerFromChunk(layer, meta.id);
          } catch {
            // ignore secondary cleanup failure
          }
        }
        if (addedToScene) {
          this.chunksRoot.remove(group);
          this.layersRoot.remove(layerRoot);
          this.loaded.delete(meta.id);
          this.prepareQueue.delete(meta.id);
        }
        terrainGeo?.dispose();
        for (const geo of ownedGeometries) geo.dispose();
        for (const mat of ownedMaterials) mat.dispose();
        disposeResolvedTextures();
        if (!isSupersededOrCancelled()) {
          this.recordFailure(meta.id, buildErr);
        }
        return;
      }
    } finally {
      finish();
    }
  }

  /** Avoid remeshing chunks whose bounds cannot intersect a station opening. */
  private openingsFor(meta: ChunkManifest, openings = this.openings): readonly GroundOpening[] {
    const [ox, , oz] = meta.worldPosition;
    const size = this.manifest.chunkSize;
    return openings.filter((ring) => {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i]);
        maxX = Math.max(maxX, ring[i]);
        minZ = Math.min(minZ, ring[i + 1]);
        maxZ = Math.max(maxZ, ring[i + 1]);
      }
      return maxX >= ox && minX <= ox + size && maxZ >= oz && minZ <= oz + size;
    });
  }

  /** Cross-tile height lookup for continuous normals at seams (undefined when no neighbour is loaded). */
  private terrainNormalHeightSampler(
    meta: ChunkManifest,
    heights: Float32Array,
  ): ((col: number, row: number) => number | undefined) | undefined {
    if (!this.preloadedTerrains) return undefined;
    const size = this.manifest.chunkSize;
    const [ox, , oz] = meta.worldPosition;
    const { width, height, spacing } = meta.terrain;
    const gridByChunk = this.preloadedTerrains;
    return (col, row) => {
      if (col >= 0 && col < width && row >= 0 && row < height) return heights[row * width + col];
      const wx = ox + col * spacing;
      const wz = oz + row * spacing;
      const other = this.manifest.chunks.find(
        (c) => wx >= c.worldPosition[0] && wx <= c.worldPosition[0] + size &&
               wz >= c.worldPosition[2] && wz <= c.worldPosition[2] + size,
      );
      if (!other) return undefined;
      const grid = gridByChunk.get(other.id);
      if (!grid) return undefined;
      const t = other.terrain;
      const c = Math.round((wx - other.worldPosition[0]) / t.spacing);
      const r = Math.round((wz - other.worldPosition[2]) / t.spacing);
      if (c < 0 || c >= t.width || r < 0 || r >= t.height) return undefined;
      return grid[r * t.width + c];
    };
  }

  /** Terrain of one chunk with the current openings cut out. */
  private makeTerrain(meta: ChunkManifest, heights: Float32Array, stride: 1 | 4, openings = this.openingsFor(meta)): THREE.BufferGeometry {
    const { width, height, spacing } = meta.terrain;
    const geometry = buildTerrainGeometry(
      heights, width, height, spacing, stride, this.manifest.chunkSize, 3,
      terrainDetailGrid(meta.terrain.detail),
      this.terrainNormalHeightSampler(meta, heights),
    );
    const [originX, , originZ] = meta.worldPosition;
    geometry.userData.cut = openings.length > 0 && cutGroundOpenings(geometry, openings, originX, originZ);
    return geometry;
  }

  /**
   * Openings in the ground (world x/z). Loaded chunks change at once and later ones are built
   * with them, so the caller must show what fills an opening in the same frame.
   */
  setGroundOpenings(openings: readonly GroundOpening[]): void {
    const previous = this.openings;
    this.openings = openings;
    if (this.disposed) return;
    for (const rec of this.loaded.values()) {
      const before = rec.terrainMesh.geometry;
      const local = this.openingsFor(rec.meta);
      if (!before.userData.cut && local.length === 0) continue;
      const oldLocal = this.openingsFor(rec.meta, previous);
      // A different station part can change elsewhere. Keep this chunk's
      // geometry (and GPU buffers) when its ordered local rings are identical.
      if (local.length === oldLocal.length && local.every((ring, i) =>
        ring.length === oldLocal[i].length && ring.every((v, j) => v === oldLocal[i][j]))) continue;
      // An opening can change while a near promotion is still waiting.
      // Keep finished road CPU work, but rebuild its uncommitted terrain.
      const pending=this.lodQueue.get(rec.meta.id);
      if(pending?.terrain){
        pending.terrain.dispose();pending.terrain=undefined;
        pending.uploads=undefined;pending.uploadIndex=0;
      }
      const after = this.makeTerrain(rec.meta, rec.terrainHeights, rec.terrainStride, local);
      if (!after.userData.cut && !before.userData.cut) {
        after.dispose();
        continue;
      }
      before.dispose();
      rec.terrainMesh.geometry = after;
      if(rec.departurePreview){
        rec.departurePreview.geometry.dispose();
        rec.departurePreview.geometry=this.makeTerrain(rec.meta,rec.terrainHeights,4,local);
      }
      if (rec.hidden) this.queuePrepare(rec);
    }
  }

  private cancelLod(id: string): void {
    const pending = this.lodQueue.get(id);
    if (!pending) return;
    this.lodQueue.delete(id);
    for (const step of pending.steps) step.cancel();
    pending.terrain?.dispose();
  }

  private requestTerrainLod(rec: LoadedChunkRecord, desired: 1 | 4, deferArrival = false): void {
    const id = rec.meta.id;
    if (desired === 4) {
      this.cancelLod(id);
      if (rec.terrainStride !== 4) this.switchTerrainLod(rec, 4);
      return;
    }
    if (rec.terrainStride === 1 || this.lodQueue.has(id)) return;
    const failure = this.failed.get(id);
    if (failure && this.now() < failure.retryAt) return;
    const context = {...this.makeChunkContext(rec), stride: 1 as const};
    const steps: ChunkLayerPreparation[] = [];
    try {
      for (const layer of this.layers) {
        const step = layer.prepareStride?.(context);
        if (step) steps.push(step);
      }
    } catch (err) {
      for (const step of steps) step.cancel();
      this.recordFailure(id, err);
      return;
    }
    if (steps.length === 0 && !deferArrival) {
      this.switchTerrainLod(rec, 1);
      return;
    }
    this.lodQueue.set(id, {steps,index:0,uploadIndex:0});
    this.scheduleWork();
  }

  private pickLod(): string | null {
    // A different tile may take precedence as the car moves, not restart work.
    let chosen: string | null = null, best = Infinity;
    for (const id of this.lodQueue.keys()) {
      const rec = this.loaded.get(id);
      if (!rec) { this.cancelLod(id); continue; }
      const d = Math.min(this.focus ? this.distanceToFocus(rec.meta) : Infinity,
        ...[...this.pins].map(p=>distanceToChunkXZ(p.x,p.z,rec.meta.worldPosition,this.manifest.chunkSize)));
      if (chosen === null || d < best) { best = d; chosen = id; }
    }
    return chosen;
  }

  private hasRoadCpuWork(): boolean {
    const id = this.pickLod();
    const pending = id ? this.lodQueue.get(id) : undefined;
    return !!pending && pending.index < pending.steps.length;
  }

  /** Finish an already downloaded road due within the next second in the
   * same update as the physics position, before rendering. Everything else
   * continues using the bounded, one-operation-at-a-time frame pump. */
  private flushUrgentRoads(): void {
    if (!this.drivingMotion) return;
    const ids = [...this.lodQueue.keys()].filter(id => {
      const rec = this.loaded.get(id);
      return rec && this.urgentRoad(rec.meta);
    }).sort((a,b)=>this.distanceToFocus(this.loaded.get(a)!.meta)-this.distanceToFocus(this.loaded.get(b)!.meta));
    for (const id of ids) while (this.lodQueue.has(id)) this.advanceLod(id);
    if(ids.length) this.notifyStateChanged();
  }

  private advanceLod(id: string): void {
    const pending = this.lodQueue.get(id), rec = this.loaded.get(id);
    if (!pending || !rec) { this.cancelLod(id); return; }
    try {
      if (pending.index < pending.steps.length) {
        if (pending.steps[pending.index].step().done) pending.index++;
      } else if (!pending.terrain) {
        pending.terrain = this.makeTerrain(rec.meta,rec.terrainHeights,1);
        const terrainUpload=new THREE.Mesh(pending.terrain,rec.terrainMesh.material);
        terrainUpload.receiveShadow=rec.terrainMesh.receiveShadow;
        pending.uploads=[terrainUpload,...pending.steps.flatMap(step=>step.uploadObjects?.()??[])];
      } else if (pending.uploadIndex < pending.uploads!.length && this.preparer) {
        this.preparer.uploadObjects([pending.uploads![pending.uploadIndex++]]);
      } else {
        const terrain=pending.terrain;pending.terrain=undefined;
        this.switchTerrainLod(rec,1,terrain,()=>{for(const step of pending.steps)step.commit();});
        this.lodQueue.delete(id);
        this.failed.delete(id);
      }
    } catch (err) {
      this.cancelLod(id);
      this.recordFailure(id, err);
    }
  }

  private runLodSlice(): void {
    // An explicit arrival (start, fast travel, reset after leaving) has the
    // loading screen up; batch slices instead of one per animation frame.
    // While driving there is no pin/settle waiter, so steps stay small.
    const slices = this.settleWaiters.length > 0 || this.pins.size > 0
      ? ARRIVAL_LOD_SLICES_PER_FRAME
      : 1;
    for (let i = 0; i < slices && this.lodQueue.size > 0; i++) {
      const chosen = this.pickLod();
      if (!chosen) break;
      this.advanceLod(chosen);
    }
    this.scheduleWork();
    this.notifyStateChanged();
  }

  private switchTerrainLod(rec: LoadedChunkRecord, newStride: 1 | 4, prepared?:THREE.BufferGeometry, beforeSwap?:()=>void): void {
    const newGeo = prepared ?? this.makeTerrain(rec.meta, rec.terrainHeights, newStride);
    const oldGeo = rec.terrainMesh.geometry, oldStride=rec.terrainStride;
    try {
      beforeSwap?.();
      rec.terrainMesh.geometry = newGeo;
      rec.terrainStride = newStride;
      const ctx = this.makeChunkContext(rec);
      for (const layer of this.layers) layer.setStride(ctx);
    } catch (error) {
      // Keep drawable old terrain and restore layer LODs if any installation
      // fails. The old geometry is still alive until a full swap succeeds.
      rec.terrainMesh.geometry=oldGeo;rec.terrainStride=oldStride;
      const previous=this.makeChunkContext(rec);
      for(const layer of this.layers) {
        try { layer.setStride(previous); } catch { /* preserve original failure */ }
      }
      newGeo.dispose();
      throw error;
    }
    const inDepartureView = this.focus!==null && this.distanceToFocus(rec.meta)<=this.effectiveBudget().unloadRadiusM &&
      this.distanceToFocus(rec.meta)>this.effectiveBudget().highDetailRadiusM;
    if(newStride===1&&oldStride===4&&inDepartureView&&this.isNearArrival(rec.meta)){
      const preview=new THREE.Mesh(oldGeo,rec.terrainMesh.material);
      preview.name=rec.meta.id+'_departure-preview';preview.receiveShadow=rec.terrainMesh.receiveShadow;
      rec.departurePreview=preview;rec.group.add(preview);
    }else oldGeo.dispose();
    this.applyVisibility(rec);
    if (rec.hidden) this.queuePrepare(rec);
  }

  private unloadChunk(id: string): void {
    this.cancelLod(id);
    const rec = this.loaded.get(id);
    if (!rec) return;

    for (const layer of this.layers) {
      this.unmountLayerFromChunk(layer, id);
    }

    this.prepareQueue.delete(id);
    this.layersRoot.remove(rec.layerRoot);
    this.chunksRoot.remove(rec.group);
    rec.terrainMesh.geometry.dispose();
    rec.departurePreview?.geometry.dispose();
    for (const geo of rec.ownedGeometries) geo.dispose();
    for (const mat of rec.ownedMaterials) mat.dispose();
    rec.terrainTexture.dispose();
    if (!rec.roofTextureShared && rec.roofTexture) {
      rec.roofTexture.dispose();
    }
    this.loaded.delete(id);
    this.onChunksChanged?.();
  }

  disposeAll(): void {
    this.disposed = true;
    this.pins.clear();
    this.failed.clear();
    for (const id of Array.from(this.buildQueue.keys())) {
      this.discardQueuedBuild(id);
    }
    for (const entry of this.inFlight.values()) {
      entry.cancelled = true;
      entry.controller.abort();
    }
    this.inFlight.clear();
    this.prepareQueue.clear();
    for (const id of Array.from(this.loaded.keys())) {
      this.unloadChunk(id);
    }
    for (const layer of this.layers) {
      layer.dispose();
    }
    this.layers.length = 0;
    this.layerObjects.clear();
    this.notifyStateChanged();
  }
}
