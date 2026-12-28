import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import raw from '../../src/data/campus-map.json';
import { Fleet, fitsRoad, offset, overlaps, type ParkedCar } from '../../src/fleet/fleet.ts';
import { createFleetCar, createFleetRig } from '../../src/fleet/render.ts';
import { KeyboardInputManager } from '../../src/sim/input.ts';
import { FIXED_DT, GameSimulation } from '../../src/sim/simulation.ts';
import { createInitialVehicleState, VEHICLE_CONFIG, type VehiclePose } from '../../src/sim/vehicle.ts';
import type { CampusMapData } from '../../src/types/map.ts';
import { RoadNetwork } from '../../src/world/roadNetwork.ts';

const map = raw as unknown as CampusMapData;
const spawn = { x: map.spawn.position[0], z: map.spawn.position[1], heading: map.spawn.heading };
function setup() {
  const roads = new RoadNetwork(map);
  const sim = new GameSimulation(spawn, roads);
  const fleet = new Fleet(sim);
  sim.dynamics = fleet;
  const input = new KeyboardInputManager({
    onInteract: () => fleet.trySwitch(input),
    onReset: () => fleet.reset(),
    onTogglePause: () => sim.paused ? sim.resume() : sim.pause(),
  }, () => sim.paused);
  function down(code: string, repeat = false) {
    input.handleKeyDown({ code, repeat, target: null, preventDefault() {} });
  }
  function place(p: VehiclePose) {
    sim.currState = createInitialVehicleState(p);
    sim.prevState = { ...sim.currState };
  }
  return { roads, sim, fleet, input, down, place };
}

