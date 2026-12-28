/**
 * The Allmandring gate on real terrain. These replace the v0.1 half-space gate tests
 * (drive-regression/allmandring): off-road the gate is a finite solid beam that
 * blocks the road and can be driven around.
 */
import { describe, expect, it } from 'vitest';
import type { SegmentCollider } from '../../src/contracts/world.ts';
import { BODY_DISC_RADIUS } from '../../src/contracts/drive.ts';
import { KeyboardInputManager } from '../../src/sim/input.ts';
import { normalizeAngle, type VehiclePose } from '../../src/sim/vehicle.ts';
import { penetration } from '../physics/setup.ts';
import { course, pursue } from './driving.ts';
import { createGame, props, THROTTLE, worldMap } from './realWorld.ts';

const gateData = worldMap.spur.gate;
const [gx, gz] = gateData.position;
const [nx, nz] = gateData.normal; // Points from the gate back toward the junction.
const beam = props.colliders.find((c) => c.sourceId === 'gate:allmandring_gate') as SegmentCollider;
const halfWidth = Math.hypot(beam.bx - beam.ax, beam.bz - beam.az) / 2;

/** Signed distance of the car centre in front of the gate plane, and along the beam. */
const ahead = (p: VehiclePose) => (p.x - gx) * nx + (p.z - gz) * nz;
const lateral = (p: VehiclePose) => (p.z - gz) * nx - (p.x - gx) * nz;

/** Drives the real spur from its junction into the gate at full throttle. */
function hitGate(angled: boolean) {
  const spur = course(createGame().roads.network, 'spur');
  const game = createGame(spur.at(0));
  const { sim } = game;
  while (!sim.currState.colliding && sim.simTime < 25) {
    const car = sim.currState;
    const input = pursue(car, spur.at(spur.project(car).station + 7), Infinity);
    // Steer left over the last metres for a glancing hit.
    if (angled && ahead(car) < 8) Object.assign(input, { steerLeft: true, steerRight: false });
    sim.stepFixed(input);
    expect(penetration(sim.currState, beam)).toBeLessThan(0.05);
  }
  return { ...game, spur };
}

function keyboard(game: ReturnType<typeof hitGate>) {
  const keys = new KeyboardInputManager({
    onReset: () => game.fleet.reset(),
    onTogglePause: () => game.sim.pause(),
  });
  const press = (code: string, repeat = false) =>
    keys.handleKeyDown({ code, repeat, target: null, preventDefault() {} });
  return { keys, press };
}

describe('Allmandring gate', () => {
  it('is one finite beam across the spur, at the mapped node', () => {
    expect(beam).toBeDefined();
    expect(halfWidth * 2).toBeCloseTo(9, 5);
    expect(props.colliders.filter((c) => c.sourceId.startsWith('gate:'))).toHaveLength(1);
  });

  it.each(['straight', 'angled'])('stops a full-speed %s hit without penetration and lets the car back out', (approach) => {
    const angled = approach === 'angled';
    const game = hitGate(angled);
    const { sim } = game;
    expect(sim.currState.lastBarrierId).toBe('prop:gate:allmandring_gate');
    expect(sim.prevState.speedKmh).toBeGreaterThan(45);
    const impactAngle = Math.abs(normalizeAngle(sim.prevState.heading - Math.atan2(-nx, -nz))) * 180 / Math.PI;
    if (angled) expect(impactAngle).toBeGreaterThan(8);
    expect(ahead(sim.currState)).toBeGreaterThan(BODY_DISC_RADIUS);

    const { keys, press } = keyboard(game);
    press('KeyW');
    if (angled) press('KeyA');
    for (let tick = 0; tick < 30; tick++) {
      sim.stepFixed(keys.getControlState());
      expect(penetration(sim.currState, beam)).toBeLessThan(0.05);
      // Never through the beam; a car may only pass around its end.
      if (Math.abs(lateral(sim.currState)) < halfWidth) expect(ahead(sim.currState)).toBeGreaterThan(0);
    }

    keys.handleKeyUp({ code: 'KeyW' });
    keys.handleKeyUp({ code: 'KeyA' });
    press('KeyS');
    const from = ahead(sim.currState);
    for (let tick = 0; tick < 150; tick++) sim.stepFixed(keys.getControlState());
    expect(ahead(sim.currState) - from).toBeGreaterThan(5);
    expect(sim.currState.vLong).toBeLessThan(0);
  });

  it.each(['straight', 'angled'])('R after a %s gate hit restores a pose with room to pull away', (approach) => {
    const game = hitGate(approach === 'angled');
    const { sim, fleet } = game;
    expect(sim.currState.lastBarrierId).toBe('prop:gate:allmandring_gate');
    const { keys, press } = keyboard(game);
    press('KeyW');
    press('KeyA');
    sim.cameraSnapRequested = false;
    press('KeyR');
    expect(sim.currState).toMatchObject({ vLong: 0, vLat: 0, speedKmh: 0, steerAngle: 0, colliding: false });
    expect(sim.prevState).toEqual(sim.currState);
    expect(sim.cameraSnapRequested).toBe(true);
    expect(fleet.active.id).toBe('cobalt');
    expect(fleet.parkedHit(sim.currState)).toBeNull();
    press('KeyW', true);
    expect(keys.getControlState().throttle).toBe(false);

    const restored = { x: sim.currState.x, z: sim.currState.z };
    console.info(`Gate reset (${approach}): restored ${ahead(sim.currState).toFixed(2)} m in front of the beam`);
    for (let tick = 0; tick < 60; tick++) {
      sim.stepFixed(THROTTLE);
      expect(sim.currState.colliding).toBe(false);
    }
    expect(Math.hypot(sim.currState.x - restored.x, sim.currState.z - restored.z)).toBeGreaterThan(2);
  });

  it('can be driven around off the road', () => {
    const clean: number[] = [];
    for (const side of [-1, 1]) {
      const at = (along: number, across: number): VehiclePose =>
        ({ x: gx + nx * along - nz * across, z: gz + nz * along + nx * across, heading: Math.atan2(-nx, -nz) });
      const waypoints = [at(5, side * 8), at(-4, side * 8), at(-12, 0)];
      const { sim } = createGame(at(14, 0));
      let touched = false;
      for (let tick = 0; tick < 1800 && waypoints.length; tick++) {
        sim.stepFixed(pursue(sim.currState, waypoints[0], 4));
        touched ||= sim.currState.colliding;
        if (Math.hypot(sim.currState.x - waypoints[0].x, sim.currState.z - waypoints[0].z) < 3) waypoints.shift();
      }
      if (!touched && !waypoints.length && ahead(sim.currState) < -8) clean.push(side);
    }
    console.info(`Gate: clean way around on side(s) ${clean.join(', ')}`);
    expect(clean.length).toBeGreaterThan(0);
  });
});
