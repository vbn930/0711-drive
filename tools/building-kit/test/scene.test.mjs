// Deterministic synthetic cases for the game-scene checks; no binary fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshCollector } from '../parts/mesh-builder.js';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { parseGlb } from '../lib/glb.mjs';
import { VEHICLE_BOX } from '../../../src/contracts/drive.ts';
import { BODY_DISC_RADIUS } from '../../../src/contracts/drive.ts';
import { passageCheck, wallColliderCheck, groundContactCheck, checkSceneBuilding } from '../lib/scene.mjs';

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
