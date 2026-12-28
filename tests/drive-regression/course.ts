import map from '../../src/data/campus-map.json';
import type { ControlState } from '../../src/sim/input.ts';
import { FIXED_DT, type GameSimulation } from '../../src/sim/simulation.ts';
import { VEHICLE_CONFIG, normalizeAngle, type VehiclePose, type VehicleState } from '../../src/sim/vehicle.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { RoadNetwork, type RoadEdge } from '../../src/world/roadNetwork.ts';

export const roads = new RoadNetwork(map as unknown as CampusMapData);

// Keep the two centerlines separate even at their shared junction. A station
// is the distance in metres along the chosen polyline in map order.
export function course(kind: RoadEdge['kind']) {
  const edges = roads.edges.filter(e => e.kind === kind);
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
    let t = kind === 'loop' ? (station + length) % length : Math.max(0, station);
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

// Digital controls only. Release steering within ~0.34 degrees of the target.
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

export function driveTick(sim: GameSimulation, input: ControlState) {
  sim.stepFixed(input);
  const car = sim.currState;
  const step = Math.hypot(car.x - sim.prevState.x, car.z - sim.prevState.z);
  const values = [step, car.heading, car.vLong, car.vLat, car.steerAngle, car.speedKmh, car.slipAngleDeg];
  if (!values.every(Number.isFinite) || step > VEHICLE_CONFIG.maxForwardSpeed * FIXED_DT + 0.01) {
    throw new Error(`Invalid movement at ${sim.simTime}s: ${JSON.stringify(car)}`);
  }
  return step;
}
