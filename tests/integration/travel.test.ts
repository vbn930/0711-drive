import { describe, expect, it } from 'vitest';
import { CAMPUS_ZONES } from '../../src/explore/districts.ts';
import { createZoneTracker } from '../../src/explore/districtTracker.ts';
import { FAST_TRAVEL_POINTS } from '../../src/explore/fastTravel.ts';
import { roadPolylinesFromMap } from '../../src/explore/roads.ts';
import { offset } from '../../src/fleet/fleet.ts';
import { createGame, heights, keys, THROTTLE, worldMap } from './realWorld.ts';

/** The starter hatch and the SUV, which is the longest car and the slowest to pull away. */
const CARS = [
  { id: 'cobalt', halfLength: 2.15 },
  { id: 'sun', halfLength: 2.29 },
];

/** A new game with the player in the wanted car, boarded the way the game does it. */
function gameIn(id: string) {
  const game = createGame();
  const { sim, fleet } = game;
  if (fleet.active.id !== id) {
    const slot = fleet.parked.find((p) => p.car.id === id)!;
    sim.teleportTo(offset(slot, 0, -3.2));
    expect(fleet.trySwitch(keys)).toBe(true);
  }
  return game;
}

describe('I2 / I5: all 14 fast travel points resolve to usable, named-district poses on the 56-chunk world', () => {
  const cases = FAST_TRAVEL_POINTS.flatMap((p) =>
    CARS.map((car) => [p.id, p.district, car.id, p.seed, car.halfLength] as const),
  );
  const tracker = createZoneTracker(CAMPUS_ZONES, roadPolylinesFromMap(worldMap));

  it('registers all 14 fast travel points', () => {
    expect(FAST_TRAVEL_POINTS).toHaveLength(14);
  });

  it.each(cases)('%s in %s: within 25 m, clear, level, in district, and 2 s of throttle without contact', (_point, district, carId, seed, halfLength) => {
    const { sim, world, fleet } = gameIn(carId);
    expect(fleet.active.id).toBe(carId);
    expect(fleet.halfLength).toBe(halfLength);
    const pose = sim.findClearPose(seed, fleet.halfLength, 25)!;
    expect(pose).not.toBeNull();
    expect(Math.hypot(pose.x - seed.x, pose.z - seed.z)).toBeLessThanOrEqual(25);
    expect(world.isClear(pose.x, pose.z, 1.02, 0.15)).toBe(true);
    expect(heights.sample(pose.x, pose.z)!.grade).toBeLessThanOrEqual(0.15);
    tracker.reset(pose.x, pose.z, 0);
    expect(tracker.current).toBe(district);
    sim.teleportTo(pose);
    for (let i = 0; i < 120; i++) {
      sim.stepFixed(THROTTLE);
      expect(sim.currState.colliding, `contact ${sim.currState.lastBarrierId} at tick ${i}`).toBe(false);
    }
    expect(Math.hypot(sim.currState.x - pose.x, sim.currState.z - pose.z)).toBeGreaterThan(5);
  });
});
