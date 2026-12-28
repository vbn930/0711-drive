import {
  SUPPORTED_TEXTURES_SCHEMA,
  SUPPORTED_TILE_SCHEMA,
  type BuildingsFile,
  type ChunkManifest,
  type LandmarksFile,
  type PilotManifest,
  type RouteFile,
  type TexturesManifest,
} from './types';
import { decodeTerrainI16 } from './terrain';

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
  manifestUrl = '/data/pilot/manifest.json',
  texturesUrl = '/data/textures/textures.json',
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

export interface LoadedChunkPayload {
  terrainHeights: Float32Array;
  buildings: BuildingsFile;
  bytesLoaded: number;
}

export async function loadChunkData(
  manifestUrl: string,
  chunk: ChunkManifest,
  fetchImpl: FetchLike = fetch.bind(globalThis),
): Promise<LoadedChunkPayload> {
  const terrainUrl = resolveRelativeUrl(manifestUrl, chunk.terrain.file);
  const buildingsUrl = resolveRelativeUrl(manifestUrl, chunk.buildings.file);

  const [terrainBuf, buildings] = await Promise.all([
    fetchArrayBuffer(terrainUrl, fetchImpl),
    fetchJson<BuildingsFile>(buildingsUrl, fetchImpl),
  ]);

  if (buildings.schema !== SUPPORTED_TILE_SCHEMA) {
    throw new Error(
      `Chunk ${chunk.id}: unsupported buildings schema "${buildings.schema}"`,
    );
  }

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
 * abort loading the remaining chunks (TEST_PLAN U7).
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
