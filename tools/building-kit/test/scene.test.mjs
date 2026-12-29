// Deterministic synthetic cases for the game-scene checks; no binary fixtures.
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshCollector } from '../parts/mesh-builder.js';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { parseGlb, readGlb } from '../lib/glb.mjs';
import { VEHICLE_BOX } from '../../../src/contracts/drive.ts';
import { BODY_DISC_RADIUS } from '../../../src/contracts/drive.ts';
import { loadConfig, REPO } from '../lib/config.mjs';
import { terrainAt } from '../lib/lod2.mjs';
import { passageCheck, wallColliderCheck, groundContactCheck, checkSceneBuilding, applyKnownScene, loadGameScene } from '../lib/scene.mjs';

const F = makeFrame(0, 0, 0), wall = paint('concrete_precast', '#a5a39b');
const makeModel = (draw) => { const mesh = new MeshCollector(); draw(mesh); return parseGlb(Buffer.from(packToGlb('m', mesh.finalize()))); };
const square = (r) => [[-r, -r], [r, -r], [r, r], [-r, r]];
const entry = (outlines = [square(5)], extra = {}) => ({
  id: 'synthetic', rotationYRad: 0, worldPosition: [0, 0, 0], hideLod2Ids: [],
  colliders: { outlines, circles: [], holes: [], ...extra },
});
const config = (ground) => ({
  id: 'synthetic', position: [0, 0, 0], rotationDeg: 0, axesDeg: 0,
  ...(ground ? { ground: { points: square(5), bottom: -0.3 } } : {}),
});
const terrain = () => 0;
const boxModel = (r = 5, y0 = -0.3, y1 = 5) => makeModel((m) => box(m, F, wall, [-r, r], [-r, r], [y0, y1]));

test('vehicle envelope comes from the game vehicle data', () => {
  assert.equal(VEHICLE_BOX.widthM, 2 * BODY_DISC_RADIUS);
  assert.ok(VEHICLE_BOX.heightM > 1.6 && VEHICLE_BOX.heightM < 1.8);
});

test('passage sweep: a wall or collider inside the car box fails, clear passage passes', () => {
  const footprints = [{ outer: square(10), holes: [] }];
  const segments = [{ ax: 0, az: -15, bx: 0, bz: 15, label: 'test road' }];
  const blocked = boxModel(); // box spans the corridor
  const clear = makeModel((m) => { box(m, F, wall, [-9, -4], [-1, 1], [0, 5]); box(m, F, wall, [4, 9], [-1, 1], [0, 5]); });
  const openSides = [[[-9, -9], [-4, -9], [-4, 9], [-9, 9]], [[4, -9], [9, -9], [9, 9], [4, 9]]];
  const openEntry = entry(openSides);
  const r = (near, far, e = openEntry) => passageCheck({ config: config(), entry: e, near, far, segments, footprints, terrain, car: VEHICLE_BOX });
  assert.equal(r(blocked, clear).result, 'fail');
  assert.match(r(blocked, clear).detail, /near GLB triangle/);
  assert.equal(r(clear, clear).result, 'pass');
  assert.equal(r(clear, clear).detail.includes('2.04 m wide x 1.70 m high'), true);
  // a collider circle alone in the swept corridor must also fail
  const e = entry(openSides, { circles: [[0, 0, 0.5]] });
  assert.equal(r(clear, clear, e).result, 'fail');
  assert.match(r(clear, clear, e).detail, /collider circle/);
});

test('walls and colliders: reachable near wall without collider fails; matching collider passes', () => {
  const model = boxModel();
  const pass = wallColliderCheck({ entry: entry(), near: model, terrain });
  assert.equal(pass.result, 'pass');
  // model is larger than its collider: the outer walls are reachable but > tolerance from any collider
  const tight = wallColliderCheck({ entry: entry([square(2)]), near: model, terrain });
  assert.equal(tight.result, 'fail');
  assert.match(tight.detail, /reachable car-height near surfaces/);
  // a collider standing outside visible geometry must fail the reverse direction
  const invisible = wallColliderCheck({ entry: entry([square(9)]), near: model, terrain });
  assert.equal(invisible.result, 'fail');
  assert.match(invisible.detail, /collider samples/);
});

