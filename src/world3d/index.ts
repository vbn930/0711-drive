import type {
  ChunkLayer,
  CreateWorldRuntime,
  QualityProfile,
  WorldRuntime,
  WorldRuntimeOptions,
} from '../contracts/app.ts';
import { createTerrainHeightSampler } from './heightSampler.ts';
import {
  loadAllTerrains,
  loadCollidersFile,
  loadPilotBootstrap,
  type FetchLike,
} from './loader.ts';
import { createFacadeMaterialLibrary } from './materials.ts';
import { ChunkStreamer } from './streamer.ts';

export * from './buildings.ts';
export * from './colliders.ts';
export * from './coords.ts';
export * from './heightSampler.ts';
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

/**
 * Boot-loads manifest, route, all 19 DGM1 terrain heightfields, static building
 * colliders/footprints, and shared CC0 facade materials, then returns a
 * `WorldRuntime` with a 250 m hysteresis visual chunk streamer and layer host.
 */
export const createWorldRuntime: CreateWorldRuntime = async (
  options: WorldRuntimeOptions,
): Promise<WorldRuntime> => {
  return createWorldRuntimeWithExtras(options);
};

export async function createWorldRuntimeWithExtras(
  options: WorldRuntimeOptions,
  extras: CreateWorldRuntimeExtras = {},
): Promise<WorldRuntime> {
  const fetchImpl = extras.fetchImpl ?? fetch.bind(globalThis);
  const base = ensureTrailingSlash(options.assetBase);
  const manifestUrl = new URL('pilot/manifest.json', base).href;
  const texturesUrl = new URL('textures/textures.json', base).href;
  const collidersUrl = new URL('derived/colliders.json', base).href;

  const [bootstrap, parsedColliders] = await Promise.all([
    loadPilotBootstrap(manifestUrl, texturesUrl, fetchImpl),
    loadCollidersFile(collidersUrl, fetchImpl),
  ]);

  const [terrainsByChunkId, facadeLib] = await Promise.all([
    loadAllTerrains(manifestUrl, bootstrap.manifest.chunks, fetchImpl),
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

    occluders() {
      return streamer.occluders();
    },

    stats() {
      return {
        chunkIds: streamer.getLoadedChunkIds(),
        pending: streamer.inFlightCount,
        chunksLoaded: streamer.loadedCount,
        chunksTotal: streamer.totalCount,
        chunksFailed: streamer.failedCount,
        gpuTextureBytes: streamer.gpuTextureEstimateBytes,
      };
    },

    dispose(): void {
      streamer.disposeAll();
      facadeLib.dispose();
    },
  };
}
