import { describe, expect, it } from 'vitest';
import type { Pose2D } from '../../src/contracts/drive.ts';
import { createGame, heights, THROTTLE } from './realWorld.ts';

/** docs/v0.2-plan.md fast travel seeds. */
const SEEDS: Array<[string, Pose2D]> = [
  ['sbahn', { x: -185, z: -45, heading: 0 }],
  ['nwz', { x: -296, z: -116, heading: -1.45 }],
  ['informatik', { x: -119, z: -137, heading: -1.57 }],
  ['mensa', { x: -447, z: -245, heading: 2.51 }],
  ['bibliothek', { x: -285, z: -188, heading: 0 }],
  ['allmandring', { x: -600.1, z: -74.3, heading: -1.53 }],
  ['guesthouse', { x: 9, z: -260, heading: 0.07 }],
  ['underpass', { x: -454.4, z: -231.5, heading: 3.08 }],
];

describe('I2: every fast travel point resolves to a usable pose', () => {
  it.each(SEEDS)('%s: within 25 m, clear, level, and 2 s of throttle without contact', (_id, seed) => {
    // The longest car is the worst case for finding room.
    for (const halfLength of [2.15, 2.29]) {
      const { sim, world } = createGame();
      const pose = sim.findClearPose(seed, halfLength, 25)!;
      expect(pose).not.toBeNull();
      expect(Math.hypot(pose.x - seed.x, pose.z - seed.z)).toBeLessThanOrEqual(25);
      expect(world.isClear(pose.x, pose.z, 1.02, 0.15)).toBe(true);
      expect(heights.sample(pose.x, pose.z)!.grade).toBeLessThanOrEqual(0.15);
      sim.teleportTo(pose);
      for (let i = 0; i < 120; i++) {
        sim.stepFixed(THROTTLE);
        expect(sim.currState.colliding, `contact ${sim.currState.lastBarrierId} at tick ${i}`).toBe(false);
      }
      expect(Math.hypot(sim.currState.x - pose.x, sim.currState.z - pose.z)).toBeGreaterThan(5);
    }
  });
});
