import type * as THREE from 'three';
import type { LightPreset } from '../app/timeOfDay.ts';
import type { ControlState } from '../sim/input.ts';
import type { Pose2D, ClearPoseFinder, RoadInfo } from './drive.ts';
import type { HeightSampler, StaticCollider, BuildingFootprint, CollisionWorld } from './world.ts';
import type { CampusMapData } from '../types/map.ts';

export type QualityProfile = 'desktop' | 'mobile';

export interface QualitySettings {
  profile: QualityProfile;
  dprCap: number;
  shadows: boolean;
  antialias: boolean;
  loadRadiusM: number;
  unloadRadiusM: number;
  highDetailRadiusM: number;
  useHighResOrtho: boolean;
  fogNearM: number;
  fogFarM: number;
}

export const QUALITY: Record<QualityProfile, QualitySettings> = {
  desktop: {
    profile: 'desktop', dprCap: 1.5, shadows: true, antialias: true,
    loadRadiusM: 350, unloadRadiusM: 450, highDetailRadiusM: 250, useHighResOrtho: true,
    fogNearM: 180, fogFarM: 420,
  },
  mobile: {
    profile: 'mobile', dprCap: 1.5, shadows: false, antialias: false,
    loadRadiusM: 250, unloadRadiusM: 340, highDetailRadiusM: 100, useHighResOrtho: false,
    fogNearM: 130, fogFarM: 300,
  },
};

/** Visual chunk handed to layers (roads, vegetation). World coordinates. */
export interface ChunkContext {
  id: string;
  /** North-west corner in world x/z. */
  originX: number;
  originZ: number;
  size: number;
  /** 1 = 2.5 m terrain, 4 = 10 m terrain. */
  stride: 1 | 4;
  /** Optional local detail rectangle, in chunk-local coordinates. */
  terrainDetail?: {x:number; z:number; spacing:number; width:number; height:number};
  /** Kept, non-hidden LoD2 building IDs in this exact loaded chunk. */
  keptLod2Ids?: ReadonlySet<string>;
}

/** Optional CPU preparation of a higher-detail layer, never attached until commit.
 * One step is scheduled per frame across all waiting tiles. Cancel must release
 * uncommitted geometry; the existing far representation remains mounted. */
export interface ChunkLayerPreparation {
  step(): { done: boolean; work: number };
  /** Ready-but-unmounted meshes; optional per-object GPU upload before swap. */
  uploadObjects?(): readonly THREE.Object3D[];
  commit(): void;
  cancel(): void;
}

export interface ChunkLayer {
  readonly id: string;
  /** Optional nonstreamed solid geometry, registered before physics is bound. */
  readonly staticColliders?: readonly StaticCollider[];
  readonly staticFootprints?: readonly BuildingFootprint[];
  /** Returned object uses world coordinates. The layer owns and disposes its GPU resources. */
  mount(chunk: ChunkContext): THREE.Object3D | null;
  setStride(chunk: ChunkContext): void;
  prepareStride?(chunk: ChunkContext): ChunkLayerPreparation | null;
  unmount(chunkId: string): void;
  /** Adjusts what shines by itself to the time of day. */
  setLight?(light: LightPreset): void;
  setWeatherWetness?(wet: number, snow: number): void;
  dispose(): void;
}

/** Current planar driving velocity in metres per second. */
export interface StreamMotion { vx: number; vz: number }

export interface WorldRuntime {
  /** Scene root holding terrain, buildings and every layer object. */
  readonly root: THREE.Group;
  readonly heights: HeightSampler;
  readonly colliders: readonly StaticCollider[];
  readonly footprints: readonly BuildingFootprint[];
  addLayer(layer: ChunkLayer): void;
  /** Call once per frame with the car position. */
  update(x: number, z: number, motion?: StreamMotion): void;
  /** Resolves when every chunk within highDetailRadiusM of (x, z) is mounted. */
  ensureLoaded(x: number, z: number, signal?: AbortSignal): Promise<void>;
  setProfile(profile: QualityProfile): void;
  /** Building meshes for camera obstruction tests. */
  occluders(): THREE.Object3D[];
  stats(): { chunkIds: string[]; pending: number; chunksLoaded: number; chunksTotal: number; chunksFailed: number; gpuTextureBytes: number };
  dispose(): void;
}

