import type { KeyboardInputManager } from '../sim/input.ts';
import type { GameSimulation } from '../sim/simulation.ts';
import { VEHICLE_CONFIG, type VehiclePose } from '../sim/vehicle.ts';
import type { NetworkRoadInfo, RoadNetwork } from '../world/roadNetwork.ts';
import { createRoadInfo } from '../world/roadNetwork.ts';
import { BODY_DISC_RADIUS, type VehicleGroundState } from '../contracts/drive.ts';
import type { CollisionWorld } from '../contracts/world.ts';
import type { CampusMapData } from '../types/map.ts';
import { discOffsets } from '../physics/body.ts';
import { findClearPose, isPoseClear } from '../physics/clearPose.ts';
import { FLAT_GROUND, groundUnder } from '../physics/ground.ts';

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
// 4.55 m from the centre leaves 0.51 m between mirrors at the 1.90 m lane centre
// (it was 4.06 m / 2 cm). RoadNetwork.setParkingBays widens the playable strip
// locally by 0.52 m (flat 6 m, then a 6 m taper) so these cars stay on the road.
// Without that API the cars keep the old, narrower offset so they stay reachable.
const WIDENED_VERGE = 0.75, LEGACY_VERGE = 0.26;
type BayRoads = RoadNetwork & { setParkingBays?: (poses: readonly VehiclePose[]) => void };
function campusCars(roads: RoadNetwork, widened: boolean): ParkedCar[] {
  const { position: [x, z], heading } = roads.map.spawn;
  function verge(index: number) {
    const [x, z] = roads.map.loop.points[index];
    const [x2, z2] = roads.map.loop.points[index + 1];
    return offset({
      x: (x + x2) / 2, z: (z + z2) / 2, heading: Math.atan2(x2 - x, z2 - z),
    }, 0, roads.map.meta.mainRoadHalfWidth + (widened ? WIDENED_VERGE : LEGACY_VERGE));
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

/** No body disc is meaningfully inside a collider. A car touching a wall passes. */
function restsFree(world: CollisionWorld, p: VehiclePose, car: CarSpec): boolean {
  const s = Math.sin(p.heading), c = Math.cos(p.heading);
  return discOffsets(car.halfLength).every(o =>
    !world.resolveCircle(p.x + s * o, p.z + c * o, p.x + s * o, p.z + c * o, BODY_DISC_RADIUS - 0.06));
}

export interface FleetOptions {
  /** World-frame map for off-road parking slots. Default: the one behind createRoadInfo. */
  map?: CampusMapData;
}

export class Fleet {
  private readonly roads: RoadNetwork;
  /** Set when driving off-road (v0.2); null in the curb-bounded v0.1 mode. */
  private readonly world: CollisionWorld | null;
  private readonly slots: ParkedCar[];
  private current = starter;
  private entry: VehiclePose;
  private returnCar: ParkedCar | null = null;

  /** Off-road: add the static colliders to the world before constructing the fleet. */
  constructor(private readonly sim: GameSimulation, options: FleetOptions = {}) {
    this.world = sim.environment?.world ?? null;
    const adapter = sim.environment?.roads as Partial<NetworkRoadInfo> | undefined;
    const roads = sim.roadNetwork ??
      (options.map ? createRoadInfo(options.map).network : adapter?.network);
    if (!roads) throw new Error('Fleet requires campus roads');
    this.roads = roads;
    this.entry = sim.spawnPose;
    const bayRoads: BayRoads = adapter?.network ?? this.roads;
    this.slots = campusCars(this.roads, typeof bayRoads.setParkingBays === 'function');
    // The first car already has the spawn pull-off. Extend only the other three verges.
    bayRoads.setParkingBays?.(this.slots.slice(1));
    if (this.world) {
      sim.dynamics = this;
      this.clearSlots(this.world);
    }
  }

  /** Moves any authored slot that a real collider or building occupies. */
  private clearSlots(world: CollisionWorld): void {
    this.slots.forEach((slot, i) => {
      const blocked = (p: VehiclePose) =>
        overlaps(this.sim.spawnPose, this.current, { ...p, car: slot.car }) ||
        this.slots.some((other, j) => j !== i && overlaps(p, slot.car, other));
      if (isPoseClear(world, slot, slot.car.halfLength, { blocked })) return;
      const pose = findClearPose(world, slot, slot.car.halfLength, 30, { blocked });
      if (pose) this.slots[i] = { ...pose, car: slot.car };
    });
  }

  get active(): CarSpec { return this.current; }
  get parked(): readonly ParkedCar[] { return this.slots; }
  get forwardAccel(): number { return this.current.forwardAccel; }
  get halfLength(): number { return this.current.halfLength; }
  get offRoad(): boolean { return this.world !== null; }

  /** Height, pitch and roll for a parked pose; flat in v0.1 mode. */
  groundAt(p: VehiclePose): VehicleGroundState {
    const heights = this.world?.heights;
    return heights ? groundUnder(heights, p.x, p.z, p.heading) : FLAT_GROUND;
  }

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
      if (this.world ? this.world.resolveCircle(x, z, x, z, 0.2) !== null
        : this.roads.resolveVehicleCollisions(x, z, 0.2).collided) return false;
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
      // Off-road the car is left exactly where physics holds it, so only the
      // destination needs checking.
      if (this.world ? !restsFree(this.world, other, other.car)
        : !this.validPose(p, this.current) || !this.validPose(other, other.car)) continue;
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
    if (this.world) {
      this.sim.teleportTo(this.entry);
    } else {
      this.sim.lastSafePose.current = this.entry;
      this.sim.resetToSafePose();
    }
    return true;
  }

  private hasRunout(p: VehiclePose): boolean {
    // Check enough space for one second of acceleration even in the coupe.
    for (let d = 0.5; d <= 3.5; d += 0.5) {
      if (this.parkedHit(offset(p, d, 0))) return false;
    }
    return true;
  }

  private nearbyRecovery(anchor: VehiclePose): VehiclePose | null {
    // The simulation can save a clear pose one tick before bumper contact.
    // Back up along that road and return toward the lane centre, so holding
    // throttle again won't lead straight back into the same parked vehicle.
    const road = this.roads.querySurface(anchor.x, anchor.z);
    if (road.inTurningApron || road.inPullOff || road.distanceToCenterline > road.curbLimit) return null;
    const { tangentX: tx, tangentZ: tz, nearestX: x, nearestZ: z } = road;
    const sign = Math.sin(anchor.heading) * tx + Math.cos(anchor.heading) * tz < 0 ? -1 : 1;
    const centre = { x, z, heading: Math.atan2(sign * tx, sign * tz) };
    const lateral = sign * ((anchor.z - z) * tx - (anchor.x - x) * tz);
    const lane = road.allowedHalfWidth / 2;
    // Nearest first. The wide ladder keeps recovery local when the first few
    // metres are blocked (a junction, another car) instead of reaching the spawn.
    for (const back of [4, 5, 6, 8, 10, 12, 16, 20, 25]) {
      const p = offset(centre, -back, Math.max(-lane, Math.min(lane, lateral)));
      if (this.validPose(p, this.current) && !this.parkedHit(p) && this.hasRunout(p) &&
          fitsRoad(this.roads, offset(p, 3.5, 0), this.current)) return p;
    }
    return null;
  }

  reset(forceSpawn = false): VehiclePose {
    // Off-road recovery is the simulation's: saved pose, then nearby, then spawn.
    if (this.world) return this.sim.reset(forceSpawn);
    // The starter may now be parked at spawn. Keep its exact pose and try
    // the rest of the pull-off, then the current car's vacated entry space.
    const { spawnPose, lastSafePose, currState } = this.sim;
    // A shoulder approach may never record a road save. Only use the impact
    // location while still beside that car, never a stale lastBarrierId.
    const atBumper = !forceSpawn && this.slots.some(p =>
      currState.lastBarrierId === 'parked:' + p.car.id && Math.hypot(currState.x - p.x, currState.z - p.z) <= 5.2);
    const saved = lastSafePose.current;
    const clear = (p: VehiclePose) => !this.parkedHit(p) && this.validPose(p, this.current);
    let safe: VehiclePose | null = null;
    if (!forceSpawn && saved && (!atBumper || Math.hypot(saved.x - currState.x, saved.z - currState.z) <= 10)) {
      if (clear(saved) && this.hasRunout(saved)) safe = saved;
      else if (this.validPose(saved, this.current)) safe = this.nearbyRecovery(saved);
    }
    if (!safe && atBumper) safe = this.nearbyRecovery(currState);
    if (!safe) {
      const candidates = [spawnPose, offset(spawnPose, 6, 0), offset(spawnPose, -6, 0), this.entry].filter(clear);
      safe = candidates.find(p => this.hasRunout(p)) ?? candidates[0];
    }
    if (!safe) throw new Error('No safe fleet reset pose');
    lastSafePose.current = safe;
    return this.sim.resetToSafePose();
  }
}