test('ground contact: matching outline passes; moving the model up 0.5 m fails', () => {
  const foot = [{ outer: square(5), holes: [] }];
  const c = config(true);
  const check = (model, cfg = c) => groundContactCheck({ config: cfg, entry: entry(), near: model, far: model, terrain });
  const ok = check(boxModel());
  assert.equal(ok.result, 'pass');
  const lifted = check(boxModel(5, 0.2, 5.5));
  assert.equal(lifted.result, 'fail');
  assert.match(lifted.detail, /gap 0.20 m/);
  // moving the placement up by 0.5 m also fails
  const moved = check(boxModel(), { ...c, position: [0, 0.5, 0] });
  assert.equal(moved.result, 'fail');
  // no configured ground outline is reported not checked, like the kit foundation check
  assert.equal(groundContactCheck({ config: config(false), entry: entry(), near: boxModel(), far: boxModel(), terrain }).result, 'not checked');
});

test('checkSceneBuilding composes the three checks without files or a browser', () => {
  const model = boxModel();
  const footprint = [{ outer: square(5), holes: [] }];
  const r = checkSceneBuilding('synthetic', {
    config: config(true), entry: entry(), nearModel: model, farModel: model,
    scene: { segments: [], buildings: { buildings: [] } }, footprints: footprint, terrain,
  });
  assert.deepEqual(r.checks.map((x) => [x.name, x.result]), [['passage', 'pass'], ['walls and colliders', 'pass'], ['ground contact', 'pass']]);
});

const movedModel = (model, dx = 0, dy = 0, dz = 0) => ({ ...model, parts: model.parts.map((p) => ({ ...p, position: p.position.map((v, i) => i % 3 === 0 ? v + dx : i % 3 === 1 ? v + dy : v + dz) })) });

test('passage catches a crossing confined to a footprint hole and one shorter than the sampling step', () => {
  const wallAcross = makeModel((m) => box(m, F, wall, [-1, 1], [-0.2, 0.2], [0, 5]));
  const openSides = [[[-9, -9], [-4, -9], [-4, 9], [-9, 9]], [[4, -9], [9, -9], [9, 9], [4, 9]]];
  const e = entry(openSides);
  // large courtyard hole: the route lies entirely inside the hole but inside the outer footprint
  const holed = [{ outer: square(10), holes: [square(8)] }];
  const viaHole = passageCheck({ config: config(), entry: e, near: wallAcross, far: wallAcross, segments: [{ ax: 0, az: -4, bx: 0, bz: 4, label: 'hole route' }], footprints: holed, terrain, car: VEHICLE_BOX });
  assert.equal(viaHole.result, 'fail');
  assert.match(viaHole.detail, /near GLB triangle/);
  // 0.18 m route crossing a 0.04 m thick footprint sliver: shorter than the old 0.2 m sample step
  const sliver = [{ outer: [[-5, -0.02], [5, -0.02], [5, 0.02], [-5, 0.02]], holes: [] }];
  const short = passageCheck({ config: config(), entry: e, near: wallAcross, far: wallAcross, segments: [{ ax: 0, az: -0.09, bx: 0, bz: 0.09, label: 'short route' }], footprints: sliver, terrain, car: VEHICLE_BOX });
  assert.equal(short.result, 'fail');
  assert.match(short.detail, /near GLB triangle/);
});

test('ground contact requires coverage at every support in far LOD too (far moved 200 m sideways fails)', () => {
  const model = boxModel();
  const c = config(true);
  const sideways = groundContactCheck({ config: c, entry: entry(), near: model, far: movedModel(model, 200, 0, 0), terrain });
  assert.equal(sideways.result, 'fail');
  assert.match(sideways.detail, /far\/config: .*no local model geometry/);
  const raised = groundContactCheck({ config: c, entry: entry(), near: model, far: movedModel(model, 0, 0.5, 0), terrain });
  assert.equal(raised.result, 'fail');
  assert.match(raised.detail, /far\/config: gap/);
});

