import type { KeyboardInputManager } from '../sim/input.ts';
import type { GameSimulation } from '../sim/simulation.ts';
import { VEHICLE_CONFIG, type VehiclePose } from '../sim/vehicle.ts';
import type { RoadNetwork } from '../world/roadNetwork.ts';

export interface CarSpec {
  readonly id: string;
  readonly name: string;
  readonly shape: 'hatch' | 'coupe' | 'compact' | 'suv';
  readonly paint: number;
  readonly halfLength: number;
  readonly forwardAccel: number;
}

export interface ParkedCar extends Readonly<VehiclePose> {
  readonly car: CarSpec;
}

const starter: CarSpec = {
  id: 'cobalt', name: '코발트 해치백', shape: 'hatch', paint: 0x2563eb,
  halfLength: 2.15, forwardAccel: VEHICLE_CONFIG.forwardAccel,
};

export function offset(p: VehiclePose, forward: number, right: number): VehiclePose {
  const s = Math.sin(p.heading), c = Math.cos(p.heading);
  return { x: p.x + s * forward - c * right, z: p.z + c * forward + s * right, heading: p.heading };
}

// Mapped straight segments, away from junctions, signs, shelters, trees and facades.
// 4.06 m from the centre leaves the normal lane centre (1.90 m) passable.
function campusCars(roads: RoadNetwork): ParkedCar[] {
  const { position: [x, z], heading } = roads.map.spawn;
  function verge(index: number) {
    const [x, z] = roads.map.loop.points[index];
    const [x2, z2] = roads.map.loop.points[index + 1];
    return offset({
      x: (x + x2) / 2, z: (z + z2) / 2, heading: Math.atan2(x2 - x, z2 - z),
    }, 0, roads.map.meta.mainRoadHalfWidth + 0.26);
  }
  return [
    { ...offset({ x, z, heading }, 1.6, 2.65), car: {
      id: 'ember', name: '노을 쿠페', shape: 'coupe', paint: 0xff4821, halfLength: 2.24, forwardAccel: 6.05,
    } },
    { ...verge(18), car: {
      id: 'mint', name: '민트 컴팩트', shape: 'compact', paint: 0x19dfae, halfLength: 1.92, forwardAccel: 5.65,
    } },
    { ...verge(46), car: {
      id: 'sun', name: '해바라기 SUV', shape: 'suv', paint: 0xffbb16, halfLength: 2.29, forwardAccel: 4.9,
    } },
    { ...verge(61), car: {
      id: 'iris', name: '제비꽃 쿠페', shape: 'coupe', paint: 0xaf71ff, halfLength: 2.24, forwardAccel: 6.05,
    } },
  ];
}

// Conservative oriented footprints include mirrors. Test the longitudinal and
// lateral axes of BOTH boxes so oblique approaches don't clip a bumper.
const HALF_WIDTH = 1.07;

export function overlaps(p: VehiclePose, car: CarSpec, other: ParkedCar): boolean {
  const dx = other.x - p.x, dz = other.z - p.z;
  // Even the SUV fits in a 2.6 m radius. Skip distant pairs before trig.
  if (dx * dx + dz * dz > 5.2 * 5.2) return false;
  const c = Math.abs(Math.cos(other.heading - p.heading));
  const s = Math.abs(Math.sin(other.heading - p.heading));
  function separated(h: number, a: number, b: number) {
    const sin = Math.sin(h), cos = Math.cos(h);
    return Math.abs(dx * sin + dz * cos) >= a + b * c + HALF_WIDTH * s ||
      Math.abs(dx * cos - dz * sin) >= HALF_WIDTH * (1 + c) + b * s;
  }
  return !separated(p.heading, car.halfLength, other.car.halfLength) &&
    !separated(other.heading, other.car.halfLength, car.halfLength);
}

export function fitsRoad(roads: RoadNetwork, p: VehiclePose, car: CarSpec): boolean {
  if (![p.x, p.z, p.heading].every(Number.isFinite)) return false;
  if (roads.resolveVehicleCollisions(p.x, p.z, VEHICLE_CONFIG.vehicleRadius).collided) return false;
  for (const f of [-car.halfLength, 0, car.halfLength]) {
    for (const r of [-HALF_WIDTH, HALF_WIDTH]) {
      const q = offset(p, f, r);
      if (roads.resolveVehicleCollisions(q.x, q.z, 0.01).collided) return false;
    }
  }
  return true;
}

export class Fleet {
  private readonly roads: RoadNetwork;
  private readonly slots: ParkedCar[];
  private current = starter;
  private entry: VehiclePose;
  private returnCar: ParkedCar | null = null;

