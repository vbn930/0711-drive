import { describe, expect, it } from 'vitest';
import type { Pose2D } from '../../src/contracts/drive.ts';
import type { CollisionWorld } from '../../src/contracts/world.ts';
import { offset, overlaps, type Fleet } from '../../src/fleet/fleet.ts';
import { createClearPoseFinder, isPoseClear } from '../../src/physics/index.ts';
import { createFlatHeightSampler, createRampHeightSampler } from '../helpers/fakeWorld.ts';
import { BRAKE, NEUTRAL, THROTTLE, keys, run, setup, setupFleet, spawn, wall } from './setup.ts';

const slope = () => createRampHeightSampler({ slopeX: 0.08, slopeZ: -0.06, baseY: 4 });
const groundY = (x: number, z: number) => 4 + 0.08 * x - 0.06 * z;

function expectFree(world: CollisionWorld, fleet: Fleet, pose: Pose2D) {
  expect(isPoseClear(world, pose, fleet.halfLength, { radius: 1 })).toBe(true);
  expect(fleet.parkedHit(pose)).toBeNull();
}

describe('teleport (fast travel)', () => {
  it('grounds the car on the terrain, at rest, with a camera snap', () => {
    const { sim } = setup(slope());
    run(sim, THROTTLE, 120);
    sim.cameraSnapRequested = false;
    sim.teleportTo({ x: 120, z: -300, heading: 1.2 });
    expect(sim.currState).toMatchObject({ x: 120, z: -300, heading: 1.2, vLong: 0, vLat: 0, steerAngle: 0, gear: 'N' });
    expect(sim.currState.y).toBeCloseTo(groundY(120, -300), 1);
    expect(sim.currState.groundPitch).not.toBe(0);
    expect(sim.prevState).toEqual(sim.currState);
    expect(sim.cameraSnapRequested).toBe(true);
    // R afterwards stays at the destination instead of jumping back.
    run(sim, NEUTRAL, 10);
    expect(sim.reset()).toMatchObject({ x: 120, z: -300 });
  });

  it('finds a clear pose away from buildings, trees and parked cars', () => {
    const { sim, fleet, world } = setupFleet();
    const seed = { ...fleet.parked[0] };
    const house = [[-10, -10], [10, -10], [10, 10], [-10, 10]].map(([x, z]) => [seed.x + 30 + x, seed.z + z]);
    world.add(house.map(([x, z], i) => wall(x, z, ...(house[(i + 1) % 4] as [number, number]))));
    world.addFootprints([{ id: 'house', rings: [house.flat()] }]);
    for (const target of [seed, { x: seed.x + 30, z: seed.z, heading: 0 }]) {
      const pose = sim.findClearPose(target, fleet.halfLength)!;
      expect(pose).not.toBeNull();
      expectFree(world, fleet, pose);
      expect(Math.hypot(pose.x - target.x, pose.z - target.z)).toBeLessThan(25);
      // Two seconds of throttle from the arrival pose touches nothing.
      sim.teleportTo(pose);
      for (let i = 0; i < 120; i++) {
        sim.stepFixed(THROTTLE);
        expect(sim.currState.colliding).toBe(false);
      }
    }
  });

  it('returns the seed unchanged when it is already clear, and null when nothing is', () => {
    const { world } = setup();
    expect(createClearPoseFinder(world)({ x: 5, z: 5, heading: 0.4 }, 2.15)).toEqual({ x: 5, z: 5, heading: 0.4 });
    const tiny = setup(createFlatHeightSampler({ bounds: { minX: -3, maxX: 3, minZ: -3, maxZ: 3 } }));
    expect(createClearPoseFinder(tiny.world)({ x: 0, z: 0, heading: 0 }, 2.15, 10)).toBeNull();
  });

  it('rejects a runout that would clip a wall end hidden between two body discs', () => {
    const { world } = setup();
    world.add([wall(0.95, 0.565, 3, 0.565)]);
    const pose = { x: 0, z: 0, heading: 0 };
    expect(isPoseClear(world, pose, 2.15)).toBe(true);
    expect(isPoseClear(world, pose, 2.15, { runoutM: 4 })).toBe(false);
  });
});

