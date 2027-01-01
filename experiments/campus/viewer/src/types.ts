export const SUPPORTED_TILE_SCHEMA = 'campus-tile/0.1';
export const SUPPORTED_TEXTURES_SCHEMA = 'campus-textures/0.1';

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

export type SurfaceKind = 'ground' | 'wall' | 'roof';

export interface SurfaceData {
  kind: SurfaceKind;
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

export interface GameMapBuilding {
  id: string;
  name: string;
  address: string;
  landmarkKey: string | null;
  height: number;
  style: string;
  center: Vec2;
  polygon: Vec2[];
}

export interface GameMapData {
  meta: {
    name: string;
    loopLengthMeters: number;
    attribution: string;
  };
  spawn: {
    position: Vec2;
    roadAnchor: Vec2;
    heading: number;
  };
  loop: {
    points: Vec2[];
  };
  spur: {
    points: Vec2[];
  };
  buildings: GameMapBuilding[];
}

export type BookmarkKey =
  | 'spawn'
  | 'nwz'
  | 'underpass'
  | 'iz'
  | 'u38'
  | 'top'
  | 'hds'
  | 'mensa'
  | 'compare';

export type CameraMode = 'orbit' | 'street';
export type QualityProfile = 'desktop' | 'mobile';

export interface CampusStats {
  chunksLoaded: number;
  chunksTotal: number;
  chunksFailed: number;
  drawCalls: number;
  triangles: number;
  textures: number;
  geometries: number;
  transferBytes: number;
  gpuTextureEstimateBytes: number;
  firstFrameMs: number;
  fpsP50: number;
  fpsP5: number;
  frameMsP50: number;
  frameMsP95: number;
  contextLost: number;
  cameraMode: CameraMode;
  profile: QualityProfile;
  comparisonEnabled: boolean;
  tourPlaying: boolean;
  activeBookmark: BookmarkKey | null;
  cameraWorld: Vec3;
  cameraUtm: Vec3;
}

export interface CampusDebugApi {
  ready: Promise<void>;
  stats(): CampusStats;
  setView(bookmark: BookmarkKey): void;
  setCameraMode(mode: CameraMode): void;
  setComparison(enabled: boolean): void;
  setTour(playing: boolean, progress?: number): void;
  setProfile(profile: QualityProfile): void;
  getComparisonBaseY(buildingId: string): number | null;
  waitForIdle(timeoutMs?: number): Promise<void>;
}

declare global {
  interface Window {
    __campus?: CampusDebugApi;
  }
}