  constructor(private readonly sim: GameSimulation) {
    if (!sim.roadNetwork) throw new Error('Fleet requires campus roads');
    this.roads = sim.roadNetwork;
    this.entry = sim.spawnPose;
    this.slots = campusCars(this.roads);
  }

  get active(): CarSpec { return this.current; }
  get parked(): readonly ParkedCar[] { return this.slots; }
  get forwardAccel(): number { return this.current.forwardAccel; }

  // Called after road resolution in every physics substep. The active identity
  // has no parked slot and can never collide with its own former position.
  parkedHit(p: VehiclePose): string | null {
    for (const other of this.slots) {
      if (overlaps(p, this.current, other)) return 'parked:' + other.car.id;
    }
    return null;
  }

  // Match GameSimulation's barrier guard before committing a pose. Otherwise
  // resetToSafePose can silently fall back to an occupied spawn.
  private validPose(p: VehiclePose, car: CarSpec): boolean {
    return fitsRoad(this.roads, p, car) &&
      this.roads.hasBarrierClearance(p.x, p.z, p.heading, VEHICLE_CONFIG.vehicleRadius, 4.5, 3);
  }

  private clearPath(a: VehiclePose, b: ParkedCar, distance: number): boolean {
    // At most 25 cm between tests, well below barrier thickness. Also reject
    // reaching across a non-playable gap or through another parked car.
    const n = Math.ceil(distance / 0.25);
    for (let i = 1; i < n; i++) {
      const x = a.x + (b.x - a.x) * i / n, z = a.z + (b.z - a.z) * i / n;
      if (this.roads.resolveVehicleCollisions(x, z, 0.2).collided) return false;
      for (const other of this.slots) {
        if (other === b) continue;
        const dx = x - other.x, dz = z - other.z;
        const s = Math.sin(other.heading), c = Math.cos(other.heading);
        if (Math.abs(dx * s + dz * c) <= other.car.halfLength &&
            Math.abs(dx * c - dz * s) <= HALF_WIDTH) return false;
      }
    }
    return true;
  }

  target(): ParkedCar | null {
    const p = this.sim.currState;
    if (this.sim.paused || Math.hypot(p.vLong, p.vLat) > 0.5 || this.parkedHit(p)) return null;
    let best: ParkedCar | null = null;
    let limit = 5.8;
    for (const other of this.slots) {
      const dx = other.x - p.x, dz = other.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > limit) continue;
      // Permit an immediate return even after a nose-to-tail transfer. Once
      // we leave the entry space, only front/alongside candidates qualify.
      const returning = other === this.returnCar && Math.hypot(p.x - this.entry.x, p.z - this.entry.z) < 0.4;
      if (!returning && dx * Math.sin(p.heading) + dz * Math.cos(p.heading) < -1.85) continue;
      if (best && d === limit && best.car.id < other.car.id) continue;
      if (!this.validPose(p, this.current) || !this.validPose(other, other.car)) continue;
      if (!this.clearPath(p, other, d)) continue;
      best = other;
      limit = d;
    }
    return best;
  }

  prompt(): string | null {
    const next = this.target();
    return next ? '[E] ' + next.car.name + ' 탑승' : null;
  }

  // KeyboardInputManager calls this once per non-repeating E keydown.
  trySwitch(input: Pick<KeyboardInputManager, 'clearAndRequireFreshPress'>): boolean {
    const next = this.target();
    if (!next) return false;
    const { x, z, heading } = this.sim.currState;
    this.returnCar = { x, z, heading, car: this.current };
    this.slots[this.slots.indexOf(next)] = this.returnCar;
    this.current = next.car;
    this.entry = { x: next.x, z: next.z, heading: next.heading };
    input.clearAndRequireFreshPress();
    this.sim.lastSafePose.current = this.entry;
    this.sim.resetToSafePose();
    return true;
  }

  reset(forceSpawn = false): VehiclePose {
    // The starter may now be parked at spawn. Keep its exact pose and try
    // the rest of the pull-off, then the current car's vacated entry space.
    const { spawnPose, lastSafePose } = this.sim;
    const candidates = [
      ...(forceSpawn ? [] : [lastSafePose.current]),
      spawnPose, offset(spawnPose, 6, 0), offset(spawnPose, -6, 0), this.entry,
    ];
    const clear = candidates.filter((p): p is VehiclePose =>
      !!p && !this.parkedHit(p) && this.validPose(p, this.current));
    // A saved sample from just before impact can be technically clear but
    // leave no space to pull away. Prefer a short unobstructed run-out.
    const safe = clear.find(p => !this.parkedHit(offset(p, 1, 0)) && !this.parkedHit(offset(p, 2.5, 0))) ?? clear[0];
    if (!safe) throw new Error('No safe fleet reset pose');
    lastSafePose.current = safe;
    return this.sim.resetToSafePose();
  }
}
