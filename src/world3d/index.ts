import type * as THREE from 'three';
import type { LightPreset } from '../app/timeOfDay.ts';
import type {
  ChunkLayer,
  CreateWorldRuntime,
  QualityProfile,
  StreamMotion,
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
import { correctLod2Roofs, loadStationData, stationColliders, type StationData } from '../station3d/data.ts';
import { createStationLayer, type StationLayer, type StationLevel } from '../station3d/layer.ts';
import { createTerrainHeightSampler } from './heightSampler.ts';
import { createHorizonApron } from './horizon.ts';
import {
  loadBootTerrains,
  loadCollidersFile,
  loadPilotBootstrap,
  type FetchLike,
} from './loader.ts';
import { createChunkOrthoTexture, createFacadeMaterialLibrary, createImageLoadIO, loadAssetImage, type GpuPreparer } from './materials.ts';
import { createSessionAssetCache } from './sessionAssetCache.ts';
import { ChunkStreamer } from './streamer.ts';

export * from './buildings.ts';
export * from './chunkBuildingsCodec.ts';
export * from './colliders.ts';
export * from './coords.ts';
export * from './heightSampler.ts';
export * from './heightsCodec.ts';
export * from './horizon.ts';
export * from './loader.ts';
export * from './materials.ts';
export * from './openings.ts';
export * from './streamer.ts';
export * from './terrain.ts';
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
  /** True when the near chunks and their roads around `(x, z)` are already ready. */
  isReady(x: number, z: number): boolean;
  /** Shared world materials that should be compiled before the loading screen clears. */
  sharedMaterials(): readonly THREE.Material[];
  /** Scale chunk load/unload radii together with fog distance (automatic quality). */
  setViewDistanceScale(scale: number): void;
  /**
   * Windows, lamps, reflections and everything with light of its own, for a time of day. Call after
   * the layers are added; the caller sets lights, sky and fog.
   */
  setLight(light: LightPreset): void;
  setWeatherWetness(wet: number, snow: number): void;
  prepareEnvironmentSkies(skies: readonly LightPreset['sky'][]): void;
  weatherCoverMask(): number;
  /** Call once per frame with the camera position; mark actual spawn/teleport. */
  updateView(x: number, z: number, arrived?: boolean): void;
  deferOptionalBuildingsAtStart(): void;
  releaseOptionalBuildingsAtStart(): void;
  /** Made ground around the hand-made buildings, or null when there is none. */
  readonly groundPlan: GroundPlan | null;
  /** From now on what blocks the car follows what is drawn: LoD2 body or model. */
  bindBuildingColliders(world: Pick<CollisionWorld, 'setGroupEnabled'>): void;
  buildingMaterials(): readonly BuildingMaterialWarmup[];
  /** 'near' or 'far' per mounted building, null while its LoD2 body stands in. */
  buildingLevels(): Record<string, 'near' | 'far' | null>;
  buildingLevel(id:string): 'near' | 'far' | null;
  /** All loaded/validated replacement entries, not only currently visible chunks. */
  readonly detailedBuildingIds: ReadonlySet<string>;
  /** The same for the parts of the S-Bahn station; null while their ground is closed. */
  stationLevels(): Record<string, StationLevel | null>;
  /** Session cache resident and distinct decoded body bytes, with each distinct asset's size. */
  assetCacheStats(): {
    residentBytes: number;
    distinctBytes: number;
    assets: { url: string; bytes: number }[];
  };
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

  const stationUrl = options.stationRel ? new URL(options.stationRel, base).href : null;

  const [bootstrap, parsedColliders, buildings, stationFile] = await Promise.all([
    loadPilotBootstrap(manifestUrl, texturesUrl, fetchImpl),
    loadCollidersFile(collidersUrl, fetchImpl),
    buildingsUrl
      ? loadBuildingsData(buildingsUrl, fetchImpl).catch((err: unknown): BuildingsData | null => {
          console.warn('Could not load the hand-made buildings; LoD2 is shown instead', err);
          return null;
        })
      : null,
    stationUrl
      ? loadStationData(stationUrl, fetchImpl).catch((err: unknown): StationData | null => {
          console.warn('Could not load the S-Bahn station; its ground stays closed', err);
          return null;
        })
      : null,
  ]);
  // The station is drawn with the materials of the buildings.
  const station = buildings ? stationFile : null;
  let stationLayer: StationLayer | null = null;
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

  const assets = createSessionAssetCache(fetchImpl);
  const imageIO = createImageLoadIO(assets.fetch);
  const loadImage = (url: string, signal?: AbortSignal) => loadAssetImage(url, signal, imageIO);
  const streamer = new ChunkStreamer({
    manifestUrl,
    manifest: bootstrap.manifest,
    route: bootstrap.route,
    texturesManifest: bootstrap.texturesManifest,
    facadeLib,
    profile: options.profile,
    maxAnisotropy: options.maxAnisotropy,
    preloadedTerrains: terrainsByChunkId,
    fetchImpl: assets.fetch,
    loadTextureFn: (url, profile, maxAnisotropy, signal) =>
      createChunkOrthoTexture(url, profile, maxAnisotropy, signal, imageIO),
    managedReplacements: buildings?.buildings,
    correctBuildings: station ? (chunk, list) => correctLod2Roofs(station.lod2Fixes, chunk, list) : undefined,
    onChunkBuilt: (chunk) => {
      buildingLayer?.chunkBuilt(chunk);
      // Made-ground installs its patch first; decorate the final terrain material.
      options.decorateGroundMaterial?.(chunk.terrainMaterial);
    },
  });
  if (buildings && buildingsUrl) {
    buildingMaterials = createSharedMaterials({
      data: buildings,
      dataUrl: buildingsUrl,
      profile: options.profile,
      maxAnisotropy: options.maxAnisotropy,
      loadImage,
      decorateGroundMaterial: options.decorateGroundMaterial,
    });
    buildingLayer = createBuildingLayer({
      data: buildings,
      dataUrl: buildingsUrl,
      materials: buildingMaterials,
      profile: options.profile,
      maxAnisotropy: options.maxAnisotropy,
      chunkSize: bootstrap.manifest.chunkSize,
      fetchImpl: assets.fetch,
      loadImage,
      onShown(id, shown) {
        if (shown) shownModels.add(id);
        else shownModels.delete(id);
        streamer.setReplacementShown(id, shown);
        applyColliders(id);
      },
    });
    streamer.addLayer(buildingLayer);
    if (station) {
      stationLayer = createStationLayer({
        data: station,
        dataUrl: stationUrl!,
        materials: buildingMaterials,
        profile: options.profile,
        fetchImpl: assets.fetch,
        setOpenings: (openings) => streamer.setGroundOpenings(openings),
      });
      streamer.root.add(stationLayer.root);
      streamer.addLayer(stationLayer);
    }
  }
  const solid = mergeBuildingColliders(parsedColliders, buildings?.buildings ?? []);
  if (station) {
    const { colliders, footprints } = stationColliders(station);
    solid.colliders.push(...colliders);
    solid.footprints.push(...footprints);
  }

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
      if ((layer.staticColliders?.length || layer.staticFootprints?.length) && collisionWorld) throw Error('Static layer geometry must register before physics');
      streamer.addLayer(layer);
      if (layer.staticColliders) solid.colliders.push(...layer.staticColliders);
      if (layer.staticFootprints) solid.footprints.push(...layer.staticFootprints);
    },

    update(x: number, z: number, motion?: StreamMotion): void {
      streamer.update(x, z, motion);
    },

    isReady(x: number, z: number): boolean {
      return streamer.isReady(x, z);
    },

    async ensureLoaded(x: number, z: number, signal?: AbortSignal): Promise<void> {
      const release = streamer.pin(x, z);
      const onAbort = () => release();
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        await streamer.ensureLoaded(x, z, signal);
        await Promise.all([buildingLayer?.ensureLoaded(x, z, signal), stationLayer?.ensureLoaded(x, z, signal)]);
      } finally {
        signal?.removeEventListener('abort', onAbort);
        release();
      }
    },

    deferOptionalBuildingsAtStart() {
      buildingLayer?.deferStart();
    },

    releaseOptionalBuildingsAtStart() {
      buildingLayer?.releaseStart();
    },

    updateView(x: number, z: number, arrived = false): void {
      buildingLayer?.updateView(x, z);
      stationLayer?.updateView(x, z, arrived);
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
    detailedBuildingIds: new Set(buildings?.buildings.map(b=>b.id) ?? []),
    buildingLevel(id) {
      return buildingLayer?.shownLevel(id) ?? null;
    },

    stationLevels() {
      return stationLayer?.shownLevels() ?? {};
    },

    assetCacheStats() {
      return {
        residentBytes: assets.sizeBytes,
        distinctBytes: assets.distinctBytes,
        assets: assets.assetSizes(),
      };
    },

    setProfile(profile: QualityProfile): void {
      streamer.setProfile(profile);
      buildingLayer?.setProfile(profile);
      stationLayer?.setProfile(profile);
    },

    setGpuPreparer(preparer: GpuPreparer | null): void {
      streamer.setGpuPreparer(preparer);
      // A tiny generated house render map is outside MeshStandardMaterial.map;
      // upload it while the boot screen is still active, not on first travel.
      if (preparer) for (const texture of facadeLib.auxiliaryTextures ?? []) {
        try { preparer.uploadTexture(texture); } catch { /* normal render can retry */ }
      }
      buildingLayer?.setPreparer(preparer);
      stationLayer?.setPreparer(preparer);
    },

    setWeatherWetness(wet: number, snow: number): void {
      buildingMaterials?.setWeatherWetness(wet, snow);
      streamer.setWeatherWetness(wet, snow);
    },

    prepareEnvironmentSkies(skies: readonly LightPreset['sky'][]): void {
      buildingMaterials?.prepareEnvironmentSkies(skies);
    },

    weatherCoverMask(): number {
      const plaza = stationLayer?.shownLevel('plaza');
      return (buildingLayer?.shownLevel('mensa') ? 1 : 0) |
        (plaza === 'near' ? 2 : plaza === 'far' ? 4 : 0) |
        (buildingLayer?.shownLevel('iz') ? 8 : 0) |
        (buildingLayer?.shownLevel('eti') ? 16 : 0);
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
      stationLayer?.setViewDistanceScale(scale);
    },

    occluders() {
      return [...streamer.occluders(), ...(buildingLayer?.occluders() ?? []), ...(stationLayer?.occluders() ?? [])];
    },

    stats() {
      return {
        chunkIds: streamer.getLoadedChunkIds(),
        pending: streamer.inFlightCount + streamer.preparingCount +
          (buildingLayer?.pending ?? 0) + (stationLayer?.pending ?? 0),
        chunksLoaded: streamer.loadedCount,
        chunksTotal: streamer.totalCount,
        chunksFailed: streamer.failedCount,
        gpuTextureBytes: streamer.gpuTextureEstimateBytes + (buildingLayer?.gpuTextureBytes ?? 0),
      };
    },

    dispose(): void {
      streamer.disposeAll();
      assets.dispose();
      horizon.dispose();
      facadeLib.dispose();
    },
  };
}
