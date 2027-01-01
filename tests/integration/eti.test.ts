/** ETI I/II as delivered: LoD2 replacement, translucent glass roof, exact rings, car-height colliders, courtyard and pergola. */
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { beforeAll, describe, expect, it } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import { parseBuildingsData, toModelXZ, toWorldXZ } from '../../src/buildings3d/data.ts';
import { createSharedMaterials } from '../../src/buildings3d/materials.ts';
import { parseChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';
import { isPoseClear } from '../../src/physics/index.ts';
import { buildings, createGame, heights } from './realWorld.ts';

const data = parseBuildingsData(raw);
const eti = data.buildings.find((b) => b.id === 'eti')!;
const manifest = JSON.parse(fs.readFileSync(path.resolve('assets/world/campus/manifest.json'), 'utf8'));
const chunk = manifest.chunks.find((c: { id: string }) => c.id === eti.chunk);
const lod2: any = parseChunkBuildings(fs.readFileSync(path.resolve('assets/world/campus', chunk.buildings.file), 'utf8'));
const down = (file: string) => new Response(new Blob([new Uint8Array(fs.readFileSync(path.resolve('assets/world/buildings', file)))])
  .stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
const glbJson = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  const length = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
};
const inside = (ring: readonly (readonly [number, number])[], x: number, z: number): boolean => {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) hit = !hit;
  }
  return hit;
};
const solidAt = (x: number, z: number): boolean => {
  if ((eti.colliders.holes ?? []).some((h) => inside(h, x, z))) return false;
  if (eti.colliders.outlines.some((o) => inside(o, x, z))) return true;
  return eti.colliders.circles.some(([cx, cz, r]) => Math.hypot(x - cx, z - cz) <= r);
};
let nearMeshes: THREE.Mesh[] = [];
let farMeshes: THREE.Mesh[] = [];
let nearJson: ReturnType<typeof glbJson>;
let farJson: ReturnType<typeof glbJson>;

beforeAll(async () => {
  const [near, far] = await Promise.all([down(eti.detailedGlb), down(eti.distantGlb)]);
  nearJson = glbJson(near);
  farJson = glbJson(far);
  for (const [buffer, target] of [[near, nearMeshes], [far, farMeshes]] as const) {
    const { scene } = await new GLTFLoader().parseAsync(buffer, '');
    scene.updateMatrixWorld(true);
    scene.traverse((o) => { if (o instanceof THREE.Mesh) target.push(o); });
  }
});
type P3 = [number, number, number];
const sub3 = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function meshTriangles(meshes: THREE.Mesh[]): P3[][] {
  const out: P3[][] = [];
  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute('position');
    const idx = mesh.geometry.getIndex();
    const v = (i: number): P3 => {
      const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      return [p.x, p.y, p.z];
    };
    for (let i = 0; i < (idx?.count ?? pos.count); i += 3) {
      out.push([v(idx ? idx.getX(i) : i), v(idx ? idx.getX(i + 1) : i + 1), v(idx ? idx.getX(i + 2) : i + 2)]);
    }
  }
  return out;
}
function rayHits(tris: P3[][], start: P3, dir: P3, max: number): number {
  let hits = 0;
  for (const [a, b, c] of tris) {
    const e1 = sub3(b, a), e2 = sub3(c, a), h = cross3(dir, e2), det = dot3(e1, h);
    if (Math.abs(det) < 1e-9) continue;
    const s = sub3(start, a), u = dot3(s, h) / det;
    if (u < 0 || u > 1) continue;
    const q = cross3(s, e1), v = dot3(dir, q) / det;
    if (v < 0 || u + v > 1) continue;
    const d = dot3(e2, q) / det;
    if (d > 1e-5 && d <= max) hits++;
  }
  return hits;
}
function clipBox(poly: P3[], axis: 0 | 1 | 2, value: number, sign: 1 | -1): P3[] {
  const out: P3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const pin = sign * (p[axis] - value) >= -1e-9, qin = sign * (q[axis] - value) >= -1e-9;
    if (pin) out.push(p);
    if (pin !== qin) {
      const k = (value - p[axis]) / (q[axis] - p[axis]);
      out.push([0, 1, 2].map((j) => p[j] + (q[j] - p[j]) * k) as P3);
    }
  }
  return out;
}
function intersectsBox(tri: P3[], box: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }): boolean {
  let poly = tri.map((p) => [...p] as P3);
  for (const [axis, value, sign] of [
    [0, box.x0, 1], [0, box.x1, -1], [1, box.y0, 1], [1, box.y1, -1], [2, box.z0, 1], [2, box.z1, -1],
  ] as const) {
    poly = clipBox(poly, axis, value, sign);
    if (poly.length < 3) return false;
  }
  let area = 0;
  for (let i = 1; i + 1 < poly.length; i++) area += Math.hypot(...cross3(sub3(poly[i], poly[0]), sub3(poly[i + 1], poly[0]))) / 2;
  return area > 1e-6;
}