export interface WorldRuntimeOptions {
  decorateGroundMaterial?: (material: THREE.MeshStandardMaterial)=>void;
  /** e.g. new URL('world/', document.baseURI).href */
  assetBase: string;
  profile: QualityProfile;
  maxAnisotropy: number;
  /** Manifest path relative to assetBase (default 'pilot/manifest.json'; v0.3 'campus/manifest.json'). */
  manifestRel?: string;
  /** Hand-made buildings and ground, relative to assetBase; without it LoD2 is shown everywhere. */
  buildingsRel?: string;
  /** S-Bahn station and stops, relative to assetBase; needs `buildingsRel` for its materials. */
  stationRel?: string;
}
export type CreateWorldRuntime = (options: WorldRuntimeOptions) => Promise<WorldRuntime>;

export const SUPPORTED_VEGETATION_SCHEMA_V2 = 'campus-vegetation/0.2';

/** Compact v2 tree tuple: [x, z, radiusCm, heightDm, kindBit (0=broadleaf, 1=conifer)]. */
export type VegetationTuple = [number, number, number, number, 0 | 1];

export interface VegetationBundle {
  layer: ChunkLayer;
  /** Trunk and prop colliders for the whole campus, available at boot. */
  colliders: StaticCollider[];
}
export type CreateVegetation = (assetBase: string, heights: HeightSampler, profile: QualityProfile) => Promise<VegetationBundle>;

export interface RoadPolyline {
  points: [number, number][];
  halfWidth: number;
  closed: boolean;
  name: string;
  /** Defaults to 'road' if omitted (v0.2 compatibility). */
  surface?: 'road' | 'gravel';
}

export interface RoadEdgeBarrier {
  x: number;
  z: number;
  /** Outward unit normal toward the world edge or omitted underground portal. */
  nx: number;
  nz: number;
  width: number;
  kind?: 'unmodeled-tunnel';
}

export interface RoadGuardRail {
  points: [number, number][];
}

export interface CampusRoadsAsset {
  schema: 'campus-roads/0.1';
  attribution: string;
  license: 'ODbL 1.0';
  sourceSha256: string;
  roads: RoadPolyline[];
  /** Closed parking lot polygons [x0, z0, x1, z1, ...]. */
  parkingAreas: number[][];
  edgeBarriers: RoadEdgeBarrier[];
  /** Continuous border guard rails whose inner face is the east stop plane. */
  guardRails?: RoadGuardRail[];
}
export type CreateRoadLayer = (roads: readonly RoadPolyline[], heights: HeightSampler) => ChunkLayer;

export type CameraMode = 'chase' | 'hood';

export interface CameraTarget extends Pose2D {
  y: number;
  groundPitch: number;
  groundRoll: number;
  vLong: number;
}

export interface CameraController {
  readonly camera: THREE.PerspectiveCamera;
  readonly mode: CameraMode;
  toggleMode(): void;
  /** Free-look offsets in radians, from mouse or touch drag. */
  look(dYaw: number, dPitch: number): void;
  recenter(): void;
  update(target: CameraTarget, dt: number, snap: boolean, heights: HeightSampler, occluders: THREE.Object3D[]): void;
  resize(width: number, height: number): void;
  /** Binds C (mode) and mouse drag on the canvas. */
  attach(canvas: HTMLElement): () => void;
}

export interface TouchControls {
  /** OR-merged with the keyboard state each frame. */
  read(): ControlState;
  /** Releases every held pedal and pointer (pause, blur, teleport). */
  clear(): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}
export interface TouchCallbacks {
  onSwitchCar(): void;
  onReset(): void;
  onToggleCamera(): void;
  onLook(dYaw: number, dPitch: number): void;
  onFastTravel(): void;
  onPause(): void;
}
export type CreateTouchControls = (host: HTMLElement, canvas: HTMLElement, callbacks: TouchCallbacks) => TouchControls;

