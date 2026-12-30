import { WORLD_CHUNK_SIZE } from '../world/worldBounds.ts';
import { expandChunkBuildings } from './chunkBuildingsCodec.ts';
import { parseCollidersFile, type ParsedColliders } from './colliders.ts';
import { decodeHeightsPackI16, sha256Hex, SHA256_HEX_RE } from './heightsCodec.ts';
import { decodeTerrainI16 } from './terrain.ts';
import {
  SUPPORTED_TEXTURES_SCHEMA,
  SUPPORTED_TILE_SCHEMAS,
  type BuildingsFile,
  type ChunkManifest,
  type HeightsPackMeta,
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

function isSupportedTileSchema(schema: unknown): boolean {
  return (SUPPORTED_TILE_SCHEMAS as readonly unknown[]).includes(schema);
}

const TILE_SCHEMA_LIST = SUPPORTED_TILE_SCHEMAS.join('" or "');

export function validateManifest(raw: unknown): PilotManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid manifest: expected JSON object');
  }
  const m = raw as Partial<PilotManifest>;
  if (!isSupportedTileSchema(m.schema)) {
    throw new Error(
      `Unsupported campus-tile schema "${String(m.schema)}"; expected "${TILE_SCHEMA_LIST}"`,
    );
  }
  if (m.crs !== 'EPSG:25832') {
    throw new Error(`Unsupported CRS "${String(m.crs)}"; expected "EPSG:25832"`);
  }
  if (m.chunkSize !== WORLD_CHUNK_SIZE) {
    throw new Error(`Unsupported chunkSize "${String(m.chunkSize)}"; expected ${WORLD_CHUNK_SIZE}`);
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

function request(
  url: string,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<Response> {
  return fetchImpl(url, signal ? { signal } : undefined);
}

async function fetchJson<T>(
  url: string,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<T> {
  const res = await request(url, fetchImpl, signal);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return (await res.json()) as T;
}

async function fetchArrayBuffer(
  url: string,
  fetchImpl: FetchLike,
  signal?: AbortSignal,
  reload = false,
): Promise<ArrayBuffer> {
  const init: RequestInit = {};
  if (signal) init.signal = signal;
  if (reload) init.cache = 'reload';
  const res = await fetchImpl(url, Object.keys(init).length ? init : undefined);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return res.arrayBuffer();
}

/** SHA-256 of a response body, using WebCrypto when available (about 1 ms for 1.3 MB). */
export async function sha256HexAsync(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle?.digest) {
    const digest = await subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return hex;
  }
  return sha256Hex(new Uint8Array(buffer));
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

  if (!isSupportedTileSchema(route.schema)) {
    throw new Error(`Unsupported route schema "${route.schema}"`);
  }
  if (!isSupportedTileSchema(landmarks.schema)) {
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

/** Track A points `terrain.file` at the shared pack and marks each record's start. */
function recordOffset(terrain: ChunkManifest['terrain']): number | undefined {
  return (terrain as { byteOffset?: number }).byteOffset;
}

/** Decode a chunk's own grid from its terrain file, or from its place in a pack. */
function decodeChunkTerrain(buffer: ArrayBuffer, chunk: ChunkManifest): Float32Array {
  const start = recordOffset(chunk.terrain) ?? 0;
  return decodeTerrainI16(start ? buffer.slice(start) : buffer, chunk.terrain);
}

/**
 * Boot-load every manifest terrain heightfield, one request per chunk, so
 * physics and height queries are synchronous from frame 0. v0.3 manifests carry
 * a `heightsPack` instead: see `loadBootTerrains`.
 */
export async function loadAllTerrains(
  manifestUrl: string,
  chunks: readonly ChunkManifest[],
  fetchImpl: FetchLike = fetch.bind(globalThis),
  signal?: AbortSignal,
): Promise<Map<string, Float32Array>> {
  const result = new Map<string, Float32Array>();
  await Promise.all(
    chunks.map(async (chunk) => {
      const url = resolveRelativeUrl(manifestUrl, chunk.terrain.file);
      const buf = await fetchArrayBuffer(url, fetchImpl, signal);
      result.set(chunk.id, decodeChunkTerrain(buf, chunk));
    }),
  );
  return result;
}

/**
 * Split `heights.bin` into one heightfield per chunk. Records follow
 * `pack.chunkOrder`; the pack must cover exactly the manifest chunks and match
 * their grid, otherwise ground and physics would be silently misplaced.
 */
export function decodeHeightsPack(
  buffer: ArrayBuffer,
  pack: HeightsPackMeta,
  chunks: readonly ChunkManifest[],
  options: { skipDigestCheck?: boolean } = {},
): Map<string, Float32Array> {
  const grids = decodeHeightsPackI16(buffer, pack, chunks, options);
  const scale = pack.scale;
  const offset = pack.offset;
  const result = new Map<string, Float32Array>();
  for (const [id, i16] of grids) {
    const heights = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) heights[i] = i16[i] * scale + offset;
    result.set(id, heights);
  }
  return result;
}

/** All boot heightfields: one `heights.bin` request when the manifest has a pack. */
export async function loadBootTerrains(
  manifestUrl: string,
  manifest: PilotManifest,
  fetchImpl: FetchLike = fetch.bind(globalThis),
  signal?: AbortSignal,
): Promise<Map<string, Float32Array>> {
  const pack = manifest.heightsPack;
  if (!pack) return loadAllTerrains(manifestUrl, manifest.chunks, fetchImpl, signal);
  const expected = String(pack.sha256).toLowerCase();
  if (!SHA256_HEX_RE.test(expected)) {
    throw new Error(`Invalid heights pack ${pack.file}: manifest sha256 is missing or invalid`);
  }
  const url = resolveRelativeUrl(manifestUrl, pack.file);
  const first = await fetchArrayBuffer(url, fetchImpl, signal);
  const firstDigest = await sha256HexAsync(first);
  if (firstDigest !== expected) {
    // One retry beyond the browser cache, with the expected digest in the URL.
    const retryUrl = `${url}${url.includes('?') ? '&' : '?'}v=${expected}`;
    let retry: ArrayBuffer;
    try {
      retry = await fetchArrayBuffer(retryUrl, fetchImpl, signal, true);
    } catch (error) {
      throw new Error(
        `Heights pack ${pack.file} failed SHA-256 check (expected ${expected}, got ${firstDigest}); ` +
          `reload failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const retryDigest = await sha256HexAsync(retry);
    if (retryDigest !== expected) {
      throw new Error(
        `Heights pack ${pack.file} failed SHA-256 check after reload: expected ${expected}, ` +
          `got ${retryDigest} (first response ${firstDigest})`,
      );
    }
    return decodeHeightsPack(retry, pack, manifest.chunks, { skipDigestCheck: true });
  }
  return decodeHeightsPack(first, pack, manifest.chunks, { skipDigestCheck: true });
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
  signal?: AbortSignal,
): Promise<BuildingsFile> {
  const buildingsUrl = resolveRelativeUrl(manifestUrl, chunk.buildings.file);
  const buildings = await fetchJson<unknown>(buildingsUrl, fetchImpl, signal);
  if (
    !buildings ||
    typeof buildings !== 'object' ||
    Array.isArray(buildings) ||
    !isSupportedTileSchema((buildings as BuildingsFile).schema)
  ) {
    throw new Error(
      `Chunk ${chunk.id}: unsupported buildings schema "${String(
        buildings && typeof buildings === 'object'
          ? (buildings as BuildingsFile).schema
          : undefined,
      )}"`,
    );
  }
  return expandChunkBuildings(buildings);
}

export async function loadChunkData(
  manifestUrl: string,
  chunk: ChunkManifest,
  fetchImpl: FetchLike = fetch.bind(globalThis),
  signal?: AbortSignal,
): Promise<LoadedChunkPayload> {
  const terrainUrl = resolveRelativeUrl(manifestUrl, chunk.terrain.file);
  const [terrainBuf, buildings] = await Promise.all([
    fetchArrayBuffer(terrainUrl, fetchImpl, signal),
    loadChunkBuildings(manifestUrl, chunk, fetchImpl, signal),
  ]);

  const terrainHeights = decodeChunkTerrain(terrainBuf, chunk);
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
  signal?: AbortSignal,
): Promise<BatchChunkLoadResult> {
  const loaded = new Map<string, LoadedChunkPayload>();
  const failed = new Map<string, string>();
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const data = await loadChunkData(manifestUrl, chunk, fetchImpl, signal);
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
