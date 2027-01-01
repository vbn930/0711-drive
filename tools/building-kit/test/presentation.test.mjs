// Deterministic synthetic cases for night glow fingerprints and near/far colour checks.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshCollector } from '../parts/mesh-builder.js';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { parseGlb } from '../lib/glb.mjs';
import { presentationChecks, applyPresentationKnown, glowFingerprint, COLOUR_TOLERANCE } from '../lib/verify.mjs';
import { lampChanges, setConfigKey } from '../approve-lamps.mjs';

const F = makeFrame(0, 0, 0);
const makeModel = (draw) => { const mesh = new MeshCollector(); draw(mesh); return parseGlb(Buffer.from(packToGlb('m', mesh.finalize()))); };
const shell = (p, r = 5) => (m) => box(m, F, p, [-r, r], [-r, r], [0, 8]);
const cfg = (extra = {}) => ({ id: 'eti', lod2: ['DEBW_5221000Qxmf'], axesDeg: 0, ...extra });
const fp = (model) => { const f = glowFingerprint(model); return { areaM2: f.areaM2, triangles: f.triangles, hash: f.hash }; };
const note = 'Window blinds: Interior light is visible through the blind fabric.';

test('night glow: approved fingerprint passes and prints its note; changed, moved, added or removed glowing faces fail', () => {
  const concrete = paint('concrete_precast', '#a5a39b'), lamp = paint('window_frame', '#e6e7e4', 0.4);
  const boxes = [[[1, 2], [5, 5.1], [2, 3]], [[-4, -3], [5, 5.1], [-3, -2]]];
  const drawBlinds = (m, list = boxes, paint = lamp) => {
    box(m, F, concrete, [-5, 5], [-5, 5], [0, 8]);
    for (const b of list) box(m, F, paint, b[0], b[1], b[2]);
  };
  const normal = makeModel(shell(concrete));
  const blinds = makeModel((m) => drawBlinds(m));
  const approved = cfg({ lampFingerprint: { note, near: fp(blinds), far: fp(normal) } });
  const get = (c, near, far = normal) => presentationChecks(c, near, far).find((x) => x.name === 'night glow');
  assert.equal(get(cfg(), normal).result, 'pass');
  const ok = get(approved, blinds);
  assert.equal(ok.result, 'pass');
  assert.match(ok.detail, /approved fingerprint/);
  assert.match(ok.detail, /Window blinds/);
  assert.match(ok.detail, /Interior light/);
  // triangle order is irrelevant
  assert.equal(get(approved, makeModel((m) => drawBlinds(m, [...boxes].reverse()))).result, 'pass');
  const unapproved = get(cfg(), blinds);
  assert.equal(unapproved.result, 'fail');
  assert.match(unapproved.detail, /not approved/);
  const variants = {
    added: makeModel((m) => { drawBlinds(m); box(m, F, lamp, [3, 4], [5, 5.1], [1, 2]); }),
    removed: makeModel((m) => drawBlinds(m, [boxes[0]])),
    moved: makeModel((m) => drawBlinds(m, [[[1, 2], [5, 5.1], [2.01, 3.01]], boxes[1]])),
    replaced: makeModel((m) => drawBlinds(m, [[[3, 4], [5, 5.1], [2, 3]], boxes[1]])),
    inside: makeModel((m) => drawBlinds(m, [...boxes, [[1.1, 1.9], [5.02, 5.08], [2.1, 2.9]]])),
    brighter: makeModel((m) => drawBlinds(m, boxes, paint('window_frame', '#e6e7e4', 0))),
    off: normal,
  };
  for (const [label, model] of Object.entries(variants)) {
    const changed = get(approved, model);
    assert.equal(changed.result, 'fail', label);
    assert.match(changed.detail, /lamp fingerprint changed/, label);
    assert.match(changed.detail, /hash/, label);
  }
  const farLamp = makeModel((m) => { box(m, F, concrete, [-5, 5], [-5, 5], [0, 8]); box(m, F, lamp, [1, 2], [5, 5.1], [2, 3]); });
  const farChanged = get(approved, blinds, farLamp);
  assert.equal(farChanged.result, 'fail');
  assert.match(farChanged.detail, /far: /);
  // glass vertex alpha is window brightness, not a lamp on the glowing materials list
  assert.equal(get(cfg(), makeModel(shell(paint('glass', '#384954', 0.2)))).result, 'pass');
});

test('a matching approval cannot override either glow area limit', () => {
  const lamp = paint('window_frame', '#e6e7e4', 0);
  const concrete = paint('concrete_precast', '#a5a39b');
  const far = makeModel(shell(concrete));
  const whole = makeModel(shell(lamp));
  const padded = makeModel((m) => {
    shell(lamp, 30)(m);
    shell(concrete, 100)(m);
  });
  for (const [model, message] of [[whole, /model surface/], [padded, /LoD2 exterior/]]) {
    const config = cfg({ lampFingerprint: { note, near: fp(model), far: fp(far) } });
    const glow = presentationChecks(config, model, far)[0];
    assert.equal(glow.result, 'fail');
    assert.match(glow.detail, message);
  }
});

