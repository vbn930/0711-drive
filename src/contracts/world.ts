/**
 * World frame = campus-tile/0.1 world: metres, right-handed, Y up.
 * x = E - 508000 (east), z = 5399000 - N (south), y = NHN - 450.
 * heading: radians, forward = (sin h, 0, cos h), right = (-cos h, 0, sin h).
 */

export type SurfaceKind = 'terrain' | 'road' | 'gravel' | 'parking';

export interface WorldSurfaceSample {
  /** Bare DGM1 height, same SW-NE triangle interpolation as CONTRACT 5.1. */
  terrainY: number;
  /** Height the tyres rest on: terrainY plus ROAD_SURFACE_LIFT on a road or GRAVEL_SURFACE_LIFT on gravel/parking. */
  driveY: number;
  /** Unit normal of the terrain triangle. */
  normal: [number, number, number];
  /** Rise over run of that triangle, >= 0. */
  grade: number;
  kind: SurfaceKind;
  /** e.g. "c_2030_21596". */
  chunkId: string;
}

export const ROAD_SURFACE_LIFT = 0.06;
export const GRAVEL_SURFACE_LIFT = 0.04;

/** Synchronous, valid for every manifest tile from boot. null = outside the tiles. */
export interface HeightSampler {
  sample(x: number, z: number): WorldSurfaceSample | null;
  /** terrainY only; allocation-free hot path. */
  heightAt(x: number, z: number): number | null;
  /** True if the disc lies fully inside the union of manifest tiles. */
  contains(x: number, z: number, radius: number): boolean;
}

export type ColliderKind = 'building' | 'tree' | 'prop';

interface ColliderBase {
  /** LoD2 id, OSM node id, or prop id. */
  sourceId: string;
  kind: ColliderKind;
  /** Colliders of a group can be switched off together (`setGroupEnabled`). */
  group?: string;
}

/** One wall segment. Solid from both sides. */
export interface SegmentCollider extends ColliderBase {
  shape: 'segment';
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

export interface CircleCollider extends ColliderBase {
  shape: 'circle';
  x: number;
  z: number;
  radius: number;
}

/** A small surface primitive whose collision footprint depends on car height.
 * Used only for sites where bridges and stairs share steep terrain. */
export interface SurfaceCollider extends ColliderBase {
  shape: 'surface';
  vertices: [[number, number, number], [number, number, number], [number, number, number]];
}
export type StaticCollider = SegmentCollider | CircleCollider | SurfaceCollider;

/** Ground footprint, used only to reject poses that start inside a building. */
export interface BuildingFootprint {
  id: string;
  group?: string;
  /** First ring outer, rest holes; flat [x0, z0, x1, z1, ...]. */
  rings: number[][];
  /** Optional absolute world height interval for a solid interior. */
  minY?: number;
  maxY?: number;
  /**
   * Pass-through (PWR 45): wall segments inside the corridor are already removed
   * from the colliders, and points inside the corridor do not count as "inside".
   */
  corridor?: { centerline: [number, number][]; halfWidthM: number };
}

export const BLOCKING = {
  /** Uphill rise/run along the motion that acts as a wall. */
  maxClimbGrade: 0.7,
  /** Downhill rise/run along the motion that acts as a wall. */
  maxDropGrade: 1.0,
  /** Distance over which the along-motion grade is measured. */
  gradeProbeM: 1.0,
  /** Inset from the outer tile edge. */
  perimeterInsetM: 2,
} as const;

export type BlockerId = 'perimeter' | 'cliff' | `${ColliderKind}:${string}`;

export interface Contact {
  /** Corrected position of the queried circle centre. */
  x: number;
  z: number;
  /** Unit normal pointing out of the obstacle. */
  normalX: number;
  normalZ: number;
  blocker: BlockerId;
}

export interface CollisionWorld {
  readonly heights: HeightSampler;
  add(colliders: readonly StaticCollider[]): void;
  addFootprints(footprints: readonly BuildingFootprint[]): void;
  /** Every group starts enabled. */
  setGroupEnabled(group: string, enabled: boolean): void;
  /**
   * Push a circle moving from (fromX, fromZ) to (toX, toZ) out of colliders,
   * cliffs and the perimeter. null = no contact.
   */
  resolveCircle(fromX: number, fromZ: number, toX: number, toZ: number, radius: number): Contact | null;
  /** Conservative ground-light distance cutoffs in equal slope sectors [-.4,.4]. */
  headlightOcclusion?(x:number,y:number,z:number,fx:number,fz:number,out:Float32Array):void;
  /** No collider within radius, not inside a footprint, inside the tiles, grade <= maxGrade. */
  isClear(x: number, z: number, radius: number, maxGrade?: number): boolean;
}
