// node --test experiments/v04-mensa/test/parts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeFrame, paint, sideFrame, toXZ } from '../src/frame.js';
import * as part from '../src/parts/index.js';
import { bounds, dot, firstHit, flicker, make, openEdges, triangles, volume } from './helpers.mjs';

const F = makeFrame(0, 0, 0), turned = makeFrame(120, -40, 0.7);
const wall = paint('concrete_precast', '#cdcbc5'), dark = paint('concrete', '#55504a'), metal = paint('window_frame', '#7d8586'), glass = paint('glass', '#737f84');
const near = (a, b, tolerance = 0.002) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
const size = (tris, want) => bounds(tris).forEach(([lo, hi], i) => { near(lo, want[i][0]); near(hi, want[i][1]); });
const notGlass = (tris) => tris.filter((t) => t.material !== 'glass');

// Every part once, with ordinary values. `closed` parts must be closed solids apart from their glass.
const CASES = {
  columnRow: (m, f) => part.columnRow(m, f, { at: [0, 3.2, 8], size: 0.2, y0: 0, y1: 3, paint: wall }),
  'columnRow round': (m, f) => part.columnRow(m, f, { at: [0, 4], size: 0.4, section: 'round', sides: 12, y0: (u) => -0.1 * u, y1: 3, paint: wall }),
  slabEdge: (m, f) => part.slabEdge(m, f, { u0: 0, u1: 6, d0: 0, d1: 2, top: 3, edge: { kind: 'railing', paint: metal }, paint: wall }),
  'slabEdge upstand': (m, f) => part.slabEdge(m, f, { u0: 0, u1: 6, d0: 0, d1: 2, top: 3, edge: { kind: 'upstand', height: 1 }, paint: wall }),
  zigzagTruss: (m, f) => part.zigzagTruss(m, f, { u0: 0, u1: 12.9, bays: 4, y0: 0, y1: 1.8, paint: wall }),
  roadBridge: (m, f) => part.roadBridge(m, f, { u0: 0, u1: 13, d0: 0, d1: 20, soffit: 4.8, top: 5.2, road: [3.5, 9.5], roadY: [0, -1], pitch: 3.2, footY: -2, paint: wall }),
  'outsideStair steel': (m, f) => part.outsideStair(m, f, { u0: 0, y0: 3.3, u1: 4.5, y1: 0, d0: 0.1, d1: 1.3, paint: metal }),
  'outsideStair concrete': (m, f) => part.outsideStair(m, f, { u0: 0, y0: 0, u1: 5, y1: 3.3, d0: 0, d1: 2, kind: 'concrete', paint: wall }),
  chimney: (m, f) => part.chimney(m, f, { u: 0, d: 0, size: [3.6, 3.3], y0: 0, y1: 30, footTop: 4, paint: wall, mouthPaint: dark }),
  finRow: (m, f) => part.finRow(m, f, { u0: 0, count: 5, pitch: 1.6, y0: 0, y1: 3, paint: wall }),
  blockScreen: (m, f) => part.blockScreen(m, f, { u0: 0, u1: 3, y0: 0, y1: 2, paint: wall }),
  sawtoothRoof: (m, f) => part.sawtoothRoof(m, f, { pitch: 3.2, teeth: [1, 0, 1], depth: 13, y: 7.5, rise: 1.5, up: 0.65, down: 1.75, gable: wall, sheet: metal, frame: metal, glass }),
  'sawtoothRoof other side': (m, f) => part.sawtoothRoof(m, f, { pitch: 3.2, teeth: [1, 1], depth: 13, y: 0, rise: 1.5, up: 0.65, down: 1.75, glassAt: 'start', gable: wall, sheet: metal, frame: metal, glass }),
  glassGrid: (m, f) => part.glassGrid(m, f, { length: 12.8, bays: 4, levels: [0, 3.3, 6.6], glass, frame: wall, fill: (b, l) => (b === 0 && l === 0 ? 'open' : b === 1 ? 'wall' : 'glass'), panes: 2 }),
  rooflightField: (m, f) => part.rooflightField(m, f, { u0: 0, d0: 0, cell: [3.2, 3.2], steps: [[0, 1, 0], [2, 1, 3]], base: 14, step: 1.1, glass, frame: wall, roof: dark }),
  bandWall: (m, f) => part.bandWall(m, f, { length: 20, y0: 0, y1: 8, openings: [{ u0: 1, u1: 7, y0: 1, y1: 2.4, panes: 5 }, { u0: 8, u1: 14, y0: 5, y1: 6.4, panes: 5 }], wall, glass, frame: metal }),
  projectingBand: (m, f) => part.projectingBand(m, f, { line: [[0, 0], [6, 0], [10, -4]], depth: 1.2, top: [3, 3, 3.6], thickness: [0.2, 0.2, 0.5], paint: wall }),
  ribbonWindow: (m, f) => part.ribbonWindow(m, f, { line: [[0, 0], [6, 0], [10, -4]], sill: [1, 1, 1.5], head: [2.4, 2.4, 1.5], closed: (i) => i === 2, glass, frame: metal, panel: wall }),
  concreteWall: (m, f) => part.concreteWall(m, f, { length: 8, y0: 0, y1: 4, jointsU: [2.4, 4.8], jointsY: [1.3, 2.6], paint: wall, jointPaint: dark }),
};
const CLOSED = ['columnRow', 'columnRow round', 'slabEdge', 'slabEdge upstand', 'zigzagTruss', 'roadBridge', 'outsideStair steel', 'outsideStair concrete', 'chimney', 'finRow', 'blockScreen', 'projectingBand', 'concreteWall'];

