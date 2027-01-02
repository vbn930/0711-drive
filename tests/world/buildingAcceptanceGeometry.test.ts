import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import campusRaw from '../../assets/world/campus/manifest.json';
import expectedRaw from './building-acceptance-expectations.json';
import { mergeBuildingColliders, parseBuildingsData, toWorldXZ, type BuildingEntry } from '../../src/buildings3d/data.ts';
import { unpack } from '../../src/buildings3d/layer.ts';
import { createTerrainHeightSampler, decodeHeightsPack, type PilotManifest } from '../../src/world3d/index.ts';
import { createCollisionWorld } from '../../src/physics/index.ts';

type V2 = [number, number];
type V3 = [number, number, number];
type Range = [number, number];
type Level = 'near' | 'far';
type Dimensions = {
  minValidTriangles: number; maxTriangles: number; maxDegenerateFraction: number;
  bottomY: Range; topY: Range; planBounds: PlanBounds;
};
type PlanBounds = { x: Range; z: Range; toleranceM: number };
type Level4 = { name: string; at: V2; y: number; toleranceM: number };
type Probe = { from: V3; to: V3; expectedBoundary: V2; maxErrorM: number };
type Route = {
  name: string; start: V2; end: V2; halfWidthM: number; groundY: Range; minClearanceM: number;
  roof?: { fromM: number; toM: number; maxClearanceM: number };
};
type GeometryExpectations = Record<Level, Dimensions> & { wallProbes: Probe[]; routes: Route[]; basis: string; colliderBounds: PlanBounds; levels?: Level4[] };
const expected = expectedRaw as unknown as Record<string, { geometry: GeometryExpectations }>;
const buildings = parseBuildingsData(raw).buildings;
const manifest = campusRaw as unknown as PilotManifest;
const bytes = (rel: string) => new Uint8Array(fs.readFileSync(path.resolve('assets/world', rel)));
const terrainBytes = bytes('campus/heights.bin');
const terrain = createTerrainHeightSampler(manifest.chunks,
  decodeHeightsPack(terrainBytes.buffer as ArrayBuffer, manifest.heightsPack!, manifest.chunks), manifest.chunkSize);

function fixture(id: string): GeometryExpectations {
  const x = expected[id]?.geometry;
  if (!x || !x.near || !x.far || !x.basis || !x.wallProbes?.length || !x.routes?.length) {
    throw new Error(`Missing building acceptance geometry expectations: ${id}`);
  }
  return x;
}

async function parseModel(entry: BuildingEntry, level: Level) {
  const file = level === 'near' ? entry.detailedGlb : entry.distantGlb;
  const gltf = await new GLTFLoader().parseAsync(await unpack(new Response(bytes(`buildings/${file}`))), '');
  gltf.scene.updateMatrixWorld(true);
  // Two-sided rays catch back-facing obstructions as well as front surfaces.
  gltf.scene.traverse(o => {
    if (o instanceof THREE.Mesh) {
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) mat.side = THREE.DoubleSide;
    }
  });
  return gltf.scene;
}

// The first near GLB is used by the normal acceptance test and both negative
// tests. Parse the immutable source once, but return independent scene trees,
// geometries and materials; mutations in a negative test must never contaminate
// another test or the canonical parsed object.
let firstNear: ReturnType<typeof parseModel> | undefined;
async function modelForTest(entry: BuildingEntry, level: Level) {
  if (entry !== buildings[0] || level !== 'near') return parseModel(entry,level);
  firstNear ??= parseModel(entry,level);
  const scene=(await firstNear).clone(true);
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry=o.geometry.clone();
    o.material=Array.isArray(o.material)?o.material.map(mat=>mat.clone()):o.material.clone();
  });
  scene.updateMatrixWorld(true);
  return scene;
}

