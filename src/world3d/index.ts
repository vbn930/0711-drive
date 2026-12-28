import type * as THREE from 'three';
import type {
  ChunkLayer,
  CreateWorldRuntime,
  QualityProfile,
  WorldRuntime,
  WorldRuntimeOptions,
} from '../contracts/app.ts';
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

  const [bootstrap, parsedColliders] = await Promise.all([
    loadPilotBootstrap(manifestUrl, texturesUrl, fetchImpl),
    loadCollidersFile(collidersUrl, fetchImpl),
  ]);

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
  });

  const horizon = createHorizonApron(
    bootstrap.manifest.chunks,
    terrainsByChunkId,
    bootstrap.manifest.chunkSize,
  );
  streamer.root.add(horizon.mesh);

  return {
    root: streamer.root,
    heights,
    colliders: parsedColliders.colliders,
    footprints: parsedColliders.footprints,

    addLayer(layer: ChunkLayer): void {
      streamer.addLayer(layer);
    },

    update(x: number, z: number): void {
      streamer.update(x, z);
    },

    ensureLoaded(x: number, z: number): Promise<void> {
      return streamer.ensureLoaded(x, z);
    },

    setProfile(profile: QualityProfile): void {
      streamer.setProfile(profile);
    },

    setGpuPreparer(preparer: GpuPreparer | null): void {
      streamer.setGpuPreparer(preparer);
    },

    sharedMaterials(): readonly THREE.Material[] {
      return [...facadeLib.materials.values()];
    },

    setViewDistanceScale(scale: number): void {
      streamer.setViewDistanceScale(scale);
    },

    occluders() {
      return streamer.occluders();
    },

    stats() {
      return {
        chunkIds: streamer.getLoadedChunkIds(),
        pending: streamer.inFlightCount + streamer.preparingCount,
        chunksLoaded: streamer.loadedCount,
        chunksTotal: streamer.totalCount,
        chunksFailed: streamer.failedCount,
        gpuTextureBytes: streamer.gpuTextureEstimateBytes,
      };
    },

    dispose(): void {
      streamer.disposeAll();
      horizon.dispose();
      facadeLib.dispose();
    },
  };
}
