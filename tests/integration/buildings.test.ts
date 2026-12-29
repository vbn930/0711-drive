import { describe, expect, it } from 'vitest';
import { GRAVEL_SURFACE_LIFT, ROAD_SURFACE_LIFT } from '../../src/contracts/world.ts';
import { toModelXZ, toWorldXZ, type BuildingEntry } from '../../src/buildings3d/data.ts';
import { createRoadLayer } from '../../src/layers/index.ts';
import { isPoseClear } from '../../src/physics/index.ts';
import * as THREE from 'three';
import { THROTTLE, buildings, campusRoads, createGame, groundPlan, heights } from './realWorld.ts';

const get = (id: string) => buildings.buildings.find((b) => b.id === id)!;
const informatik = get('informatik');
const nwz2 = get('nwz2');

function inside(outline: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [xi, zi] = outline[i];
    const [xj, zj] = outline[j];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) hit = !hit;
  }
  return hit;
}

/** Drives straight from a model-frame point and returns the model-frame path. */
function drive(b: BuildingEntry, from: [number, number], to: [number, number], seconds = 6) {
  const [x, z] = toWorldXZ(b, ...from);
  const [tx, tz] = toWorldXZ(b, ...to);
  const { sim } = createGame({ x, z, heading: Math.atan2(tx - x, tz - z) });
  const path: [number, number][] = [];
  for (let i = 0; i < seconds * 60; i++) {
    sim.advanceFrame(1 / 60, THROTTLE);
    path.push(toModelXZ(b, sim.currState.x, sim.currState.z));
  }
  return path;
}

describe('driving around the two buildings', () => {
  it('closes the courtyards of Informatik, which LoD2 left open', () => {
    const before = createGame(undefined, false).world;
    const after = createGame().world;
    let open = 0;
    for (let x = 3; x < 66; x += 2) {
      for (let z = -78; z < -2; z += 2) {
        const [wx, wz] = toWorldXZ(informatik, x, z);
        const pose = { x: wx, z: wz, heading: 0 };
        if (isPoseClear(before, pose, 2.2)) open++;
        expect(isPoseClear(after, pose, 2.2), `${x},${z}`).toBe(false);
      }
    }
    expect(open).toBeGreaterThan(0);
  });

  it.each([
    ['Informatik from the east', informatik, [85, -40], [30, -40]],
    ['Informatik from the south, into the west courtyard line', informatik, [18, 16], [18, -40]],
    ['Informatik from the south, into the east courtyard line', informatik, [50, 16], [50, -40]],
    ['Informatik from the north', informatik, [20, -96], [20, -40]],
    ['Informatik from the west', informatik, [-14, -40], [30, -40]],
    ['NWZ II from the west', nwz2, [-14, -40], [10, -40]],
  ] as [string, BuildingEntry, [number, number], [number, number]][])('stops the car at %s', (_n, b, from, to) => {
    const path = drive(b, from, to);
    expect(path.some(([x, z]) => inside(b.colliders.outlines[0], x, z))).toBe(false);
    const travelled = Math.hypot(path.at(-1)![0] - from[0], path.at(-1)![1] - from[1]);
    expect(travelled).toBeGreaterThan(1);
  });

  it('lets the car into the covered drive on the west side of NWZ II, closed in LoD2', () => {
    const [x, z] = toWorldXZ(nwz2, 3, 10.75);
    const [ax, az] = toWorldXZ(nwz2, 4, 10.75);
    const pose = { x, z, heading: Math.atan2(ax - x, az - z) };
    expect(isPoseClear(createGame().world, pose, 2.2)).toBe(true);
    expect(isPoseClear(createGame(undefined, false).world, pose, 2.2)).toBe(false);
  });

  it('blocks no open ground that LoD2 left free, apart from bollards and sign pillars', () => {
    const before = createGame(undefined, false).world;
    const after = createGame().world;
    for (const b of buildings.buildings) {
      const main = b.colliders.outlines[0];
      const solids = [
        ...b.colliders.circles.map(([x, z]) => [x, z]),
        ...b.colliders.outlines.slice(1).map((o) => o[0]),
      ];
      for (let x = -30; x < 95; x += 2.5) {
        for (let z = -105; z < 85; z += 2.5) {
          // The body discs of the car, 1.2 m around its axis along the model's z, touch the drawn wall.
          const touches = [-1.2, 0, 1.2].some((dx) =>
            [-2.4, -1.2, 0, 1.2, 2.4].some((dz) => inside(main, x + dx, z + dz)));
          if (touches || solids.some(([sx, sz]) => Math.hypot(sx - x, sz - z) < 4)) continue;
          const [wx, wz] = toWorldXZ(b, x, z);
          const pose = { x: wx, z: wz, heading: b.rotationYRad };
          if (isPoseClear(before, pose, 2.2) && !isPoseClear(after, pose, 2.2)) {
            throw new Error(`${b.id}: model point ${x},${z} is blocked by nothing visible`);
          }
        }
      }
    }
  });

  it('stops the car at the bollards and sign pillar in front of the south door', () => {
    const { world } = createGame();
    for (const [x, z] of [[34.2, 2.2], [38.2, 2.8]]) {
      const [wx, wz] = toWorldXZ(informatik, x, z);
      expect(isPoseClear(world, { x: wx, z: wz, heading: 0 }, 2.2)).toBe(false);
    }
  });
});

