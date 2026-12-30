import type { CollisionWorld, SurfaceKind } from './world.ts';

export interface Pose2D {
  x: number;
  z: number;
  heading: number;
}

/** Road metadata for HUD text and the road/gravel/parking/terrain kind. No collision. */
export interface RoadInfo {
  isOnRoad(x: number, z: number): boolean;
  /** Returns road/gravel/parking/terrain surface kind (optional for v0.2 adapters). */
  surfaceAt?(x: number, z: number): SurfaceKind;
  describe(x: number, z: number): {
    roadName: string;
    nearestLandmark: { name: string; address: string; distance: number } | null;
  };
}

export interface DriveEnvironment {
  world: CollisionWorld;
  roads: RoadInfo;
}

/** Added to the existing VehicleState by the physics track. */
export interface VehicleGroundState {
  /** driveY under the car centre. */
  y: number;
  /** Radians, positive = nose up. Render with rotation.x = -groundPitch. */
  groundPitch: number;
  /** Radians, positive = right side up. Render with rotation.z = -groundRoll. */
  groundRoll: number;
}

export const SLOPE = {
  gravity: 9.81,
  /** Arcade scale applied to the along-heading gravity component. */
  gravityScale: 0.6,
  /** With no pedal and |vLong| below this, the car holds still on any slope. */
  restHoldSpeed: 0.6,
} as const;

/** Three discs along the car axis; offsets = [-(halfLength - r), 0, +(halfLength - r)]. */
export const BODY_DISC_RADIUS = 1.02;

/** Vehicle collision envelope shared by driving and the scene checks. Width is two body discs;
 * height is the hatchback roof cap (1.32 m in the body frame + 0.36 m axle offset + 0.04 m clearance,
 * rounded to the 1.7 m swept band used by collisionWorld). */
export const VEHICLE_BOX = { widthM: BODY_DISC_RADIUS * 2, heightM: 1.7, clearanceM: 0.3 } as const;

export const SLIDE = {
  /** Tangential speed removed per unit of normal speed removed. */
  impactFriction: 0.3,
  /** Continuous contact drag, 1/s. */
  contactDrag: 0.25,
} as const;

/** Nearest clear pose by outward spiral from the seed; null if none within maxRadiusM. */
export type ClearPoseFinder = (seed: Pose2D, halfLength: number, maxRadiusM?: number) => Pose2D | null;