describe('ETI I/II registration and material', () => {
  it('replaces the LoD2 body Qxmf only and leaves the separate lecture halls QyG2', () => {
    expect(eti.chunk).toBe('c_2030_21597');
    expect(eti.hideLod2Ids).toEqual(['DEBW_5221000Qxmf']);
    expect(data.buildings.flatMap((b) => b.hideLod2Ids)).not.toContain('DEBW_5221000QyG2');
    const halls = parseChunkBuildings(fs.readFileSync(path.resolve('assets/world/campus/chunks/c_2030_21596/buildings.json'), 'utf8'));
    expect(halls.buildings.some((b: { id: string }) => b.id === 'DEBW_5221000QyG2')).toBe(true);
    expect(eti.worldPosition).toEqual([-322, 0, -310]);
    expect(eti.attribution).toContain('Daten verändert');
    expect(eti.attribution).not.toContain('ver?ndert');
  });

  it('uses the shared glass texture for glass_roof with clean alpha/depth rendering at zero extra texture', () => {
    const glass = data.materials.glass;
    const roof = data.materials.glass_roof;
    expect(roof.file).toBe(glass.file);
    expect(roof.opacity).toBeGreaterThan(0);
    expect(roof.opacity).toBeLessThan(1);
    const files = (raw as unknown as { files: { file: string }[] }).files;
    expect(files.filter((f) => f.file === roof.file)).toHaveLength(1);
    // The activated workshop adds a second shared alias: polished metal
    // uses the existing frame texture. Require the exact distinct files, not
    // a hardcoded count that assumes glass_roof is the only alias.
    expect(data.materials.metal_polished.file).toBe(data.materials.window_frame.file);
    expect(files.filter((f) => f.file.startsWith('materials/')).map(f=>f.file).sort())
      .toEqual([...new Set(Object.values(data.materials).map(m=>m.file))].sort());
    const materials = createSharedMaterials({ data, dataUrl: 'http://test/buildings.json', profile: 'desktop', maxAnisotropy: 1 });
    const material = materials.get('glass_roof');
    expect(material.map).toBe(materials.get('glass').map);
    expect(material.transparent).toBe(true);
    expect(material.opacity).toBeCloseTo(0.5, 6);
    expect(material.depthWrite).toBe(false);
    expect(material.side).toBe(THREE.DoubleSide);
    expect(material.forceSinglePass).toBe(true);
    materials.dispose();
    for (const [lod, json, name] of [['near', nearJson, 'eti.glb'], ['far', farJson, 'eti-far.glb']] as const) {
      expect(json.images ?? [], name).toHaveLength(0);
      expect(json.textures ?? [], name).toHaveLength(0);
      if (lod === 'near') {
        const entry = json.materials.find((m: { name: string }) => m.name === 'glass_roof');
        expect(entry.extras.sharedMaterial).toBe('glass_roof');
        expect(entry.alphaMode).toBe('BLEND');
      }
    }
  });

  it('keeps the delivery triangle and draw budgets', () => {
    const count = (json: ReturnType<typeof glbJson>) => ({
      draws: json.meshes.reduce((n: number, m: { primitives: unknown[] }) => n + m.primitives.length, 0),
      tris: json.meshes.flatMap((m: { primitives: { indices?: number; attributes: { POSITION: number } }[] }) => m.primitives)
        .reduce((n: number, p: { indices?: number; attributes: { POSITION: number } }) => n + (json.accessors[p.indices ?? p.attributes.POSITION].count / 3), 0),
    });
    expect(count(nearJson)).toEqual({ draws: 6, tris: 22848 });
    expect(count(farJson)).toEqual({ draws: 2, tris: 1476 });
    expect(eti.switchDistanceM).toBeLessThanOrEqual(200);
    expect(eti.switchDistanceMobileM).toBeLessThan(eti.switchDistanceM);
  });
});

