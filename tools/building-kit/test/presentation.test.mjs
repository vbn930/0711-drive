// Deterministic synthetic cases for night glow and near/far colour checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshCollector } from '../parts/mesh-builder.js';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { parseGlb } from '../lib/glb.mjs';
import { presentationChecks } from '../lib/verify.mjs';

const F = makeFrame(0, 0, 0);
const makeModel = (draw) => { const mesh = new MeshCollector(); draw(mesh); return parseGlb(Buffer.from(packToGlb('m', mesh.finalize()))); };
const shell = (p, r = 5) => (m) => box(m, F, p, [-r, r], [-r, r], [0, 8]);
const cfg = (extra = {}) => ({ axesDeg: 0, ...extra });

test('night glow: undeclared lamp area fails, declared small lamp area passes, huge glowing shell fails', () => {
  const normal = makeModel(shell(paint('concrete_precast', '#a5a39b')));
  const normalFar = makeModel(shell(paint('concrete_precast', '#a5a39b')));
  const lamp = makeModel((m) => {
    box(m, F, paint('concrete_precast', '#a5a39b'), [-5, 5], [-5, 5], [0, 8]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [1, 2], [5, 5.1], [2, 3]);
  });
  const get = (c, near, far = normalFar) => presentationChecks(c, near, far).find((x) => x.name === 'night glow');
  assert.equal(get(cfg(), normal).result, 'pass');
  const undeclared = get(cfg(), lamp);
  assert.equal(undeclared.result, 'fail');
  assert.match(undeclared.detail, /not declared/);
  assert.match(undeclared.detail, /m²/);
  assert.equal(get(cfg({ lamps: [{ at: [0, 2, 0], color: '#fff', intensity: 1, distance: 5 }] }), lamp).result, 'pass');
  const glowingShell = makeModel(shell(paint('window_frame', '#e6e7e4', 0)));
  const huge = get(cfg({ lamps: [{ at: [0, 2, 0], color: '#fff', intensity: 1, distance: 5 }] }), glowingShell);
  assert.equal(huge.result, 'fail');
  assert.match(huge.detail, /implausibly large/);
  // glass vertex alpha is window brightness, not a lamp on the glowing materials list
  const glass = makeModel(shell(paint('glass', '#384954', 0.2)));
  assert.equal(get(cfg(), glass).result, 'pass');
});

test('near/far colour: similar shells pass, beige/different far shell fails, window share mismatch fails', () => {
  const grey = paint('concrete_precast', '#a5a39b');
  const near = makeModel(shell(grey));
  const sameFar = makeModel(shell(grey));
  const colour = (c, a, b) => presentationChecks(c, a, b).find((x) => x.name === 'near/far colour');
  assert.equal(colour(cfg(), near, sameFar).result, 'pass');
  const beige = colour(cfg(), makeModel(shell(paint('metal_panel', '#a6a9a7'))), makeModel(shell(paint('concrete_precast', '#c3a45e'))));
  assert.equal(beige.result, 'fail');
  assert.match(beige.detail, /shell colour/);
  assert.match(beige.detail, /N #/);
  assert.match(beige.detail, /win /);
  // near almost all window surface, far none: large window-share difference must fail
  const windowed = makeModel((m) => { box(m, F, grey, [-0.5, 0.5], [-0.5, 0.5], [0, 8]); box(m, F, paint('glass', '#384954', 0.5), [-5, 5], [-5, 5], [0, 8]); });
  const solid = makeModel(shell(grey));
  const windows = colour(cfg(), windowed, solid);
  assert.equal(windows.result, 'fail');
  assert.match(windows.detail, /window share/);
});