for (const [name, draw] of Object.entries(CASES)) {
  test(`${name}: clean triangles, matching normals, no flicker, same result in any frame`, () => {
    const tris = triangles(make((m) => draw(m, F)));
    assert.ok(tris.length > 0);
    for (const t of tris) {
      assert.ok(t.area > 1e-7 && t.v.flat().every(Number.isFinite), 'empty triangle');
      assert.ok(dot(t.n, t.stored) > 0.999, 'normal does not match the corner order');
    }
    assert.deepEqual(flicker(tris), []);
    const other = triangles(make((m) => draw(m, turned)));
    assert.equal(other.length, tris.length);
    tris.forEach((t, i) => t.v.forEach((p, k) => { const [x, z] = toXZ(turned, p[0], p[2]); near(other[i].v[k][0], x, 0.001); near(other[i].v[k][2], z, 0.001); near(other[i].v[k][1], p[1], 0.001); }));
  });
}
for (const name of CLOSED) {
  test(`${name}: closed and facing outwards`, () => {
    const tris = triangles(make((m) => CASES[name](m, F)));
    assert.equal(openEdges(tris), 0);
    assert.ok(volume(tris) > 0);
  });
}

test('sizes: columns, slab, bridge, chimney, sawtooth, truss', () => {
  const t = (name) => triangles(make((m) => CASES[name](m, F)));
  size(t('columnRow'), [[-0.1, 8.1], [0, 3], [-0.1, 0.1]]);
  near(volume(t('columnRow')), 3 * 0.2 * 0.2 * 3);
  size(t('slabEdge upstand'), [[0, 6], [2.82, 4], [0, 2.2]]);
  size(t('roadBridge'), [[0, 13], [-2, 5.2], [0, 20]]);
  size(triangles(make((m) => part.chimney(m, F, { u: 0, d: 0, size: [3.6, 3.3], y0: 0, y1: 30, paint: wall, mouthPaint: dark }))), [[-1.8, 1.8], [0, 30], [-1.65, 1.65]]);
  const [u, y, d] = bounds(notGlass(t('sawtoothRoof')));
  near(u[0], 0.3); near(y[0], 7.5); near(y[1], 9); near(d[0], -13); near(d[1], 0);
  assert.ok(u[1] <= 9.6);
  const truss = bounds(t('zigzagTruss'));
  near(truss[1][1], 1.8); near(truss[2][1], 0.125);
});
test('round column on sloping ground starts at the given height', () => {
  const { result } = make((m) => CASES['columnRow round'](m, F));
  assert.deepEqual(result.map((c) => +c.minY.toFixed(3)), [-0, -0.4].map((x) => x + 0));
});
test('glass faces out: grid and band to the front, sawtooth to the chosen side and up', () => {
  const panes = (name) => triangles(make((m) => CASES[name](m, F))).filter((t) => t.material === 'glass');
  for (const name of ['glassGrid', 'bandWall']) for (const t of panes(name)) near(t.n[2], 1);
  for (const t of panes('sawtoothRoof')) assert.ok(t.n[0] > 0.8 && t.n[1] > 0.3);
  for (const t of panes('sawtoothRoof other side')) assert.ok(t.n[0] < -0.8 && t.n[1] > 0.3);
  for (const t of panes('ribbonWindow')) assert.ok(t.n[2] > 0.6);
});
test('sawtooth: a ray from the glass side meets glass or its frame first', () => {
  for (const [name, dir, from] of [['sawtoothRoof', [-1, 0, 0], [20, 8.2, -6]], ['sawtoothRoof other side', [1, 0, 0], [-5, 0.7, -6]]]) {
    const hit = firstHit(triangles(make((m) => CASES[name](m, F))), from, dir);
    assert.ok(hit.front); assert.equal(hit.material, 'glass');
  }
});
test('roof boxes: glass on every step faces the lower side', () => {
  const tris = triangles(make((m) => CASES.rooflightField(m, F))), hit = firstHit(tris, [-5, 14.6, 4.8], [1, 0, 0]);
  assert.ok(hit.front); assert.equal(hit.material, 'glass'); near(hit.distance, 5);
});
test('projecting band follows its line with the full depth and mitred corners', () => {
  const tris = triangles(make((m) => CASES.projectingBand(m, F))), hit = firstHit(tris, [3, 2.9, 10], [0, 0, -1]);
  near(10 - hit.distance, 1.2); assert.ok(hit.front);
  const [, y] = bounds(tris); near(y[0], 2.8); near(y[1], 3.6);
});
test('ribbon window may run out to a point, but not turn over', () => {
  assert.throws(() => make((m) => part.ribbonWindow(m, F, { line: [[0, 0], [5, 0]], sill: 2, head: 1, glass, frame: metal, panel: wall })), /below sill/);
});
test('limits are refused: steep stairs, columns on the road, low bridge, teeth that do not fit', () => {
  const bridge = { u0: 0, u1: 13, d0: 0, d1: 20, soffit: 4.8, top: 5.2, road: [3.5, 9.5], roadY: [0], pitch: 3.2, footY: -2, paint: wall };
  assert.throws(() => make((m) => part.outsideStair(m, F, { u0: 0, y0: 4, u1: 3, y1: 0, d0: 0, d1: 1, paint: metal })), /50 degrees/);
  assert.throws(() => make((m) => part.roadBridge(m, F, { ...bridge, road: [0.2, 9] })), /carriageway/);
  assert.throws(() => make((m) => part.roadBridge(m, F, { ...bridge, soffit: 4.4 })), /clear height/);
  assert.throws(() => make((m) => part.sawtoothRoof(m, F, { pitch: 2, teeth: [1], depth: 5, y: 0, rise: 1, up: 1, down: 1.5, gable: wall, sheet: metal, glass })), /fit into/);
});
test('side frames look outwards on all four sides', () => {
  const want = { S: [0, 1], W: [-1, 0], N: [0, -1], E: [1, 0] };
  for (const [side, n] of Object.entries(want)) { const f = sideFrame(F, side, 0, 0); near(f.nx, n[0]); near(f.nz, n[1]); }
});
// A shared Mensa part must name every other model that imports it; each consumer regenerates byte for byte.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const usesMensa = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((e) => {
  if (['test', 'viewer', 'glb'].includes(e.name)) return false;
  const full = path.join(dir, e.name);
  return e.isDirectory() ? usesMensa(full) : /\.m?js$/.test(e.name) && fs.readFileSync(full, 'utf8').includes('v04-mensa/src/');
});
const sharedConsumers = fs.readdirSync(path.join(root, 'experiments'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^v04-/.test(d.name) && d.name !== 'v04-mensa')
  .filter((d) => ['src', 'scripts'].some((sub) => fs.existsSync(path.join(root, 'experiments', d.name, sub)) && usesMensa(path.join(root, 'experiments', d.name, sub))))
  .map((d) => {
    const dir = path.join(root, 'experiments', d.name);
    return { name: d.name, build: ['scripts/build.mjs', 'build-models.mjs'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f)) };
  });
test('shared Mensa parts name their consumers', () => assert.ok(sharedConsumers.length > 0));
for (const { name, build } of sharedConsumers) {
  test(`shared Mensa part consumer ${name} regenerates byte for byte`, () => {
    assert.ok(build, `${name} imports a shared Mensa part but has no scripts/build.mjs or build-models.mjs`);
    const r = spawnSync(process.execPath, [build, '--check'], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, `${name} does not match its generator output:\n${r.stdout}${r.stderr}`);
  });
}
