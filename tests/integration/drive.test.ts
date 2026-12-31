import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BODY_DISC_RADIUS, type Pose2D } from '../../src/contracts/drive.ts';
import { FIXED_DT } from '../../src/sim/simulation.ts';
import { normalizeAngle } from '../../src/sim/vehicle.ts';
import { isPoseClear } from '../../src/physics/index.ts';
import { course, cleanTick, pursue } from './driving.ts';
import { campusRoads, createGame, parsed, spawn, THROTTLE, worldMap } from './realWorld.ts';
import routeJson from '../../assets/world/campus/route.json';
import { parseChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';

const PWR45 = 'DEBW_5221000Qycz';

function inRing(ring: number[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z &&
        x < ring[i] + ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1])) inside = !inside;
  }
  return inside;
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
    let travelled = 0;
    const laneLimit = meta.mainRoadHalfWidth - BODY_DISC_RADIUS;

    while (progress < loop.length && ticks < 360 / FIXED_DT) {
      const ahead = loop.at(station + direction * 14);
      const behind = loop.at(station - direction * 4);
      const sharp = Math.abs(normalizeAngle(ahead.heading - behind.heading)) > 0.8;
      const target = loop.at(station + direction * (sharp ? 4 : 7));
      const { x: px, z: pz } = sim.currState;
      peakDy = Math.max(peakDy, cleanTick(sim, pursue(sim.currState, target, sharp ? 4 : 10), `lap ${direction}`));
      ticks++;
      travelled += Math.hypot(sim.currState.x - px, sim.currState.z - pz);

      const next = loop.project(sim.currState);
      const delta = direction * (next.station - station);
      progress += delta - Math.round(delta / loop.length) * loop.length;
      station = next.station;
      const merging = progress < 15 && roads.network.querySurface(sim.currState.x, sim.currState.z).inPullOff;
      if (!merging && (next.offset > laneLimit || !roads.isOnRoad(sim.currState.x, sim.currState.z))) {
        throw new Error(`left the road at ${progress.toFixed(1)} m, offset ${next.offset.toFixed(2)} m`);
      }
      if (ticks % 120 === 0) {
        if (progress - lastProgress < 2) throw new Error(`stuck at ${progress.toFixed(1)} m`);
        lastProgress = progress;
      }
      if (pending.length) {
        const [x, z] = pending[0].position;
        if (Math.hypot(sim.currState.x - x, sim.currState.z - z) <= laneLimit) pending.shift();
      }
    }
    expect(progress).toBeGreaterThanOrEqual(loop.length);
    expect(pending.map((p) => p.name)).toEqual([]);
    const [ax, az] = worldMap.spawn.roadAnchor;
    expect(Math.abs(travelled - loop.length)).toBeLessThan(loop.length * 0.01);
    expect(Math.hypot(sim.currState.x - ax, sim.currState.z - az)).toBeLessThan(1);
    expect(Math.abs(normalizeAngle(sim.currState.heading - heading))).toBeLessThan(0.1);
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


