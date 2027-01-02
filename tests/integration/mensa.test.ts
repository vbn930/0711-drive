/** The Mensa as delivered: the road below it, its east terrace and its colliders, measured on the packed GLB files. */
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { beforeAll, describe, expect, it } from 'vitest';
import routeJson from '../../assets/world/campus/route.json';
import modelData from '../../experiments/v04-mensa/data/mensa.json';
import { lod2Group, modelGroup } from '../../src/buildings3d/data.ts';
import { groundUnder, isPoseClear } from '../../src/physics/index.ts';
import { THROTTLE, NEUTRAL, buildings, createGame, heights } from './realWorld.ts';

const mensa = buildings.buildings.find((b) => b.id === 'mensa')!;
const LODS = ['near', 'far'] as const;
const CLEAR_M = 4.5;
const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);

const angle = (modelData.values.angleDeg.value * Math.PI) / 180;
/** Building frame of the model data (u east, v south) to world x/z. */
const toWorld = (u: number, v: number): [number, number] => [
  mensa.worldPosition[0] + u * Math.cos(angle) - v * Math.sin(angle),
  mensa.worldPosition[2] + u * Math.sin(angle) + v * Math.cos(angle),
];
const DECK = modelData.values.cafeteria.value.deck;
const bank = modelData.values.terraceBank.value as [number, number][];
const mix = (a: readonly number[], b: readonly number[], t: number): [number, number] =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const [bankNW, bankNE, bankSE, bankSW] = bank;

const models = {} as Record<(typeof LODS)[number], THREE.Mesh[]>;
const ray = new THREE.Raycaster();

function firstHit(lod: (typeof LODS)[number], from: [number, number, number], direction: THREE.Vector3, far = Infinity) {
  ray.set(new THREE.Vector3(...from), direction);
  ray.far = far;
  return ray.intersectObjects(models[lod], false)[0];
}

beforeAll(async () => {
  for (const lod of LODS) {
    const file = path.resolve('assets/world/buildings', lod === 'near' ? mensa.detailedGlb : mensa.distantGlb);
    const bytes = await new Response(new Blob([new Uint8Array(fs.readFileSync(file))]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const { scene } = await new GLTFLoader().parseAsync(bytes, '');
    scene.position.set(...mensa.worldPosition);
    scene.rotation.y = mensa.rotationYRad;
    scene.updateMatrixWorld(true);
    models[lod] = [];
    scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      // A hidden back face in the road counts too.
      (o.material as THREE.Material).side = THREE.DoubleSide;
      models[lod].push(o);
    });
  }
});

describe('the road below the Mensa', () => {
  // The recorded centre line of the passage, 10 m longer at both ends.
  const line = routeJson.passThrough.find((p) => p.buildingId === 'DEBW_5221000Qycz')!.centerline
    .map((p) => (p.length === 3 ? [p[0], p[2]] : p) as [number, number]);
  const stations: { x: number; z: number; tx: number; tz: number }[] = [];
  for (let i = 0; i + 1 < line.length; i++) {
    const length = Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]);
    const tx = (line[i + 1][0] - line[i][0]) / length;
    const tz = (line[i + 1][1] - line[i][1]) / length;
    const from = i === 0 ? -10 : 0;
    const to = i + 2 === line.length ? length + 10 : length;
    for (let s = from; s < to; s += 0.5) stations.push({ x: line[i][0] + tx * s, z: line[i][1] + tz * s, tx, tz });
  }

  for (const lod of LODS) it(`has at least 4.5 m of clear height over the whole width in the ${lod} model`, () => {
    let lowest = Infinity;
    let covered = 0;
    for (const { x, z, tx, tz } of stations) {
      for (let across = -3; across <= 3; across += 0.5) {
        const px = x - tz * across;
        const pz = z + tx * across;
        const drive = heights.sample(px, pz)!.terrainY + 0.06;
        const hit = firstHit(lod, [px, drive, pz], UP);
        if (!hit) continue;
        covered++;
        lowest = Math.min(lowest, hit.distance);
      }
    }
    console.info(`Mensa ${lod}: lowest clear height ${lowest.toFixed(2)} m`);
    expect(covered, 'the building is above the road').toBeGreaterThan(500);
    expect(lowest).toBeGreaterThanOrEqual(CLEAR_M);
  }, lod === 'near' ? 30_000 : 5_000); // Raycasts every road station against the detailed near model; can exceed 5 s on a busy PC.

  it.each(LODS)('has nothing standing in it in the %s model', (lod) => {
    for (const { x, z, tx, tz } of stations.filter((_, i) => i % 2 === 0)) {
      const drive = heights.sample(x, z)!.terrainY + 0.06;
      for (const y of [0.3, 1, 2, 3, 4.4]) {
        for (const side of [-1, 1]) {
          const hit = firstHit(lod, [x, drive + y, z], new THREE.Vector3(-tz * side, 0, tx * side), 3.3);
          expect(hit?.point, `${x.toFixed(1)}, ${z.toFixed(1)} at ${y} m`).toBeUndefined();
        }
      }
    }
  });
});

