import { expect, it } from 'vitest';
import { Fleet } from '../../src/fleet/fleet.ts';
import { FIXED_DT, GameSimulation } from '../../src/sim/simulation.ts';
import { VEHICLE_CONFIG, normalizeAngle } from '../../src/sim/vehicle.ts';
import { course, driveTick, pursue, roads } from './course.ts';

const loop = course('loop');
const { spawn, anchors, meta } = roads.map;
const checkpoints = [
  anchors.transitFrontage, anchors.southwestJunction, anchors.allmandringJunction,
  anchors.northwestBend, anchors.northeastBend, anchors.easternJunction,
];

it.each([
  [1, false],
  [-1, false],
  [1, true],
  [-1, true],
])('drives the campus loop from the pull-off (direction %i, fleet=%s)', (direction, withFleet) => {
  expect(Math.abs(loop.length - 2502.4)).toBeLessThan(1);
  expect(loop.length).toBeCloseTo(meta.loopLengthMeters, 1);
  // The return-direction fixture only changes the initial heading at rest.
  const heading = normalizeAngle(spawn.heading + (direction === 1 ? 0 : Math.PI));
  const sim = new GameSimulation({ x: spawn.position[0], z: spawn.position[1], heading }, roads);
  if (withFleet) sim.dynamics = new Fleet(sim);
  const pending = direction === 1 ? [...checkpoints] : [...checkpoints].reverse();
  const limit = meta.mainRoadHalfWidth - VEHICLE_CONFIG.vehicleRadius;
  let { station } = loop.project(sim.currState);
  let progress = 0;
  let travelled = 0;
  let lastProgress = 0;
  let peakOffset = 0;
  let ticks = 0;

  while (progress < loop.length && ticks < 360 / FIXED_DT) {
    // Slow down before the two tight junctions and aim closer through the turn.
    const ahead = loop.at(station + direction * 14);
    const behind = loop.at(station - direction * 4);
    const sharp = Math.abs(normalizeAngle(ahead.heading - behind.heading)) > 0.8;
    const target = loop.at(station + direction * (sharp ? 4 : 7));
    travelled += driveTick(sim, pursue(sim.currState, target, sharp ? 4 : 10));
    ticks++;

    const car = sim.currState;
    const next = loop.project(car);
    // Unwrap the southwest seam. Keep negative deltas so reversing or
    // oscillating near a junction cannot earn a lap.
    const delta = direction * (next.station - station);
    progress += delta - Math.round(delta / loop.length) * loop.length;
    station = next.station;
    const surface = roads.querySurface(car.x, car.z);
    const merging = surface.inPullOff && progress < 15;
    if (!merging) peakOffset = Math.max(peakOffset, next.offset);
    if (car.colliding || !surface.isOnRoad || (!merging && next.offset > limit)) {
      throw new Error(`Controller left route at tick ${ticks}, ${progress.toFixed(2)} m, ` +
        `offset ${next.offset.toFixed(2)} m, barrier ${car.lastBarrierId}, x=${car.x}, z=${car.z}`);
    }
    if (ticks % 120 === 0) {
      if (progress - lastProgress < 2) throw new Error(`Stuck at tick ${ticks}, ${progress} m`);
      lastProgress = progress;
    }
    if (pending.length) {
      const [x, z] = pending[0].position;
      if (Math.hypot(car.x - x, car.z - z) <= limit) pending.shift();
    }
  }

  const car = sim.currState;
  const finish = Math.hypot(car.x - spawn.roadAnchor[0], car.z - spawn.roadAnchor[1]);
  expect(progress, 'lap timeout').toBeGreaterThanOrEqual(loop.length);
  expect(pending.map(point => point.name), 'missed checkpoints').toEqual([]);
  expect(Math.abs(travelled - loop.length)).toBeLessThan(loop.length * 0.01);
  expect(finish).toBeLessThan(1);
  expect(Math.abs(normalizeAngle(car.heading - heading))).toBeLessThan(0.1);
  console.info(`Loop ${direction}: ${ticks} ticks, ${sim.simTime.toFixed(2)} s, ` +
    `${progress.toFixed(2)} m progress, ${travelled.toFixed(2)} m driven, ` +
    `${peakOffset.toFixed(2)} m peak offset after merge, ${finish.toFixed(2)} m from finish`);
}, 15_000);
