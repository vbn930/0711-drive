import { describe, expect, it } from 'vitest';
import { SLOPE } from '../../src/contracts/drive.ts';
import { ROAD_SURFACE_LIFT } from '../../src/contracts/world.ts';
import { VEHICLE_CONFIG } from '../../src/sim/vehicle.ts';
import { createFlatHeightSampler, createRampHeightSampler, createStepHeightSampler } from '../helpers/fakeWorld.ts';
import { BRAKE, NEUTRAL, THROTTLE, run, setup, spawn, worldMap } from './setup.ts';

const deg = (r: number) => (r * 180) / Math.PI;
// Heading 0 drives +Z; the car's right is then -X. Far from any mapped road.
const openGround = { x: 0, z: 0, heading: 0 };

describe('terrain following', () => {
  it.each([0.1, -0.1, 0.25])('matches pitch on a %s grade along the heading', (slope) => {
    const { sim } = setup(createRampHeightSampler({ slopeZ: slope }), openGround);
    expect(Math.abs(deg(sim.currState.groundPitch - Math.atan(slope)))).toBeLessThan(0.5);
    expect(Math.abs(deg(sim.currState.groundRoll))).toBeLessThan(0.5);
  });

  it.each([0.1, -0.1])('matches roll on a %s side slope (positive = right side up)', (slope) => {
    // Height falls toward +X when slope is negative, which is the car's left.
    const { sim } = setup(createRampHeightSampler({ slopeX: slope }), openGround);
    expect(Math.abs(deg(sim.currState.groundRoll - Math.atan(-slope)))).toBeLessThan(0.5);
    expect(Math.abs(deg(sim.currState.groundPitch))).toBeLessThan(0.5);
  });

  it('keeps y on the drive surface while climbing and interpolates the ground pose', () => {
    const { sim } = setup(createRampHeightSampler({ slopeZ: 0.2 }), openGround);
    for (let i = 0; i < 240; i++) {
      sim.stepFixed(THROTTLE);
      expect(Math.abs(sim.currState.y - 0.2 * sim.currState.z)).toBeLessThanOrEqual(0.08 + 1e-9);
    }
    expect(sim.currState.y).toBeGreaterThan(2);
    const mid = sim.getInterpolatedState(0.5);
    expect(mid.y).toBeCloseTo((sim.prevState.y + sim.currState.y) / 2, 9);
    expect(mid.groundPitch).toBeCloseTo((sim.prevState.groundPitch + sim.currState.groundPitch) / 2, 9);
  });

  it('lifts the car onto road surfaces only', () => {
    const [x, z] = worldMap.loop.points[20];
    expect(setup(createFlatHeightSampler(), { x, z, heading: 0 }).sim.currState.y).toBeCloseTo(ROAD_SURFACE_LIFT, 3);
    expect(setup(createFlatHeightSampler(), openGround).sim.currState.y).toBe(0);
  });

  it('turns a 0.15 m curb into a short ramp the car drives straight over', () => {
    const { sim } = setup(createStepHeightSampler({ stepHeight: 0.15, stepAt: 10 }), openGround);
    let jump = 0;
    for (let i = 0; i < 240; i++) {
      const y = sim.currState.y;
      sim.stepFixed(THROTTLE);
      jump = Math.max(jump, Math.abs(sim.currState.y - y));
      expect(sim.currState.colliding).toBe(false);
    }
    expect(sim.currState.z).toBeGreaterThan(20);
    expect(sim.currState.y).toBeCloseTo(0.15, 2);
    expect(jump).toBeLessThan(0.1);
  });
});

