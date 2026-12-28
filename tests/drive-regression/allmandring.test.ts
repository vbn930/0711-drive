import { expect, it } from 'vitest';
import { Fleet } from '../../src/fleet/fleet.ts';
import { KeyboardInputManager } from '../../src/sim/input.ts';
import { FIXED_DT, GameSimulation } from '../../src/sim/simulation.ts';
import { VEHICLE_CONFIG, normalizeAngle, type VehiclePose } from '../../src/sim/vehicle.ts';
import { course, driveTick, pursue, roads } from './course.ts';

const spur = course('spur');
const gate = roads.barriers.find(b => b.id === 'allmandring_gate')!;

// Signed gap from the outside of the vehicle disk to the near face of the gate.
function gap(p: VehiclePose) {
  return (p.x - gate.cx) * gate.nx + (p.z - gate.cz) * gate.nz
    - gate.halfThickness - VEHICLE_CONFIG.vehicleRadius;
}

it.each(['straight', 'angled'])('drives Allmandring and backs out after gate impact (%s)', approach => {
  expect(spur.length).toBeCloseTo(187.9, 1);
  expect(gate.kind).toBe('gate');
  const sim = new GameSimulation(spur.at(0), roads);
  const angled = approach === 'angled';
  let minimumGap = Infinity;
  let travelled = 0;
  let saved: VehiclePose | null = null;

  // Start at rest at the junction. Accelerate down the actual spur, then
  // optionally steer left over the last four metres to produce a glancing hit.
  while (!sim.currState.colliding && sim.simTime < 25) {
    const car = sim.currState;
    const target = spur.at(spur.project(car).station + 7);
    const input = pursue(car, target, Infinity);
    if (angled && gap(car) < 4) {
      input.steerLeft = true;
      input.steerRight = false;
    }
    saved = sim.lastSafePose.current && { ...sim.lastSafePose.current };
    travelled += driveTick(sim, input);
    minimumGap = Math.min(minimumGap, gap(sim.currState));
  }

  const before = sim.prevState;
  const angle = Math.abs(normalizeAngle(before.heading - Math.atan2(-gate.nx, -gate.nz))) * 180 / Math.PI;
  expect(sim.currState.lastBarrierId, `after ${travelled} m`).toBe(gate.id);
  expect(sim.currState.colliding).toBe(true);
  expect(travelled).toBeGreaterThan(spur.length - 3);
  expect(before.speedKmh).toBeCloseTo(55, 1);
  if (angled) expect(angle).toBeGreaterThan(12);
  else expect(angle).toBeLessThan(3);
  expect(gap(sim.currState)).toBeCloseTo(0, 5);
  expect(Math.hypot(sim.currState.vLong, sim.currState.vLat)).toBeLessThan(angled ? 8 : 1);
  if (!saved) throw new Error('No safe pose recorded on the spur before impact');

  const keys = new KeyboardInputManager({
    onReset: () => sim.resetToSafePose(),
    onTogglePause: () => sim.pause(),
  });
  const press = (code: string, repeat = false) =>
    keys.handleKeyDown({ code, repeat, target: null, preventDefault() {} });
  press('KeyW');
  if (angled) press('KeyA');
  for (let tick = 0; tick < 60; tick++) {
    driveTick(sim, keys.getControlState());
    minimumGap = Math.min(minimumGap, gap(sim.currState));
  }
  expect(minimumGap).toBeGreaterThanOrEqual(-1e-6);
  expect(Math.hypot(sim.currState.vLong, sim.currState.vLat)).toBeLessThan(0.5);
  expect(sim.lastSafePose.current).toEqual(saved);

  // Back out directly on the straight run. On the angled run, reset under
  // load first and verify a previously recorded safe pose, not spawn fallback.
  if (angled) {
    expect(sim.currState.steerAngle).toBeGreaterThan(0);
    sim.cameraSnapRequested = false;
    sim.advanceFrame(FIXED_DT / 2, keys.getControlState());
    press('KeyR');
    expect(sim.currState).toMatchObject({
      ...saved, vLong: 0, vLat: 0, speedKmh: 0, slipAngleDeg: 0, steerAngle: 0, colliding: false,
    });
    expect(sim.prevState).toEqual(sim.currState);
    expect(sim.accumulator).toBe(0);
    expect(sim.cameraSnapRequested).toBe(true);
    expect(roads.querySurface(saved.x, saved.z).isOnRoad).toBe(true);
    expect(roads.resolveVehicleCollisions(saved.x, saved.z, VEHICLE_CONFIG.vehicleRadius).collided).toBe(false);
    expect(gap(saved)).toBeGreaterThan(0);
    press('KeyW', true);
    press('KeyA', true);
    expect(keys.getControlState()).toMatchObject({ throttle: false, steerLeft: false });
    driveTick(sim, keys.getControlState());
    expect(sim.currState).toMatchObject({ ...saved, speedKmh: 0, colliding: false });
  }

  keys.handleKeyUp({ code: 'KeyW' });
  keys.handleKeyUp({ code: 'KeyA' });
  press('KeyS');
  const startGap = gap(sim.currState);
  for (let tick = 0; tick < 120; tick++) driveTick(sim, keys.getControlState());
  const retreat = gap(sim.currState) - startGap;
  expect(retreat).toBeGreaterThan(5);
  expect(sim.currState.vLong).toBeLessThan(0);
  expect(sim.currState.colliding).toBe(false);
  expect(roads.querySurface(sim.currState.x, sim.currState.z).isOnRoad).toBe(true);
  console.info(`Gate ${approach}: ${travelled.toFixed(2)} m driven, ${before.speedKmh.toFixed(1)} km/h, ` +
    `${angle.toFixed(2)} deg, min gap ${minimumGap.toExponential(2)} m, ` +
    `saved gap ${gap(saved).toFixed(3)} m, backed out ${retreat.toFixed(2)} m`);
});

