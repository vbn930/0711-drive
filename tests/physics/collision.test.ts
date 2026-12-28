import { describe, expect, it } from 'vitest';
import { createCollisionWorld } from '../../src/physics/index.ts';
import type { GameSimulation } from '../../src/sim/simulation.ts';
import { VEHICLE_CONFIG } from '../../src/sim/vehicle.ts';
import { createFlatHeightSampler, createRampHeightSampler, createStepHeightSampler } from '../helpers/fakeWorld.ts';
import { BRAKE, NEUTRAL, THROTTLE, penetration, run, setup, wall } from './setup.ts';

const rad = (d: number) => (d * Math.PI) / 180;
const origin = { x: 0, z: 0, heading: 0 };
const MAX = VEHICLE_CONFIG.maxForwardSpeed;

function finite(sim: GameSimulation) {
  const s = sim.currState;
  expect([s.x, s.z, s.heading, s.vLong, s.vLat, s.y].every(Number.isFinite)).toBe(true);
}

describe('building walls', () => {
  it.each([90, 45, 5])('blocks a 55 km/h impact at %s degrees without penetration or tunnelling', (angle) => {
    const barrier = wall(-200, 12, 200, 12, 'DEBW_test');
    // 90 degrees = head on (heading 0), 5 degrees = nearly parallel to the wall.
    const start = { x: 0, z: angle === 5 ? 9.5 : 0, heading: rad(90 - angle) };
    const { sim, world } = setup(createFlatHeightSampler(), start);
    world.add([barrier]);
    sim.currState.vLong = MAX;
    let hit = false;
    for (let i = 0; i < 180; i++) {
      sim.stepFixed(THROTTLE);
      finite(sim);
      expect(penetration(sim.currState, barrier)).toBeLessThanOrEqual(0.05);
      expect(sim.currState.z).toBeLessThan(12);
      hit ||= sim.currState.lastBarrierId === 'building:DEBW_test';
    }
    expect(hit).toBe(true);
    const stopped = { ...sim.currState };
    run(sim, BRAKE, 180);
    expect(sim.currState.vLong).toBeLessThan(0);
    expect(sim.currState.z).toBeLessThan(stopped.z - 0.5);
    expect(Math.hypot(sim.currState.x - stopped.x, sim.currState.z - stopped.z)).toBeGreaterThan(2);
  });

  it('keeps at least 45 km/h while grazing a long wall under throttle on road (v0.1: 21 km/h)', () => {
    const barrier = wall(1.05, -20, 1.05, 400);
    const pavedRoads = {
      surfaceAt: () => 'road' as const,
      isOnRoad: () => true,
      describe: () => ({ roadName: 'Universitätsstraße', nearestLandmark: null }),
    };
    // Heading +0.5 degrees turns toward +X, into the wall.
    const { sim, world } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: rad(0.5) }, pavedRoads);
    world.add([barrier]);
    sim.currState.vLong = MAX;
    let touched = false;
    for (let i = 0; i < 60; i++) {
      sim.stepFixed(THROTTLE);
      touched ||= sim.currState.colliding;
      expect(penetration(sim.currState, barrier)).toBeLessThanOrEqual(0.05);
    }
    expect(touched).toBe(true);
    expect(sim.currState.speedKmh).toBeGreaterThanOrEqual(45);
  });

  it('slides cleanly while grazing a long wall under throttle on off-road terrain at the v0.3 off-road cruise speed', () => {
    const barrier = wall(1.05, -20, 1.05, 400);
    const { sim, world } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: rad(0.5) });
    world.add([barrier]);
    sim.currState.vLong = 47.5 / 3.6;
    let touched = false;
    for (let i = 0; i < 60; i++) {
      sim.stepFixed(THROTTLE);
      touched ||= sim.currState.colliding;
      expect(penetration(sim.currState, barrier)).toBeLessThanOrEqual(0.05);
    }
    expect(touched).toBe(true);
    expect(sim.currState.speedKmh).toBeGreaterThanOrEqual(38);
  });

  it('stays outside an inside corner and can reverse out of it', () => {
    const walls = [wall(-30, 8, 3, 8, 'north'), wall(3, -30, 3, 8, 'east')];
    const { sim, world } = setup(createFlatHeightSampler(), { x: 0, z: 0, heading: rad(25) });
    world.add(walls);
    for (let i = 0; i < 300; i++) {
      sim.stepFixed({ ...THROTTLE, steerLeft: i % 90 < 45, steerRight: i % 90 >= 45 });
      finite(sim);
      for (const w of walls) expect(penetration(sim.currState, w)).toBeLessThanOrEqual(0.05);
    }
    const stuck = { ...sim.currState };
    run(sim, BRAKE, 180);
    expect(Math.hypot(sim.currState.x - stuck.x, sim.currState.z - stuck.z)).toBeGreaterThan(2);
  });

  it('pushes a circle back to its own side even when one move jumps the wall', () => {
    const world = createCollisionWorld(createFlatHeightSampler());
    world.add([wall(-5, 2, 5, 2)]);
    const contact = world.resolveCircle(0, 0, 0, 6, 1.02)!;
    expect(contact.z).toBeCloseTo(2 - 1.02, 6);
    expect(contact.normalZ).toBeCloseTo(-1, 6);
    expect(world.resolveCircle(0, 0, 0, 0.5, 1.02)).toBeNull();
  });
});