test('NWZ I known exception is keyed to LOD and place, so raising its far LOD fails again', () => {
  const place = [-329.457, -89.951];
  const ok = { name: 'ground contact', result: 'fail', failures: [
    { lod: 'near', placement: 'config', kind: 'gap', gapM: -0.059, at: [place[0], 0, place[1]] },
    { lod: 'far', placement: 'config', kind: 'gap', gapM: -0.059, at: [place[0], 0, place[1]] },
  ] };
  const known = { nwz1: { 'ground contact': { gapM: -0.0591 } } };
  assert.equal(applyKnownScene('nwz1', [ok], known)[0].result, 'not checked');
  const raised = { ...ok, failures: [ok.failures[0], { ...ok.failures[1], gapM: 0.44 }] };
  assert.equal(applyKnownScene('nwz1', [raised], known)[0].result, 'fail');
  const moved = { ...ok, failures: [ok.failures[0], { ...ok.failures[1], at: [place[0] + 3, 0, place[1]] }] };
  assert.equal(applyKnownScene('nwz1', [moved], known)[0].result, 'fail');
});

test('moving a tunnel side collider 0.5 m or 1.0 m outward fails the default 0.40 m tolerance', () => {
  const model = makeModel((m) => {
    box(m, F, wall, [-2.2, -2.0], [-5, 5], [-0.3, 5]);
    box(m, F, wall, [2.0, 2.2], [-5, 5], [-0.3, 5]);
  });
  const tunnel = (offset) => entry([[[-2, -5], [-2, 5]], [[2 + offset, -5], [2 + offset, 5]]]);
  assert.equal(wallColliderCheck({ entry: tunnel(0), near: model, terrain }).result, 'pass');
  for (const offset of [0.5, 1.0]) {
    const r = wallColliderCheck({ entry: tunnel(offset), near: model, terrain });
    assert.equal(r.result, 'fail', `offset ${offset}`);
    assert.match(r.detail, /exceed their limit/);
  }
  // named exceptions do not cover tunnel walls even for the ETI id
  const etiTunnel = { ...tunnel(0.5), id: 'eti' };
  assert.equal(wallColliderCheck({ entry: etiTunnel, near: model, terrain }).result, 'fail');
});

test('a registered building with a missing GLB fails instead of becoming not checked', () => {
  const c = { ...config(true), files: { near: path.join(REPO, 'does-not-exist-near.glb'), far: path.join(REPO, 'does-not-exist-far.glb') } };
  const r = checkSceneBuilding('synthetic', { config: c, entry: entry(), scene: { segments: [], buildings: { buildings: [] } } });
  assert.equal(r.checks[0].result, 'fail');
  assert.match(r.checks[0].detail, /missing near, far GLB/);
});

test('each new ground outline rejects a raised far LOD fixture', () => {
  const scene = loadGameScene();
  const known = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/building-kit/scene-known.json'), 'utf8'));
  for (const id of ['informatik', 'nwz2', 'library', 'mensa']) {
    const c = loadConfig(id), e = scene.buildings.buildings.find((b) => b.id === id);
    const near = readGlb(c.files.near), far = readGlb(c.files.far);
    const normal = groundContactCheck({ config: c, entry: e, near, far, terrain: terrainAt });
    assert.equal(normal.result, id === 'informatik' ? 'pass' : 'fail', `${id} normal baseline`);
    const raisedCheck = groundContactCheck({ config: c, entry: e, near, far: movedModel(far, 0, 0.5, 0), terrain: terrainAt });
    assert.equal(raisedCheck.result, 'fail', `${id} raised far must fail`);
    assert.equal(applyKnownScene(id, [raisedCheck], known)[0].result, 'fail', `${id} raised far must not be hidden by known baseline`);
  }
});
