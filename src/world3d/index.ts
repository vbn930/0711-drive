import type * as THREE from 'three';
import type { LightPreset } from '../app/timeOfDay.ts';
import type {
  ChunkLayer,
  CreateWorldRuntime,
  QualityProfile,
  WorldRuntime,
  WorldRuntimeOptions,
} from '../contracts/app.ts';
import {
  createGroundPlan,
  loadBuildingsData,
  mergeBuildingColliders,
  lod2Group,
  modelGroup,
  type BuildingsData,
  type GroundPlan,
} from '../buildings3d/data.ts';
import { createBuildingLayer, type BuildingLayer } from '../buildings3d/layer.ts';
import { createSharedMaterials, type BuildingMaterialWarmup, type SharedMaterialSet } from '../buildings3d/materials.ts';
import type { CollisionWorld } from '../contracts/world.ts';
import { createTerrainHeightSampler } from './heightSampler.ts';
import { createHorizonApron } from './horizon.ts';
import {
  loadBootTerrains,
  loadCollidersFile,
  loadPilotBootstrap,
  type FetchLike,
} from './loader.ts';
import { createFacadeMaterialLibrary, type GpuPreparer } from './materials.ts';
import { ChunkStreamer } from './streamer.ts';

export * from './buildings.ts';
export * from './colliders.ts';
export * from './coords.ts';
export * from './heightSampler.ts';
export * from './horizon.ts';
export * from './loader.ts';
export * from './materials.ts';
export * from './streamer.ts';
export * from './terrain.ts';
export * from './openings.ts';
export * from './types.ts';

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

export interface CreateWorldRuntimeExtras {
  fetchImpl?: FetchLike;
  isRoad?: (x: number, z: number) => boolean;
}

export interface PreparableWorldRuntime extends WorldRuntime {
  /**
   * Call once, after the renderer and scene exist. Fast-travel destinations are
   * then uploaded to the GPU while still hidden, and `ensureLoaded` resolves
   * only after that. null turns preparation off.
   */
  setGpuPreparer(preparer: GpuPreparer | null): void;
  /** Shared world materials that should be compiled before the loading screen clears. */
  sharedMaterials(): readonly THREE.Material[];
  /** Scale chunk load/unload radii together with fog distance (automatic quality). */
  setViewDistanceScale(scale: number): void;
  /** Call once per frame with the camera position, after it moved. */
  updateView(x: number, z: number): void;
  /**
   * Windows, lamps, reflections and everything with light of its own, for a time of day. Call after
   * the layers are added; the caller sets lights, sky and fog.
   */
  setLight(light: LightPreset): void;
  /** Made ground around the hand-made buildings, or null when there is none. */
  readonly groundPlan: GroundPlan | null;
  /** From now on what blocks the car follows what is drawn: LoD2 body or model. */
  bindBuildingColliders(world: Pick<CollisionWorld, 'setGroupEnabled'>): void;
  buildingMaterials(): readonly BuildingMaterialWarmup[];
  /** 'near' or 'far' per mounted building, null while its LoD2 body stands in. */
  buildingLevels(): Record<string, 'near' | 'far' | null>;
}

/**
 * Boot-loads manifest, route, every DGM1 terrain heightfield, static building
 * colliders/footprints, and shared CC0 facade materials, then returns a
 * `WorldRuntime` with a 250 m hysteresis visual chunk streamer, the horizon
 * apron, and a layer host.
 */
export const createWorldRuntime = async (
  options: WorldRuntimeOptions,
): Promise<PreparableWorldRuntime> => {
  return createWorldRuntimeWithExtras(options);
};
createWorldRuntime satisfies CreateWorldRuntime;

