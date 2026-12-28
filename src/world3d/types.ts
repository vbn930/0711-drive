export const SUPPORTED_TILE_SCHEMA = 'campus-tile/0.1';
export const SUPPORTED_TEXTURES_SCHEMA = 'campus-textures/0.1';
export const SUPPORTED_COLLIDERS_SCHEMA = 'campus-colliders/0.1';

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Bounds4 = [number, number, number, number];

export interface TerrainMeta {
  file: string;
  encoding: 'int16-le';
  width: number;
  height: number;
  spacing: number;
  scale: number;
  offset: number;
  minY: number;
  maxY: number;
  bytes: number;
  sha256: string;
}

export interface OrthoLevel {
  file: string;
  size: number;
  metresPerPixel: number;
  bytes: number;
  sha256: string;
}

export interface RoofTextureMeta {
  file: string;
  boundsLocal: Bounds4;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
}

export interface BuildingsMeta {
  file: string;
  count: number;
  surfaces: number;
  bytes: number;
  sha256: string;
}

export interface ChunkManifest {
  id: string;
  ix: number;
  iy: number;
  originUtm: Vec2;
  boundsUtm: Bounds4;
  worldPosition: Vec3;
  terrain: TerrainMeta;
  ortho: OrthoLevel[];
  roofTexture: RoofTextureMeta;
  buildings: BuildingsMeta;
}

export interface SourceRef {
  url: string;
  sha256: string;
}

export interface PilotManifest {
  schema: string;
  region: string;
  crs: string;
  verticalDatum: string;
  unit: string;
  regionOriginUtm: Vec2;
  heightOrigin: number;
  axes: string;
  chunkSize: number;
  attribution: string[];
  license: string;
  modifications: string;
  sources: Record<string, SourceRef>;
  route: string;
  landmarks: string;
  chunks: ChunkManifest[];
}

export type BuildingSurfaceKind = 'ground' | 'wall' | 'roof';

export interface SurfaceData {
  kind: BuildingSurfaceKind;
  rings: number[][];
}

export interface BuildingData {
  id: string;
  addresses: string[];
  function: string | null;
  measuredHeight: number | null;
  baseY: number;
  surfaces: SurfaceData[];
}

export interface BuildingsFile {
  schema: string;
  chunk: string;
  buildings: BuildingData[];
}

export interface GameToWorldAffine {
  worldX: Vec3;
  worldZ: Vec3;
  usage?: string;
  maxResidualM: number;
}

export interface PassThroughSpec {
  buildingId: string;
  address?: string;
  evidence?: string;
  assumedClearanceM: number;
  corridorHalfWidthM: number;
}

export interface RouteFile {
  schema: string;
  attribution: string;
  gameToWorld: GameToWorldAffine;
  passThrough: PassThroughSpec[];
  loop: Vec3[];
  spur: Vec3[];
  spawn: Vec3;
}

export interface LandmarkData {
  key: string;
  label: string;
  lod2Id: string;
  addresses: string[];
  utm: Vec2;
  lonLat: Vec2;
  world: Vec3;
  chunk: string;
  footprintAreaM2?: number;
  baseNHN: number;
  measuredHeightM: number | null;
  roofTopAboveBaseM?: number;
  osmWay?: string;
  osmMinusLod2CentroidM?: Vec2;
}

export interface LandmarksFile {
  schema: string;
  attribution: string;
  landmarks: LandmarkData[];
}

export interface TextureEntry {
  file: string;
  provider: string;
  asset: string;
  assetPage: string;
  downloadUrl: string;
  sourceSha256: string;
  retrievedAtUtc: string;
  license: string;
  creationMethod: string;
  metresPerRepeat: Vec2;
  bytes: number;
  sha256: string;
}

export interface FunctionRule {
  prefix: string;
  minHeight?: number;
  texture: string;
}

export interface TexturesManifest {
  schema: string;
  licenseEvidence: string[];
  note: string;
  textures: Record<string, TextureEntry>;
  rules: {
    order: string;
    landmarkOverrides: Record<string, string>;
    byFunction: FunctionRule[];
  };
}

export interface CollidersCorridorEntry {
  buildingId: string;
  halfWidthM: number;
  assumedClearanceM: number;
  centerline: Vec2[];
}

export interface CollidersPerimeter {
  chunkSize: number;
  tiles: Vec2[];
  edges: Bounds4[];
}

/**
 * Compact serialized form of `assets/world/colliders.json`:
 * - `segments`: `[idIdx, closedFlag, x0, z0, x1, z1, ...]`
 * - `footprints`: `[idIdx, rings, corridorIdx?]`
 */
export interface CollidersFile {
  schema: string;
  ids: string[];
  corridors: CollidersCorridorEntry[];
  perimeter: CollidersPerimeter;
  segments: number[][];
  footprints: Array<[number, number[][]] | [number, number[][], number]>;
}