it('clears the sharp bank south of the loop at speed without sinking through its crest', () => {
  const { sim, world } = createGame({ x: -364.1, z: 86.7, heading: -3.642 });
  let peakGrade = 0;
  let gap = 0;
  // 480 ticks (8 s): v0.3 off-road terrain speed settles at ~47.5 km/h vs 55 km/h in v0.2.
  for (let tick = 0; tick < 480; tick++) {
    cleanTick(sim, THROTTLE, 'bank');
    const { x, y, z } = sim.currState;
    const surface = world.heights.sample(x, z)!;
    peakGrade = Math.max(peakGrade, surface.grade);
    gap = Math.max(gap, Math.abs(y - surface.driveY));
  }
  expect(peakGrade).toBeGreaterThan(0.5);
  expect(sim.currState.z).toBeLessThan(15);
  expect(gap).toBeLessThan(0.15);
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

  it.each([
    ['the Mensa model', true], ['the LoD2 building', false],
  ])('drives through the passage without contact below %s', (_name, models) => {
    const { loop, from, to } = passage();
    console.info(`PWR 45 passage: loop stations ${from} to ${to}`);
    expect(to - from).toBeGreaterThan(5);
    const start = loop.at(from - 25);
    const { sim } = createGame(start, models);
    for (let ticks = 0; loop.project(sim.currState).station < to + 15; ticks++) {
      expect(ticks).toBeLessThan(60 / FIXED_DT);
      cleanTick(sim, pursue(sim.currState, loop.at(loop.project(sim.currState).station + 6), 8), 'underpass');
    }
    const end = loop.at(to + 25);
    const back = createGame({ ...end, heading: normalizeAngle(end.heading + Math.PI) }, models).sim;
    for (let ticks = 0; loop.project(back.currState).station > from - 15; ticks++) {
      expect(ticks).toBeLessThan(60 / FIXED_DT);
      cleanTick(back, pursue(back.currState, loop.at(loop.project(back.currState).station - 6), 8), 'underpass, back');
    }
  });

  it('a car 8 m off the corridor runs into the LoD2 building', () => {
    const { loop, from } = passage();
    const entry = loop.at(from);
    const hits: string[] = [];
    for (const side of [-8, 8]) {
      const s = Math.sin(entry.heading);
      const c = Math.cos(entry.heading);
      const pose = { x: entry.x - s * 14 - c * side, z: entry.z - c * 14 + s * side, heading: entry.heading };
      const { sim, world } = createGame(pose, false);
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

  // The model is open where LoD2 is solid: beside the road stand columns, a stair and a base wall set back 9 m.
  it.each([1, -1])('a car 8 m off the corridor runs into the Mensa model, direction %i', (direction) => {
    const { loop, from, to } = passage();
    const entry = loop.at(direction === 1 ? from : to);
    const heading = normalizeAngle(entry.heading + (direction === 1 ? 0 : Math.PI));
    const [s, c] = [Math.sin(heading), Math.cos(heading)];
    const hits: string[] = [];
    for (const side of [-8, 8]) {
      const pose = { x: entry.x - s * 14 - c * side, z: entry.z - c * 14 + s * side, heading };
      const { sim, world } = createGame(pose);
      expect(world.isClear(pose.x, pose.z, 1.02)).toBe(true);
      // Until the car has left the building again at the other end.
      for (let ticks = 0; Math.hypot(sim.currState.x - pose.x, sim.currState.z - pose.z) < 14 + to - from && !sim.currState.colliding; ticks++) {
        expect(ticks, 'off-corridor probe must settle or reach the end').toBeLessThan(60 / FIXED_DT);
        sim.stepFixed(THROTTLE);
      }
      if (sim.currState.colliding) hits.push(sim.currState.lastBarrierId ?? '');
    }
    expect(hits).toContain('building:mensa');
  });
});

describe('Static clearance on real colliders (was the v0.1 map-continuity collision checks)', () => {
  it('leaves the whole loop, the turning apron and the merge from the pull-off unobstructed', () => {
    const { world, roads } = createGame();
    const loop = course(roads.network, 'loop');
    for (let s = 0; s < loop.length; s += 3) {
      const p = loop.at(s);
      expect(world.isClear(p.x, p.z, BODY_DISC_RADIUS), `loop station ${s}`).toBe(true);
    }
    const [cx, cz] = worldMap.spur.turningApron.center;
    expect(world.isClear(cx, cz, BODY_DISC_RADIUS)).toBe(true);
    const [ax, az] = worldMap.spawn.roadAnchor;
    for (let t = 0; t <= 1; t += 0.2) {
      const x = spawn.x + (ax - spawn.x) * t;
      const z = spawn.z + (az - spawn.z) * t;
      expect(world.isClear(x, z, BODY_DISC_RADIUS), `merge ${t}`).toBe(true);
    }
  });
});

describe('I6: v0.3 expanded drives — Allmandring, Nobelstraße, Pfaffenwald forest track, and 5 passages', () => {
  function drivePolyline(points: [number, number][], targetSpeed: number, label: string) {
    const startH = Math.atan2(points[1][0] - points[0][0], points[1][1] - points[0][1]);
    const { sim, world, roads } = createGame({ x: points[0][0], z: points[0][1], heading: startH });
    let travelled = 0;
    let peakDy = 0;
    let gravelTicks = 0;
    let wp = 1;
    const end = points[points.length - 1];

    for (let tick = 0; tick < 180 / FIXED_DT; tick++) {
      const { x: px, z: pz } = sim.currState;
      while (wp < points.length - 1 && Math.hypot(points[wp][0] - px, points[wp][1] - pz) < 6) wp++;
      const target = { x: points[wp][0], z: points[wp][1], heading: 0 };
      peakDy = Math.max(peakDy, cleanTick(sim, pursue(sim.currState, target, targetSpeed), label));
      travelled += Math.hypot(sim.currState.x - px, sim.currState.z - pz);
      if (roads.surfaceAt?.(sim.currState.x, sim.currState.z) === 'gravel') gravelTicks++;
      if (Math.hypot(sim.currState.x - end[0], sim.currState.z - end[1]) < 8) break;
    }
    return { travelled, peakDy, gravelTicks, state: sim.currState, world };
  }

  it('drives >= 400 m cleanly along Pfaffenrainweg forest gravel track with zero contact', () => {
    const polyLen = (pts: [number, number][]) =>
      pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
    const track = campusRoads.roads
      .filter((r) => r.surface === 'gravel' && r.name === 'Pfaffenrainweg')
      .sort((a, b) => polyLen(b.points) - polyLen(a.points))[0]!;
    expect(track).toBeDefined();
    const res = drivePolyline(track.points, 8, 'pfaffenrainweg');
    expect(res.travelled).toBeGreaterThanOrEqual(400);
    expect(res.gravelTicks).toBeGreaterThan(200);
    expect(res.peakDy).toBeLessThanOrEqual(0.2);
  });

  it('drives cleanly along Nobelstraße between Fraunhofer and HLRS', () => {
    const nobel = campusRoads.roads
      .filter((r) => r.name === 'Nobelstraße' && r.surface === 'road')
      .sort((a, b) => b.points.length - a.points.length)[0]!;
    expect(nobel).toBeDefined();
    const res = drivePolyline(nobel.points, 8, 'nobelstrasse');
    expect(res.travelled).toBeGreaterThan(100);
    expect(res.peakDy).toBeLessThanOrEqual(0.2);
  });

  it('drives cleanly along Allmandring west residential road', () => {
    const allm = campusRoads.roads
      .filter((r) => r.name === 'Allmandring' && r.surface === 'road')
      .sort((a, b) => b.points.length - a.points.length)[0]!;
    expect(allm).toBeDefined();
    const res = drivePolyline(allm.points, 7, 'allmandring');
    expect(res.travelled).toBeGreaterThan(100);
    expect(res.peakDy).toBeLessThanOrEqual(0.2);
  });

  it('keeps all 5 campus building passages unobstructed along their centerlines', () => {
    const { world } = createGame();
    expect(routeJson.passThrough).toHaveLength(5);
    for (const spec of routeJson.passThrough) {
      const line = spec.centerline as [number, number][];
      expect(line.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < line.length; i++) {
        const [ax, az] = line[i - 1];
        const [bx, bz] = line[i];
        const steps = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 2));
        for (let s = 0; s <= steps; s++) {
          const x = ax + ((bx - ax) * s) / steps;
          const z = az + ((bz - az) * s) / steps;
          expect(world.isClear(x, z, BODY_DISC_RADIUS), `${spec.buildingId} (${spec.address}) @ ${x.toFixed(1)},${z.toFixed(1)}`).toBe(true);
        }
      }
    }
  });

  it('G2: stops the car at the visible LoD2 east wall of DEBW_5221uH00010 at z=440 and z=430', () => {
    const chunkPath = path.resolve('assets/world/campus/chunks/c_2029_21594/buildings.json');
    const chunkData = parseChunkBuildings(fs.readFileSync(chunkPath, 'utf8')) as {
      buildings: Array<{ id: string; surfaces: Array<{ kind: string; rings: number[][] }> }>;
    };
    const bldg = chunkData.buildings.find((b) => b.id === 'DEBW_5221uH00010')!;
    expect(bldg).toBeDefined();
    // Chunk c_2029_21594 worldPosition is [-750, 0, 250]
    const wx = -750;
    const wz = 250;
    const eastWallXAt = (zQuery: number): number => {
      let maxX = -Infinity;
      for (const s of bldg.surfaces) {
        if (s.kind !== 'ground') continue;
        for (const flat of s.rings) {
          const n = Math.floor(flat.length / 3);
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const ax = wx + flat[i * 3];
            const az = wz + flat[i * 3 + 2];
            const bx = wx + flat[j * 3];
            const bz = wz + flat[j * 3 + 2];
            if ((az <= zQuery && bz >= zQuery) || (bz <= zQuery && az >= zQuery)) {
              const dz = bz - az;
              if (Math.abs(dz) < 1e-9) continue;
              const ix = ax + ((bx - ax) * (zQuery - az)) / dz;
              if (ix > maxX) maxX = ix;
            }
          }
        }
      }
      return maxX;
    };

    for (const zStart of [440, 430]) {
      const eastWallX = eastWallXAt(zStart);
      expect(eastWallX).toBeGreaterThan(-656);
      const { sim, fleet } = createGame({ x: -644, z: zStart, heading: -Math.PI / 2 });
      let hitTick = -1;
      for (let tick = 0; tick < 300; tick++) {
        sim.stepFixed(THROTTLE);
        if (sim.currState.colliding) {
          hitTick = tick;
          break;
        }
      }
      expect(hitTick, `z=${zStart} must collide`).toBeGreaterThan(0);
      expect(sim.currState.lastBarrierId).toBe('building:DEBW_5221uH00010');
      // Front bumper (x - halfLength) must stop at the visible LoD2 east wall, never inside it
      const frontBumperX = sim.currState.x - fleet.halfLength;
      expect(frontBumperX, `z=${zStart} bumper vs visible wall ${eastWallX.toFixed(3)}`).toBeGreaterThanOrEqual(
        eastWallX - 0.05,
      );
      expect(frontBumperX, `z=${zStart} stopped too early`).toBeLessThanOrEqual(eastWallX + 0.3);
    }

    // Footprints must also reject points inside the curved/micro-jog LoD2 walls
    const { world } = createGame();
    expect(world.isClear(-658, 435, BODY_DISC_RADIUS)).toBe(false);
    expect(world.isClear(-504, -458, BODY_DISC_RADIUS)).toBe(false);
  });
});
