import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BODY_DISC_RADIUS } from '../../src/contracts/drive.ts';
import { GRAVEL_SURFACE_LIFT, ROAD_SURFACE_LIFT } from '../../src/contracts/world.ts';
import { lod2Group, modelGroup, toModelXZ, toWorldXZ, type BuildingEntry } from '../../src/buildings3d/data.ts';
import { createRoadLayer } from '../../src/layers/index.ts';
import { discOffsets, isPoseClear } from '../../src/physics/index.ts';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { THROTTLE, buildings, campusRoads, createGame, groundPlan, heights } from './realWorld.ts';

const get = (id: string) => buildings.buildings.find((b) => b.id === id)!;
const informatik = get('informatik');
const nwz2 = get('nwz2');

describe('IWZ eastern approaches in the campus collision world', () => {
  it.each([
    ['iwz1', 30.4, -65, -32],
    ['iwz2', 45, -34, -4],
  ] as const)('keeps the %s approach clear with either model or LoD2 colliders', (id, localX, startZ, endZ) => {
    const building = get(id);
    const [x0, z0] = toWorldXZ(building, localX, startZ);
    const [x1, z1] = toWorldXZ(building, localX, endZ);
    const heading = Math.atan2(x1 - x0, z1 - z0);
    for (const models of [true, false]) {
      const { world } = createGame(undefined, models);
      for (let localZ = startZ; localZ <= endZ; localZ += 0.5) {
        const [x, z] = toWorldXZ(building, localX, localZ);
        expect(isPoseClear(world, { x, z, heading }, 2.2), `${id} z=${localZ}, models=${models}`).toBe(true);
      }
    }
  });
});

function inside(outline: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [xi, zi] = outline[i];
    const [xj, zj] = outline[j];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) hit = !hit;
  }
  return hit;
}

