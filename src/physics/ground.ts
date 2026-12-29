import type { RoadInfo, VehicleGroundState } from '../contracts/drive.ts';
import {
  GRAVEL_SURFACE_LIFT,
  ROAD_SURFACE_LIFT,
  type HeightSampler,
  type SurfaceKind,
  type WorldSurfaceSample,
} from '../contracts/world.ts';

/** Wheel points under the body, matching the car rig: 2.5 m wheelbase, 1.8 m track. */
const WHEEL_HALF_BASE = 1.25;
const WHEEL_HALF_TRACK = 0.9;
const SMOOTHING_RATE = 12;
/** Smoothing may trail the terrain by at most this much on a long hill. */
const MAX_HEIGHT_LAG = 0.04;
// A sharp convex DGM1 edge can stand above the plane of all four wheels.
// Keep room for the underside of the chassis, including smoothing lag.
const CREST_CLEARANCE = 0.09;

export const FLAT_GROUND: VehicleGroundState = { y: 0, groundPitch: 0, groundRoll: 0 };

/** Height, pitch and roll of a car resting on its four wheel points. */
export function groundUnder(
  heights: HeightSampler,
  x: number,
  z: number,
  heading: number,
  fallbackY = 0
): VehicleGroundState {
  const s = Math.sin(heading);
  const c = Math.cos(heading);
  const centre = heights.sample(x, z)?.driveY ?? fallbackY;
  const at = (forward: number, right: number) =>
    heights.sample(x + s * forward - c * right, z + c * forward + s * right)?.driveY ?? centre;
  const fl = at(WHEEL_HALF_BASE, -WHEEL_HALF_TRACK);
  const fr = at(WHEEL_HALF_BASE, WHEEL_HALF_TRACK);
  const rl = at(-WHEEL_HALF_BASE, -WHEEL_HALF_TRACK);
  const rr = at(-WHEEL_HALF_BASE, WHEEL_HALF_TRACK);
  return {
    y: Math.max((fl + fr + rl + rr) / 4, centre - CREST_CLEARANCE),
    groundPitch: Math.atan2((fl + fr - rl - rr) / 2, WHEEL_HALF_BASE * 2),
    groundRoll: Math.atan2((fr + rr - fl - rl) / 2, WHEEL_HALF_TRACK * 2),
  };
}

/** Eases `state` toward the ground under it. Curbs and stair noise turn into short ramps. */
export function followGround(
  state: VehicleGroundState & { x: number; z: number; heading: number },
  heights: HeightSampler,
  dt: number
): void {
  const target = groundUnder(heights, state.x, state.z, state.heading, state.y);
  const alpha = 1 - Math.exp(-SMOOTHING_RATE * dt);
  state.groundPitch += (target.groundPitch - state.groundPitch) * alpha;
  state.groundRoll += (target.groundRoll - state.groundRoll) * alpha;
  const y = state.y + (target.y - state.y) * alpha;
  state.y = Math.max(target.y - MAX_HEIGHT_LAG, Math.min(target.y + MAX_HEIGHT_LAG, y));
}

/**
 * The sampler handed to the game: marks road/parking/gravel cells and lifts the drive surface there.
 * `madeGround` tells where the visible ground is the terrain itself; `parking` has no lift
 * there, and neither has a road through a car park (`isLot`), which has no ribbon of its own.
 */
export function withRoadSurface(
  base: HeightSampler,
  roads: RoadInfo,
  madeGround?: { covers(x: number, z: number): boolean; isLot(x: number, z: number): boolean },
): HeightSampler {
  return {
    heightAt: (x, z) => base.heightAt(x, z),
    contains: (x, z, radius) => base.contains(x, z, radius),
    sample(x, z): WorldSurfaceSample | null {
      const sample = base.sample(x, z);
      if (!sample) return null;
      const kind: SurfaceKind = roads.surfaceAt
        ? roads.surfaceAt(x, z)
        : roads.isOnRoad(x, z)
          ? 'road'
          : 'terrain';
      const lift =
        kind === 'road'
          ? madeGround?.isLot(x, z) ? 0 : ROAD_SURFACE_LIFT
          : kind === 'gravel' || (kind === 'parking' && !madeGround?.covers(x, z))
            ? GRAVEL_SURFACE_LIFT
            : 0;
      return {
        ...sample,
        kind,
        driveY: sample.terrainY + lift,
      };
    },
  };
}