function inspect(scene: THREE.Object3D) {
  let triangles = 0, valid = 0, meshes = 0;
  const bounds = new THREE.Box3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const vertex = (p: THREE.Vector3, attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, mesh: THREE.Mesh) => {
    expect(Number.isInteger(i) && i >= 0 && i < attr.count, 'triangle vertex index in bounds').toBe(true);
    p.fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld);
    expect(p.toArray().every(Number.isFinite), 'finite transformed vertex').toBe(true);
    bounds.expandByPoint(p);
  };
  scene.updateMatrixWorld(true);
  scene.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    meshes++;
    expect(o.visible, 'mesh visibility').toBe(true);
    const pos = o.geometry.getAttribute('position');
    expect(pos?.count, 'mesh has positions').toBeGreaterThanOrEqual(3);
    const idx = o.geometry.getIndex(), n = idx?.count ?? pos.count;
    const start = o.geometry.drawRange.start, end = Math.min(n, start + o.geometry.drawRange.count);
    expect((end-start)%3).toBe(0);
    let meshValid = 0;
    for (let i = start; i + 2 < end; i += 3) {
      vertex(a, pos, idx ? idx.getX(i) : i, o);
      vertex(b, pos, idx ? idx.getX(i+1) : i+1, o);
      vertex(c, pos, idx ? idx.getX(i+2) : i+2, o);
      const area2 = ab.subVectors(b,a).cross(ac.subVectors(c,a)).lengthSq();
      expect(Number.isFinite(area2)).toBe(true);
      triangles++;
      if (area2 > 1e-16) { valid++; meshValid++; }
    }
    expect(meshValid, `mesh ${o.name} must contain a real triangle`).toBeGreaterThan(0);
  });
  expect(meshes).toBeGreaterThan(0);
  return { triangles, valid, bounds };
}

function within(n: number, range: Range) {
  expect(Number.isFinite(n)).toBe(true);
  expect(n).toBeGreaterThanOrEqual(range[0]);
  expect(n).toBeLessThanOrEqual(range[1]);
}

function validateDimensions(scene: THREE.Object3D, d: Dimensions) {
  const { triangles, valid, bounds } = inspect(scene);
  expect(valid).toBeGreaterThanOrEqual(d.minValidTriangles);
  expect(triangles).toBeLessThanOrEqual(d.maxTriangles);
  expect((triangles-valid)/triangles).toBeLessThanOrEqual(d.maxDegenerateFraction);
  within(bounds.min.y, d.bottomY);
  within(bounds.max.y, d.topY);
  const error = planError(d.planBounds, [bounds.min.x, bounds.max.x], [bounds.min.z, bounds.max.z]);
  expect(error, 'model plan bounds against plans/LoD2 (m)').toBeLessThanOrEqual(d.planBounds.toleranceM);
  return { triangles, valid, bounds, error };
}

/** Largest difference over the four sides, so no side may use up another side's allowance. */
function planError(want: PlanBounds, x: Range, z: Range) {
  return Math.max(Math.abs(x[0]-want.x[0]), Math.abs(x[1]-want.x[1]), Math.abs(z[0]-want.z[0]), Math.abs(z[1]-want.z[1]));
}

function validateColliderBounds(e: BuildingEntry, want: PlanBounds) {
  const xz = e.colliders.outlines.flat();
  const cx = xz.map(p => p[0]), cz = xz.map(p => p[1]);
  // Include circle extents, not just polygon centres.
  for (const [x,z,r] of e.colliders.circles) { cx.push(x-r,x+r); cz.push(z-r,z+r); }
  expect(planError(want, [Math.min(...cx), Math.max(...cx)], [Math.min(...cz), Math.max(...cz)]),
    'collider plan bounds against plans/LoD2 (m)').toBeLessThanOrEqual(want.toleranceM);
}