/** Whether any body disc of a pose touches or sits inside one of the world-space colliders. */
function touchesColliders(
  pose: { x: number; z: number; heading: number },
  outlines: readonly (readonly [number, number])[][],
  circles: readonly (readonly [number, number, number])[],
): boolean {
  for (const offset of discOffsets(2.2)) {
    const cx = pose.x + Math.sin(pose.heading) * offset;
    const cz = pose.z + Math.cos(pose.heading) * offset;
    for (const ring of outlines) {
      if (inside(ring, cx, cz)) return true;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const length2 = dx * dx + dz * dz;
        const t = length2 > 0 ? Math.max(0, Math.min(1, ((cx - a[0]) * dx + (cz - a[1]) * dz) / length2)) : 0;
        if (Math.hypot(cx - a[0] - dx * t, cz - a[1] - dz * t) <= BODY_DISC_RADIUS) return true;
      }
    }
    for (const [x, z, radius] of circles) {
      if (Math.hypot(cx - x, cz - z) <= BODY_DISC_RADIUS + radius) return true;
    }
  }
  return false;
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
    // Each building is tested on its own so another model's colliders cannot mask or cause a result.
    const isolated = (only: BuildingEntry | null) => {
      const world = createGame().world;
      for (const entry of buildings.buildings) {
        const on = entry.id === only?.id;
        world.setGroupEnabled(modelGroup(entry.id), on);
        world.setGroupEnabled(lod2Group(entry.id), !on);
      }
      return world;
    };
    // This heuristic assumes one main outline and small pillars; IZ also has height-aware
    // surface/volume colliders and uses the independent exhaustive GLB/body-height audit in
    // building-collider-alignment.test.ts. The Mensa stands on columns: its colliders are
    // compared with the model itself below.
    for (const b of buildings.buildings.filter((entry) =>
      entry.id !== 'mensa' && !entry.colliders.surfaces?.length && !entry.colliders.volumes?.length)) {
      const before = isolated(null);
      const after = isolated(b);
      const main = b.colliders.outlines[0];
      const extras = [...b.colliders.outlines.slice(1), ...(b.colliders.holes ?? [])];
      const distanceTo = (ring: readonly (readonly [number, number])[], x: number, z: number) => {
        let best = Infinity;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [ax, az] = ring[j], [bx, bz] = ring[i];
          const dx = bx - ax, dz = bz - az;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
          best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
        }
        return best;
      };
      for (let x = -30; x < 95; x += 2.5) {
        for (let z = -105; z < 85; z += 2.5) {
          // The body discs of the car, 1.2 m around its axis along the model's z, touch the drawn wall.
          const touches = [-1.2, 0, 1.2].some((dx) =>
            [-2.4, -1.2, 0, 1.2, 2.4].some((dz) => inside(main, x + dx, z + dz)));
          if (touches) continue;
          if (extras.some((ring) => inside(ring, x, z) || distanceTo(ring, x, z) < 4)) continue;
          if (b.colliders.circles.some(([sx, sz]) => Math.hypot(sx - x, sz - z) < 4)) continue;
          const [wx, wz] = toWorldXZ(b, x, z);
          const pose = { x: wx, z: wz, heading: b.rotationYRad };
          if (isPoseClear(before, pose, 2.2) && !isPoseClear(after, pose, 2.2)) {
            throw new Error(`${b.id}: model point ${x},${z} is blocked by nothing visible`);
          }
        }
      }
    }
  }, 30_000); // Builds an isolated collision world per building; can exceed 5 s on a busy PC.

  it('leaves the open ground around IWZ I and IWZ II free of invisible barriers', () => {
    const isolated = (onlyIds: string[]) => {
      const world = createGame().world;
      for (const entry of buildings.buildings) {
        const on = onlyIds.includes(entry.id);
        world.setGroupEnabled(modelGroup(entry.id), on);
        world.setGroupEnabled(lod2Group(entry.id), !on);
      }
      return world;
    };
    const before = isolated([]);
    const after = isolated(['iwz1', 'iwz2']);
    const pair = [get('iwz1'), get('iwz2')];
    // Both buildings consist of several collider outlines; none is a single main body.
    const outlines = pair.flatMap((b) =>
      b.colliders.outlines.map((ring) => ring.map(([x, z]) => toWorldXZ(b, x, z))));
    const circles = pair.flatMap((b) =>
      b.colliders.circles.map(([x, z, radius]) => {
        const [wx, wz] = toWorldXZ(b, x, z);
        return [wx, wz, radius] as const;
      }));
    let blocked = 0;
    for (const b of pair) {
      const points = b.colliders.outlines.flatMap((ring) => ring.map(([x, z]) => toWorldXZ(b, x, z)));
      const minX = Math.min(...points.map(([x]) => x)) - 15;
      const maxX = Math.max(...points.map(([x]) => x)) + 15;
      const minZ = Math.min(...points.map(([, z]) => z)) - 15;
      const maxZ = Math.max(...points.map(([, z]) => z)) + 15;
      for (let x = Math.ceil(minX / 2.5) * 2.5; x <= maxX; x += 2.5) {
        for (let z = Math.ceil(minZ / 2.5) * 2.5; z <= maxZ; z += 2.5) {
          const pose = { x, z, heading: b.rotationYRad };
          if (!isPoseClear(before, pose, 2.2) || isPoseClear(after, pose, 2.2)) continue;
          blocked++;
          if (!touchesColliders(pose, outlines, circles)) {
            throw new Error(`${b.id}: world point ${x.toFixed(2)},${z.toFixed(2)} is blocked by nothing visible`);
          }
        }
      }
    }
    expect(blocked).toBeGreaterThan(0);
  });

  it('stops the car at the bollards and sign pillar in front of the south door', () => {
    const { world } = createGame();
    for (const [x, z] of [[34.2, 2.2], [38.2, 2.8]]) {
      const [wx, wz] = toWorldXZ(informatik, x, z);
      expect(isPoseClear(world, { x: wx, z: wz, heading: 0 }, 2.2)).toBe(false);
    }
  });
});

