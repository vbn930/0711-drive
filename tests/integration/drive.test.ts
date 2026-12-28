import { describe, expect, it } from 'vitest';
import type { Pose2D } from '../../src/contracts/drive.ts';
import { FIXED_DT, type GameSimulation } from '../../src/sim/simulation.ts';
import { normalizeAngle, type VehiclePose, type VehicleState } from '../../src/sim/vehicle.ts';
import type { ControlState } from '../../src/sim/input.ts';
import { isPoseClear } from '../../src/physics/index.ts';
import type { RoadEdge } from '../../src/world/roadNetwork.ts';
import { createGame, parsed, spawn, THROTTLE, worldMap } from './realWorld.ts';

const PWR45 = 'DEBW_5221000Qycz';

function inRing(ring: number[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z &&
        x < ring[i] + ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1])) inside = !inside;
  }
  return inside;
}

/** Stations along one road polyline of the world-frame network. */
function course(network: ReturnType<typeof createGame>['roads']['network'], kind: RoadEdge['kind']) {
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

function pursue(car: VehicleState, target: VehiclePose, speed: number): ControlState {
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
function cleanTick(sim: GameSimulation, input: ControlState, where: string) {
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

describe('I1: the loop and the spur drive cleanly on real terrain and colliders', () => {
  const { anchors, meta } = worldMap;
  const checkpoints = [
    anchors.transitFrontage, anchors.southwestJunction, anchors.allmandringJunction,
    anchors.northwestBend, anchors.northeastBend, anchors.easternJunction,
  ];

  it.each([1, -1])('full lap from the pull-off, direction %i', (direction) => {
    const heading = normalizeAngle(spawn.heading + (direction === 1 ? 0 : Math.PI));
    const { sim, roads } = createGame({ ...spawn, heading });
    const loop = course(roads.network, 'loop');
    expect(Math.abs(loop.length - meta.loopLengthMeters)).toBeLessThan(10);
    const pending = direction === 1 ? [...checkpoints] : [...checkpoints].reverse();
    let { station } = loop.project(sim.currState);
    let progress = 0;
    let ticks = 0;
    let peakDy = 0;
    let lastProgress = 0;

    while (progress < loop.length && ticks < 360 / FIXED_DT) {
      const ahead = loop.at(station + direction * 14);
      const behind = loop.at(station - direction * 4);
      const sharp = Math.abs(normalizeAngle(ahead.heading - behind.heading)) > 0.8;
      const target = loop.at(station + direction * (sharp ? 4 : 7));
      peakDy = Math.max(peakDy, cleanTick(sim, pursue(sim.currState, target, sharp ? 4 : 10), `lap ${direction}`));
      ticks++;

      const next = loop.project(sim.currState);
      const delta = direction * (next.station - station);
      progress += delta - Math.round(delta / loop.length) * loop.length;
      station = next.station;
      if (progress > 15 && next.offset > 3) throw new Error(`left the road at ${progress.toFixed(1)} m`);
      if (ticks % 120 === 0) {
        if (progress - lastProgress < 2) throw new Error(`stuck at ${progress.toFixed(1)} m`);
        lastProgress = progress;
      }
      if (pending.length) {
        const [x, z] = pending[0].position;
        if (Math.hypot(sim.currState.x - x, sim.currState.z - z) <= 4) pending.shift();
      }
    }
    expect(progress).toBeGreaterThanOrEqual(loop.length);
    expect(pending.map((p) => p.name)).toEqual([]);
    console.info(`Real lap ${direction}: ${sim.simTime.toFixed(1)} s, peak |dy| ${peakDy.toFixed(3)} m/tick`);
  }, 30_000);

  it('drives the Allmandring spur to the turning apron and back', () => {
    const probe = createGame();
    const spur = course(probe.roads.network, 'spur');
    const start = spur.at(0);
    for (const reverse of [false, true]) {
      const from = reverse ? spur.at(spur.length - 14) : { ...start, ...spur.at(6) };
      const pose: Pose2D = { ...from, heading: normalizeAngle(from.heading + (reverse ? Math.PI : 0)) };
      const { sim } = createGame(pose);
      const goal = reverse ? 6 : spur.length - 14;
      for (let ticks = 0; ; ticks++) {
        const { station } = spur.project(sim.currState);
        if (reverse ? station <= goal : station >= goal) break;
        expect(ticks, 'spur timeout').toBeLessThan(120 / FIXED_DT);
        cleanTick(sim, pursue(sim.currState, spur.at(station + (reverse ? -7 : 7)), 7), `spur reverse=${reverse}`);
      }
    }
  });
});

describe('I3: spawn, parked cars and the pull-off are clear on real colliders', () => {
  it('nothing overlaps the starting layout', () => {
    const { world, fleet } = createGame();
    expect(isPoseClear(world, spawn, fleet.halfLength, { runoutM: 6 })).toBe(true);
    expect(fleet.parked).toHaveLength(4);
    for (const slot of fleet.parked) {
      expect(isPoseClear(world, slot, slot.car.halfLength, { radius: 0.96 }), slot.car.id).toBe(true);
    }
    const [sx, sz] = [Math.sin(spawn.heading), Math.cos(spawn.heading)];
    const half = worldMap.spawn.pullOffLength / 2;
    for (let d = -half; d <= half; d += 0.5) {
      expect(world.isClear(spawn.x + sx * d, spawn.z + sz * d, 1.02), `pull-off ${d}`).toBe(true);
    }
  });
});

describe('I4: Pfaffenwaldring 45', () => {
  const rings = parsed.footprints.filter((f) => f.id === PWR45).map((f) => f.rings[0]);

  /** The loop station where the corridor centreline is inside the building. */
  function passage() {
    const { roads } = createGame();
    const loop = course(roads.network, 'loop');
    const inside: number[] = [];
    for (let s = 0; s < loop.length; s += 0.5) {
      const p = loop.at(s);
      if (rings.some((ring) => inRing(ring, p.x, p.z))) inside.push(s);
    }
    return { loop, from: inside[0], to: inside[inside.length - 1] };
  }

  it('drives through the passage without contact', () => {
    const { loop, from, to } = passage();
    console.info(`PWR 45 passage: loop stations ${from} to ${to}`);
    expect(to - from).toBeGreaterThan(5);
    const start = loop.at(from - 25);
    const { sim } = createGame(start);
    for (let ticks = 0; loop.project(sim.currState).station < to + 15; ticks++) {
      expect(ticks).toBeLessThan(60 / FIXED_DT);
      cleanTick(sim, pursue(sim.currState, loop.at(loop.project(sim.currState).station + 6), 8), 'underpass');
    }
  });

  it('a car 8 m off the corridor runs into the building', () => {
    const { loop, from } = passage();
    const entry = loop.at(from);
    const hits: string[] = [];
    for (const side of [-8, 8]) {
      const s = Math.sin(entry.heading);
      const c = Math.cos(entry.heading);
      const pose = { x: entry.x - s * 14 - c * side, z: entry.z - c * 14 + s * side, heading: entry.heading };
      const { sim, world } = createGame(pose);
      if (!world.isClear(pose.x, pose.z, 1.02)) continue;
      for (let ticks = 0; ticks < 4 / FIXED_DT; ticks++) {
        sim.stepFixed(THROTTLE);
        if (sim.currState.colliding) {
          hits.push(sim.currState.lastBarrierId ?? '');
          break;
        }
      }
    }
    expect(hits).toContain(`building:${PWR45}`);
  });
});
