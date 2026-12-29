// node --test experiments/v04-mensa/test/mensa.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildMensa, LIMITS } from '../src/mensa.js';
import { packToGlb } from '../../v04-generator/src/glb-writer.js';
import { SHARED_MATERIALS } from '../../v04-generator/src/shared-palette.js';
import { dot, firstHit, flicker, triangles } from './helpers.mjs';

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
const data = read('mensa'), built = buildMensa(data), near = triangles(built.near), far = triangles(built.far);
const A = (data.values.angleDeg.value * Math.PI) / 180;
const plan = ([x, y, z]) => [x * Math.cos(A) + z * Math.sin(A), y, -x * Math.sin(A) + z * Math.cos(A)];
const local = (u, y, v) => [u * Math.cos(A) - v * Math.sin(A), y, u * Math.sin(A) + v * Math.cos(A)];

test('stays inside the triangle and draw call limits and uses shared materials only', () => {
  assert.ok(near.length <= LIMITS.nearTriangles && built.near.parts.length <= LIMITS.nearDrawCalls, `${near.length} / ${built.near.parts.length}`);
  assert.ok(far.length <= LIMITS.farTriangles && built.far.parts.length <= LIMITS.farDrawCalls, `${far.length} / ${built.far.parts.length}`);
  for (const p of [...built.near.parts, ...built.far.parts]) assert.ok(SHARED_MATERIALS[p.material]);
});
test('every triangle is real and its normal matches its corner order', () => {
  for (const t of [...near, ...far]) assert.ok(t.area > 1e-7 && dot(t.n, t.stored) > 0.999, JSON.stringify(t));
});
test('near and far model do not flicker', () => {
  assert.deepEqual(flicker(near), []);
  assert.deepEqual(flicker(far), []);
});
// More conservative audit than the original appearance-based flicker test.
// Near residual is tracked explicitly; this does not certify near as zero-overlap.
test('same-colour overlap debt cannot grow; far must have zero coplanar overlap pairs', () => {
  const fullNear = flicker(near, 0.0005, 0.0015, true);
  const fullFar = flicker(far, 0.0005, 0.0015, true);
  assert.deepEqual(fullFar, []);
  assert.ok(fullNear.length <= 27, `near residual pairs ${fullNear.length}`);
  const area = fullNear.reduce((sum,pair) => sum + pair.area, 0);
  assert.ok(area <= 0.17, `near residual area ${area}`);
});
test('seen from outside, no ray meets the back of a face first', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const [name, tris, count] of [['near', near, 1500], ['far', far, 1500]]) {
    const wrong = [];
    for (let i = 0; i < count; i++) {
      const a = rnd() * 2 * Math.PI, r = 85 + 45 * rnd(), from = local(r * Math.cos(a), 0.5 + 45 * rnd() ** 2, r * Math.sin(a));
      const to = local(-45 + 116 * rnd(), 0.5 + 15 * rnd(), -43 + 84 * rnd()), l = Math.hypot(...to.map((x, k) => x - from[k]));
      const hit = firstHit(tris, from, to.map((x, k) => (x - from[k]) / l));
      if (hit && !hit.front) { const d = hit.distance / l; wrong.push(`${hit.material} ${plan(from.map((x, k) => x + (to[k] - x) * d)).map((x) => x.toFixed(1))}`); }
    }
    assert.deepEqual(wrong, [], name);
  }
});
test('the road under the building is free of geometry and colliders up to the stated clear height', () => {
  const { road, span, footbridge } = data.values, [r0, r1] = road.value.u, v0 = span.value.v[0] - 10, v1 = footbridge.value.v[1] + 10;
  const top = Math.max(...road.value.y) + built.colliders.opening.clearHeightPosted;
  assert.ok(built.colliders.opening.clearHeightPosted >= 4.5);
  const inside = (points) => {
    const p = points.map(plan), lo = (k) => Math.min(...p.map((q) => q[k])), hi = (k) => Math.max(...p.map((q) => q[k]));
    return hi(0) > r0 - 0.3 && lo(0) < r1 + 0.3 && hi(2) > v0 && lo(2) < v1 && lo(1) < top - 0.005;
  };
  for (const model of [near, far]) assert.deepEqual(model.filter((t) => inside(t.v)).map((t) => t.v.map(plan)), []);
  for (const c of built.colliders.parts) {
    const points = c.kind === 'column' ? [-1, 1].flatMap((s) => [[c.x + s * c.radius, c.minY, c.z + s * c.radius]]) : c.footprint.map(([x, z]) => [x, c.minY, z]);
    assert.ok(!inside(points), c.volumeId ?? 'column');
  }
});
test('main sizes match LoD2 and the laser heights', () => {
  const p = near.flatMap((t) => t.v.map(plan)), hall = p.filter((q) => q[0] > 0 && q[0] < 36 && q[2] > 10 && q[2] < 34.4);
  assert.ok(Math.abs(Math.max(...p.map((q) => q[1])) - 33.7) < 0.01);
  assert.ok(Math.abs(Math.max(...hall.map((q) => q[1])) - 17.45) < 0.1);
  const farTop = Math.max(...far.flatMap((t) => t.v.map((q) => q[1])));
  assert.ok(Math.abs(farTop - 33.7) < 0.01);
});
test('the same data gives the same bytes', () => {
  const again = buildMensa(data);
  for (const lod of ['near', 'far']) assert.deepEqual(Buffer.from(packToGlb('m', built[lod])), Buffer.from(packToGlb('m', again[lod])));
});
test('every value says whether it is confirmed or estimated and where it comes from', () => {
  for (const [name, x] of Object.entries(data.values)) assert.ok(['confirmed', 'estimated'].includes(x.status) && x.from?.length > 2 && x.value !== undefined, name);
  assert.equal(data.colours.status, 'estimated');
});
test('the east terrace goes on to the plaza: one level, no gap, solid where the ground rises', () => {
  const { terraceBank, terraceBridge: b, cafeteria } = data.values, deck = cafeteria.value.deck, [nw, ne, se, sw] = terraceBank.value;
  const middle = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], from = middle(nw, sw), to = middle(ne, se);
  const route = [];
  for (let u = 50; u < b.value.u[1]; u += 0.25) route.push([u, from[1]]);
  for (let k = 0; k < 1; k += 0.02) route.push([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]);
  for (const [name, tris] of [['near', near], ['far', far]]) {
    for (const [u, v] of route) {
      const hit = firstHit(tris, local(u, deck + 0.5, v), [0, -1, 0]);
      assert.ok(hit?.front && Math.abs(hit.distance - 0.5) < 0.01, `${name} ${u.toFixed(2)} ${v.toFixed(2)}`);
    }
  }
  const bank = built.colliders.parts.find((p) => p.volumeId === 'terrace-bank');
  assert.ok(bank.minY <= -3 && bank.maxY === deck);
});