describe('NWZ II model geometry at the covered drive', () => {
  it.each([
    ['near', nwz2.detailedGlb],
    ['far', nwz2.distantGlb],
  ] as const)('leaves the approach clear and the terrain as the drive floor in the %s GLB', async (_lod, file) => {
    // The committed delivery asset, not the source script or collider outline.
    const packed = new Uint8Array(fs.readFileSync(path.resolve('assets/world/buildings', file)));
    const bytes = await new Response(new Blob([packed]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const { scene } = await new GLTFLoader().parseAsync(bytes, '');
    const meshes: THREE.Mesh[] = [];
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      meshes.push(object);
      // Also detect a hidden back face or misplaced solid in this recess.
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.side = THREE.DoubleSide;
    });
    expect(meshes.length).toBeGreaterThan(0);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster();
    for (const x of [1, 3, 5]) {
      for (const z of [9, 10.75, 12]) {
        const [wx, wz] = toWorldXZ(nwz2, x, z);
        const ground = heights.sample(wx, wz);
        expect(ground, `terrain sample at ${x},${z}`).not.toBeNull();
        const terrainY = ground!.terrainY;
        ray.set(new THREE.Vector3(x, 2, z), new THREE.Vector3(0, -1, 0));
        const hits = ray.intersectObjects(meshes, false);
        for (const hit of hits) {
          expect(hit.point.y + nwz2.worldPosition[1], `floor at ${x},${z}`).toBeLessThanOrEqual(terrainY + 0.05);
        }
      }
    }
    ray.set(new THREE.Vector3(-1, 1, 10.75), new THREE.Vector3(1, 0, 0));
    const hits = ray.intersectObjects(meshes, false);
    const hit = hits[0];
    expect(hit, 'the recess must still have a back wall').toBeDefined();
    expect(hit.point.x, 'visible wall matches the collider at x = 8').toBeCloseTo(8, 5);
    if (_lod === 'near') {
      const glass = hits.find(h => h.object.name === 'glass');
      const backing = hits.find(h => h.object.name === 'concrete_precast');
      expect(glass?.point.x).toBeCloseTo(8, 5);
      expect(backing?.point.x).toBeCloseTo(8.02, 5);
      expect(backing!.point.x-glass!.point.x).toBeGreaterThan(0.01);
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
    const area=(geometry:THREE.BufferGeometry)=>{
      const p=geometry.getAttribute('position'),idx=geometry.getIndex()!;let sum=0;
      for(let i=0;i<idx.count;i+=3){const [a,b,c]=[0,1,2].map(k=>idx.getX(i+k));sum+=Math.abs((p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a))-(p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a)))*.5;}
      return sum;
    };
    const lots=(groundPlan.lotRings??[]).flatMap(r=>THREE.ShapeUtils.triangulateShape(r.map(([x,z])=>new THREE.Vector2(x,z)),[]).map(t=>t.map(i=>r[i])));
    expect(lots.length).toBeGreaterThan(0);
    type P=readonly[number,number];
    const cross=(a:P,b:P,c:P)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    const polyArea=(p:readonly P[])=>Math.abs(p.reduce((s,a,i)=>s+a[0]*p[(i+1)%p.length][1]-a[1]*p[(i+1)%p.length][0],0))*.5;
    // Exact overlap of each actual emitted triangle and authored lot triangle.
    // Unlike the old four-consecutive-vertices assertion this handles clipped
    // indexed polygons, including narrow partial overlaps.
    for (const [name, geometry] of made) {
      const p=geometry.getAttribute('position'),idx=geometry.getIndex()!;let overlap=0;
      expect(area(geometry)).toBeLessThanOrEqual(area(plain.get(name)!)+.001);
      for(let i=0;i<idx.count;i+=3){const tri=[0,1,2].map(k=>{const v=idx.getX(i+k);return [p.getX(v),p.getZ(v)] as P;});
        for(const lot of lots){let poly=tri;const sign=Math.sign(cross(lot[0],lot[1],lot[2]));
          for(let e=0;e<3&&poly.length;e++){const out:P[]=[];for(let j=0;j<poly.length;j++){const a=poly[j],b=poly[(j+1)%poly.length],da=sign*cross(lot[e],lot[(e+1)%3],a),db=sign*cross(lot[e],lot[(e+1)%3],b);if(da>=0)out.push(a);if(da*db<0){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}poly=out;}
          overlap+=polyArea(poly);
        }
      }
      expect(overlap,`${name} exact plan overlap with lots (Float32 coordinates)`).toBeLessThan(.01);
    }
    expect(area(made.get('road-shoulders:c')!)).toBeLessThan(area(plain.get('road-shoulders:c')!));
    const other = { ...chunk, originX: 0 };
    // The reference geometry is read-only throughout these comparisons; build
    // the unaffected original chunk once instead of once per mesh name.
    const originalOther = meshes(undefined,other);
    for (const [name, geometry] of meshes(groundPlan, other)) {
      const original=originalOther.get(name)!;
      expect(geometry.getAttribute('position').array).toEqual(original.getAttribute('position').array);
      expect(geometry.getIndex()!.array).toEqual(original.getIndex()!.array);
    }
  });
});