/** Decks and terraces: the first surface seen from above lies at the planned height. */
function validateLevel(scene: THREE.Object3D, l: Level4) {
  const top = hits(scene, new THREE.Vector3(l.at[0], l.y+0.5, l.at[1]), new THREE.Vector3(l.at[0], l.y-1, l.at[1]))[0];
  expect(top, `${l.name}: no surface`).toBeDefined();
  expect(Math.abs(top.point.y-l.y), `${l.name}: height`).toBeLessThanOrEqual(l.toleranceM);
}

const vec = (v: V3) => new THREE.Vector3(...v);
function hits(scene: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
  const delta = to.clone().sub(from);
  const length = delta.length();
  expect(length, 'nonempty ray').toBeGreaterThan(0);
  return new THREE.Raycaster(from, delta.normalize(), 0, length).intersectObject(scene, true);
}

function collision(e: BuildingEntry) {
  const c = mergeBuildingColliders({ colliders: [], footprints: [] }, [e]);
  const world = createCollisionWorld(terrain);
  world.add(c.colliders); world.addFootprints(c.footprints);
  return world;
}

function validateWall(scene: THREE.Object3D, e: BuildingEntry, p: Probe, world=collision(e)) {
  const real = hits(scene, vec(p.from), vec(p.to))[0];
  expect(real, 'model must have a wall along probe').toBeDefined();
  const from = toWorldXZ(e, p.from[0], p.from[2]), to = toWorldXZ(e, p.to[0], p.to[2]);
  const target = toWorldXZ(e, ...p.expectedBoundary);
  const len = Math.hypot(to[0]-from[0],to[1]-from[1]);
  const n = Math.ceil(len / 0.025);
  const radius = 0.025;
  let first = -1;
  for (let i=0;i<=n;i++) {
    const x=from[0]+(to[0]-from[0])*i/n, z=from[1]+(to[1]-from[1])*i/n;
    if (!world.isClear(x,z,radius,100)) { first=i; break; }
  }
  expect(first, 'collision footprint must cross the ray').toBeGreaterThan(0);
  const measured = [from[0]+(to[0]-from[0])*first/n,from[1]+(to[1]-from[1])*first/n];
  const modelHit = toWorldXZ(e, real.point.x, real.point.z);
  expect(Math.hypot(measured[0]-target[0],measured[1]-target[1]), 'collision boundary vs independently specified point').toBeLessThanOrEqual(p.maxErrorM);
  expect(Math.hypot(modelHit[0]-measured[0],modelHit[1]-measured[1]), 'geometry vs collision boundary (m)').toBeLessThanOrEqual(p.maxErrorM);
}

function validatePath(scene: THREE.Object3D, e: BuildingEntry, r: Route, world=collision(e)) {
  const dx=r.end[0]-r.start[0], dz=r.end[1]-r.start[1], length=Math.hypot(dx,dz);
  expect(length).toBeGreaterThan(0); expect(r.halfWidthM).toBeGreaterThan(0); expect(r.minClearanceM).toBeGreaterThan(0);
  const steps=Math.ceil(length / 0.5), wsteps=Math.max(2,Math.ceil(r.halfWidthM*4));
  let roofSamples=0;
  for (let j=0;j<=wsteps;j++) {
    const offset=-r.halfWidthM+2*r.halfWidthM*j/wsteps;
    let prev: THREE.Vector3 | undefined;
    for (let i=0;i<=steps;i++) {
      const along=length*i/steps;
      const x=r.start[0]+dx*i/steps-dz/length*offset, z=r.start[1]+dz*i/steps+dx/length*offset;
      const wz=toWorldXZ(e,x,z);
      const ground=terrain.heightAt(...wz);
      expect(ground, `${r.name}: DGM terrain coverage`).not.toBeNull();
      within(ground!,r.groundY);
      expect(world.isClear(...wz,0.12,100), `${r.name}: collider clearance at ${x},${z}`).toBe(true);
      const floor=ground!-e.worldPosition[1];
      const origin=new THREE.Vector3(x,floor+0.12,z);
      const ceiling=new THREE.Vector3(x,floor+r.minClearanceM,z);
      expect(hits(scene,origin,ceiling), `${r.name}: vertical ray blocked`).toHaveLength(0);
      if (r.roof && along>=r.roof.fromM && along<=r.roof.toM) {
        const roof=hits(scene,origin,new THREE.Vector3(x,floor+r.roof.maxClearanceM,z))[0];
        expect(roof,`${r.name}: expected a roof over this part`).toBeDefined();
        roofSamples++;
      }
      if (prev) {
        // Along-lane horizontal rays at several clear heights catch thin walls
        // between the vertical samples (follow the actual terrain slope).
        for (const h of [0.2,r.minClearanceM/2,r.minClearanceM-0.1]) {
          const a=prev.clone(); a.y+=h;
          const b=new THREE.Vector3(x,floor+h,z);
          expect(hits(scene,a,b), `${r.name}: transverse obstruction`).toHaveLength(0);
        }
      }
      prev=new THREE.Vector3(x,floor,z);
    }
  }
  if (r.roof) expect(roofSamples).toBeGreaterThan(0);
}

