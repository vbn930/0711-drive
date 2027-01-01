import campusMapRaw from '../../src/data/campus-map.json';
import { BODY_DISC_RADIUS, type Pose2D, type RoadInfo } from '../../src/contracts/drive.ts';
import type { HeightSampler, SegmentCollider, StaticCollider } from '../../src/contracts/world.ts';
import { Fleet } from '../../src/fleet/fleet.ts';
import { toWorldMap } from '../../src/geo/coords.ts';
import { createCollisionWorld, createRoadInfo, discOffsets, withRoadSurface, type NetworkRoadInfo } from '../../src/physics/index.ts';
import type { ControlState, KeyboardInputManager } from '../../src/sim/input.ts';
import { GameSimulation } from '../../src/sim/simulation.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { createFlatHeightSampler } from '../helpers/fakeWorld.ts';

export const worldMap = toWorldMap(campusMapRaw as unknown as CampusMapData);
export const spawn: Pose2D = {
  x: worldMap.spawn.position[0],
  z: worldMap.spawn.position[1],
  heading: worldMap.spawn.heading,
};

export const NEUTRAL: ControlState = {
  throttle: false, brake: false, steerLeft: false, steerRight: false, handbrake: false,
};
export const THROTTLE: ControlState = { ...NEUTRAL, throttle: true };
export const BRAKE: ControlState = { ...NEUTRAL, brake: true };

export const keys: Pick<KeyboardInputManager, 'clearAndRequireFreshPress'> = {
  clearAndRequireFreshPress() {},
};

export function setup<R extends RoadInfo = NetworkRoadInfo>(
  heights: HeightSampler = createFlatHeightSampler(),
  start: Pose2D = { x: 0, z: 0, heading: 0 },
  roads: R = createRoadInfo(worldMap) as unknown as R,
) {
  const world = createCollisionWorld(withRoadSurface(heights, roads));
  const sim = new GameSimulation(start, { world, roads });
  return { roads, world, sim };
}

export function setupFleet(heights?: HeightSampler, colliders: StaticCollider[] = []) {
  const parts = setup(heights, spawn);
  parts.world.add(colliders);
  const fleet = new Fleet(parts.sim);
  return { ...parts, fleet };
}

export function run(sim: GameSimulation, input: ControlState, ticks: number) {
  for (let i = 0; i < ticks; i++) sim.stepFixed(input);
}

export function wall(ax: number, az: number, bx: number, bz: number, sourceId = 'wall'): SegmentCollider {
  return { shape: 'segment', kind: 'building', sourceId, ax, az, bx, bz };
}

/** Deepest overlap of the three body discs with a wall segment, in metres. */
export function penetration(pose: Pose2D, w: SegmentCollider, halfLength = 2.15): number {
  let worst = 0;
  for (const o of discOffsets(halfLength)) {
    const x = pose.x + Math.sin(pose.heading) * o;
    const z = pose.z + Math.cos(pose.heading) * o;
    const dx = w.bx - w.ax;
    const dz = w.bz - w.az;
    const t = Math.max(0, Math.min(1, ((x - w.ax) * dx + (z - w.az) * dz) / (dx * dx + dz * dz)));
    worst = Math.max(worst, BODY_DISC_RADIUS - Math.hypot(x - w.ax - dx * t, z - w.az - dz * t));
  }
  return worst;
}