describe('trees and props', () => {
  it('stops at a tree trunk and lets the car drive off', () => {
    const { sim, world } = setup(createFlatHeightSampler(), origin);
    world.add([{ shape: 'circle', kind: 'tree', sourceId: 'n1', x: 0, z: 15, radius: 0.35 }]);
    sim.currState.vLong = MAX;
    run(sim, THROTTLE, 90);
    expect(sim.currState.lastBarrierId).toBe('tree:n1');
    expect(sim.currState.z).toBeLessThanOrEqual(15 - 0.35 - 1.02 - 1.13 + 0.05);
    run(sim, BRAKE, 180);
    expect(sim.currState.vLong).toBeLessThan(-1);
  });

  it('glances off a trunk hit off centre', () => {
    const { sim, world } = setup(createFlatHeightSampler(), origin);
    world.add([{ shape: 'circle', kind: 'tree', sourceId: 'n2', x: 1.1, z: 15, radius: 0.35 }]);
    sim.currState.vLong = 10;
    run(sim, THROTTLE, 180);
    expect(sim.currState.z).toBeGreaterThan(25);
    expect(sim.currState.x).toBeLessThan(-0.1);
  });
});

describe('perimeter and cliffs', () => {
  it('holds the car inside the tiles and lets it slide along the edge', () => {
    const bounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 20 };
    const { sim } = setup(createFlatHeightSampler({ bounds }), { x: 0, z: 0, heading: rad(60) });
    sim.currState.vLong = MAX;
    for (let i = 0; i < 180; i++) {
      sim.stepFixed(THROTTLE);
      expect(sim.currState.z).toBeLessThanOrEqual(20 - 2);
    }
    expect(sim.currState.lastBarrierId).toBe('perimeter');
    expect(sim.currState.x).toBeGreaterThan(25);
  });

  it.each([
    ['a 2 m step up', 2],
    ['a 2 m drop', -2],
  ])('blocks %s', (_label, stepHeight) => {
    const { sim } = setup(createStepHeightSampler({ stepHeight, stepAt: 15 }), origin);
    sim.currState.vLong = MAX;
    run(sim, THROTTLE, 180);
    expect(sim.currState.lastBarrierId).toBe('cliff');
    expect(sim.currState.z).toBeLessThan(15);
    run(sim, BRAKE, 180);
    expect(sim.currState.vLong).toBeLessThan(-1);
  });

  it('blocks a grade above 0.7 but allows reversing down it', () => {
    const { sim } = setup(createRampHeightSampler({ slopeZ: 0.85 }), origin);
    run(sim, THROTTLE, 120);
    expect(sim.currState.z).toBeLessThan(0.1);
    run(sim, BRAKE, 120);
    expect(sim.currState.z).toBeLessThan(-2);
  });

  it('slides along a cliff met at an angle', () => {
    const { sim } = setup(createStepHeightSampler({ stepHeight: 3, stepAt: 10 }), { x: 0, z: 0, heading: rad(60) });
    sim.currState.vLong = 10;
    run(sim, THROTTLE, 180);
    expect(sim.currState.z).toBeLessThan(10);
    expect(sim.currState.x).toBeGreaterThan(15);
  });

  it('does not treat the roads\' steepest grade as a cliff', () => {
    const { sim } = setup(createRampHeightSampler({ slopeZ: 0.059 }), origin);
    for (let i = 0; i < 300; i++) {
      sim.stepFixed(THROTTLE);
      expect(sim.currState.colliding).toBe(false);
    }
  });
});

describe('clear-space queries', () => {
  it('rejects building interiors except inside the pass-through corridor', () => {
    const world = createCollisionWorld(createFlatHeightSampler());
    const rings = [[0, 0, 40, 0, 40, 40, 0, 40], [30, 30, 36, 30, 36, 36, 30, 36]];
    world.addFootprints([{ id: 'pwr45', rings, corridor: { centerline: [[-5, 10], [45, 10]], halfWidthM: 5 } }]);
    expect(world.isClear(20, 25, 1)).toBe(false);
    expect(world.isClear(20, 12, 1)).toBe(true);
    expect(world.isClear(33, 33, 1)).toBe(true); // courtyard hole
    expect(world.isClear(50, 25, 1)).toBe(true);
  });

  it('honours radius, grade and tile edges', () => {
    const world = createCollisionWorld(createRampHeightSampler({ slopeZ: 0.2, bounds: { minX: 0, maxX: 50, minZ: 0, maxZ: 50 } }));
    world.add([wall(10, 0, 10, 50)]);
    expect(world.isClear(12, 25, 1.5)).toBe(true);
    expect(world.isClear(11, 25, 1.5)).toBe(false);
    expect(world.isClear(25, 25, 1, 0.15)).toBe(false);
    expect(world.isClear(2.5, 25, 1)).toBe(false);
  });

  it('keeps a neutral car against a wall perfectly still', () => {
    const { sim, world } = setup(createFlatHeightSampler(), origin);
    world.add([wall(-5, 2.15, 5, 2.15)]);
    run(sim, NEUTRAL, 120);
    expect(sim.currState.x).toBe(0);
    expect(sim.currState.z).toBe(0);
  });
});
