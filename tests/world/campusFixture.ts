/**
 * Synthetic full-grid campus in the plan section 5.1 formats (campus-tile/0.2
 * with `heights.bin`), used until the real Track A data exists.
 */
import type {
  BuildingData,
  BuildingsFile,
  ChunkManifest,
  FetchLike,
  HeightsPackMeta,
  PilotManifest,
  RouteFile,
} from '../../src/world3d/index.ts';
import {
  WORLD_CHUNK_IX_MAX,
  WORLD_CHUNK_IX_MIN,
  WORLD_CHUNK_IY_MAX,
  WORLD_CHUNK_IY_MIN,
  WORLD_CHUNK_SIZE,
  WORLD_ORIGIN_UTM,
} from '../../src/world/worldBounds.ts';
import { sha256Hex } from '../../src/world3d/heightsCodec.ts';
import { joinPilotPath, manifest as pilot, readBinaryFile, texturesManifest } from './fixtures.ts';

export const CHUNK_SIZE = WORLD_CHUNK_SIZE;
export const GRID = 101;
export const SPACING = 2.5;
export const SCALE = 0.01;

/** Continuous ground, so correctly placed neighbours share their edge heights. */
export function campusHeight(x: number, z: number): number {
  return Math.round((40 + 8 * Math.sin(x / 170) + 6 * Math.cos(z / 130) + 0.01 * x) * 100) / 100;
}

/** Chunks of the shared world grid, north-to-south then west-to-east. */
export function campusChunks(): ChunkManifest[] {
  const template = pilot.chunks[0];
  const chunks: ChunkManifest[] = [];
  const [E0, N0] = WORLD_ORIGIN_UTM;
  for (let iy = WORLD_CHUNK_IY_MAX; iy >= WORLD_CHUNK_IY_MIN; iy--) {
    for (let ix = WORLD_CHUNK_IX_MIN; ix <= WORLD_CHUNK_IX_MAX; ix++) {
      const id = `c_${ix}_${iy}`;
      const x = ix * CHUNK_SIZE - E0;
      const z = N0 - (iy + 1) * CHUNK_SIZE;
      chunks.push({
        ...template,
        id,
        ix,
        iy,
        worldPosition: [x, 0, z],
        terrain: { ...template.terrain, file: 'heights.bin' },
        ortho: [{ ...template.ortho[0], file: `chunks/${id}/ortho_512.jpg`, size: 512 }],
        roofTexture: {
          ...template.roofTexture,
          file: `chunks/${id}/ortho_512.jpg`,
          boundsLocal: [0, 0, CHUNK_SIZE, CHUNK_SIZE],
        },
        buildings: { ...template.buildings, file: `chunks/${id}/buildings.json`, count: 0 },
      });
    }
  }
  return chunks;
}

/** int16 records in `order`, exactly as `heights.bin` stores them. */
export function packHeights(
  order: readonly ChunkManifest[],
): { buffer: ArrayBuffer; meta: HeightsPackMeta } {
  const buffer = new ArrayBuffer(order.length * GRID * GRID * 2);
  const view = new DataView(buffer);
  let at = 0;
  for (const chunk of order) {
    const [ox, , oz] = chunk.worldPosition;
    for (let r = 0; r < GRID; r++) {
      for (let c = 0; c < GRID; c++) {
        view.setInt16(at, Math.round(campusHeight(ox + c * SPACING, oz + r * SPACING) / SCALE), true);
        at += 2;
      }
    }
  }
  return {
    buffer,
    meta: {
      file: 'heights.bin',
      encoding: 'int16-le',
      chunkCount: order.length,
      gridWidth: GRID,
      gridHeight: GRID,
      spacing: SPACING,
      scale: SCALE,
      offset: 0,
      chunkOrder: order.map((c) => c.id),
      bytes: buffer.byteLength,
      sha256: sha256Hex(new Uint8Array(buffer)),
    },
  };
}

/** A box building in chunk-local coordinates: 4 walls, a roof and a ground face. */
export function boxBuilding(
  id: string,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  baseY = 0,
  height = 12,
): BuildingData {
  const top = baseY + height;
  const wall = (ax: number, az: number, bx: number, bz: number) => ({
    kind: 'wall' as const,
    rings: [[ax, baseY, az, bx, baseY, bz, bx, top, bz, ax, top, az]],
  });
  return {
    id,
    addresses: [],
    function: null,
    measuredHeight: height,
    baseY,
    surfaces: [
      wall(x0, z0, x1, z0),
      wall(x1, z0, x1, z1),
      wall(x1, z1, x0, z1),
      wall(x0, z1, x0, z0),
      { kind: 'roof', rings: [[x0, top, z0, x0, top, z1, x1, top, z1, x1, top, z0]] },
      { kind: 'ground', rings: [[x0, baseY, z0, x1, baseY, z0, x1, baseY, z1, x0, baseY, z1]] },
    ],
  };
}

export interface CampusFixture {
  manifest: PilotManifest;
  route: RouteFile;
  heights: ArrayBuffer;
  /** Serves `world/campus/**`, the textures manifest and empty colliders. */
  fetchImpl: FetchLike;
  requests: string[];
}

export function campusFixture(): CampusFixture {
  const chunks = campusChunks();
  // Deliberately not the manifest order, so records must be read by chunkOrder.
  const { buffer, meta } = packHeights([...chunks].reverse());
  // As Track A writes them: each chunk also states where its record starts.
  for (const chunk of chunks) {
    const byteOffset = meta.chunkOrder.indexOf(chunk.id) * GRID * GRID * 2;
    Object.assign(chunk.terrain, { byteOffset });
  }
  const manifest: PilotManifest = {
    ...pilot,
    schema: 'campus-tile/0.2',
    route: 'route.json',
    landmarks: 'landmarks.json',
    heightsPack: meta,
    chunks,
  };
  const route: RouteFile = {
    schema: 'campus-tile/0.2',
    attribution: 'test',
    gameToWorld: { worldX: [1, 0, 0], worldZ: [0, 0, 1], maxResidualM: 0 },
    passThrough: [],
    loop: [
      [-400, 0, -100],
      [-100, 0, -100],
    ],
    spur: [],
    spawn: [-145, 0, -66],
  };
  const colliders = {
    schema: 'campus-colliders/0.1',
    ids: [],
    corridors: [],
    perimeter: { chunkSize: CHUNK_SIZE, tiles: [], edges: [] },
    segments: [],
    footprints: [],
  };

  const requests: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  const fetchImpl: FetchLike = async (url) => {
    requests.push(url);
    if (url.endsWith('campus/manifest.json')) return json(manifest);
    if (url.endsWith('campus/route.json')) return json(route);
    if (url.endsWith('campus/landmarks.json')) {
      return json({ schema: 'campus-tile/0.2', attribution: 'test', landmarks: [] });
    }
    if (url.endsWith('campus/heights.bin')) return new Response(buffer.slice(0), { status: 200 });
    if (url.endsWith('textures/textures.json')) return json(texturesManifest);
    if (url.endsWith('derived/colliders.json')) return json(colliders);
    const buildings = /(c_\d+_\d+)\/buildings\.json$/.exec(url);
    if (buildings) {
      const file: BuildingsFile = { schema: 'campus-tile/0.2', chunk: buildings[1], buildings: [] };
      return json(file);
    }
    return new Response('Not Found', { status: 404 });
  };

  return { manifest, route, heights: buffer, fetchImpl, requests };
}

/** The bytes of one committed v0.2 terrain file. */
export function pilotTerrainBytes(chunk: ChunkManifest): Uint8Array {
  return readBinaryFile(joinPilotPath(chunk.terrain.file));
}