it.each(['straight', 'angled'])('reset after gate impact leaves usable forward re-acceleration clearance (%s)', approach => {
  const sim = new GameSimulation(spur.at(0), roads);
  const angled = approach === 'angled';

  while (!sim.currState.colliding && sim.simTime < 25) {
    const car = sim.currState;
    const target = spur.at(spur.project(car).station + 7);
    const input = pursue(car, target, Infinity);
    if (angled && gap(car) < 4) {
      input.steerLeft = true;
      input.steerRight = false;
    }
    driveTick(sim, input);
  }

  expect(sim.currState.lastBarrierId).toBe(gate.id);
  const saved = sim.lastSafePose.current;
  expect(saved).not.toBeNull();
  expect(gap(saved!)).toBeGreaterThanOrEqual(5.0);

  // Reset to safe pose and verify immediate forward acceleration does not hit the gate for >=60 ticks (1.0 s)
  const restored = sim.resetToSafePose();
  expect(restored).toEqual(saved);
  expect(gap(sim.currState)).toBeGreaterThanOrEqual(5.0);

  let forwardDist = 0;
  for (let tick = 0; tick < 60; tick++) {
    forwardDist += driveTick(sim, {
      throttle: true,
      brake: false,
      steerLeft: false,
      steerRight: false,
      handbrake: false,
    });
    expect(sim.currState.colliding).toBe(false);
    expect(gap(sim.currState)).toBeGreaterThan(0);
    expect(roads.querySurface(sim.currState.x, sim.currState.z).isOnRoad).toBe(true);
  }
  expect(forwardDist).toBeGreaterThan(2.0);
  console.info(`Gate reset clearance (${approach}): saved gap ${gap(saved!).toFixed(3)} m, ` +
    `forward 1.0 s driven ${forwardDist.toFixed(2)} m, remaining gap ${gap(sim.currState).toFixed(3)} m`);
});

it.each(['straight', 'angled'])('gate recovery via real fleet.reset(false) keeps clearance and active car (%s)', approach => {
  const sim = new GameSimulation(spur.at(0), roads);
  const fleet = new Fleet(sim);
  sim.dynamics = fleet;
  const angled = approach === 'angled';

  while (!sim.currState.colliding && sim.simTime < 25) {
    const car = sim.currState;
    const target = spur.at(spur.project(car).station + 7);
    const input = pursue(car, target, Infinity);
    if (angled && gap(car) < 4) {
      input.steerLeft = true;
      input.steerRight = false;
    }
    driveTick(sim, input);
  }

  expect(sim.currState.lastBarrierId).toBe(gate.id);
  const restored = fleet.reset(false);
  expect(fleet.active.id).toBe('cobalt');
  expect(fleet.parkedHit(restored)).toBeNull();
  expect(gap(restored)).toBeGreaterThanOrEqual(5.0);

  let forwardDist = 0;
  for (let tick = 0; tick < 60; tick++) {
    forwardDist += driveTick(sim, {
      throttle: true,
      brake: false,
      steerLeft: false,
      steerRight: false,
      handbrake: false,
    });
    expect(sim.currState.colliding).toBe(false);
    expect(gap(sim.currState)).toBeGreaterThan(0);
  }
  expect(forwardDist).toBeGreaterThan(2.0);
});