describe('slope driving', () => {
  const speedAfter = (slopeZ: number) => {
    const { sim } = setup(createRampHeightSampler({ slopeZ }), openGround);
    run(sim, THROTTLE, 120);
    return sim.currState.vLong;
  };

  it('accelerates slower uphill and faster downhill', () => {
    const [up, flat, down] = [speedAfter(0.1), speedAfter(0), speedAfter(-0.1)];
    expect(up).toBeLessThan(flat - 0.5);
    expect(down).toBeGreaterThan(flat + 0.5);
  });

  it.each([0.1, -0.1])('keeps the 55 km/h cap on a %s grade', (slopeZ) => {
    const { sim } = setup(createRampHeightSampler({ slopeZ }), openGround);
    for (let i = 0; i < 900; i++) {
      sim.stepFixed(THROTTLE);
      expect(sim.currState.vLong).toBeLessThanOrEqual(VEHICLE_CONFIG.maxForwardSpeed + 1e-9);
    }
    expect(sim.currState.speedKmh).toBeGreaterThan(40);
  });

  it.each([0.1, -0.1, 0.4])('does not creep at rest on a %s grade', (slopeZ) => {
    const { sim } = setup(createRampHeightSampler({ slopeZ }), openGround);
    run(sim, NEUTRAL, 600);
    expect(sim.currState.z).toBe(0);
    expect(sim.currState.vLong).toBe(0);
  });

  it('coasts to a hold instead of rolling back after climbing', () => {
    const { sim } = setup(createRampHeightSampler({ slopeZ: 0.2 }), openGround);
    run(sim, THROTTLE, 120);
    run(sim, NEUTRAL, 600);
    const held = sim.currState.z;
    run(sim, NEUTRAL, 120);
    expect(sim.currState.z).toBe(held);
    expect(sim.currState.vLong).toBeLessThan(SLOPE.restHoldSpeed);
  });

  it.each([0.1, -0.1, 0.5, -0.5])('brakes to a stop, reverses, then pulls away again on a %s grade', (slopeZ) => {
    const { sim } = setup(createRampHeightSampler({ slopeZ }), openGround);
    run(sim, THROTTLE, 120);
    expect(sim.currState.vLong).toBeGreaterThan(2);
    run(sim, BRAKE, 180);
    expect(sim.currState.gear).toBe('R');
    run(sim, THROTTLE, 120);
    expect(sim.currState.gear).toBe('D');
    expect(sim.currState.vLong).toBeGreaterThan(1);
  });

  it('climbs a 0.5 grade from a standstill', () => {
    const { sim } = setup(createRampHeightSampler({ slopeZ: 0.5 }), openGround);
    run(sim, THROTTLE, 180);
    expect(sim.currState.z).toBeGreaterThan(8);
    expect(sim.currState.colliding).toBe(false);
  });
});

describe('off-road freedom (no curb, branch closure or gate walls)', () => {
  it('drives from the spawn pull-off across road, verge and lawn without a boundary', () => {
    const { sim, roads } = setup(createFlatHeightSampler(), spawn);
    let sawRoad = false;
    let sawGrass = false;
    // Turn across the road and keep going. v0.1 would stop at the curb.
    // 660 ticks (11 s) covers the same off-road distance at v0.3's 47.5 km/h terrain cruise speed.
    for (let i = 0; i < 660; i++) {
      sim.stepFixed({ ...THROTTLE, steerLeft: i < 45 });
      expect(sim.currState.colliding).toBe(false);
      if (roads.isOnRoad(sim.currState.x, sim.currState.z)) sawRoad = true;
      else sawGrass = true;
    }
    expect(sawRoad && sawGrass).toBe(true);
    expect(Math.hypot(sim.currState.x - spawn.x, sim.currState.z - spawn.z)).toBeGreaterThan(60);
    expect(sim.currState.roadName).toBe('Campus Vaihingen');
    expect(sim.currState.speedKmh).toBeGreaterThanOrEqual(45);
    expect(sim.currState.speedKmh).toBeLessThanOrEqual(48.5);
  });

  it('crosses every v0.1 gate and branch closure from both sides without a jump', () => {
    for (const closure of worldMap.branchClosures) {
      for (const side of [1, -1]) {
        const [nx, nz] = closure.normal;
        const start = {
          x: closure.position[0] + nx * 8 * side,
          z: closure.position[1] + nz * 8 * side,
          heading: Math.atan2(-nx * side, -nz * side),
        };
        const { sim } = setup(createFlatHeightSampler(), start);
        sim.currState.vLong = 8;
        for (let i = 0; i < 120; i++) {
          sim.stepFixed(THROTTLE);
          expect(sim.currState.colliding).toBe(false);
          expect(Math.hypot(sim.currState.x - sim.prevState.x, sim.currState.z - sim.prevState.z)).toBeLessThan(0.3);
        }
        const crossed = ((sim.currState.x - closure.position[0]) * nx + (sim.currState.z - closure.position[1]) * nz) * side;
        expect(crossed).toBeLessThan(-4);
      }
    }
  });

  it('names the road on or near tarmac and the campus far from it', () => {
    const { roads } = setup();
    const [x, z] = worldMap.loop.points[20];
    expect(roads.describe(x, z).roadName).not.toBe('Campus Vaihingen');
    expect(roads.describe(0, 0).roadName).toBe('Campus Vaihingen');
    expect(roads.isOnRoad(0, 0)).toBe(false);
  });
});
