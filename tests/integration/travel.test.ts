import { describe, expect, it } from 'vitest';
import { CAMERA } from '../../src/camera/cameraController.ts';
import type { SegmentCollider } from '../../src/contracts/world.ts';
import { CAMPUS_ZONES } from '../../src/explore/districts.ts';
import { createZoneTracker } from '../../src/explore/districtTracker.ts';
import { FAST_TRAVEL_POINTS } from '../../src/explore/fastTravel.ts';
import { roadPolylinesFromMap } from '../../src/explore/roads.ts';
import { offset } from '../../src/fleet/fleet.ts';
import { createGame, heights, keys, parsed, THROTTLE, worldMap } from './realWorld.ts';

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

  it('G4: keeps every arrival chase-camera ray clear of buildings, lands pfaffenwald on a track/road, and frames HLRS cleanly', () => {
    const buildingSegments = parsed.colliders.filter(
      (c): c is SegmentCollider => c.shape === 'segment' && c.kind === 'building',
    );
    const pointInRing = (ring: number[], x: number, z: number): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
        if (
          ring[i + 1] > z !== ring[j + 1] > z &&
          x < ring[i] + ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1])
        ) {
          inside = !inside;
        }
      }
      return inside;
    };
    const pointInBuildingFootprint = (x: number, z: number): string | null => {
      for (const fp of parsed.footprints) {
        if (fp.rings.length === 0) continue;
        if (!pointInRing(fp.rings[0], x, z)) continue;
        let inHole = false;
        for (let r = 1; r < fp.rings.length; r++) {
          if (pointInRing(fp.rings[r], x, z)) {
            inHole = true;
            break;
          }
        }
        if (!inHole) return fp.id;
      }
      return null;
    };
    const rayFirstBuildingHit = (
      ox: number,
      oz: number,
      dx: number,
      dz: number,
      maxDist: number,
    ): { dist: number; id: string } | null => {
      let bestDist = Infinity;
      let bestId: string | null = null;
      for (const s of buildingSegments) {
        const sx = s.bx - s.ax;
        const sz = s.bz - s.az;
        const denom = dx * sz - dz * sx;
        if (Math.abs(denom) < 1e-10) continue;
        const qpx = s.ax - ox;
        const qpz = s.az - oz;
        const t = (qpx * sz - qpz * sx) / denom;
        const u = (qpx * dz - qpz * dx) / denom;
        if (t >= 0 && t <= maxDist && u >= 0 && u <= 1 && t < bestDist) {
          bestDist = t;
          bestId = s.sourceId;
        }
      }
      return bestId !== null ? { dist: bestDist, id: bestId } : null;
    };

    for (const car of CARS) {
      const { sim, roads } = gameIn(car.id);
      for (const point of FAST_TRAVEL_POINTS) {
        const pose = sim.findClearPose(point.seed, car.halfLength, 25)!;
        expect(pose, `${point.id} (${car.id})`).not.toBeNull();
        const fx = Math.sin(pose.heading);
        const fz = Math.cos(pose.heading);

        // Chase-camera ray from car pivot to CAMERA.chaseBack behind the car must not cross any building wall
        const backHit = rayFirstBuildingHit(pose.x, pose.z, -fx, -fz, CAMERA.chaseBack);
        expect(
          backHit,
          `${point.id} (${car.id}) chase-camera ray crosses ${backHit?.id} at ${backHit?.dist.toFixed(2)} m`,
        ).toBeNull();

        // Also check sampled points along the chase-camera ray against building footprints
        for (let d = 0.5; d <= CAMERA.chaseBack; d += 0.5) {
          const hitId = pointInBuildingFootprint(pose.x - fx * d, pose.z - fz * d);
          expect(hitId, `${point.id} (${car.id}) chase ray inside ${hitId} at ${d} m`).toBeNull();
        }

        if (point.id === 'pfaffenwald') {
          const surface = roads.surfaceAt?.(pose.x, pose.z);
          expect(['gravel', 'road']).toContain(surface);
        }
        if (point.id === 'hlrs') {
          // HLRS building should sit at a comfortable viewing distance (not a close blank wall < 20 m)
          const fwdHit = rayFirstBuildingHit(pose.x, pose.z, fx, fz, 60);
          expect(fwdHit, 'HLRS should be visible ahead').not.toBeNull();
          expect(fwdHit!.id).toBe('DEBW_5221000QWZ6');
          expect(fwdHit!.dist).toBeGreaterThanOrEqual(20);
        }
      }
    }
  });
});
