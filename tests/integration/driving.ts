/** Scripted driving shared by the real-data integration tests. */
import type { GameSimulation } from '../../src/sim/simulation.ts';
import { normalizeAngle, type VehiclePose, type VehicleState } from '../../src/sim/vehicle.ts';
import type { ControlState } from '../../src/sim/input.ts';
import type { RoadEdge } from '../../src/world/roadNetwork.ts';
import type { createGame } from './realWorld.ts';

/** Stations along one road polyline of the world-frame network. */
export function course(network: ReturnType<typeof createGame>['roads']['network'], kind: RoadEdge['kind']) {
  const edges = network.edges.filter((e) => e.kind === kind);
  const length = edges.reduce((sum, e) => sum + e.length, 0);
  function project({ x, z }: VehiclePose) {
    let station = 0;
    let offset = Infinity;
    let start = 0;
    for (const e of edges) {
      const dx = x - e.ax;
      const dz = z - e.az;
      const t = Math.max(0, Math.min(e.length, dx * e.tx + dz * e.tz));
      const distance = Math.hypot(dx - t * e.tx, dz - t * e.tz);
      if (distance < offset) {
        offset = distance;
        station = start + t;
      }
      start += e.length;
    }
    return { station, offset };
  }
  function at(station: number): VehiclePose {
    let t = kind === 'loop' ? ((station % length) + length) % length : Math.max(0, station);
    for (const e of edges) {
      if (t <= e.length || e === edges[edges.length - 1]) {
        t = Math.min(t, e.length);
        return { x: e.ax + t * e.tx, z: e.az + t * e.tz, heading: Math.atan2(e.tx, e.tz) };
      }
      t -= e.length;
    }
    throw new Error(`Missing ${kind} road edges`);
  }
  return { length, project, at };
}

export function pursue(car: VehicleState, target: VehiclePose, speed: number): ControlState {
  const error = normalizeAngle(Math.atan2(target.x - car.x, target.z - car.z) - car.heading);
  return {
    throttle: car.vLong < speed,
    brake: car.vLong > speed + 0.2,
    steerLeft: error > 0.006,
    steerRight: error < -0.006,
    handbrake: false,
  };
}

/** One tick that fails the test on any contact, invalid state or jump in height. */
export function cleanTick(sim: GameSimulation, input: ControlState, where: string) {
  const y = sim.currState.y;
  sim.stepFixed(input);
  const car = sim.currState;
  if (car.colliding) {
    throw new Error(`${where}: contact ${car.lastBarrierId} at x=${car.x.toFixed(2)} z=${car.z.toFixed(2)}`);
  }
  if (![car.x, car.z, car.y, car.heading, car.vLong].every(Number.isFinite)) {
    throw new Error(`${where}: non-finite state ${JSON.stringify(car)}`);
  }
  const dy = Math.abs(car.y - y);
  if (dy > 0.2) throw new Error(`${where}: y jumped ${dy.toFixed(2)} m at x=${car.x} z=${car.z}`);
  return dy;
}