describe('the colliders of the Mensa', () => {
  /** Shortest distance on the map from a point to what the near model has between two heights. */
  function modelDistance() {
    const cell = 4;
    const grid = new Map<string, number[][][]>();
    for (const mesh of models.near) {
      const p = mesh.geometry.getAttribute('position');
      const index = mesh.geometry.getIndex()!;
      for (let i = 0; i < index.count; i += 3) {
        const tri = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, index.getX(i + k)).applyMatrix4(mesh.matrixWorld).toArray());
        if (Math.min(...tri.map((q) => q[1])) > 7) continue; // far above every car
        const [x0, x1] = [Math.min(...tri.map((q) => q[0])), Math.max(...tri.map((q) => q[0]))];
        const [z0, z1] = [Math.min(...tri.map((q) => q[2])), Math.max(...tri.map((q) => q[2]))];
        for (let x = Math.floor(x0 / cell); x <= Math.floor(x1 / cell); x++) {
          for (let z = Math.floor(z0 / cell); z <= Math.floor(z1 / cell); z++) {
            const key = `${x},${z}`;
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key)!.push(tri);
          }
        }
      }
    }
    const cut = (poly: number[][], y: number, sign: number) => poly.flatMap((q, i) => {
      const r = poly[(i + 1) % poly.length];
      const [d, e] = [(q[1] - y) * sign, (r[1] - y) * sign];
      const out = d >= 0 ? [q] : [];
      if (d * e < 0) out.push(q.map((v, k) => v + ((r[k] - v) * d) / (d - e)));
      return out;
    });
    return (x: number, z: number, low: number, high: number) => {
      let best = Infinity;
      for (let i = Math.floor(x / cell) - 1; i <= Math.floor(x / cell) + 1; i++) {
        for (let j = Math.floor(z / cell) - 1; j <= Math.floor(z / cell) + 1; j++) {
          for (const tri of grid.get(`${i},${j}`) ?? []) {
            const poly = cut(cut(tri, low, 1), high, -1);
            let sides = 0;
            poly.forEach((q, k) => {
              const r = poly[(k + 1) % poly.length];
              const [dx, dz] = [r[0] - q[0], r[2] - q[2]];
              const t = Math.max(0, Math.min(1, ((x - q[0]) * dx + (z - q[2]) * dz) / (dx * dx + dz * dz || 1)));
              best = Math.min(best, Math.hypot(x - q[0] - dx * t, z - q[2] - dz * t));
              sides += Math.sign(dx * (z - q[2]) - dz * (x - q[0]));
            });
            if (poly.length > 2 && Math.abs(sides) === poly.length) best = 0;
          }
        }
      }
      return best;
    };
  }

  it('stop the car exactly where the near model has something at car height', () => {
    const { world } = createGame();
    // Isolate this model; other hand-made buildings in neighbouring chunks are not part of this check.
    for (const entry of buildings.buildings) {
      if (entry.id === mensa.id) continue;
      world.setGroupEnabled(modelGroup(entry.id), false);
      world.setGroupEnabled(lod2Group(entry.id), true);
    }
    const before = createGame(undefined, false).world;
    const distance = modelDistance();
    let blocked = 0;
    let free = 0;
    const wrong: string[] = [];
    for (let u = -58; u <= 76; u += 1) {
      for (let v = -47; v <= 47; v += 1) {
        const [x, z] = toWorld(u, v);
        const ground = heights.heightAt(x, z)!;
        const visible = distance(x, z, ground + 0.3, ground + 1.7);
        if (world.isClear(x, z, 1)) {
          free++;
          if (visible < 0.85) wrong.push(`u ${u}, v ${v}: the car would be ${visible.toFixed(2)} m from the model`);
        } else if (before.isClear(x, z, 1)) {
          // Newly blocked: a wall or post beside the car, or the spot is inside the solid building.
          blocked++;
          const inside = mensa.colliders.outlines.some((ring) => insideRing(ring, x - mensa.worldPosition[0], z - mensa.worldPosition[2]));
          if (visible > 1.15 && !inside) wrong.push(`u ${u}, v ${v}: blocked, but the model is ${visible.toFixed(2)} m away`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(free).toBeGreaterThan(4000);
    expect(blocked).toBeGreaterThan(80);
  }, 30_000); // Raycasts the whole Mensa footprint against the model; can exceed 5 s on a busy PC.
});

function insideRing(ring: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) inside = !inside;
  }
  return inside;
}