describe('Campus parking', () => {
  it('keeps whole cars inside the driveable bounds, off props and outside every building', () => {
    const { fleet, roads } = setup();
    expect(fleet.parked.length).toBe(4);
    for (const p of fleet.parked) {
      expect(fitsRoad(roads, p, p.car)).toBe(true);
      for (const q of fleet.parked) if (p !== q) expect(overlaps(p, p.car, q)).toBe(false);
      const distance = ([x, z]: number[]) => Math.hypot(p.x - x, p.z - z);
      expect(Math.min(...map.trees.map(distance))).toBeGreaterThan(6);
      for (const item of [...map.signs, ...map.busStops, ...map.subwayEntrances, ...Object.values(map.anchors)]) {
        expect(distance(item.position)).toBeGreaterThan(8);
      }
      // A 3 m disk encloses even the longest parked car including mirrors.
      for (const { polygon } of map.buildings) {
        let inside = false;
        let clearance = Infinity;
        for (let i = 0; i < polygon.length; i++) {
          const [x, z] = polygon[i], [u, v] = polygon[(i + 1) % polygon.length];
          const dx = u - x, dz = v - z;
          if ((z > p.z) !== (v > p.z) && p.x < x + dx * (p.z - z) / dz) inside = !inside;
          const t = Math.min(1, Math.max(0, ((p.x - x) * dx + (p.z - z) * dz) / (dx * dx + dz * dz || 1)));
          clearance = Math.min(clearance, distance([x + dx * t, z + dz * t]));
        }
        expect(inside || clearance < 3).toBe(false);
      }
    }
  });

  it('leaves both normal lane centres and all junctions clear', () => {
    const { fleet, roads } = setup();
    for (const e of roads.edges) {
      const base = { x: e.ax, z: e.az, heading: Math.atan2(e.tx, e.tz) };
      for (let m = 0; m <= e.length; m += 0.75) {
        for (const side of [-1, 0, 1]) expect(fleet.parkedHit(offset(base, m, side * e.halfWidth / 2))).toBeNull();
      }
    }
  });

  it.each(['mint', 'sun', 'iris'])('keeps at least 40 cm beside %s while allowing E from the lane', id => {
    const { fleet, input, sim, place, down, roads } = setup();
    const p = fleet.parked.find(q => q.car.id === id)!;
    const surface = roads.querySurface(p.x, p.z);
    const lane = map.meta.mainRoadHalfWidth / 2;
    const toLane = lane - surface.distanceToCenterline;
    expect(surface.isOnRoad).toBe(true);
    expect(surface.curbLimit).toBeGreaterThan(surface.distanceToCenterline + 1.07);
    for (const sign of [-1, 1]) {
      // Widening is local and only on the parking side of the road.
      const outside = offset(p, sign * 12, 0);
      expect(roads.resolveVehicleCollisions(outside.x, outside.z, VEHICLE_CONFIG.vehicleRadius).collided).toBe(true);
      const taper = offset(p, sign * 7.5, 0);
      const contact = roads.resolveVehicleCollisions(taper.x, taper.z, VEHICLE_CONFIG.vehicleRadius);
      expect(contact.collided).toBe(true);
      expect(Math.hypot(contact.normalX, contact.normalZ)).toBeCloseTo(1);
      // The push-back always points toward the road, never into the verge.
      expect(contact.normalX * (p.x - surface.nearestX) + contact.normalZ * (p.z - surface.nearestZ)).toBeLessThan(0);
    }
    const opposite = offset(p, 0, -2 * surface.distanceToCenterline);
    expect(roads.resolveVehicleCollisions(opposite.x, opposite.z, VEHICLE_CONFIG.vehicleRadius).collided).toBe(true);
    place(offset(p, -10, toLane + 0.4));
    sim.currState.vLong = VEHICLE_CONFIG.maxForwardSpeed;
    down('KeyW');
    for (let tick = 0; tick < 80; tick++) {
      sim.stepFixed(input.getControlState());
      expect(sim.currState.colliding).toBe(false);
    }
    input.handleKeyUp({ code: 'KeyW' });
    place(offset(p, 0, toLane));
    expect(fleet.target()).toBe(p);
    expect(fleet.trySwitch(input)).toBe(true);
    expect(fleet.active.id).toBe(id);
    expect(fleet.parkedHit(sim.currState)).toBeNull();
    expect(fleet.trySwitch(input)).toBe(true);
    expect(fleet.active.id).toBe('cobalt');
  });

  // Lane-centre gap (m) between a same-heading player and the parked car, found by
  // sweeping the player toward the car until the real overlap test first fires.
  function laneGap(roads: RoadNetwork, fleet: Fleet, p: ParkedCar) {
    const s = roads.querySurface(p.x, p.z);
    const right = (p.x - s.nearestX) * -Math.cos(p.heading) + (p.z - s.nearestZ) * Math.sin(p.heading) > 0 ? 1 : -1;
    for (let t = map.meta.mainRoadHalfWidth / 2; t < s.distanceToCenterline + 1; t += 0.001) {
      const q = offset(p, 0, right * (t - s.distanceToCenterline));
      if (fleet.parkedHit(q)) return t - map.meta.mainRoadHalfWidth / 2;
    }
    return Infinity;
  }

  it.each(['mint', 'sun', 'iris'])('leaves a measured gap of at least 40 cm at the lane centre beside %s', id => {
    const { fleet, roads } = setup();
    const p = fleet.parked.find(q => q.car.id === id)!;
    expect(laneGap(roads, fleet, p)).toBeGreaterThanOrEqual(0.4);
    expect(laneGap(roads, fleet, p)).toBeLessThan(0.8);
  });

  it.each(['mint', 'sun', 'iris'])('drives past %s along the lane centre at full speed in both directions', id => {
    for (const reverse of [false, true]) {
      const { fleet, roads, sim, input, place, down } = setup();
      const p = fleet.parked.find(q => q.car.id === id)!;
      const s = roads.querySurface(p.x, p.z);
      const lane = map.meta.mainRoadHalfWidth / 2;
      const right = (p.x - s.nearestX) * -Math.cos(p.heading) + (p.z - s.nearestZ) * Math.sin(p.heading) > 0 ? 1 : -1;
      // The reverse run uses the same bay-side lane, driven the other way (car on the left).
      const start = offset(p, reverse ? 25 : -25, right * (lane - s.distanceToCenterline));
      place({ x: start.x, z: start.z, heading: p.heading + (reverse ? Math.PI : 0) });
      sim.currState.vLong = VEHICLE_CONFIG.maxForwardSpeed;
      down('KeyW');
      for (let tick = 0; tick < 240 && !sim.currState.colliding; tick++) sim.stepFixed(input.getControlState());
      expect(sim.currState.colliding).toBe(false);
      expect(Math.hypot(sim.currState.x - p.x, sim.currState.z - p.z)).toBeGreaterThan(20);
    }
  });

  it('tapers the widened strip smoothly, only on the parking side, and returns to the stock curb', () => {
    const { fleet, roads } = setup();
    const limit = VEHICLE_CONFIG.vehicleRadius;
    for (const id of ['mint', 'sun', 'iris']) {
      const p = fleet.parked.find(q => q.car.id === id)!;
      const s = roads.querySurface(p.x, p.z);
      const right = (p.x - s.nearestX) * -Math.cos(p.heading) + (p.z - s.nearestZ) * Math.sin(p.heading) > 0 ? 1 : -1;
      // Furthest centre distance from the centreline that is still collision free at along-road f.
      const reach = (f: number, side: number) => {
        let t = 3;
        for (; t < 7; t += 0.005) {
          const q = offset(p, f, side > 0 ? right * (t - s.distanceToCenterline) : -right * (s.distanceToCenterline + t));
          if (roads.resolveVehicleCollisions(q.x, q.z, limit).collided) break;
        }
        return t - 0.005;
      };
      const stock = map.meta.mainRoadHalfWidth + 1.35 - limit;
      let previous = Infinity;
      for (let f = 0; f <= 14; f += 0.5) {
        for (const sign of [-1, 1]) {
          const here = reach(sign * f, 1);
          expect(here).toBeGreaterThanOrEqual(stock - 0.01);
          // The curb never steps by more than the 5 degree taper allows.
          expect(Math.abs(here - reach(sign * (f + 0.5), 1))).toBeLessThan(0.06);
          expect(reach(sign * f, -1)).toBeCloseTo(stock, 1);
        }
        const now = reach(f, 1);
        expect(now).toBeLessThanOrEqual(previous + 0.006);
        previous = now;
        if (f <= 3) expect(now).toBeGreaterThanOrEqual(s.distanceToCenterline + 0.05);
        if (f >= 9.5) expect(now).toBeCloseTo(stock, 1);
      }
    }
  });

  it('approaches and drives away from each bay using its own acceleration and persistent identity', () => {
    for (let i = 0; i < 4; i++) {
      const { fleet, input, sim, place, down } = setup();
      const p = fleet.parked[i];
      if (i) place(offset(p, -0.75, -2.7));
      expect(fleet.target()).toBe(p);
      expect(fleet.prompt()).toBe('[E] ' + p.car.name + ' 탑승');
      expect(fleet.trySwitch(input)).toBe(true);
      expect(fleet.active).toBe(p.car);
      expect(fleet.parkedHit(sim.currState)).toBeNull();
      expect(fleet.parked.some(q => q.car === p.car)).toBe(false);
      down('KeyW');
      sim.stepFixed(input.getControlState());
      expect(sim.currState.vLong).toBeCloseTo(p.car.forwardAccel * FIXED_DT);
      // Pulling out of a verge bay is a normal manoeuvre: steer toward the road, which is
      // on the left of every bay car, before the widened strip tapers away.
      if (i) down('KeyA');
      for (let j = 0; j < 80; j++) {
        if (i && j === 20) input.handleKeyUp({ code: 'KeyA' });
        sim.stepFixed(input.getControlState());
        expect(sim.currState.colliding).toBe(false);
      }
      expect(sim.currState.vLong).toBeGreaterThan(6);
      expect(sim.currState.colliding).toBe(false);
    }
  });
});

