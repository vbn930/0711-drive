import { parseCollidersFile, type ParsedColliders } from './colliders.ts';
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
): Promise<ArrayBuffer> {
  const res = await request(url, fetchImpl, signal);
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
): Map<string, Float32Array> {
  const fail = (reason: string): never => {
    throw new Error(`Invalid heights pack ${pack.file}: ${reason}`);
  };
  if (pack.encoding !== 'int16-le') fail(`unsupported encoding "${String(pack.encoding)}"`);
  if (!Number.isFinite(pack.scale) || !Number.isFinite(pack.offset)) {
    fail('scale and offset must be finite');
  }
  const order = pack.chunkOrder;
  if (!Array.isArray(order) || order.length !== pack.chunkCount) {
    fail('chunkOrder does not list chunkCount chunks');
  }
  if (order.length !== chunks.length || new Set(order).size !== order.length) {
    fail(`expected each of the ${chunks.length} manifest chunks exactly once`);
  }
  const byId = new Map(chunks.map((c) => [c.id, c]));
  const recordBytes = pack.gridWidth * pack.gridHeight * 2;
  const expected = recordBytes * order.length;
  if (buffer.byteLength !== expected || pack.bytes !== expected) {
    fail(`expected ${expected} bytes, got ${buffer.byteLength} (manifest says ${pack.bytes})`);
  }

  const grid = {
    width: pack.gridWidth,
    height: pack.gridHeight,
    scale: pack.scale,
    offset: pack.offset,
  };
  const result = new Map<string, Float32Array>();
  order.forEach((id, i) => {
    const chunk = byId.get(id);
    if (!chunk) fail(`unknown chunk "${id}"`);
    const { width, height, spacing } = chunk!.terrain;
    if (width !== pack.gridWidth || height !== pack.gridHeight || spacing !== pack.spacing) {
      fail(`chunk ${id} has a different terrain grid`);
    }
    const d=chunk!.terrain.detail;
    if(d){
      const size=(width-1)*spacing,x1=d.x+(d.width-1)*d.spacing,z1=d.z+(d.height-1)*d.spacing;
      if(!(Number.isFinite(d.spacing)&&d.spacing>0&&spacing%d.spacing===0&&d.x>0&&d.z>0&&x1<size&&z1<size&&[d.x,d.z,x1,z1].every(v=>v%spacing===0)&&Number.isInteger(d.width)&&Number.isInteger(d.height)&&d.width>=2&&d.height>=2&&d.width<=101&&d.height<=101&&Array.isArray(d.heightsMm)&&d.heightsMm.length===d.width*d.height&&d.heightsMm.every(Number.isFinite)))fail(`chunk ${id} invalid detail grid`);
    }
    const stated = recordOffset(chunk!.terrain);
    if (stated !== undefined && stated !== i * recordBytes) {
      fail(`chunk ${id} states byteOffset ${stated}, chunkOrder puts it at ${i * recordBytes}`);
    }
    result.set(id, decodeTerrainI16(buffer.slice(i * recordBytes, (i + 1) * recordBytes), grid));
  });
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
  const url = resolveRelativeUrl(manifestUrl, pack.file);
  const buffer = await fetchArrayBuffer(url, fetchImpl, signal);
  return decodeHeightsPack(buffer, pack, manifest.chunks);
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
  const buildings = await fetchJson<BuildingsFile>(buildingsUrl, fetchImpl, signal);
  if (!isSupportedTileSchema(buildings.schema)) {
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