describe('R recovery on sloped terrain', () => {
  it('records a save off-road and restores it', () => {
    const { sim } = setup(slope());
    run(sim, THROTTLE, 120);
    const saved = { ...sim.lastSafePose.current! };
    expect(saved.z).toBeGreaterThan(5);
    sim.currState.x += 40;
    expect(sim.reset()).toEqual(saved);
    expect(sim.currState.y).toBeCloseTo(groundY(saved.x, saved.z), 1);
    expect(sim.currState.vLong).toBe(0);
  });

  it('backs away from a wall impact without turning the car', () => {
    const { sim, world } = setup(slope());
    world.add([wall(-30, 40, 30, 40)]);
    run(sim, THROTTLE, 300);
    expect(sim.currState.lastBarrierId).toBe('building:wall');
    const pose = sim.reset();
    expect(Math.cos(pose.heading)).toBeCloseTo(1, 6);
    expect(pose.z).toBeLessThan(40 - 4);
    expect(pose.z).toBeGreaterThan(20);
    run(sim, THROTTLE, 30);
    expect(sim.currState.colliding).toBe(false);
  });

  it('recovers nearby, on the same side of the wall, when there is no save', () => {
    const { sim, world } = setup(slope());
    world.add([wall(-60, 6, 60, 6)]);
    run(sim, THROTTLE, 120);
    sim.lastSafePose.current = null;
    const stuck = { ...sim.currState };
    const pose = sim.reset();
    expect(isPoseClear(world, pose, 2.15)).toBe(true);
    expect(pose.z).toBeLessThan(6);
    expect(Math.hypot(pose.x - stuck.x, pose.z - stuck.z)).toBeLessThan(15);
  });

  it('never restores onto a parked car or a collider, with or without forcing spawn', () => {
    const { sim, fleet, world } = setupFleet(slope());
    expect(fleet.trySwitch(keys)).toBe(true); // the starter now occupies spawn
    for (const [saved, force] of [[spawn, false], [spawn, true], [null, false], [{ ...fleet.parked[1] }, false]] as const) {
      sim.lastSafePose.current = saved;
      const pose = fleet.reset(force);
      expectFree(world, fleet, pose);
      expect(sim.currState.y).toBeCloseTo(groundY(pose.x, pose.z), 1);
      expect(sim.getInterpolatedState(0)).toEqual(sim.currState);
    }
    expect(fleet.parked).toHaveLength(4);
    expect(fleet.active.id).toBe('ember');
  });

  it('backs off from a parked bumper with room to pull away', () => {
    const { sim, fleet, world } = setupFleet(slope());
    const target = fleet.parked[0];
    sim.teleportTo(offset(target, -9, 0));
    sim.lastSafePose.current = null;
    run(sim, THROTTLE, 180);
    expect(sim.currState.lastBarrierId).toBe('parked:' + target.car.id);
    const pose = fleet.reset();
    expectFree(world, fleet, pose);
    expect(fleet.parkedHit(offset(pose, 2, 0))).toBeNull();
    expect(Math.hypot(pose.x - target.x, pose.z - target.z)).toBeLessThan(20);
  });
});

describe('fleet grounding and E switching', () => {
  it('grounds every parked car on the terrain', () => {
    const { fleet } = setupFleet(slope());
    for (const p of fleet.parked) {
      const ground = fleet.groundAt(p);
      expect(Math.abs(ground.y - groundY(p.x, p.z))).toBeLessThan(0.07);
      expect(Math.abs(ground.groundPitch) + Math.abs(ground.groundRoll)).toBeGreaterThan(0.01);
    }
  });

  it('leaves a car on a sloped lawn against a wall and takes it back exactly there', () => {
    const { sim, fleet, world } = setupFleet(slope());
    const coupe = fleet.parked[0];
    // Nose against a wall, side by side with the coupe: valid physics, v0.1 would reject it.
    const left = offset(coupe, 0, 2.6);
    const nose = offset(left, fleet.halfLength, 0);
    const across = [offset(nose, 0, -0.9), offset(nose, 0, 1.5)];
    world.add([wall(across[0].x, across[0].z, across[1].x, across[1].z)]);
    sim.teleportTo(left);
    run(sim, NEUTRAL, 60);
    expect(fleet.trySwitch(keys)).toBe(true);
    expect(fleet.active).toBe(coupe.car);
    expectFree(world, fleet, sim.currState);
    expect(fleet.prompt()).not.toBeNull();
    expect(fleet.trySwitch(keys)).toBe(true);
    expect(sim.currState).toMatchObject({ x: left.x, z: left.z, heading: left.heading, vLong: 0 });
    expect(sim.currState.y).toBeCloseTo(groundY(left.x, left.z), 1);
    expect(fleet.active.id).toBe('cobalt');
  });

  it('switches back after driving away and returning on a slope', () => {
    const { sim, fleet } = setupFleet(slope());
    expect(fleet.trySwitch(keys)).toBe(true);
    run(sim, THROTTLE, 45);
    run(sim, BRAKE, 40);
    run(sim, NEUTRAL, 120);
    expect(sim.currState.vLong).toBe(0);
    const away = { ...sim.currState };
    const cobalt = fleet.parked.find((p) => p.car.id === 'cobalt')!;
    sim.teleportTo(offset(cobalt, 0, 2.6));
    expect(fleet.trySwitch(keys)).toBe(true);
    expect(fleet.active.id).toBe('cobalt');
    expect(away.x).not.toBe(spawn.x);
  });

  it('will not reach through a wall', () => {
    const { sim, fleet, world } = setupFleet();
    const p = fleet.parked[0];
    const side = offset(p, 0, 4);
    sim.teleportTo(side);
    expect(fleet.target()).not.toBeNull();
    const a = offset(p, -3, 2);
    const b = offset(p, 3, 2);
    world.add([wall(a.x, a.z, b.x, b.z)]);
    expect(fleet.target()).toBeNull();
  });

  it('moves a parked slot that a collider occupies', () => {
    const blockedSlot = setupFleet().fleet.parked[0];
    const trunk = { shape: 'circle' as const, kind: 'tree' as const, sourceId: 't', x: blockedSlot.x, z: blockedSlot.z, radius: 0.35 };
    const { fleet, world, sim } = setupFleet(createFlatHeightSampler(), [trunk]);
    const moved = fleet.parked[0];
    expect(Math.hypot(moved.x - trunk.x, moved.z - trunk.z)).toBeGreaterThan(1);
    expect(isPoseClear(world, moved, moved.car.halfLength)).toBe(true);
    for (const p of fleet.parked) {
      expect(overlaps(sim.currState, fleet.active, p)).toBe(false);
      for (const q of fleet.parked) if (p !== q) expect(overlaps(p, p.car, q)).toBe(false);
    }
  });

  it('stops at a parked car without penetrating it', () => {
    const { sim, fleet } = setupFleet(slope());
    const p = fleet.parked[0];
    sim.teleportTo(offset(p, -8, 0));
    sim.currState.vLong = 10;
    run(sim, THROTTLE, 90);
    expect(sim.currState.lastBarrierId).toBe('parked:' + p.car.id);
    expect(fleet.parkedHit(sim.currState)).toBeNull();
  });
});