describe('E interaction and reset', () => {
  it('consumes one physical E press, releases driving inputs and snaps interpolation, HUD and camera', () => {
    const { input, sim, fleet, down } = setup();
    const starter = fleet.active;
    const target = fleet.parked[0];
    const old = offset(spawn, 0.3, -0.15);
    Object.assign(sim.currState, old, { vLat: 0.2, steerAngle: 0.3, reverseHoldTimer: 1, bodyRoll: 0.05 });
    sim.cameraSnapRequested = false;
    sim.accumulator = 0.01;
    down('KeyW'); down('KeyA'); down('Space'); down('KeyE');
    down('KeyE', true); down('KeyW', true);
    expect(fleet.active).toBe(target.car);
    expect(fleet.parked[0]).toEqual({ ...old, car: starter });
    expect(sim.getInterpolatedState(0)).toEqual(sim.currState);
    expect(sim.currState).toMatchObject({ x: target.x, z: target.z, heading: target.heading,
      vLong: 0, vLat: 0, steerAngle: 0, bodyRoll: 0, reverseHoldTimer: 0, gear: 'N' });
    expect(sim.currState.nearestLandmark).toEqual(sim.roadNetwork!.querySurface(target.x, target.z).nearestLandmark);
    expect(sim.cameraSnapRequested).toBe(true);
    expect(sim.accumulator).toBe(0);
    expect(Object.values(input.getControlState()).every(v => !v)).toBe(true);
    input.handleKeyUp({ code: 'KeyE' });
    down('KeyE');
    expect(fleet.active).toBe(starter);
    expect(sim.currState).toMatchObject(old);
    expect(fleet.parked[0]).toEqual(target);
    input.handleKeyUp({ code: 'KeyW' });
    down('KeyW');
    expect(input.getControlState().throttle).toBe(true);
  });

  it('allows immediate re-entry with the old car directly behind, but ignores ordinary rear targets', () => {
    const { fleet, place, sim, input } = setup();
    const p = fleet.parked[0];
    place(offset(p, 5, 0));
    expect(fleet.target()).toBeNull();
    const behind = offset(p, -5, 0);
    place(behind);
    expect(fleet.trySwitch(input)).toBe(true);
    expect(fleet.prompt()).toContain('코발트');
    expect(fleet.trySwitch(input)).toBe(true);
    expect(sim.currState).toMatchObject(behind);
    expect(fleet.active.id).toBe('cobalt');
  });

  it('uses the same rejection rules for prompt and action at speed, far away, paused or overlapping', () => {
    const { fleet, sim, place, input } = setup();
    const reject = () => {
      expect(fleet.prompt()).toBeNull();
      expect(fleet.trySwitch(input)).toBe(false);
      expect(fleet.active.id).toBe('cobalt');
    };
    sim.currState.vLong = -0.51; reject();
    sim.currState.vLong = 0; sim.currState.vLat = 0.51; reject();
    place(spawn); sim.pause(); reject(); sim.resume();
    place(offset(spawn, -9, 0)); reject();
    place(fleet.parked[0]); reject();
  });

  it('rejects a solid barrier between two otherwise eligible, valid poses', () => {
    const { fleet, roads, input, sim, place } = setup();
    const p = fleet.parked[0], mid = offset(p, -2.85, 0);
    place(offset(p, -5.7, 0));
    expect(fleet.target()).toBe(p);
    const nx = Math.sin(p.heading), nz = Math.cos(p.heading);
    roads.barriers.push({ id: 'test-rail', label: '', kind: 'boundary',
      cx: mid.x, cz: mid.z, nx, nz, tx: -nz, tz: nx, halfWidth: 3, halfThickness: 0.25 });
    expect(fitsRoad(roads, sim.currState, fleet.active)).toBe(true);
    expect(fitsRoad(roads, p, p.car)).toBe(true);
    expect(fleet.prompt()).toBeNull();
    expect(fleet.trySwitch(input)).toBe(false);
  });

  it('chooses the nearest reachable car and breaks symmetric ties by stable ID', () => {
    const { fleet, input } = setup();
    // Fixture with two bays on either side of the pull-off.
    const [coupe, compact] = fleet.parked;
    Object.assign(coupe, offset(spawn, 0, 2.65));
    Object.assign(compact, offset(spawn, 0, -2.65));
    expect(fleet.target()).toBe(coupe);
    Object.assign(compact, offset(spawn, 0, -2.4));
    expect(fleet.target()).toBe(compact);
    expect(fleet.prompt()).toContain(compact.car.name);
    expect(fleet.trySwitch(input)).toBe(true);
    expect(fleet.active).toBe(compact.car);
  });

  it('resets with the active identity and avoids stale saved poses and occupied spawn', () => {
    const { fleet, sim, down, roads, input } = setup();
    const p = fleet.parked[0];
    fleet.trySwitch(input);
    down('KeyR');
    expect(sim.currState).toMatchObject({ x: p.x, z: p.z, heading: p.heading });
    for (const forced of [false, true]) {
      sim.lastSafePose.current = spawn;
      const safe = fleet.reset(forced);
      expect(fleet.parkedHit(safe)).toBeNull();
      expect(fitsRoad(roads, safe, fleet.active)).toBe(true);
      expect(sim.currState).toMatchObject({ ...safe, vLong: 0, vLat: 0 });
      expect(fleet.active).toBe(p.car);
      expect(fleet.parked[0]).toMatchObject(spawn);
    }
  });

  it('skips a gate-adjacent saved point before the base reset can fall back onto the starter', () => {
    const { fleet, sim, input, roads } = setup();
    fleet.trySwitch(input);
    const gate = roads.barriers.find(b => b.kind === 'gate')!;
    const p = { x: gate.cx + 4 * gate.nx, z: gate.cz + 4 * gate.nz, heading: Math.atan2(-gate.nx, -gate.nz) };
    expect(fitsRoad(roads, p, fleet.active)).toBe(true);
    sim.lastSafePose.current = p;
    const safe = fleet.reset();
    expect(fleet.parkedHit(safe)).toBeNull();
    expect(safe).not.toEqual(p);
    expect(sim.getInterpolatedState(0)).toMatchObject(safe);
  });

  it('prefers enough space to accelerate over a save just short of a parked bumper', () => {
    const { fleet, sim } = setup();
    const p = offset(fleet.parked[0], -4.5, 0);
    expect(fleet.parkedHit(p)).toBeNull();
    expect(fleet.parkedHit(offset(p, 1, 0))).toBe('parked:ember');
    sim.lastSafePose.current = p;
    const safe = fleet.reset();
    expect(fleet.parkedHit(offset(safe, 2.5, 0))).toBeNull();
    expect(sim.getInterpolatedState(0)).toMatchObject(safe);
  });

  it.each(['mint', 'sun', 'iris'].flatMap(id => [[id, false], [id, true]]))('R restores a local road pose behind the last save after hitting %s (reverse approach = %s)', (id, reverse) => {
    const { fleet, roads, input, sim, place, down } = setup();
    const p = fleet.parked.find(q => q.car.id === id)!;
    const distance = roads.querySurface(p.x, p.z).distanceToCenterline;
    place({ ...offset(p, reverse ? 30 : -30, 2.6 - distance), heading: p.heading + (reverse ? Math.PI : 0) });
    const parked = [...fleet.parked];
    down('KeyW');
    for (let i = 0; i < 300 && !sim.currState.colliding; i++) sim.stepFixed(input.getControlState());
    const impact = sim.currState;
    expect(impact.lastBarrierId).toBe('parked:' + id);
    const saved = sim.lastSafePose.current!;
    expect(saved).toBeTruthy();
    expect(fleet.parkedHit(offset(saved, 1, 0))).toBe('parked:' + id);
    down('KeyR');
    const safe = sim.lastSafePose.current!;
    const back = (saved.x - safe.x) * Math.sin(saved.heading) + (saved.z - safe.z) * Math.cos(saved.heading);
    expect(back).toBeGreaterThanOrEqual(3);
    expect(Math.hypot(safe.x - impact.x, safe.z - impact.z)).toBeLessThan(9);
    expect(fitsRoad(roads, safe, fleet.active)).toBe(true);
    expect(fleet.parkedHit(safe)).toBeNull();
    expect(sim.getInterpolatedState(0)).toMatchObject({ ...safe, vLong: 0, vLat: 0 });
    expect(input.getControlState().throttle).toBe(false);
    input.handleKeyUp({ code: 'KeyW' });
    down('KeyW');
    for (let i = 0; i < 180; i++) {
      sim.stepFixed(input.getControlState());
      expect(sim.currState.colliding).toBe(false);
    }
    expect(Math.hypot(sim.currState.x - safe.x, sim.currState.z - safe.z)).toBeGreaterThan(18);
    expect(fleet.parked).toEqual(parked);
    expect(fleet.active.id).toBe('cobalt');
  });

  it.each([false, true])('handles an opposite-direction shoulder impact with stale save = %s', stale => {
    const { fleet, roads, sim, place, input, down } = setup();
    expect(fleet.trySwitch(input)).toBe(true);
    const p = fleet.parked.find(q => q.car.id === 'mint')!;
    const distance = roads.querySurface(p.x, p.z).distanceToCenterline;
    const approach = offset(p, 14, 3.15 - distance);
    approach.heading += Math.PI;
    place(approach);
    if (!stale) sim.lastSafePose.current = null;
    down('KeyW');
    for (let i = 0; i < 180 && !sim.currState.colliding; i++) sim.stepFixed(input.getControlState());
    expect(sim.currState.lastBarrierId).toBe('parked:mint');
    const safe = fleet.reset();
    expect(Math.hypot(safe.x - p.x, safe.z - p.z)).toBeLessThan(12);
    expect(Math.cos(safe.heading - approach.heading)).toBeCloseTo(1);
    expect(fleet.active.id).toBe('ember');
    expect(fleet.parkedHit(safe)).toBeNull();
    expect(fitsRoad(roads, safe, fleet.active)).toBe(true);
    const forced = fleet.reset(true);
    expect(Math.hypot(forced.x - spawn.x, forced.z - spawn.z)).toBeLessThan(7);
    expect(fleet.parkedHit(forced)).toBeNull();
  });

  it('stops at a parked bumper at max speed without penetration and allows reversing away', () => {
    const { fleet, sim, place, down, input } = setup();
    const p = fleet.parked[0];
    place(offset(p, -8, 0));
    sim.currState.vLong = VEHICLE_CONFIG.maxForwardSpeed;
    down('KeyW');
    for (let i = 0; i < 5; i++) sim.advanceFrame(0.1, input.getControlState());
    expect(sim.currState.lastBarrierId).toBe('parked:' + p.car.id);
    expect(sim.currState.vLong).toBe(0);
    expect(fleet.parkedHit(sim.currState)).toBeNull();
    const gap = Math.hypot(sim.currState.x - p.x, sim.currState.z - p.z);
    expect(gap).toBeGreaterThanOrEqual(fleet.active.halfLength + p.car.halfLength);
    expect(gap).toBeLessThan(fleet.active.halfLength + p.car.halfLength + 0.07);
    input.handleKeyUp({ code: 'KeyW' }); down('KeyS');
    for (let i = 0; i < 15; i++) sim.stepFixed(input.getControlState());
    expect(sim.currState.vLong).toBeLessThan(-0.9);
  });
});