export type DistrictId =
  | 'sbahn' | 'universitaetsstrasse' | 'pfaffenwaldring' | 'mensa'
  | 'informatik' | 'allmandring' | 'campuswald'
  | 'nwz' | 'bibliothek' | 'guesthouse'
  | 'fraunhofer' | 'hdm' | 'hlrs' | 'dlr_mpa'
  | 'arena2036' | 'sportzentrum' | 'iswa_bandtaele' | 'pfaffenwald_west'
  | 'greenteam' | 'fkfs' | 'dachswald';

export interface DistrictZone {
  id: DistrictId;
  title: string;
  subtitle: string;
  /** Higher wins where zones overlap. */
  priority: number;
  shapes: readonly (
    | { type: 'circle'; x: number; z: number; r: number }
    | { type: 'corridor'; road: string; halfWidthM: number }
    | { type: 'polygon'; points: readonly [number, number][] }
  )[];
}

/** Fired once per entry; v0.6 achievements subscribe to this. */
export interface DistrictEnterEvent {
  id: DistrictId;
  firstVisit: boolean;
  timeMs: number;
}
export interface DistrictTracker {
  update(x: number, z: number, timeMs: number): DistrictEnterEvent | null;
  readonly current: DistrictId | null;
  onEnter(listener: (event: DistrictEnterEvent) => void): () => void;
  /** After a teleport: recompute immediately, skipping hysteresis. */
  reset(x: number, z: number, timeMs: number): DistrictEnterEvent | null;
}

export type FastTravelId =
  | 'sbahn' | 'nwz' | 'informatik' | 'mensa' | 'bibliothek'
  | 'allmandring' | 'guesthouse' | 'underpass'
  | 'allmandring_west' | 'fraunhofer' | 'hlrs'
  | 'dlr_mpa' | 'iswa' | 'pfaffenwald';

export interface FastTravelPoint {
  id: FastTravelId;
  label: string;
  district: DistrictId;
  /** Seed only: the ClearPoseFinder result is the actual arrival pose. */
  seed: Pose2D;
}

export interface FastTravelDeps {
  find: ClearPoseFinder;
  ensureLoaded(x: number, z: number, signal?: AbortSignal): Promise<void>;
  /** Places the active car (zero velocity, inputs cleared, camera snapped). */
  place(pose: Pose2D): void;
  activeHalfLength(): number;
}

/** Remaining factory signatures, so main.ts can be wired before the tracks land. */
export type CreateCollisionWorld = (heights: HeightSampler) => CollisionWorld;
export type CreateClearPoseFinder = (world: CollisionWorld) => ClearPoseFinder;
/** Signs, bus stops, S-Bahn entrances, Allmandring gate, and optional world-edge road barriers. */
export type CreatePropsLayer = (
  map: CampusMapData,
  heights: HeightSampler,
  edgeBarriers?: readonly RoadEdgeBarrier[],
  guardRails?: readonly RoadGuardRail[],
) => VegetationBundle;
export type CreateCameraController = (aspect: number) => CameraController;
export type CreateDistrictTracker = (zones: readonly DistrictZone[], roads: readonly RoadPolyline[]) => DistrictTracker;
export type CreateDistrictBanner = (host: HTMLElement, zones: readonly DistrictZone[], tracker: DistrictTracker) => { dispose(): void };
export type CreateFastTravelMenu = (
  host: HTMLElement,
  points: readonly FastTravelPoint[],
  deps: FastTravelDeps,
  onOpenChange: (open: boolean) => void,
) => { open(): void; close(): void; travel(id: FastTravelId): Promise<boolean>; dispose(): void };

/** Implemented once in Phase 0. */
export type MergeControls = (a: ControlState, b: ControlState) => ControlState;

export const mergeControls: MergeControls = (a, b) => ({
  throttle: a.throttle || b.throttle,
  brake: a.brake || b.brake,
  steerLeft: a.steerLeft || b.steerLeft,
  steerRight: a.steerRight || b.steerRight,
  handbrake: a.handbrake || b.handbrake,
});

/** Road names and HUD landmarks, implemented by the existing RoadNetwork via an adapter. */
export type CreateRoadInfo = (map: CampusMapData) => RoadInfo;