export async function createWorldRuntimeWithExtras(
  options: WorldRuntimeOptions,
  extras: CreateWorldRuntimeExtras = {},
): Promise<PreparableWorldRuntime> {
  const fetchImpl = extras.fetchImpl ?? fetch.bind(globalThis);
  const base = ensureTrailingSlash(options.assetBase);
  const manifestUrl = new URL(options.manifestRel ?? 'pilot/manifest.json', base).href;
  const texturesUrl = new URL('textures/textures.json', base).href;
  const collidersUrl = new URL('derived/colliders.json', base).href;

  const buildingsUrl = options.buildingsRel ? new URL(options.buildingsRel, base).href : null;

  const [bootstrap, parsedColliders, buildings] = await Promise.all([
    loadPilotBootstrap(manifestUrl, texturesUrl, fetchImpl),
    loadCollidersFile(collidersUrl, fetchImpl),
    buildingsUrl
      ? loadBuildingsData(buildingsUrl, fetchImpl).catch((err: unknown): BuildingsData | null => {
          console.warn('Could not load the hand-made buildings; LoD2 is shown instead', err);
          return null;
        })
      : null,
  ]);
  let buildingLayer: BuildingLayer | null = null;
  let buildingMaterials: SharedMaterialSet | null = null;
  let collisionWorld: Pick<CollisionWorld, 'setGroupEnabled'> | null = null;
  const shownModels = new Set<string>();
  const applyColliders = (id: string) => {
    collisionWorld?.setGroupEnabled(modelGroup(id), shownModels.has(id));
    collisionWorld?.setGroupEnabled(lod2Group(id), !shownModels.has(id));
  };

  const [terrainsByChunkId, facadeLib] = await Promise.all([
    loadBootTerrains(manifestUrl, bootstrap.manifest, fetchImpl),
    createFacadeMaterialLibrary(
      texturesUrl,
      bootstrap.texturesManifest,
      options.profile,
      options.maxAnisotropy,
    ),
  ]);

  const heights = createTerrainHeightSampler(
    bootstrap.manifest.chunks,
    terrainsByChunkId,
    bootstrap.manifest.chunkSize,
    extras.isRoad,
  );

  const streamer = new ChunkStreamer({
    manifestUrl,
    manifest: bootstrap.manifest,
    route: bootstrap.route,
    texturesManifest: bootstrap.texturesManifest,
    facadeLib,
    profile: options.profile,
    maxAnisotropy: options.maxAnisotropy,
    preloadedTerrains: terrainsByChunkId,
    fetchImpl,
    managedReplacements: buildings?.buildings,
    onChunkBuilt: (chunk) => buildingLayer?.chunkBuilt(chunk),
  });
  if (buildings && buildingsUrl) {
    buildingMaterials = createSharedMaterials({
      data: buildings,
      dataUrl: buildingsUrl,
      profile: options.profile,
      maxAnisotropy: options.maxAnisotropy,
    });
    buildingLayer = createBuildingLayer({
      data: buildings,
      dataUrl: buildingsUrl,
      materials: buildingMaterials,
      profile: options.profile,
      maxAnisotropy: options.maxAnisotropy,
      chunkSize: bootstrap.manifest.chunkSize,
      fetchImpl,
      onShown(id, shown) {
        if (shown) shownModels.add(id);
        else shownModels.delete(id);
        streamer.setReplacementShown(id, shown);
        applyColliders(id);
      },
    });
    streamer.addLayer(buildingLayer);
  }
  const solid = mergeBuildingColliders(parsedColliders, buildings?.buildings ?? []);

  const horizon = createHorizonApron(
    bootstrap.manifest.chunks,
    terrainsByChunkId,
    bootstrap.manifest.chunkSize,
  );
  streamer.root.add(horizon.mesh);

  return {
    root: streamer.root,
    heights,
    colliders: solid.colliders,
    footprints: solid.footprints,
    groundPlan: buildings ? createGroundPlan(buildings.ground) : null,

    addLayer(layer: ChunkLayer): void {
      streamer.addLayer(layer);
    },

    update(x: number, z: number): void {
      streamer.update(x, z);
    },

    async ensureLoaded(x: number, z: number): Promise<void> {
      const release = streamer.pin(x, z);
      try {
        await streamer.ensureLoaded(x, z);
        await buildingLayer?.ensureLoaded(x, z);
      } finally {
        release();
      }
    },

    updateView(x: number, z: number): void {
      buildingLayer?.updateView(x, z);
    },

    bindBuildingColliders(world): void {
      collisionWorld = world;
      for (const { id } of buildings?.buildings ?? []) applyColliders(id);
    },

    buildingMaterials(): readonly BuildingMaterialWarmup[] {
      return buildingMaterials?.warmup ?? [];
    },

    buildingLevels() {
      return buildingLayer?.shownLevels() ?? {};
    },

    setProfile(profile: QualityProfile): void {
      streamer.setProfile(profile);
      buildingLayer?.setProfile(profile);
    },

    setGpuPreparer(preparer: GpuPreparer | null): void {
      streamer.setGpuPreparer(preparer);
      buildingLayer?.setPreparer(preparer);
    },

    setLight(light: LightPreset): void {
      facadeLib.setLight(light);
      streamer.setLight(light);
      buildingMaterials?.setLight(light);
    },

    sharedMaterials(): readonly THREE.Material[] {
      return [...facadeLib.materials.values()];
    },

    setViewDistanceScale(scale: number): void {
      streamer.setViewDistanceScale(scale);
      buildingLayer?.setViewDistanceScale(scale);
    },

    occluders() {
      return [...streamer.occluders(), ...(buildingLayer?.occluders() ?? [])];
    },

    stats() {
      return {
        chunkIds: streamer.getLoadedChunkIds(),
        pending: streamer.inFlightCount + streamer.preparingCount + (buildingLayer?.pending ?? 0),
        chunksLoaded: streamer.loadedCount,
        chunksTotal: streamer.totalCount,
        chunksFailed: streamer.failedCount,
        gpuTextureBytes: streamer.gpuTextureEstimateBytes + (buildingLayer?.gpuTextureBytes ?? 0),
      };
    },

    dispose(): void {
      streamer.disposeAll();
      horizon.dispose();
      facadeLib.dispose();
    },
  };
}
