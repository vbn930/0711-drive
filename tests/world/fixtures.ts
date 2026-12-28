// @ts-expect-error @types/node is intentionally not installed in this browser-only repo
import fs from 'node:fs';
// @ts-expect-error @types/node is intentionally not installed in this browser-only repo
import path from 'node:path';
// @ts-expect-error @types/node is intentionally not installed in this browser-only repo
import { fileURLToPath } from 'node:url';
import {
  decodeTerrainI16,
  type BuildingsFile,
  type LoadedChunkPayload,
  type PilotManifest,
  type RouteFile,
  type TexturesManifest,
} from '../../src/world3d/index.ts';

const __dirname: string = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT: string = path.resolve(__dirname, '..', '..');
export const PILOT_DIR: string = path.join(
  REPO_ROOT,
  'experiments',
  'campus',
  'fixtures',
  'pilot',
);
export const TEXTURES_DIR: string = path.join(
  REPO_ROOT,
  'experiments',
  'campus',
  'fixtures',
  'textures',
);
export const COLLIDERS_PATH: string = path.join(
  REPO_ROOT,
  'assets',
  'world',
  'colliders.json',
);

export function readTextFile(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8') as string;
}

export function readBinaryFile(filePath: string): Uint8Array {
  const raw = fs.readFileSync(filePath) as Uint8Array;
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
}

export function joinPilotPath(relPath: string): string {
  return path.join(PILOT_DIR, relPath);
}

export const manifest: PilotManifest = JSON.parse(
  readTextFile(path.join(PILOT_DIR, 'manifest.json')),
) as PilotManifest;

export const route: RouteFile = JSON.parse(
  readTextFile(path.join(PILOT_DIR, 'route.json')),
) as RouteFile;

export const texturesManifest: TexturesManifest = JSON.parse(
  readTextFile(path.join(TEXTURES_DIR, 'textures.json')),
) as TexturesManifest;

export function readTerrain(chunkId: string) {
  const chunk = manifest.chunks.find((c) => c.id === chunkId)!;
  const raw = readBinaryFile(joinPilotPath(chunk.terrain.file));
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  return { chunk, heights: decodeTerrainI16(buf, chunk.terrain) };
}

export function readBuildings(chunkId: string) {
  const chunk = manifest.chunks.find((c) => c.id === chunkId)!;
  const data = JSON.parse(
    readTextFile(joinPilotPath(chunk.buildings.file)),
  ) as BuildingsFile;
  return { chunk, data };
}

export function loadAllRealTerrains(): Map<string, Float32Array> {
  const map = new Map<string, Float32Array>();
  for (const chunk of manifest.chunks) {
    map.set(chunk.id, readTerrain(chunk.id).heights);
  }
  return map;
}

export function loadLocalPayload(chunkId: string): LoadedChunkPayload {
  const { chunk, heights } = readTerrain(chunkId);
  const { data } = readBuildings(chunkId);
  return {
    terrainHeights: heights,
    buildings: data,
    bytesLoaded: chunk.terrain.bytes + chunk.buildings.bytes,
  };
}
