import * as THREE from 'three';
import {
  QUALITY,
  type ChunkContext,
  type ChunkLayer,
  type QualityProfile,
} from '../contracts/app.ts';
import { buildChunkBuildingGeometries } from './buildings.ts';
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
} from './materials.ts';
import { buildTerrainGeometry, sampleTerrainHeight } from './terrain.ts';
import type {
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
  orthoRel: string;
  terrainTexture: THREE.Texture;
  roofTexture: THREE.Texture | null;
  roofTextureShared: boolean;
  buildingMeshes: THREE.Object3D[];
  ownedMaterials: THREE.Material[];
  ownedGeometries: THREE.BufferGeometry[];
  gpuTextureBytes: number;
}

interface InFlightLoad {
  token: number;
  generation: number;
  orthoRel: string;
  cancelled: boolean;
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
  loadChunkDataFn?: (
    manifestUrl: string,
    chunk: ChunkManifest,
  ) => Promise<LoadedChunkPayload>;
  loadTextureFn?: typeof createChunkOrthoTexture;
  onChunksChanged?: () => void;
}

export class ChunkStreamer {
  readonly root = new THREE.Group();
  private readonly chunksRoot = new THREE.Group();
  private readonly layersRoot = new THREE.Group();

  private readonly loaded = new Map<string, LoadedChunkRecord>();
  private readonly inFlight = new Map<string, InFlightLoad>();
  private readonly failed = new Map<string, string>();
  private readonly idleWaiters: Array<() => void> = [];
  private readonly settleWaiters: Array<() => void> = [];
  /** Targets of pending ensureLoaded calls; update() keeps their chunks resident. */
  private readonly pins = new Set<{ x: number; z: number }>();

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
  private readonly loadChunkDataFn?: (
    manifestUrl: string,
    chunk: ChunkManifest,
  ) => Promise<LoadedChunkPayload>;
  private readonly loadTextureFn: typeof createChunkOrthoTexture;
  private readonly onChunksChanged?: () => void;