describe('the east terrace', () => {
  it.each(LODS)('goes on to the plaza on one level in the %s model and ends in the ground', (lod) => {
    const top = (u: number, v: number) => {
      const [x, z] = toWorld(u, v);
      return firstHit(lod, [x, DECK + 0.5, z], DOWN)?.point.y ?? -Infinity;
    };
    for (let u = 50; u < 61.5; u += 0.25) expect(top(u, 35.6), `bridge at ${u}`).toBeCloseTo(DECK, 1);
    for (let t = 0; t < 1; t += 0.02) {
      expect(top(...mix(mix(bankNW, bankSW, 0.5), mix(bankNE, bankSE, 0.5), t)), `bank at ${t}`).toBeCloseTo(DECK, 1);
    }
    // The end lies in the terrain, at most a few centimetres deep: no step and no gap to look through.
    for (let t = 0; t <= 1; t += 0.05) {
      const terrain = heights.heightAt(...toWorld(...mix(bankSE, bankNE, t)))!;
      expect(terrain - DECK, `end at ${t}`).toBeGreaterThan(-0.05);
      expect(terrain - DECK, `end at ${t}`).toBeLessThan(0.1);
    }
  });

  it('has a foot in the ground under every edge that stands on something', () => {
    for (const [u, v] of [...bank, [53.65, 37.2], [53.65, -3.25], [37.95, -6.45]] as [number, number][]) {
      const [x, z] = toWorld(u, v);
      expect(modelLowest(x, z), `${u}, ${v}`).toBeLessThan(heights.heightAt(x, z)! - 0.3);
    }
    function modelLowest(x: number, z: number) {
      const box = new THREE.Box3();
      let low = Infinity;
      for (const mesh of models.near) {
        const p = mesh.geometry.getAttribute('position');
        for (let i = 0; i < p.count; i++) {
          const point = new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
          if (Math.hypot(point.x - x, point.z - z) < 0.5) low = Math.min(low, box.setFromPoints([point]).min.y);
        }
      }
      return low;
    }
  });

  /** Drives at the bank until contact, then backs away. */
  function driveAndReturn(from: [number, number], to: [number, number]) {
    const [x, z] = toWorld(...from);
    const [tx, tz] = toWorld(...to);
    const start = { x, z, heading: Math.atan2(tx - x, tz - z) };
    const { sim, world } = createGame(start);
    expect(isPoseClear(world, start, 2.29), `start ${from}`).toBe(true);
    let contact = false;
    let peak = 0;
    const step = (input: typeof THROTTLE) => {
      const y = sim.currState.y;
      sim.stepFixed(input);
      peak = Math.max(peak, Math.abs(sim.currState.y - y));
      const car = sim.currState;
      const wheels = groundUnder(world.heights, car.x, car.z, car.heading);
      expect(Math.abs(car.y - wheels.y), 'wheels on the ground').toBeLessThan(0.05);
    };
    for (let i = 0; i < 360 && !contact; i++) {
      step(THROTTLE);
      contact = sim.currState.lastBarrierId === 'building:mensa' && sim.currState.colliding;
    }
    const at = { x: sim.currState.x, z: sim.currState.z };
    for (let i = 0; i < 240; i++) step({ ...NEUTRAL, brake: true });
    return { contact, peak, back: Math.hypot(sim.currState.x - at.x, sim.currState.z - at.z) };
  }

  it.each([
    ['from the plaza onto the footbridge', [80, 46], [68, 39.5]],
    ['from below, up the slope beside the plaza', [57, 45], [66, 38]],
    ['from the garden, under the footbridge', [57.5, 28], [57.5, 60]],
  ] as [string, [number, number], [number, number]][])('keeps a car on the ground: %s', (name, from, to) => {
    const r = driveAndReturn(from, to);
    // Under the footbridge there is room for a car; everywhere else it must stop and get away again.
    if (!name.includes('under')) {
      expect(r.contact).toBe(true);
      expect(r.back).toBeGreaterThan(1);
    }
    expect(r.peak).toBeLessThan(0.2);
  });
});
