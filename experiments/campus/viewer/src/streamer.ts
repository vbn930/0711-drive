import * as THREE from 'three';
import { buildChunkBuildingGeometries } from './buildings';
import { distanceToChunkXZ } from './coords';
import { loadChunkData, resolveRelativeUrl } from './loader';
import {
  createChunkOrthoTexture,
  type FacadeMaterialLibrary,
} from './materials';
import { buildTerrainGeometry, sampleTerrainHeight } from './terrain';
import type {
  ChunkManifest,
  PassThroughSpec,
  PilotManifest,
  QualityProfile,
  RouteFile,
  TexturesManifest,
  Vec3,
} from './types';

interface LoadedChunkRecord {
  meta: ChunkManifest;
  group: THREE.Group;
  terrainHeights: Float32Array;
  terrainMesh: THREE.Mesh;
  terrainStride: number;
  orthoRel: string;
  terrainTexture: THREE.Texture;
  roofTexture: THREE.Texture | null;
  roofTextureShared: boolean;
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
  if (profile === 'mobile') {
    return {
      loadRadiusM: 320,
      unloadRadiusM: 430,
      highDetailRadiusM: 220,
      useHighResOrtho: false, // CONTRACT section 7: never load ortho_1250 on mobile
    };
  }
  return {
    loadRadiusM: 350,
    unloadRadiusM: 450,
    highDetailRadiusM: 250,
    useHighResOrtho: true,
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
  loadChunkDataFn?: typeof loadChunkData;
  loadTextureFn?: typeof createChunkOrthoTexture;
  onChunksChanged?: () => void;
}

export class ChunkStreamer {
  readonly root = new THREE.Group();
  private readonly loaded = new Map<string, LoadedChunkRecord>();
  private readonly inFlight = new Map<string, InFlightLoad>();
  private readonly failed = new Map<string, string>();
  private readonly idleWaiters: Array<() => void> = [];

  private readonly manifestUrl: string;
  private readonly manifest: PilotManifest;
  private readonly route: RouteFile;
  private readonly texturesManifest: TexturesManifest;
  private readonly facadeLib: FacadeMaterialLibrary;
  private readonly maxAnisotropy: number;
  private readonly loadChunkDataFn: typeof loadChunkData;
  private readonly loadTextureFn: typeof createChunkOrthoTexture;
  private readonly onChunksChanged?: () => void;

  private profile: QualityProfile;
  private overviewMode = false;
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
    this.loadChunkDataFn = options.loadChunkDataFn ?? loadChunkData;
    this.loadTextureFn = options.loadTextureFn ?? createChunkOrthoTexture;
    this.onChunksChanged = options.onChunksChanged;
    this.root.name = 'campus-chunks';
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

    // Invalidate in-flight multi-ortho loads so e.g. ortho_1250 cannot mount on mobile (M1)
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

