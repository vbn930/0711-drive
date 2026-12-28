import type * as THREE from 'three';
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
  treeDrawRadiusM: number;
  fogNearM: number;
  fogFarM: number;
}

export const QUALITY: Record<QualityProfile, QualitySettings> = {
  desktop: {
    profile: 'desktop', dprCap: 1.5, shadows: true, antialias: true,
    loadRadiusM: 350, unloadRadiusM: 450, highDetailRadiusM: 250, useHighResOrtho: true,
    treeDrawRadiusM: 300, fogNearM: 180, fogFarM: 420,
  },
  mobile: {
    profile: 'mobile', dprCap: 1.5, shadows: false, antialias: false,
    loadRadiusM: 250, unloadRadiusM: 340, highDetailRadiusM: 100, useHighResOrtho: false,
    treeDrawRadiusM: 160, fogNearM: 130, fogFarM: 300,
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
}

export interface ChunkLayer {
  readonly id: string;
  /** Returned object uses world coordinates. The layer owns and disposes its GPU resources. */
  mount(chunk: ChunkContext): THREE.Object3D | null;
  setStride(chunk: ChunkContext): void;
  unmount(chunkId: string): void;
  dispose(): void;
}

export interface WorldRuntime {
  /** Scene root holding terrain, buildings and every layer object. */
  readonly root: THREE.Group;
  readonly heights: HeightSampler;
  readonly colliders: readonly StaticCollider[];
  readonly footprints: readonly BuildingFootprint[];
  addLayer(layer: ChunkLayer): void;
  /** Call once per frame with the car position. */
  update(x: number, z: number): void;
  /** Resolves when every chunk within highDetailRadiusM of (x, z) is mounted. */
  ensureLoaded(x: number, z: number): Promise<void>;
  setProfile(profile: QualityProfile): void;
  /** Building meshes for camera obstruction tests. */
  occluders(): THREE.Object3D[];
  stats(): { chunkIds: string[]; pending: number; chunksLoaded: number; chunksTotal: number; chunksFailed: number; gpuTextureBytes: number };
  dispose(): void;
}

export interface WorldRuntimeOptions {
  /** e.g. new URL('world/', document.baseURI).href */
  assetBase: string;
  profile: QualityProfile;
  maxAnisotropy: number;
}
export type CreateWorldRuntime = (options: WorldRuntimeOptions) => Promise<WorldRuntime>;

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
  | 'nwz' | 'bibliothek' | 'guesthouse';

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
  | 'allmandring' | 'guesthouse' | 'underpass';

export interface FastTravelPoint {
  id: FastTravelId;
  label: string;
  district: DistrictId;
  /** Seed only: the ClearPoseFinder result is the actual arrival pose. */
  seed: Pose2D;
}

export interface FastTravelDeps {
  find: ClearPoseFinder;
  ensureLoaded(x: number, z: number): Promise<void>;
  /** Places the active car (zero velocity, inputs cleared, camera snapped). */
  place(pose: Pose2D): void;
  activeHalfLength(): number;
}

/** Remaining factory signatures, so main.ts can be wired before the tracks land. */
export type CreateCollisionWorld = (heights: HeightSampler) => CollisionWorld;
export type CreateClearPoseFinder = (world: CollisionWorld) => ClearPoseFinder;
/** Signs, bus stops, S-Bahn entrances and the Allmandring gate from the world-frame map. */
export type CreatePropsLayer = (map: CampusMapData, heights: HeightSampler) => VegetationBundle;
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
