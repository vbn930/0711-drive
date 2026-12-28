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
  terrainTexture: THREE.Texture;
  roofTexture: THREE.Texture | null;
  roofTextureShared: boolean;
  ownedMaterials: THREE.Material[];
  ownedGeometries: THREE.BufferGeometry[];
  gpuTextureBytes: number;
  dataBytes: number;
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

export class ChunkStreamer {
  readonly root = new THREE.Group();
  private readonly loaded = new Map<string, LoadedChunkRecord>();
  private readonly loading = new Set<string>();
  private readonly failed = new Map<string, string>();
  private readonly cancelled = new Set<string>();
  private readonly idleWaiters: Array<() => void> = [];

  private readonly manifestUrl: string;
  private readonly manifest: PilotManifest;
  private readonly route: RouteFile;
  private readonly texturesManifest: TexturesManifest;
  private readonly facadeLib: FacadeMaterialLibrary;
  private readonly maxAnisotropy: number;

  private profile: QualityProfile;
  private overviewMode = false;

  constructor(options: {
    manifestUrl: string;
    manifest: PilotManifest;
    route: RouteFile;
    texturesManifest: TexturesManifest;
    facadeLib: FacadeMaterialLibrary;
    profile: QualityProfile;
    maxAnisotropy: number;
  }) {
    this.manifestUrl = options.manifestUrl;
    this.manifest = options.manifest;
    this.route = options.route;
    this.texturesManifest = options.texturesManifest;
    this.facadeLib = options.facadeLib;
    this.profile = options.profile;
    this.maxAnisotropy = options.maxAnisotropy;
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
    return this.loading.size;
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

  setProfile(profile: QualityProfile): void {
    if (this.profile === profile) return;
    this.profile = profile;
    // Reload chunks whose ortho tier changes (e.g. ortho_1250 <-> ortho_512 on c_2030_21596)
    for (const [id, rec] of Array.from(this.loaded.entries())) {
      if (rec.meta.ortho.length > 1) {
        this.unloadChunk(id);
      }
    }
  }

  setOverviewMode(enabled: boolean): void {
    this.overviewMode = enabled;
  }

  waitForIdle(timeoutMs = 15_000): Promise<void> {
    if (this.loading.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, timeoutMs);
      this.idleWaiters.push(done);
    });
  }

  private notifyIfIdle(): void {
    if (this.loading.size > 0) return;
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
      for (const id of this.loading) {
        const meta = this.manifest.chunks.find((c) => c.id === id);
        if (!meta) continue;
        const dist = distanceToChunkXZ(
          focusX,
          focusZ,
          meta.worldPosition,
          this.manifest.chunkSize,
        );
        if (dist > budget.unloadRadiusM) {
          this.cancelled.add(id);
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

      const existing = this.loaded.get(meta.id);
      if (existing) {
        if (existing.terrainStride !== desiredStride) {
          this.switchTerrainLod(existing, desiredStride);
        }
        continue;
      }

      if (this.loading.has(meta.id) || this.failed.has(meta.id)) {
        continue;
      }

      this.cancelled.delete(meta.id);
      void this.loadChunk(meta, desiredStride, budget);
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
    budget: StreamerBudget,
  ): Promise<void> {
    this.loading.add(meta.id);
    try {
      const orthoRel = this.selectOrthoFile(meta, budget);
      const orthoUrl = resolveRelativeUrl(this.manifestUrl, orthoRel);
      const roofRel = meta.roofTexture.file;
      const roofSameAsTerrain = roofRel === orthoRel;
      const roofUrl = resolveRelativeUrl(this.manifestUrl, roofRel);

      const [payload, terrainTexRes, roofTexRes] = await Promise.all([
        loadChunkData(this.manifestUrl, meta),
        createChunkOrthoTexture(orthoUrl, this.profile, this.maxAnisotropy),
        roofSameAsTerrain || meta.buildings.count === 0
          ? Promise.resolve(null)
          : createChunkOrthoTexture(roofUrl, this.profile, this.maxAnisotropy),
      ]);

      if (this.cancelled.has(meta.id)) {
        terrainTexRes.texture.dispose();
        roofTexRes?.texture.dispose();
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
        map: terrainTexRes.texture,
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
        ? terrainTexRes.texture
        : roofTexRes?.texture ?? terrainTexRes.texture;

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
        terrainTexture: terrainTexRes.texture,
        roofTexture: roofSameAsTerrain ? null : roofTexRes?.texture ?? null,
        roofTextureShared: roofSameAsTerrain || !roofTexRes,
        ownedMaterials,
        ownedGeometries,
        gpuTextureBytes:
          terrainTexRes.gpuBytes + (roofTexRes ? roofTexRes.gpuBytes : 0),
        dataBytes: payload.bytesLoaded,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.failed.set(meta.id, msg);
      console.warn(`[campus-viewer] chunk ${meta.id} failed to load: ${msg}`);
    } finally {
      this.loading.delete(meta.id);
      this.cancelled.delete(meta.id);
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
  }

  disposeAll(): void {
    for (const id of Array.from(this.loaded.keys())) {
      this.unloadChunk(id);
    }
  }
}
