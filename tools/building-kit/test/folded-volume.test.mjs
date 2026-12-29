// node --test tools/building-kit/test/folded-volume.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFrame, paint, toXZ } from '../parts/frame.js';
import { foldedVolume, solidPaint } from '../parts/index.js';
import { dot, firstHit, make, openEdges, triangles, volume } from './helpers.mjs';

const frame = makeFrame(0, 0, (76.996 * Math.PI) / 180), inFrame = (u, y, d) => { const [x, z] = toXZ(frame, u, d); return [x, y, z]; };
test('a skewed fold of three sections is closed and faces outwards', () => {
  const sections = [
    [[0, 0, 1], [-1, 3, 1], [-1, 3, 4], [0, 0, 4]],
    [[3, 0, 1.15], [2, 3.8, 1.15], [2, 3.8, 3.5], [3, 0, 3.5]],
    [[8, 0, 1.3], [7, 3, 1.3], [7, 3, 3.2], [8, 0, 3.2]],
  ];
  const tris = triangles(make((mesh) => foldedVolume(mesh, frame, sections, solidPaint(paint('concrete_precast')))));
  assert.equal(tris.length, 20);
  assert.equal(openEdges(tris), 0);
  assert.ok(volume(tris) > 45);
  for (const { n, stored } of tris) assert.ok(dot(n, stored) > 0.999);
  for (const [from, to] of [[inFrame(2, 8, 1), [0, -1, 0]], [inFrame(2, -1, 1), [0, 1, 0]], [inFrame(-4, 2, 1), [frame.tx, 0, frame.tz]], [inFrame(12, 2, 1), [-frame.tx, 0, -frame.tz]]]) assert.equal(firstHit(tris, from, to)?.front, true);
});