describe('Three.js fleet', () => {
  it('maintains one real rig per identity over many changes, with neutral parked transforms', () => {
    const { fleet, input, sim } = setup();
    const view = createFleetRig(fleet);
    const cars = [fleet.active, ...fleet.parked.map(p => p.car)];
    const roots = cars.map(car => view.root.getObjectByName(car.id)!);
    for (let i = 0; i < 12; i++) {
      view.updateFromState(sim.currState);
      expect(new Set([fleet.active, ...fleet.parked.map(p => p.car)])).toEqual(new Set(cars));
      for (const c of cars) {
        const rig = view.root.getObjectByName(c.id)!;
        expect(rig).toBe(roots[cars.indexOf(c)]);
        const pose = c === fleet.active ? sim.currState : fleet.parked.find(p => p.car === c)!;
        expect(rig.position.x).toBe(pose.x);
        expect(rig.position.z).toBe(pose.z);
        expect(rig.rotation.y).toBe(pose.heading);
      }
      expect(fleet.trySwitch(input)).toBe(true);
    }
  });

  it('keeps silhouettes inside the body bounds and preserves steering, wheels and lighting', () => {
    const { fleet } = setup();
    const heights = new Set<number>();
    for (const { car } of fleet.parked) {
      const rig = createFleetCar(car);
      const box = new THREE.Box3().setFromObject(rig.bodyGroup, true);
      expect(Math.max(-box.min.x, box.max.x)).toBeLessThan(1.07);
      expect(Math.max(-box.min.z, box.max.z)).toBeLessThan(car.halfLength);
      heights.add(box.max.y);
      rig.updateFromState({ ...createInitialVehicleState(spawn), braking: true, reversing: true, wheelSpin: 2, steerAngle: 0.3 });
      expect(rig.frontWheelPivots.every(w => w.rotation.y === 0.3)).toBe(true);
      expect(rig.wheelSpinMeshes.every(w => w.rotation.x === 2)).toBe(true);
      expect(rig.tailLightMat.emissiveIntensity).toBeGreaterThan(1);
      expect(rig.reverseLightMat.emissiveIntensity).toBeGreaterThan(1);
    }
    expect(heights.size).toBe(3);
  });
});