describe('ETI I/II colliders and open spaces', () => {
  it('matches the exact LoD2 outer and courtyard rings in the model frame', () => {
    const target = lod2.buildings.find((b: { id: string }) => b.id === 'DEBW_5221000Qxmf');
    const ground = target.surfaces.find((s: { kind: string }) => s.kind === 'ground');
    expect(ground.rings).toHaveLength(2);
    const toModelRing = (r: number[]) => {
      const out: [number, number][] = [];
      for (let i = 0; i < r.length; i += 3) out.push(toModelXZ(eti, r[i] + chunk.worldPosition[0], r[i + 2] + chunk.worldPosition[2]));
      return out;
    };
    const outer = toModelRing(ground.rings[0]);
    const inner = toModelRing(ground.rings[1]);
    expect(eti.colliders.outlines[0]).toHaveLength(outer.length);
    expect(eti.colliders.holes).toHaveLength(1);
    expect(eti.colliders.holes![0]).toHaveLength(inner.length);
    for (const [ring, want] of [[eti.colliders.outlines[0], outer], [eti.colliders.holes![0], inner]] as const) {
      ring.forEach((p, i) => {
        expect(Math.hypot(p[0] - want[i][0], p[1] - want[i][1])).toBeLessThan(1e-4);
      });
    }
  });

  it('leaves the courtyard open, the pergola walkway clear and the glass vestibule solid', () => {
    const { world } = createGame();
    const at = (x: number, z: number) => toWorldXZ(eti, x, z);
    const pose = (x: number, z: number, heading: number) => { const [wx, wz] = at(x, z); return { x: wx, z: wz, heading }; };
    // The inner courtyard is open inside the inner ring; the ring wall and the building body block.
    expect(isPoseClear(world, pose(-26, -14, 0), 2.2)).toBe(true);
    const [insideYardX, insideYardZ] = at(-42.2, -11);
    const [inWallX, inWallZ] = at(-43.5, -11);
    expect(world.isClear(insideYardX, insideYardZ, 0.1)).toBe(true);
    expect(world.isClear(inWallX, inWallZ, 0.1)).toBe(false);
    // Forecourt pergola mid-bay is driveable along the pergola; its posts and the glazed vestibule behind them block.
    const walkA = at(-19.282, 21.595), walkB = at(-3.989, 21.531);
    const walkHeading = Math.atan2(walkB[0] - walkA[0], walkB[1] - walkA[1]);
    expect(isPoseClear(world, pose(-11.6, 21.5, walkHeading), 2.2)).toBe(true);
    const [px, pz] = at(...eti.colliders.circles[0].slice(0, 2) as [number, number]);
    expect(world.isClear(px, pz, 0.2)).toBe(false);
    expect(isPoseClear(world, pose(-11.6, 17.5, 0), 2.2)).toBe(false);
    expect(buildings.buildings.filter((b) => b.id === 'eti')).toHaveLength(1);
  });

  it('has zero car-height (0..2.5 m above DGM1 terrain) near-model vertices outside the colliders', () => {
    let checked = 0;
    const wrong: string[] = [];
    for (const mesh of nearMeshes) {
      const pos = mesh.geometry.getAttribute('position');
      expect(pos, 'near mesh positions').toBeDefined();
      for (let i = 0; i < pos.count; i++) {
        const local = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const [wx, wz] = toWorldXZ(eti, local.x, local.z);
        const terrain = heights.heightAt(wx, wz);
        if (terrain === null) continue;
        const relative = local.y + eti.worldPosition[1] - terrain;
        if (relative < 0 || relative > 2.5) continue;
        checked++;
        if (!solidAt(local.x, local.z)) wrong.push(`${local.x.toFixed(2)},${local.y.toFixed(2)},${local.z.toFixed(2)} (${relative.toFixed(2)} m)`);
      }
    }
    expect(checked).toBeGreaterThan(300);
    expect(wrong).toEqual([]);
  });

  it('keeps the existing covered campus passage through the east wing clear', () => {
    const route = JSON.parse(fs.readFileSync(path.resolve('assets/world/campus/route.json'), 'utf8'));
    const pass = route.passThrough.find((p: { buildingId: string }) => p.buildingId === 'DEBW_5221000Qxmf');
    expect(pass.corridorHalfWidthM).toBe(3.5);
    expect(eti.colliders.corridor?.halfWidthM).toBe(3.5);
    const { world } = createGame();
    const line = pass.centerline as [number, number][];
    for (let i = 1; i < line.length; i++) {
      const steps = Math.ceil(Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) / 1.5);
      for (let s = 0; s <= steps; s++) {
        const x = line[i - 1][0] + ((line[i][0] - line[i - 1][0]) * s) / steps;
        const z = line[i - 1][1] + ((line[i][1] - line[i - 1][1]) * s) / steps;
        expect(world.isClear(x, z, 1.02), `passage at ${x.toFixed(1)},${z.toFixed(1)}`).toBe(true);
      }
    }
  });

  it('stops sideways driving at both tunnel side walls while the lengthwise pass-through stays free', () => {
    const route = JSON.parse(fs.readFileSync(path.resolve('assets/world/campus/route.json'), 'utf8'));
    const pass = route.passThrough.find((p: { buildingId: string }) => p.buildingId === 'DEBW_5221000Qxmf');
    const line = pass.centerline as [number, number][];
    const { world } = createGame();
    const sample = (from: [number, number], to: [number, number]) => {
      const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.5);
      return Array.from({ length: steps + 1 }, (_, i) => [
        from[0] + ((to[0] - from[0]) * i) / steps,
        from[1] + ((to[1] - from[1]) * i) / steps,
      ] as [number, number]);
    };
    const routeForward = line.slice(1).reduce((pts, point) => [...pts, ...sample(pts[pts.length - 1], point).slice(1)], [line[0]]);
    const drive = (pts: [number, number][]) => {
      let prev = pts[0];
      for (const next of pts.slice(1)) {
        expect(world.resolveCircle(prev[0], prev[1], next[0], next[1], 1.0), `${prev}->${next}`).toBeNull();
        prev = next;
      }
    };
    drive(routeForward);
    drive([...routeForward].reverse());

    const corridor = eti.colliders.corridor!;
    const xs = corridor.centerline.map((p) => p[0]);
    const x0 = Math.min(...xs) - corridor.halfWidthM - 0.10;
    const x1 = Math.max(...xs) + corridor.halfWidthM + 0.08;
    const centerAt = (z: number) => {
      for (let i = 1; i < corridor.centerline.length; i++) {
        const a = corridor.centerline[i - 1], b = corridor.centerline[i];
        if (z >= a[1] && z <= b[1]) return a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]);
      }
      throw new Error(`z ${z} outside tunnel`);
    };
    for (const z of [31, 37, 42]) for (const dir of [-1, 1]) {
      const startX = centerAt(z);
      let current = startX;
      let contact: { x: number; z: number } | null = null;
      for (let step = 0; step < 32; step++) {
        const next = current + dir * 0.25;
        const [fromX, fromZ] = toWorldXZ(eti, current, z);
        const [toX, toZ] = toWorldXZ(eti, next, z);
        const hit = world.resolveCircle(fromX, fromZ, toX, toZ, 1.0);
        if (hit) {
          const [mx, mz] = toModelXZ(eti, hit.x, hit.z);
          contact = { x: mx, z: mz };
          break;
        }
        current = next;
      }
      expect(contact, `z ${z} dir ${dir}`).not.toBeNull();
      const expected = (dir < 0 ? x0 : x1) - dir * 1.0;
      expect(Math.abs(contact!.x - expected), `z ${z} dir ${dir} stopped at ${contact!.x}`).toBeLessThan(0.06);
      expect(Math.abs(contact!.z - z)).toBeLessThan(0.05);
      if (dir < 0) expect(contact!.x).toBeGreaterThan(x0 + 0.9);
      else expect(contact!.x).toBeLessThan(x1 - 0.9);
    }
  });

  it('carves the route east-wing passage through both delivered GLBs up to 4 m clearance', () => {
    const route = JSON.parse(fs.readFileSync(path.resolve('assets/world/campus/route.json'), 'utf8'));
    const pass = route.passThrough.find((p: { buildingId: string }) => p.buildingId === 'DEBW_5221000Qxmf');
    const centre = (pass.centerline as [number, number][]).map(([wx, wz]) => toModelXZ(eti, wx, wz));
    const hw = pass.corridorHalfWidthM as number;
    expect(hw).toBe(3.5);
    const xs = centre.map((p) => p[0]), zs = centre.map((p) => p[1]);
    let gmin = Infinity, gmax = -Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      for (let off = -hw; off <= hw; off += 0.5) {
        const cx = centre[0][0] + (centre[centre.length - 1][0] - centre[0][0]) * t + off;
        const cz = centre[0][1] + (centre[centre.length - 1][1] - centre[0][1]) * t;
        const [wx, wz] = toWorldXZ(eti, cx, cz);
        const g = heights.heightAt(wx, wz)!;
        gmin = Math.min(gmin, g); gmax = Math.max(gmax, g);
      }
    }
    const box = { x0: Math.min(...xs) - hw, x1: Math.max(...xs) + hw, z0: Math.min(...zs), z1: Math.max(...zs), y0: gmin, y1: gmax + 4.0 };
    const a = centre[0], b = centre[centre.length - 1];
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len, px = -uz, pz = ux;
    for (const [lod, meshes] of [['near', nearMeshes], ['far', farMeshes]] as const) {
      const tris = meshTriangles(meshes);
      expect(tris.length, lod + ' triangles').toBeGreaterThan(1000);
      const inside = tris.filter((t) => intersectsBox(t, box));
      expect(inside.length, lod + ': triangles inside east-wing passage clearance').toBe(0);
      for (const off of [-2.5, 0, 2.5]) for (const h of [0.6, 1.2, 1.8, 3.5]) {
        const sx = a[0] + px * off - ux * 2, sz = a[1] + pz * off - uz * 2;
        const [swx, swz] = toWorldXZ(eti, sx, sz);
        const sy = heights.heightAt(swx, swz)! + h;
        expect(rayHits(tris, [sx, sy, sz], [ux, 0, uz], len + 4), `${lod} forward ${off}/${h}`).toBe(0);
        const ex = b[0] + px * off + ux * 2, ez = b[1] + pz * off + uz * 2;
        const [ewx, ewz] = toWorldXZ(eti, ex, ez);
        const ey = heights.heightAt(ewx, ewz)! + h;
        expect(rayHits(tris, [ex, ey, ez], [-ux, 0, -uz], len + 4), `${lod} reverse ${off}/${h}`).toBe(0);
      }
    }
  });

  it('blocks the car at the glass vestibule front and leaves the ground just outside it free', () => {
    const { world } = createGame();
    const [ox, oz] = toWorldXZ(eti, -12.88, 19.75);
    const [ix, iz] = toWorldXZ(eti, -12.88, 19.15);
    expect(world.isClear(ox, oz, 0.05)).toBe(true);
    expect(world.isClear(ix, iz, 0.05)).toBe(false);
  });
});