  setOverviewMode(enabled: boolean): void {
    this.overviewMode = enabled;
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

  private notifyIfIdle(): void {
    if (this.activeLoads > 0) return;
    while (this.idleWaiters.length > 0) {
      const fn = this.idleWaiters.shift();
      fn?.();
    }
  }

  /**
   * Stream chunks around focus point (wx, wz) with hysteresis and LOD switching.
   */
  update(focusX: number, focusZ: number): void {
    const budget = budgetForProfile(this.profile);

    // 1. Unload far chunks (only outside overview mode)
    if (!this.overviewMode) {
      for (const [id, rec] of Array.from(this.loaded.entries())) {
        const dist = distanceToChunkXZ(
          focusX,
          focusZ,
          rec.meta.worldPosition,
          this.manifest.chunkSize,
        );
        if (dist > budget.unloadRadiusM) {
          this.unloadChunk(id);
        }
      }
      for (const [id, entry] of this.inFlight.entries()) {
        const meta = this.manifest.chunks.find((c) => c.id === id);
        if (!meta) continue;
        const dist = distanceToChunkXZ(
          focusX,
          focusZ,
          meta.worldPosition,
          this.manifest.chunkSize,
        );
        if (dist > budget.unloadRadiusM) {
          entry.cancelled = true;
        }
      }
    }

    // 2. Sort candidate chunks nearest-first and load / update LOD
    const candidates = this.manifest.chunks
      .map((meta) => ({
        meta,
        dist: distanceToChunkXZ(
          focusX,
          focusZ,
          meta.worldPosition,
          this.manifest.chunkSize,
        ),
      }))
      .sort((a, b) => a.dist - b.dist);

    for (const { meta, dist } of candidates) {
      const wantLoaded = this.overviewMode || dist <= budget.loadRadiusM;
      if (!wantLoaded) continue;

      const desiredStride = this.overviewMode
        ? 4
        : dist <= budget.highDetailRadiusM
          ? 1
          : 4;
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
          // Rapid out-and-back: keep the matching in-flight fetch instead of discarding (M1)
          active.cancelled = false;
          continue;
        }
        // Superseded by a different generation or ortho tier
        active.cancelled = true;
      }

      void this.loadChunk(meta, desiredStride, desiredOrthoRel);
    }
  }

  sampleWorldTerrainY(wx: number, wz: number): number | null {
    const size = this.manifest.chunkSize;
    for (const rec of this.loaded.values()) {
      const [cx, , cz] = rec.meta.worldPosition;
      if (wx >= cx && wx <= cx + size && wz >= cz && wz <= cz + size) {
        const lx = wx - cx;
        const lz = wz - cz;
        return sampleTerrainHeight(
          rec.terrainHeights,
          rec.meta.terrain.width,
          rec.meta.terrain.height,
          rec.meta.terrain.spacing,
          lx,
          lz,
        );
      }
    }
    return null;
  }

  private selectOrthoFile(meta: ChunkManifest, budget: StreamerBudget): string {
    if (budget.useHighResOrtho && !this.overviewMode) {
      const best = [...meta.ortho].sort((a, b) => b.size - a.size)[0];
      return best.file;
    }
    const base = [...meta.ortho].sort((a, b) => a.size - b.size)[0];
    return base.file;
  }

  private async loadChunk(
    meta: ChunkManifest,
    stride: number,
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
        this.loadChunkDataFn(this.manifestUrl, meta),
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
          console.warn(
            `[campus-viewer] chunk ${meta.id} failed to load: ${msg}`,
          );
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

      // Guard against duplicate mount if another load somehow mounted first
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

      // Buildings (merged 1 roof + <=6 wall draw calls)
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
        ownedGeometries.push(wallGeo);
      }

      this.root.add(group);
      this.loaded.set(meta.id, {
        meta,
        group,
        terrainHeights: payload.terrainHeights,
        terrainMesh,
        terrainStride: stride,
        orthoRel,
        terrainTexture: terrainTex.texture,
        roofTexture: roofSameAsTerrain ? null : roofTex?.texture ?? null,
        roofTextureShared: roofSameAsTerrain || !roofTex,
        ownedMaterials,
        ownedGeometries,
        gpuTextureBytes:
          terrainTex.gpuBytes + (roofTex ? roofTex.gpuBytes : 0),
      });
      this.onChunksChanged?.();
    } finally {
      if (this.inFlight.get(meta.id)?.token === loadToken) {
        this.inFlight.delete(meta.id);
      }
      this.activeLoads--;
      this.notifyIfIdle();
    }
  }

  private switchTerrainLod(rec: LoadedChunkRecord, newStride: number): void {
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
  }

  private unloadChunk(id: string): void {
    const rec = this.loaded.get(id);
    if (!rec) return;
    this.root.remove(rec.group);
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
    for (const entry of this.inFlight.values()) {
      entry.cancelled = true;
    }
    this.inFlight.clear();
    for (const id of Array.from(this.loaded.keys())) {
      this.unloadChunk(id);
    }
  }
}
