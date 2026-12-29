// Deterministic synthetic cases for night glow and near/far colour checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshCollector } from '../parts/mesh-builder.js';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { parseGlb } from '../lib/glb.mjs';
import { presentationChecks, applyPresentationKnown } from '../lib/verify.mjs';

const F = makeFrame(0, 0, 0);
const makeModel = (draw) => { const mesh = new MeshCollector(); draw(mesh); return parseGlb(Buffer.from(packToGlb('m', mesh.finalize()))); };
const shell = (p, r = 5) => (m) => box(m, F, p, [-r, r], [-r, r], [0, 8]);
const cfg = (extra = {}) => ({ axesDeg: 0, ...extra });

test('night glow: only matching LOD/material/place declarations pass; undeclared wall or cap increase fails', () => {
  const normal = makeModel(shell(paint('concrete_precast', '#a5a39b')));
  const normalFar = makeModel(shell(paint('concrete_precast', '#a5a39b')));
  const lamp = makeModel((m) => {
    box(m, F, paint('concrete_precast', '#a5a39b'), [-5, 5], [-5, 5], [0, 8]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [1, 2], [5, 5.1], [2, 3]);
  });
  const get = (c, near, far = normalFar) => presentationChecks(c, near, far).find((x) => x.name === 'night glow');
  assert.equal(get(cfg(), normal).result, 'pass');
  const section = (box, cap = 5) => { const s = { name: 'one declared lamp', lod: 'near', material: 'window_frame', box, maxAreaM2: cap }; return s; };
  const lampBox = [[0.9, 1.9, 4.9], [2.1, 3.1, 5.2]];
  const declared = cfg({ lampAreas: [section(lampBox)] });
  assert.equal(get(declared, lamp).result, 'pass');
  const undeclared = get(cfg(), lamp);
  assert.equal(undeclared.result, 'fail');
  assert.match(undeclared.detail, /undeclared/);
  // unrelated point lamp declaration never makes a glowing wall pass
  assert.equal(get(cfg({ lamps: [{ at: [0, 2, 0], color: '#fff', intensity: 1, distance: 5 }] }), lamp).result, 'fail');
  // one declared lamp plus an undeclared glowing wall elsewhere fails
  const mixed = makeModel((m) => {
    box(m, F, paint('concrete_precast', '#a5a39b'), [-5, 5], [-5, 5], [0, 8]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [1, 2], [5, 5.1], [2, 3]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.1), [3, 4], [-5, -4.9], [1, 2]);
  });
  const mixedCheck = get(declared, mixed);
  assert.equal(mixedCheck.result, 'fail');
  assert.match(mixedCheck.detail, /undeclared/);
  // increasing the glowing area inside a declared place above its cap fails
  const overCap = get(cfg({ lampAreas: [section(lampBox, 0.001)] }), lamp);
  assert.equal(overCap.result, 'fail');
  assert.match(overCap.detail, /cap exceeded/);
  // a declared but implausibly large glowing shell fails
  const glowingShell = makeModel(shell(paint('window_frame', '#e6e7e4', 0)));
  const huge = get(cfg({ lampAreas: [section([[-6, -1, -6], [6, 9, 6]], 1000)] }), glowingShell);
  assert.equal(huge.result, 'fail');
  assert.match(huge.detail, /implausibly large/);
  // glass vertex alpha is window brightness, not a lamp on the glowing materials list
  const glass = makeModel(shell(paint('glass', '#384954', 0.2)));
  assert.equal(get(cfg(), glass).result, 'pass');
});

test('near/far colour: similar shells pass, colour mismatch fails, missing shell side and window share fail', () => {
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
  // remove the whole east shell (+T face, mask bit 4) from the far model: must fail, not become "E n/a"
  const wallBox = (r, mask) => makeModel((m) => m.addWallBox(grey.material, 0, 0, 1, 0, 0, 1, -5, 5, -5, 5, 0, 8, grey.color, mask));
  const openFar = wallBox(5, 63 & ~4);
  const eastMissing = colour(cfg(), near, openFar);
  assert.equal(eastMissing.result, 'fail');
  assert.match(eastMissing.detail, /missing side evidence: E/);
  assert.match(eastMissing.detail, /win /);
});

test('frozen presentation findings stay known, not passed, only for the exact named parts and frozen metric', () => {
  const concrete = paint('concrete_precast', '#a5a39b');
  const lamp = makeModel((m) => {
    box(m, F, concrete, [-5, 5], [-5, 5], [0, 8]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [1, 2], [5, 5.1], [2, 3]);
  });
  const partBox = [[0.9, 1.9, 4.9], [2.1, 3.1, 5.2]];
  const cap = 2.5;
  const sections = [{ name: 'known part', lod: 'near', material: 'window_frame', box: partBox, maxAreaM2: cap }];
  const near = lamp, far = makeModel(shell(concrete));
  const known = { arena2036: { 'night glow': { areaM2: 2.4, sections } } };
  const raw = presentationChecks(cfg(), near, far);
  const frozen = applyPresentationKnown('arena2036', raw, near, far, known).find((x) => x.name === 'night glow');
  assert.equal(frozen.result, 'not checked');
  assert.match(frozen.detail, /known, not passed/);
  // a new glowing wall outside the frozen parts fails even when the old parts are unchanged
  const extra = makeModel((m) => {
    box(m, F, concrete, [-5, 5], [-5, 5], [0, 8]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [1, 2], [5, 5.1], [2, 3]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.1), [3, 4], [-5, -4.9], [1, 2]);
  });
  const outside = applyPresentationKnown('arena2036', presentationChecks(cfg(), extra, far), extra, far, known).find((x) => x.name === 'night glow');
  assert.equal(outside.result, 'fail');
  assert.match(outside.detail, /outside frozen parts/);
  // lowering the frozen cap exposes an increase in the same part
  const tighter = { arena2036: { 'night glow': { areaM2: 2.4, sections: [{ ...sections[0], maxAreaM2: 0.1 }] } } };
  const over = applyPresentationKnown('arena2036', raw, near, far, tighter).find((x) => x.name === 'night glow');
  assert.equal(over.result, 'fail');
  assert.match(over.detail, /exceeded/);
});