test('the approval command requires a named part and a reason', () => {
  const command = fileURLToPath(new URL('../approve-lamps.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [command, 'eti', '--approve', ...args], { encoding: 'utf8' });
  assert.equal(run('--note', 'Reviewed this model').status, 2);
  assert.match(run('--part', 'Window blinds').stderr, /one-line --reason/);
});

test('approval helper prints fingerprint changes and writes a config key without formatting noise', () => {
  const model = makeModel((m) => { box(m, F, paint('window_frame', '#e6e7e4', 0.4), [-4, 5], [-5, 5], [-5.1, 7]); });
  const before = { near: fp(model), far: fp(makeModel(shell(paint('concrete_precast', '#a5a39b')))) };
  const extra = makeModel((m) => {
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [-4, 5], [-5, 5], [-5.1, 7]);
    box(m, F, paint('window_frame', '#e6e7e4', 0.4), [5, 6], [5, 5.1], [8, 9]);
  });
  const after = { near: fp(extra), far: before.far };
  const changes = lampChanges({ note, ...before }, after, 'Upper window blinds; the night picture must be looked at.');
  assert.ok(changes.some((line) => /near: area/.test(line)));
  assert.ok(changes.some((line) => /near: triangles/.test(line)));
  assert.ok(changes.some((line) => /near: hash/.test(line)));
  assert.ok(changes.some((line) => /^note /.test(line)));
  assert.deepEqual(lampChanges({ note, ...before }, before), []);
  assert.match(lampChanges(null, before)[0], /not approved/);
  const text = fs.readFileSync(new URL('../buildings/eti.json', import.meta.url), 'utf8');
  const old = JSON.parse(text).lampFingerprint;
  const next = { ...old, note: 'Changed note; the night picture must be looked at.' };
  const out = setConfigKey(text, 'lampFingerprint', next);
  assert.deepEqual(JSON.parse(out).lampFingerprint, next);
  assert.equal(out.length, text.length + next.note.length - old.note.length);
  assert.equal(out.slice(0, text.indexOf('\n  "lampFingerprint":')), text.slice(0, text.indexOf('\n  "lampFingerprint":')));
  const iz = fs.readFileSync(new URL('../buildings/iz.json', import.meta.url), 'utf8');
  const inserted = setConfigKey(iz, 'lampFingerprint', next);
  assert.deepEqual(JSON.parse(inserted).lampFingerprint, next);
  assert.equal(inserted.includes('\r\n'), iz.includes('\r\n'));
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

test('ARENA2036 glow is a known fault, never pass; changed faces or total growth fail', () => {
  const concrete = paint('concrete_precast', '#a5a39b'), lamp = paint('window_frame', '#e6e7e4', 0.4);
  const draw = (m, extraBox = null) => {
    box(m, F, concrete, [-5, 5], [-5, 5], [0, 8]);
    box(m, F, lamp, [1, 2], [5, 5.1], [2, 3]);
    if (extraBox) box(m, F, lamp, ...extraBox);
  };
  const near = makeModel((m) => draw(m)), far = makeModel(shell(concrete));
  const fingerprint = {
    note: 'Textile sails, solar panels and frames glow by mistake; known fault, never pass; the night picture must be looked at.',
    near: fp(near), far: fp(far),
  };
  const totalAreaM2 = fingerprint.near.areaM2 + fingerprint.far.areaM2;
  const known = { arena2036: { 'night glow': { fingerprint, totalAreaM2 } } };
  const raw = presentationChecks(cfg(), near, far);
  assert.equal(raw.find((x) => x.name === 'night glow').result, 'fail');
  const frozen = applyPresentationKnown('arena2036', raw, near, far, known).find((x) => x.name === 'night glow');
  assert.equal(frozen.result, 'not checked');
  assert.match(frozen.detail, /known, not passed/);
  assert.match(frozen.detail, /never pass/);
  // even an explicit config approval must not turn the known fault into pass
  const approvedRaw = presentationChecks(cfg({ lampFingerprint: fingerprint }), near, far);
  assert.equal(approvedRaw.find((x) => x.name === 'night glow').result, 'pass');
  assert.equal(applyPresentationKnown('arena2036', approvedRaw, near, far, known).find((x) => x.name === 'night glow').result, 'not checked');
  // a changed glowing face fails
  const changed = makeModel((m) => draw(m, [[3, 4], [5, 5.1], [1, 2]]));
  const changedCheck = applyPresentationKnown('arena2036', presentationChecks(cfg(), changed, far), changed, far, known).find((x) => x.name === 'night glow');
  assert.equal(changedCheck.result, 'fail');
  assert.match(changedCheck.detail, /frozen known glow changed/);
  assert.match(changedCheck.detail, /near: (area|triangles|hash)/);
  // growth of the frozen total fails even when the per-LOD fingerprint matches
  const grown = { arena2036: { 'night glow': { fingerprint, totalAreaM2: totalAreaM2 - 0.007 } } };
  assert.ok(totalAreaM2 > 0.007);
  const grownCheck = applyPresentationKnown('arena2036', raw, near, far, grown).find((x) => x.name === 'night glow');
  assert.equal(grownCheck.result, 'fail');
  assert.match(grownCheck.detail, /total area/);
});

test('far opposite coplanar faces are reported; existing pairs are declared with place and area', () => {
  const concrete = paint('concrete_precast', '#a5a39b');
  const near = makeModel(shell(concrete));
  const far = makeModel((m) => {
    box(m, F, concrete, [-5, 0], [-5, 5], [0, 8]);
    box(m, F, concrete, [0, 5], [-5, 5], [0, 8]);
  });
  const rawCheck = presentationChecks(cfg(), near, far).find((x) => x.name === 'far opposite coplanar faces');
  assert.equal(rawCheck.result, 'fail');
  assert.match(rawCheck.detail, /hidden back-to-back face pairs/);
  assert.ok(rawCheck.pairs.length > 0);
  const samples = rawCheck.pairs.map((p) => ({ at: p.at.map((v) => +v.toFixed(3)), areaM2: +p.area.toFixed(4) }));
  const known = { eti: { 'far opposite coplanar faces': { samples } } };
  const frozen = applyPresentationKnown('eti', [rawCheck], near, far, known)[0];
  assert.equal(frozen.result, 'not checked');
  assert.match(frozen.detail, /known, not passed/);
  assert.match(frozen.detail, /declared opposite face pairs/);
  const fixed = presentationChecks(cfg(), near, near).find((x) => x.name === 'far opposite coplanar faces');
  assert.equal(fixed.result, 'pass');
  const stale = applyPresentationKnown('eti', [fixed], near, near, known)[0];
  assert.equal(stale.result, 'fail');
  assert.match(stale.detail, /stale known opposite faces entry/);
  const grown = makeModel((m) => {
    box(m, F, concrete, [-5, 0], [-5, 5], [0, 8]);
    box(m, F, concrete, [0, 5], [-5, 5], [0, 8]);
    box(m, F, concrete, [-5, 0], [5, 8], [0, 8]);
  });
  const grownRaw = presentationChecks(cfg(), near, grown).find((x) => x.name === 'far opposite coplanar faces');
  const grownResult = applyPresentationKnown('eti', [grownRaw], near, grown, known)[0];
  assert.equal(grownResult.result, 'fail');
  assert.match(grownResult.detail, /new opposite face pair|grew/);
});

test('a frozen colour baseline is per side; a side worse below the global maximum fails', () => {
  const base = {
    N: { chroma: 0.038, bright: 0.062, window: 0.076 },
    E: { chroma: 0.034, bright: 0.056, window: 0.054 },
    S: { chroma: 0.038, bright: 0.062, window: 0.075 },
    W: { chroma: 0.035, bright: 0.056, window: 0.055 },
  };
  const known = { hdm: { 'near/far colour': { sides: base } } };
  const rawColour = (sides, missingSides = []) => [{
    name: 'near/far colour', result: 'fail',
    metrics: { maxChroma: 0.038, maxBright: 0.063, maxWindow: 0.076, missingSides, sides },
  }];
  const apply = (sides, missingSides = [], source = known) => applyPresentationKnown('hdm', rawColour(sides, missingSides), null, null, source)[0];
  const baseline = apply(base);
  assert.equal(baseline.result, 'not checked');
  assert.match(baseline.detail, /known, not passed/);
  const maxChroma = Math.max(...Object.values(base).map((s) => s.chroma));
  const e = base.E;
  assert.ok(e.chroma + 0.001 < maxChroma, 'east increase stays below the global frozen maximum');
  const worse = apply({ ...base, E: { ...e, chroma: e.chroma + 0.001 } });
  assert.equal(worse.result, 'fail');
  assert.match(worse.detail, /frozen known colour exceeded/);
  assert.match(worse.detail, new RegExp(`E: chroma ${e.chroma.toFixed(4)} -> ${(e.chroma + 0.001).toFixed(4)}`));
  // a change within the rounding tolerance stays known
  assert.equal(apply({ ...base, E: { ...e, chroma: e.chroma + COLOUR_TOLERANCE - 0.0001 } }).result, 'not checked');
  assert.match(apply({ ...base, W: { ...base.W, bright: base.W.bright + 0.001 } }).detail, /W: brightness/);
  assert.match(apply({ ...base, N: { ...base.N, window: base.N.window + 0.001 } }).detail, /N: window/);
  assert.equal(apply(base, ['E']).result, 'fail');
  assert.match(apply(base, ['E']).detail, /missing side evidence/);
  assert.equal(apply(base, [], { hdm: { 'near/far colour': { sides: { ...base, E: undefined } } } }).result, 'fail');
});
