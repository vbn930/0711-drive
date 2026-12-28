import { parseCollidersFile, type ParsedColliders } from './colliders.ts';
import { decodeTerrainI16 } from './terrain.ts';
import {
  SUPPORTED_TEXTURES_SCHEMA,
  SUPPORTED_TILE_SCHEMA,
  type BuildingsFile,
  type ChunkManifest,
  type LandmarksFile,
  type PilotManifest,
  type RouteFile,
  type TexturesManifest,
} from './types.ts';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function resolveRelativeUrl(baseFileUrl: string, relPath: string): string {
  const cleanRel = relPath.replace(/^\/+/, '');
  const idx = baseFileUrl.lastIndexOf('/');
  const baseDir = idx >= 0 ? baseFileUrl.slice(0, idx + 1) : './';
  return baseDir + cleanRel;
}

export function validateManifest(raw: unknown): PilotManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid manifest: expected JSON object');
  }
  const m = raw as Partial<PilotManifest>;
  if (m.schema !== SUPPORTED_TILE_SCHEMA) {
    throw new Error(
      `Unsupported campus-tile schema "${String(m.schema)}"; expected "${SUPPORTED_TILE_SCHEMA}"`,
    );
  }
  if (m.crs !== 'EPSG:25832') {
    throw new Error(`Unsupported CRS "${String(m.crs)}"; expected "EPSG:25832"`);
  }
  if (m.chunkSize !== 250) {
    throw new Error(`Unsupported chunkSize "${String(m.chunkSize)}"; expected 250`);
  }
  if (!Array.isArray(m.chunks) || m.chunks.length === 0) {
    throw new Error('Manifest contains no chunks');
  }
  return m as PilotManifest;
}

export function validateTexturesManifest(raw: unknown): TexturesManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid textures manifest: expected JSON object');
  }
  const t = raw as Partial<TexturesManifest>;
  if (t.schema !== SUPPORTED_TEXTURES_SCHEMA) {
    throw new Error(
      `Unsupported campus-textures schema "${String(t.schema)}"; expected "${SUPPORTED_TEXTURES_SCHEMA}"`,
    );
  }
  if (!t.textures || !t.rules) {
    throw new Error('Textures manifest missing textures or rules');
  }
  return t as TexturesManifest;
}

async function fetchJson<T>(url: string, fetchImpl: FetchLike): Promise<T> {
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return (await res.json()) as T;
}

async function fetchArrayBuffer(
  url: string,
  fetchImpl: FetchLike,
): Promise<ArrayBuffer> {
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return res.arrayBuffer();
}

export interface PilotBootstrap {
  manifestUrl: string;
  texturesUrl: string;
  manifest: PilotManifest;
  route: RouteFile;
  landmarks: LandmarksFile;
  texturesManifest: TexturesManifest;
}

export async function loadPilotBootstrap(
  manifestUrl: string,
  texturesUrl: string,
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<PilotBootstrap> {
  const [manifestRaw, texturesRaw] = await Promise.all([
    fetchJson<unknown>(manifestUrl, fetchImpl),
    fetchJson<unknown>(texturesUrl, fetchImpl),
  ]);
  const manifest = validateManifest(manifestRaw);
  const texturesManifest = validateTexturesManifest(texturesRaw);

  const routeUrl = resolveRelativeUrl(manifestUrl, manifest.route);
  const landmarksUrl = resolveRelativeUrl(manifestUrl, manifest.landmarks);

  const [route, landmarks] = await Promise.all([
    fetchJson<RouteFile>(routeUrl, fetchImpl),
    fetchJson<LandmarksFile>(landmarksUrl, fetchImpl),
  ]);

  if (route.schema !== SUPPORTED_TILE_SCHEMA) {
    throw new Error(`Unsupported route schema "${route.schema}"`);
  }
  if (landmarks.schema !== SUPPORTED_TILE_SCHEMA) {
    throw new Error(`Unsupported landmarks schema "${landmarks.schema}"`);
  }

  return {
    manifestUrl,
    texturesUrl,
    manifest,
    route,
    landmarks,
    texturesManifest,
  };
}

export async function loadCollidersFile(
  collidersUrl: string,
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<ParsedColliders> {
  const raw = await fetchJson<unknown>(collidersUrl, fetchImpl);
  return parseCollidersFile(raw);
}

/**
 * Boot-load all manifest terrain heightfields (19 x 20.4 kB = ~388 kB total)
 * so physics and height queries are synchronous from frame 0.
 */
export async function loadAllTerrains(
  manifestUrl: string,
  chunks: readonly ChunkManifest[],
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<Map<string, Float32Array>> {
  const result = new Map<string, Float32Array>();
  await Promise.all(
    chunks.map(async (chunk) => {
      const url = resolveRelativeUrl(manifestUrl, chunk.terrain.file);
      const buf = await fetchArrayBuffer(url, fetchImpl);
      result.set(chunk.id, decodeTerrainI16(buf, chunk.terrain));
    }),
  );
  return result;
}

export interface LoadedChunkPayload {
  terrainHeights: Float32Array;
  buildings: BuildingsFile;
  bytesLoaded: number;
}

export async function loadChunkBuildings(
  manifestUrl: string,
  chunk: ChunkManifest,
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<BuildingsFile> {
  const buildingsUrl = resolveRelativeUrl(manifestUrl, chunk.buildings.file);
  const buildings = await fetchJson<BuildingsFile>(buildingsUrl, fetchImpl);
  if (buildings.schema !== SUPPORTED_TILE_SCHEMA) {
    throw new Error(
      `Chunk ${chunk.id}: unsupported buildings schema "${buildings.schema}"`,
    );
  }
  return buildings;
}

export async function loadChunkData(
  manifestUrl: string,
  chunk: ChunkManifest,
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<LoadedChunkPayload> {
  const terrainUrl = resolveRelativeUrl(manifestUrl, chunk.terrain.file);
  const [terrainBuf, buildings] = await Promise.all([
    fetchArrayBuffer(terrainUrl, fetchImpl),
    loadChunkBuildings(manifestUrl, chunk, fetchImpl),
  ]);

  const terrainHeights = decodeTerrainI16(terrainBuf, chunk.terrain);
  return {
    terrainHeights,
    buildings,
    bytesLoaded: terrainBuf.byteLength + chunk.buildings.bytes,
  };
}

export interface BatchChunkLoadResult {
  loaded: Map<string, LoadedChunkPayload>;
  failed: Map<string, string>;
}

/**
 * Load multiple chunks resiliently: a 404 or error in one chunk does not
 * abort loading the remaining chunks.
 */
export async function loadChunksResilient(
  manifestUrl: string,
  chunks: ChunkManifest[],
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<BatchChunkLoadResult> {
  const loaded = new Map<string, LoadedChunkPayload>();
  const failed = new Map<string, string>();
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const data = await loadChunkData(manifestUrl, chunk, fetchImpl);
        loaded.set(chunk.id, data);
      } catch (err) {
        failed.set(
          chunk.id,
          err instanceof Error ? err.message : String(err),
        );
      }
    }),
  );
  return { loaded, failed };
}
