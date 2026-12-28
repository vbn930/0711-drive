import { BODY_DISC_RADIUS, type ClearPoseFinder, type Pose2D } from '../contracts/drive.ts';
import type { CollisionWorld } from '../contracts/world.ts';
import { discOffsets } from './body.ts';

export interface ClearPoseOptions {
  /** Extra rejection, e.g. overlap with a parked car. */
  blocked?: (pose: Pose2D, halfLength: number) => boolean;
  /** Only accept poses reachable in a straight line, so recovery never jumps a wall. */
  reachableFrom?: { x: number; z: number };
  /** Recovery: a short runout close by beats a long one farther away. */
  nearby?: boolean;
}

export interface PoseLimits {
  radius?: number;
  maxGrade?: number;
  /** Clear distance required ahead, so the car can pull away. */
  runoutM?: number;
  blocked?: ClearPoseOptions['blocked'];
}

/** True when the whole body (and the runout ahead of it) is free. */
export function isPoseClear(
  world: CollisionWorld,
  pose: Pose2D,
  halfLength: number,
  { radius = BODY_DISC_RADIUS, maxGrade, runoutM = 0, blocked }: PoseLimits = {}
): boolean {
  if (![pose.x, pose.z, pose.heading].every(Number.isFinite)) return false;
  const s = Math.sin(pose.heading);
  const c = Math.cos(pose.heading);
  const offsets = discOffsets(halfLength);
  for (const o of offsets) {
    if (!world.isClear(pose.x + s * o, pose.z + c * o, radius, maxGrade)) return false;
  }
  if (blocked?.(pose, halfLength)) return false;
  if (runoutM <= 0) return true;
  // Sweep from the rear disc: a post or wall end can hide in the notch between two
  // discs, clear at rest and hit as soon as the car moves.
  for (let o = offsets[0] + 0.25; o <= offsets[2] + runoutM; o += 0.25) {
    if (!world.isClear(pose.x + s * o, pose.z + c * o, radius, maxGrade)) return false;
  }
  for (let d = 0.5; d <= runoutM; d += 0.5) {
    if (blocked?.({ x: pose.x + s * d, z: pose.z + c * d, heading: pose.heading }, halfLength)) return false;
  }
  return true;
}

function reachable(world: CollisionWorld, from: { x: number; z: number }, to: Pose2D): boolean {
  const n = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) / 0.25);
  for (let i = 1; i <= n; i++) {
    const x = from.x + ((to.x - from.x) * i) / n;
    const z = from.z + ((to.z - from.z) * i) / n;
    const px = from.x + ((to.x - from.x) * (i - 1)) / n;
    const pz = from.z + ((to.z - from.z) * (i - 1)) / n;
    if (world.resolveCircle(px, pz, x, z, 0.2)) return false;
  }
  return true;
}

const KEEP = [0];
const TURNED = [Math.PI, Math.PI / 2, -Math.PI / 2];
const ANY = [...KEEP, ...TURNED];
// Tried in order: keep the heading with a long runout, then a short one, turn
// around close by, look farther out, and finally accept any clear spot. Arrivals
// (not `nearby`) first search wider for room to accelerate for two seconds.
const STAGES = [
  { turns: KEEP, runoutM: 12, maxGrade: 0.15, reach: 8, arrivalOnly: false },
  { turns: ANY, runoutM: 12, maxGrade: 0.15, reach: 20, arrivalOnly: true },
  { turns: KEEP, runoutM: 4, maxGrade: 0.15, reach: 10, arrivalOnly: false },
  { turns: TURNED, runoutM: 4, maxGrade: 0.15, reach: 4, arrivalOnly: false },
  { turns: KEEP, runoutM: 4, maxGrade: 0.15, reach: Infinity, arrivalOnly: false },
  { turns: ANY, runoutM: 4, maxGrade: 0.15, reach: Infinity, arrivalOnly: false },
  { turns: ANY, runoutM: 0, maxGrade: 0.25, reach: Infinity, arrivalOnly: false },
];
const RING_STEP_M = 0.75;

/** Spirals outward from `seed`; null when nothing within `maxRadiusM` is clear. */
export function findClearPose(
  world: CollisionWorld,
  seed: Pose2D,
  halfLength: number,
  maxRadiusM = 30,
  options: ClearPoseOptions = {}
): Pose2D | null {
  for (const stage of STAGES) {
    if (stage.arrivalOnly && options.nearby) continue;
    const limits = { ...stage, radius: BODY_DISC_RADIUS + 0.1, blocked: options.blocked };
    const last = Math.floor(Math.min(maxRadiusM, stage.reach) / RING_STEP_M);
    for (let ring = 0; ring <= last; ring++) {
      const r = ring * RING_STEP_M;
      const count = ring === 0 ? 1 : Math.max(8, Math.ceil((2 * Math.PI * r) / 1.5));
      for (let i = 0; i < count; i++) {
        // Behind the seed first, then fanning out to both sides.
        const step = Math.ceil(i / 2) * (i % 2 ? 1 : -1);
        const angle = seed.heading + Math.PI + (step * 2 * Math.PI) / count;
        const x = seed.x + Math.sin(angle) * r;
        const z = seed.z + Math.cos(angle) * r;
        for (const turn of stage.turns) {
          const pose = { x, z, heading: seed.heading + turn };
          if (!isPoseClear(world, pose, halfLength, limits)) continue;
          if (options.reachableFrom && !reachable(world, options.reachableFrom, pose)) continue;
          return pose;
        }
      }
    }
  }
  return null;
}

export function createClearPoseFinder(world: CollisionWorld, options: ClearPoseOptions = {}): ClearPoseFinder {
  return (seed, halfLength, maxRadiusM) => findClearPose(world, seed, halfLength, maxRadiusM, options);
}
