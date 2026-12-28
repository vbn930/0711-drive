import { describe, expect, it } from 'vitest';
import { FAST_TRAVEL_POINTS } from '../../src/explore/fastTravel.ts';
import { createGame, heights, THROTTLE } from './realWorld.ts';

describe('I2: every fast travel point resolves to a usable pose', () => {
  it.each(FAST_TRAVEL_POINTS.map((p) => [p.id, p.seed] as const))('%s: within 25 m, clear, level, and 2 s of throttle without contact', (_id, seed) => {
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