describe('wheels on the made ground', () => {
  it('has no lift in the car parks and keeps it on streets and elsewhere', () => {
    const { world } = createGame();
    const lift = (x: number, z: number) => {
      const s = world.heights.sample(x, z)!;
      return s.driveY - s.terrainY;
    };
    expect(lift(-117, -118.2)).toBe(0); // an aisle of the car park
    expect(lift(-117, -145)).toBe(0);
    expect(lift(-82, -122)).toBeCloseTo(ROAD_SURFACE_LIFT, 6);
    const other = campusRoads.parkingAreas.find((a) => !groundPlan.covers(a[0], a[1]))!;
    const cx = other.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b) / (other.length / 2);
    const cz = other.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b) / (other.length / 2);
    expect([0, GRAVEL_SURFACE_LIFT, ROAD_SURFACE_LIFT].some((l) => Math.abs(lift(cx, cz) - l) < 1e-6)).toBe(true);
  });

  it('draws no road ribbon, kerb or line inside a car park, and changes no other chunk', () => {
    const chunk = { id: 'c', originX: -250, originZ: -250, size: 250, stride: 1 as const };
    const meshes = (plan: typeof groundPlan | undefined, c = chunk) => {
      const group = createRoadLayer(campusRoads, heights, plan).mount(c)!;
      return new Map(group.children.map((m) => [m.name, (m as THREE.Mesh).geometry]));
    };
    const plain = meshes(undefined);
    const made = meshes(groundPlan);
    for (const [name, geometry] of made) {
      const p = geometry.getAttribute('position');
      expect(p.count).toBeLessThanOrEqual(plain.get(name)!.getAttribute('position').count);
      for (let i = 0; i < p.count; i += 4) {
        const all = [0, 1, 2, 3].every((k) => groundPlan.isLot(p.getX(i + k), p.getZ(i + k)));
        expect(all, `${name} quad ${i / 4}`).toBe(false);
      }
    }
    expect(made.get('road-shoulders:c')!.getAttribute('position').count)
      .toBeLessThan(plain.get('road-shoulders:c')!.getAttribute('position').count);
    const other = { ...chunk, originX: 0 };
    for (const [name, geometry] of meshes(groundPlan, other)) {
      expect(geometry.getAttribute('position').count).toBe(meshes(undefined, other).get(name)!.getAttribute('position').count);
    }
  });
});