describe('building geometric acceptance (all manifest entries)', () => {
  it('requires a fixture for every ID and no stale fixtures', () => {
    expect(buildings.length).toBeGreaterThan(0);
    expect(Object.keys(expected).sort()).toEqual(buildings.map(b=>b.id).sort());
    for(const b of buildings) fixture(b.id);
  });
  for (const e of buildings) for (const level of ['near','far'] as const) {
    it(`${e.id} ${level}: real GLB, valid triangles, dimensions, collision alignment and driveable clearance`, async () => {
      const f=fixture(e.id), scene=await modelForTest(e,level);
      const m=validateDimensions(scene,f[level]);
      validateColliderBounds(e,f.colliderBounds);
      for(const l of f.levels ?? []) validateLevel(scene,l);
      // These probes only query the same static collision world. A negative
      // test with a displaced collider still builds its own world.
      const world=collision(e);
      for(const p of f.wallProbes) validateWall(scene,e,p,world);
      for(const r of f.routes) validatePath(scene,e,r,world);
      console.log(`BUILDING_GEOMETRY ${e.id} ${level}: ${m.valid}/${m.triangles} valid, plan bounds delta ${m.error.toFixed(3)}m`);
    }, 30_000);
  }

  it('rejects a collapsed transformed GLB mesh and a deliberately false height expectation', async () => {
    const e=buildings[0], f=fixture(e.id), scene=await modelForTest(e,'near');
    expect(() => validateDimensions(scene,{...f.near,topY:[1000,1001]})).toThrow();
    scene.scale.setScalar(0);
    expect(() => validateDimensions(scene,f.near)).toThrow(/real triangle/);
  }, 30_000); // Inspects all transformed triangles of a real GLB for both negative cases; can exceed 5 s on a busy PC.
  it('rejects a deliberately blocked route, displaced collider, and missing fixture', async () => {
    const e=buildings[0], f=fixture(e.id), scene=await modelForTest(e,'near');
    const p=f.wallProbes[0];
    const moved=structuredClone(e);
    for(const ring of moved.colliders.outlines) for(const point of ring) point[0]+=20;
    expect(() => validateWall(scene,moved,p)).toThrow();
    expect(() => validateColliderBounds(moved,f.colliderBounds)).toThrow();
    const r=f.routes[0], centre=new THREE.Vector3((r.start[0]+r.end[0])/2,3,(r.start[1]+r.end[1])/2);
    const obstruction=new THREE.Mesh(new THREE.BoxGeometry(2,100,2),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
    // A tall thin wall crossing the tested centreline.
    centre.y=0; obstruction.position.copy(centre); scene.add(obstruction); scene.updateMatrixWorld(true);
    expect(() => validatePath(scene,e,r)).toThrow();
    expect(() => fixture('__missing_fixture__')).toThrow(/Missing building acceptance geometry/);
  });
});