  private profile: QualityProfile;
  private generation = 0;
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
    }
  }

  occluders(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const rec of this.loaded.values()) {
      for (const mesh of rec.buildingMeshes) {
        out.push(mesh);
      }
    }
    return out;
  }

  setProfile(profile: QualityProfile): void {
    if (this.profile === profile) return;
    this.profile = profile;
    const budget = budgetForProfile(profile);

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
      }
    }
  }

  waitForIdle(timeoutMs = 15_000): Promise<void> {
    if (this.activeLoads === 0) return Promise.resolve();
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
   * or the streamer was disposed. A missing destination rejects fast travel.
   */
  ensureLoaded(x: number, z: number): Promise<void> {
    this.update(x, z);
    const budget = budgetForProfile(this.profile);
    const requiredIds = this.manifest.chunks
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

    const startGen = this.generation;
    const isSatisfied = () =>
      this.generation !== startGen ||
      requiredIds.every((id) => this.loaded.has(id) || this.failed.has(id));

    const verify = () => {
      if (this.generation !== startGen) return;
      const missing = requiredIds.find((id) => this.failed.has(id));
      if (missing) throw new Error(`Could not load ${missing}: ${this.failed.get(missing)}`);
    };
    if (isSatisfied()) return Promise.resolve().then(verify);

    // The frame loop keeps calling update() at the car while this waits (fast
    // travel). Pin the target so those calls neither unload nor cancel it.
    const pin = { x, z };
    this.pins.add(pin);
    return new Promise<void>((resolve) => {
      const check = () => {
        if (!isSatisfied()) return;
        this.pins.delete(pin);
        const idx = this.settleWaiters.indexOf(check);
        if (idx >= 0) this.settleWaiters.splice(idx, 1);
        resolve();
      };
      this.settleWaiters.push(check);
    }).then(verify);
  }

  private notifyStateChanged(): void {
    const waiters = [...this.settleWaiters];
    for (const fn of waiters) fn();
    if (this.activeLoads === 0) {
      while (this.idleWaiters.length > 0) {
        const fn = this.idleWaiters.shift();
        fn?.();
      }
    }
  }

  /**
   * Stream chunks around focus point `(focusX, focusZ)` with hysteresis and LOD switching.
   */
  update(focusX: number, focusZ: number): void {
    const budget = budgetForProfile(this.profile);
    const distanceTo = (meta: ChunkManifest): number => {
      let best = distanceToChunkXZ(focusX, focusZ, meta.worldPosition, this.manifest.chunkSize);
      for (const pin of this.pins) {
        best = Math.min(best, distanceToChunkXZ(pin.x, pin.z, meta.worldPosition, this.manifest.chunkSize));
      }
      return best;
    };

    // 1. Unload far chunks
    for (const [id, rec] of Array.from(this.loaded.entries())) {
      if (distanceTo(rec.meta) > budget.unloadRadiusM) {
        this.unloadChunk(id);
      }
    }
    for (const [id, entry] of this.inFlight.entries()) {
      const meta = this.manifest.chunks.find((c) => c.id === id);
      if (!meta) continue;
      if (distanceTo(meta) > budget.unloadRadiusM) {
        entry.cancelled = true;
      }
    }

    // 2. Sort candidate chunks nearest-first and load / update LOD
    const candidates = this.manifest.chunks
      .map((meta) => ({ meta, dist: distanceTo(meta) }))
      .sort((a, b) => a.dist - b.dist);

    for (const { meta, dist } of candidates) {
      if (dist > budget.loadRadiusM) continue;

      const desiredStride: 1 | 4 = dist <= budget.highDetailRadiusM ? 1 : 4;
      const desiredOrthoRel = this.selectOrthoFile(meta, budget);

      const existing = this.loaded.get(meta.id);
      if (existing) {
        if (existing.terrainStride !== desiredStride) {
          this.switchTerrainLod(existing, desiredStride);
        }
        continue;
      }

      if (this.failed.has(meta.id)) {
        continue;
      }

      const active = this.inFlight.get(meta.id);
      if (active) {
        if (
          active.generation === this.generation &&
          active.orthoRel === desiredOrthoRel
        ) {
          // Rapid out-and-back: keep matching in-flight fetch (M1)
          active.cancelled = false;
          continue;
        }
        active.cancelled = true;
      }

      void this.loadChunk(meta, desiredStride, desiredOrthoRel);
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

  private async fetchChunkPayload(meta: ChunkManifest): Promise<LoadedChunkPayload> {
    if (this.loadChunkDataFn) {
      return this.loadChunkDataFn(this.manifestUrl, meta);
    }
    const preloaded = this.preloadedTerrains?.get(meta.id);
    if (preloaded) {
      const buildings = await loadChunkBuildings(
        this.manifestUrl,
        meta,
        this.fetchImpl,
      );
      return {
        terrainHeights: preloaded,
        buildings,
        bytesLoaded: meta.buildings.bytes,
      };
    }
    return loadChunkData(this.manifestUrl, meta, this.fetchImpl);
  }

  private makeChunkContext(rec: LoadedChunkRecord): ChunkContext {
    return {
      id: rec.meta.id,
      originX: rec.meta.worldPosition[0],
      originZ: rec.meta.worldPosition[2],
      size: this.manifest.chunkSize,
      stride: rec.terrainStride,
    };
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
    this.layersRoot.add(obj);
  }

  private async loadChunk(
    meta: ChunkManifest,
    stride: 1 | 4,
    orthoRel: string,
  ): Promise<void> {
    const loadToken = ++this.nextLoadToken;
    const startGen = this.generation;
    const entry: InFlightLoad = {
      token: loadToken,
      generation: startGen,
      orthoRel,
      cancelled: false,
    };
    this.inFlight.set(meta.id, entry);
    this.activeLoads++;

    try {
      const orthoUrl = resolveRelativeUrl(this.manifestUrl, orthoRel);
      const roofRel = meta.roofTexture.file;
      const roofSameAsTerrain = roofRel === orthoRel;
      const roofUrl = resolveRelativeUrl(this.manifestUrl, roofRel);

      const [payloadRes, terrainTexRes, roofTexRes] = await Promise.allSettled([
        this.fetchChunkPayload(meta),
        this.loadTextureFn(orthoUrl, this.profile, this.maxAnisotropy),
        roofSameAsTerrain || meta.buildings.count === 0
          ? Promise.resolve(null)
          : this.loadTextureFn(roofUrl, this.profile, this.maxAnisotropy),
      ]);

      const disposeResolvedTextures = () => {
        if (terrainTexRes.status === 'fulfilled') {
          terrainTexRes.value.texture.dispose();
        }
        if (roofTexRes.status === 'fulfilled' && roofTexRes.value !== null) {
          roofTexRes.value.texture.dispose();
        }
      };

      const isSupersededOrCancelled = () =>
        this.generation !== startGen ||
        entry.cancelled ||
        this.inFlight.get(meta.id)?.token !== loadToken;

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
          const msg = reason instanceof Error ? reason.message : String(reason);
          this.failed.set(meta.id, msg);
        }
        return;
      }

      if (isSupersededOrCancelled()) {
        disposeResolvedTextures();
        return;
      }

      const payload = payloadRes.value;
      const terrainTex = terrainTexRes.value;
      const roofTex = roofTexRes.value;

      if (this.loaded.has(meta.id)) {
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

      const ownedGeometries: THREE.BufferGeometry[] = [];
      const ownedMaterials: THREE.Material[] = [];
      const buildingMeshes: THREE.Object3D[] = [];

      // Terrain mesh
      const terrainGeo = buildTerrainGeometry(
        payload.terrainHeights,
        meta.terrain.width,
        meta.terrain.height,
        meta.terrain.spacing,
        stride,
        this.manifest.chunkSize,
        3,
      );
      const terrainMat = new THREE.MeshStandardMaterial({
        map: terrainTex.texture,
        roughness: 0.94,
        metalness: 0.0,
      });
      const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
      terrainMesh.name = `${meta.id}_terrain`;
      terrainMesh.receiveShadow = true;
      group.add(terrainMesh);
      ownedMaterials.push(terrainMat);

      // Buildings (1 roof + <=6 wall draw calls)
      const [wx, , wz] = meta.worldPosition;
      const loopLocal: Vec3[] = this.route.loop.map((p) => [
        p[0] - wx,
        p[1],
        p[2] - wz,
      ]);

      const passThroughSpecs: PassThroughSpec[] = this.route.passThrough ?? [];
      const built = buildChunkBuildingGeometries({
        buildings: payload.buildings.buildings,
        roofBoundsLocal: meta.roofTexture.boundsLocal,
        texturesManifest: this.texturesManifest,
        passThroughSpecs,
        loopLocal,
        sampleTerrainLocalY: (lx, lz) =>
          sampleTerrainHeight(
            payload.terrainHeights,
            meta.terrain.width,
            meta.terrain.height,
            meta.terrain.spacing,
            lx,
            lz,
          ),
      });

      const activeRoofTexture = roofSameAsTerrain
        ? terrainTex.texture
        : roofTex?.texture ?? terrainTex.texture;

      if (built.roofGeometry) {
        const roofMat = new THREE.MeshStandardMaterial({
          map: activeRoofTexture,
          roughness: 0.88,
          metalness: 0.04,
          side: THREE.FrontSide,
        });
        const roofMesh = new THREE.Mesh(built.roofGeometry, roofMat);
        roofMesh.name = `${meta.id}_roofs`;
        roofMesh.castShadow = false;
        roofMesh.receiveShadow = true;
        group.add(roofMesh);
        buildingMeshes.push(roofMesh);
        ownedGeometries.push(built.roofGeometry);
        ownedMaterials.push(roofMat);
      }

      for (const [texKey, wallGeo] of built.wallGeometries.entries()) {
        const sharedMat =
          this.facadeLib.materials.get(texKey) ??
          this.facadeLib.materials.get('facade_tiles');
        if (!sharedMat) {
          wallGeo.dispose();
          continue;
        }
        const wallMesh = new THREE.Mesh(wallGeo, sharedMat);
        wallMesh.name = `${meta.id}_walls_${texKey}`;
        group.add(wallMesh);
        buildingMeshes.push(wallMesh);
        ownedGeometries.push(wallGeo);
      }

      const rec: LoadedChunkRecord = {
        meta,
        group,
        terrainHeights: payload.terrainHeights,
        terrainMesh,
        terrainStride: stride,
        orthoRel,
        terrainTexture: terrainTex.texture,
        roofTexture: roofSameAsTerrain ? null : roofTex?.texture ?? null,
        roofTextureShared: roofSameAsTerrain || !roofTex,
        buildingMeshes,
        ownedMaterials,
        ownedGeometries,
        gpuTextureBytes:
          terrainTex.gpuBytes + (roofTex ? roofTex.gpuBytes : 0),
      };

      this.chunksRoot.add(group);
      this.loaded.set(meta.id, rec);

      for (const layer of this.layers) {
        this.mountLayerOnChunk(layer, rec);
      }

      this.onChunksChanged?.();
    } finally {
      if (this.inFlight.get(meta.id)?.token === loadToken) {
        this.inFlight.delete(meta.id);
      }
      this.activeLoads--;
      this.notifyStateChanged();
    }
  }

  private switchTerrainLod(rec: LoadedChunkRecord, newStride: 1 | 4): void {
    const newGeo = buildTerrainGeometry(
      rec.terrainHeights,
      rec.meta.terrain.width,
      rec.meta.terrain.height,
      rec.meta.terrain.spacing,
      newStride,
      this.manifest.chunkSize,
      3,
    );
    const oldGeo = rec.terrainMesh.geometry;
    rec.terrainMesh.geometry = newGeo;
    oldGeo.dispose();
    rec.terrainStride = newStride;

    const ctx = this.makeChunkContext(rec);
    for (const layer of this.layers) {
      layer.setStride(ctx);
    }
  }

  private unloadChunk(id: string): void {
    const rec = this.loaded.get(id);
    if (!rec) return;

    for (const layer of this.layers) {
      const map = this.layerObjects.get(layer.id);
      const obj = map?.get(id);
      if (obj) {
        this.layersRoot.remove(obj);
        map?.delete(id);
      }
      layer.unmount(id);
    }

    this.chunksRoot.remove(rec.group);
    rec.terrainMesh.geometry.dispose();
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
    this.generation++;
    this.pins.clear();
    for (const entry of this.inFlight.values()) {
      entry.cancelled = true;
    }
    this.inFlight.clear();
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
