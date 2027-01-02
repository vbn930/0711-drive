// node --test tools/building-kit/test/*.test.mjs
// Refine pipeline tests. No private photos are needed: the photo/model cases use a tiny synthetic building and dummy photo bytes; the drawing cases run through the real lib/drawings.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { box, makeFrame, paint } from '../parts/frame.js';
import { packToGlb } from '../parts/glb-writer.js';
import { MeshCollector } from '../parts/mesh-builder.js';
import { SHARED_MATERIALS } from '../parts/shared-palette.js';
import { projectPoint } from '../lib/camera-fit.js';
import { parseGlb } from '../lib/glb.mjs';
import {
  validateEvidence, validateDifferences, reviewStatus, advanceRefineState, roundGuard,
  queueText, queueEntries, nextBuilding, isGoogleMapsLink,
} from '../lib/evidence.mjs';
import { drawingStage, runDrawingComparison } from '../lib/drawing-adapter.mjs';
import {
  refineBuilding, sha256, sha256File, buildDifferences, decideVerdict, evaluateCheckPoints,
  fitEvidencePhoto, checkSummary, compareCheckPoints, modelTrianglesList, modelTrianglesFloat64,
} from '../lib/refine.mjs';

const F = makeFrame(0, 0, 0), WALL = paint('concrete_precast', '#cdcbc5');
const sharedMaterials = Object.keys(SHARED_MATERIALS);

function boxGlb(maxX = 10) {
  const mesh = new MeshCollector();
  box(mesh, F, WALL, [0, maxX], [-10, 0], [0, 3]);
  return parseGlb(Buffer.from(packToGlb('m', mesh.finalize())));
}

const CAM = (() => {
  const eye = [22, 10, 20], look = [5, 1.5, -5], d = eye.map((v, i) => v - look[i]);
  return { eye, yaw: Math.atan2(d[0], d[2]), pitch: -Math.atan2(d[1], Math.hypot(d[0], d[2])), roll: 0, fov: 52 };
})();
const WIDTH = 800, HEIGHT = 600;

function syntheticPhoto(checkPoint = [10, 1.5, -5]) {
  const corners = [[0, 0, 0], [10, 0, 0], [10, 3, 0], [0, 3, 0], [0, 0, -10], [10, 0, -10], [10, 3, -10], [0, 3, -10]];
  const fit = corners.map((point, i) => {
    const [u, v] = projectPoint(CAM, point, WIDTH, HEIGHT);
    return { feature: `corner ${i}`, point, pixel: [u, v] };
  });
  const [cu, cv] = projectPoint(CAM, checkPoint, WIDTH, HEIGHT);
  return {
    width: WIDTH, height: HEIGHT,
    start: { eye: [24, 11, 22], look: [5, 2, -4], fov: 60 },
    fit,
    check: [{ feature: 'check point', face: 'south', point: checkPoint, pixel: [cu, cv] }],
  };
}

function drawingSource() {
  return {
    id: 'plan-src', kind: 'elevation', file: 'plan.png', link: 'https://example.org/plan',
    author: 'test', license: 'view-only', date: 'unknown', facing: 'plan', faces: ['all'],
    scale: { state: 'bar', points: [[0, 0], [1000, 0]], metres: 10 },
    sha256: 'a'.repeat(64), evidenceClass: 'verified_drawing_used',
  };
}

function drawingRecord(scale = { state: 'bar', points: [[0, 0], [1000, 0]], metres: 10 }) {
  return {
    id: 'plan', kind: 'plan', sourceId: 'plan-src', face: 'all', mirror: false,
    view: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 0, 1] },
    scale,
    anchors: [
      { image: [200, 200], model: [2, 0, -2] }, { image: [800, 200], model: [8, 0, -2] },
      { image: [200, 800], model: [2, 0, -8] }, { image: [800, 800], model: [8, 0, -8] },
    ],
    features: [
      { id: 'east_edge', kind: 'outline_edge', points: [[1000, 0], [1000, 1000]], toleranceM: 0.15, readingErrorPx: 0.5, searchM: 1 },
    ],
  };
}

function writeFixture({ maxX = 10, checkPoint = [10, 1.5, -5], drawings = 'not_found', nearMaxX = null, mutateEvidence = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-refine-test-'));
  const photosDir = path.join(dir, 'photos'), idDir = path.join(photosDir, 'synthetic');
  fs.mkdirSync(idDir, { recursive: true });
  const photoBytes = Buffer.from('synthetic private photo bytes');
  const photoPath = path.join(idDir, 'synth.jpg');
  fs.writeFileSync(photoPath, photoBytes);
  const nearPath = path.join(dir, 'near.glb'), farPath = path.join(dir, 'far.glb');
  fs.writeFileSync(nearPath, packToGlb('m', (() => { const m = new MeshCollector(); box(m, F, WALL, [0, nearMaxX ?? maxX], [-10, 0], [0, 3]); return m.finalize(); })()));
  fs.writeFileSync(farPath, packToGlb('m', (() => { const m = new MeshCollector(); box(m, F, WALL, [0, maxX], [-10, 0], [0, 3]); return m.finalize(); })()));
  const evidence = {
    id: 'synthetic', author: 'Test Author', authorRef: 'worker:author-1',
    sources: [{
      id: 'synth', kind: 'photo', file: 'synth.jpg', link: 'https://example.org/photo',
      author: 'test', license: 'view-only', date: 'unknown', facing: 'south', faces: ['south'],
      sha256: sha256(photoBytes), evidenceClass: 'verified_fitted_camera_overlay',
    }],
    faces: { north: { status: 'confirmed' }, south: { status: 'confirmed' }, east: { status: 'estimated' }, west: { status: 'not_found', searched: 'no west photo was searched in this synthetic case' } },
    photos: { photo: { source: 'synth', ...syntheticPhoto(checkPoint) } },
    differences: [],
  };
  if (drawings === 'not_found') evidence.drawingSearch = { status: 'not_found', searched: 'no drawing exists in this synthetic case' };
  else {
    evidence.sources.push(drawingSource());
    evidence.drawings = [drawingRecord(
      drawings === 'unscaled' ? { state: 'none' } :
      drawings === 'coarse' ? { state: 'bar', points: [[0, 0], [1000, 0]], metres: 10, readingErrorPx: 60 } :
      { state: 'bar', points: [[0, 0], [1000, 0]], metres: 10 },
    )];
  }
  if (mutateEvidence) mutateEvidence(evidence, dir, photoPath);
  const evidencePath = path.join(dir, 'evidence.json');
  fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 1)}\n`);
  const config = {
    id: 'synthetic', photos: { photo: { file: 'synth.jpg' } }, files: { near: nearPath, far: farPath },
    axesDeg: 0, rotationDeg: 0, position: [0, 0, 0],
  };
  const reviewPath = path.join(dir, 'review.json');
  return { dir, photosDir, nearPath, farPath, evidencePath, evidence, config, reviewPath, out: path.join(dir, 'out'), stateFile: path.join(dir, 'state.json') };
}

function writeReview(f, { reviewer = 'Independent Reviewer', reviewerRef = 'worker:reviewer-1', verdict = 'approved', evidenceOverride = null } = {}) {
  const review = {
    id: 'synthetic', reviewer, reviewerRef, verdict,
    sha256: {
      near: sha256File(f.nearPath), far: sha256File(f.farPath),
      evidence: sha256(fs.readFileSync(evidenceOverride ?? f.evidencePath)),
    },
  };
  if (verdict === null) delete review.verdict;
  fs.writeFileSync(f.reviewPath, JSON.stringify(review));
  return review;
}

const run = (f, extra = {}) => refineBuilding({
  id: 'synthetic', photos: f.photosDir, out: f.out, stateFile: f.stateFile, reviewFile: f.reviewPath,
  evidenceFile: f.evidencePath, config: f.config, runModelChecks: false, runBrowser: false, ...extra,
});

test('evidence validation: fields, overlap, Google, faces and difference rules', () => {
  const good = {
    id: 'x', author: 'A', authorRef: 'worker:author-1',
    sources: [{ id: 's', kind: 'photo', file: 'a.jpg', link: 'https://example.org/a', author: 'unknown', license: 'view-only', date: 'unknown', facing: 'north', faces: ['north'], sha256: 'b'.repeat(64), evidenceClass: 'verified_fitted_camera_overlay' }],
    faces: { north: { status: 'confirmed' } },
    photos: { p: { source: 's', ...syntheticPhoto(), source_synth: undefined } },
    drawingSearch: { status: 'not_found', searched: 'no drawing found in unit test' },
  };
  delete good.photos.p.source_synth;
  good.photos.p.source = 's';
  assert.deepEqual(validateEvidence(good), []);
  const copy = (change) => { const ev = structuredClone(good); change(ev); return validateEvidence(ev).join('\n'); };
  assert.match(copy((e) => { e.photos.p.check = [{ ...e.photos.p.fit[0] }]; }), /reused as fit point|overlaps fit point/);
  assert.match(copy((e) => { e.sources[0].link = 'https://www.google.com/maps/place/x'; }), /Google Maps/);
  assert.equal(isGoogleMapsLink('https://maps.app.goo.gl/abc'), true);
  assert.equal(isGoogleMapsLink('https://www.google.de/maps/@1,2,3'), true);
  assert.equal(isGoogleMapsLink('https://example.org/maps/ok'), false);
  assert.match(copy((e) => { e.faces.north = { status: 'not_found' }; }), /not_found needs what was searched/);
  assert.match(copy((e) => { e.differences = [{ feature: 'wall', face: 'north', sourceIds: [], class: 'fix', state: 'open' }]; }), /fix without a source id/);
  assert.match(copy((e) => { e.differences = [{ feature: 'wall', face: 'north', sourceIds: ['s'], class: 'estimated', state: 'accepted' }]; }), /accepted without a reason/);
  assert.deepEqual(validateDifferences([{ feature: 'wall', face: 'north', sourceIds: ['s'], class: 'fix', state: 'open', sizePx: 4, sizeM: null, sizeNote: 'metres not available: no depth' }], new Set(['s'])), []);
  const noDrawing = structuredClone(good); delete noDrawing.drawingSearch;
  assert.match(validateEvidence(noDrawing).join('\n'), /state not_found with what was searched/);
});

test('Mensa evidence validates and its public fit points still solve to the old fit numbers', () => {
  const ev = JSON.parse(fs.readFileSync(new URL('../evidence/mensa.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateEvidence(ev), []);
  const expected = { sw: 4.17, n2: 3.2, north: 4.05, terrace: 6.15 };
  for (const [name, photo] of Object.entries(ev.photos)) {
    const { fit } = fitEvidencePhoto({ photo, axesDeg: -3.95 });
    assert.ok(Math.abs(fit.rmsPx - expected[name]) < 0.05, `${name} fit ${fit.rmsPx}`);
  }
});

test('drawing adapter: absent module is not_checked; real module handles pass, moved wall, unscaled and coarse', async () => {
  const glb = boxGlb(10), tris = modelTrianglesFloat64(glb);
  const record = drawingRecord();
  const drawings = await import('../lib/drawings.mjs');
  const absent = runDrawingComparison({ records: [record], triangles: tris, module: null });
  assert.equal(absent.status, 'not_checked');
  assert.match(absent.reasons.join(), /drawings\.mjs.*absent/);
  const absentStage = runDrawingComparison({ records: [], triangles: tris, module: null, notFound: { searched: 'x' } });
  assert.equal(absentStage.status, 'not_checked');
  assert.match(absentStage.reasons.join(), /absent/);
  const absentLoaded = await drawingStage({ records: [record], triangles: tris, module: null });
  assert.equal(absentLoaded.status, 'not_checked');
  assert.match(absentLoaded.reasons.join(), /drawings\.mjs.*absent/);

  const goodRun = runDrawingComparison({ records: [record], triangles: tris, module: drawings });
  assert.equal(goodRun.status, 'pass', JSON.stringify(goodRun.reasons));
  assert.equal(goodRun.residuals[0].status, 'pass');
  assert.ok(Math.abs(goodRun.residuals[0].deltaM) < 0.01);

  const moved = runDrawingComparison({ records: [record], triangles: modelTrianglesFloat64(boxGlb(10.5)), module: drawings });
  assert.equal(moved.status, 'fail');
  assert.equal(moved.residuals[0].status, 'fail');
  assert.ok(Math.abs(Math.abs(moved.residuals[0].deltaM) - 0.5) < 0.03, `delta ${moved.residuals[0].deltaM}`);

  const unscaled = runDrawingComparison({ records: [{ ...record, scale: { state: 'none' } }], triangles: tris, module: drawings });
  assert.equal(unscaled.status, 'not_checked');
  assert.equal(unscaled.records[0].validation.status, 'reference_only');
  assert.equal(unscaled.records[0].compare.fit, null);
  assert.deepEqual(unscaled.residuals, []);
  assert.equal(unscaled.residuals.some((r) => r.deltaM !== null), false);

  const coarse = runDrawingComparison({ records: [{ ...record, scale: { state: 'bar', points: [[0, 0], [1000, 0]], metres: 10, readingErrorPx: 60 } }], triangles: tris, module: drawings });
  assert.equal(coarse.status, 'not_checked');
  assert.notEqual(coarse.status, 'pass');
  assert.equal(coarse.residuals[0].deltaM, null);

  const notFound = runDrawingComparison({ records: [], triangles: tris, module: drawings, notFound: { searched: 'plan archive' } });
  assert.equal(notFound.status, 'not_found');
  assert.match(notFound.reasons.join(), /no drawing found; searched: plan archive/);
});

test('known-good synthetic building with valid review is still INCOMPLETE while model checks are not checked (P8); no drawing is not_found and visible', async () => {
  const f = writeFixture();
  try {
    writeReview(f);
    const r = await run(f);
    assert.equal(r.verdict, 'INCOMPLETE', JSON.stringify({ missing: r.missingStages, causes: r.failureCauses, stages: r.stages }));
    assert.equal(r.exitCode, 2);
    assert.equal(r.stages.photos.status, 'pass');
    assert.equal(r.stages.drawings.status, 'not_found');
    assert.match(r.report, /Drawing comparison: not_found/);
    assert.match(r.report, /no drawing found; searched/);
    assert.equal(r.stages.review.status, 'pass');
    assert.equal(r.stages.modelChecks.status, 'not_checked');
    assert.match(r.missingStages.join('\n'), /model checks/);
    assert.equal(r.photos[0].checkSummary.pass, true);
    assert.ok(fs.existsSync(path.join(f.out, 'refine.json')));
    assert.ok(fs.existsSync(path.join(f.out, 'report.md')));
    assert.ok(r.report.split('\n').length <= 20);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('a configured drawing passes (model checks still required for COMPLETE) and a wall moved by 0.5 m gives NEEDS_FIX with a difference entry', async () => {
  const good = writeFixture({ drawings: 'pass', checkPoint: [0, 1.5, -5] });
  try {
    writeReview(good);
    const r = await run(good);
    assert.equal(r.stages.drawings.status, 'pass');
    assert.notEqual(r.verdict, 'COMPLETE', JSON.stringify({ missing: r.missingStages, causes: r.failureCauses, draw: r.stages.drawings }));
    assert.match(r.missingStages.join('\n'), /model checks/);
  } finally { fs.rmSync(good.dir, { recursive: true, force: true }); }

  const moved = writeFixture({ drawings: 'pass', checkPoint: [0, 1.5, -5], maxX: 10.5 });
  try {
    writeReview(moved);
    // near and far both use maxX, so the model is the moved one and the evidence hashes are bound to it
    const r = await run(moved);
    assert.equal(r.verdict, 'NEEDS_FIX', JSON.stringify({ missing: r.missingStages, causes: r.failureCauses }));
    assert.equal(r.exitCode, 1);
    assert.equal(r.stages.drawings.status, 'fail');
    const diff = r.differencesList.find((d) => d.origin === 'drawing');
    assert.ok(diff, 'drawing difference entry must exist');
    assert.equal(diff.class, 'fix');
    assert.equal(diff.state, 'open');
    assert.deepEqual(diff.sourceIds, ['plan-src']);
    assert.ok(Math.abs(diff.sizeM - 0.5) < 0.04, `sizeM ${diff.sizeM}`);
  } finally { fs.rmSync(moved.dir, { recursive: true, force: true }); }
});

test('unscaled and too coarse configured drawings never pass', async () => {
  for (const drawings of ['unscaled', 'coarse']) {
    const f = writeFixture({ drawings, checkPoint: [0, 1.5, -5] });
    try {
      writeReview(f);
      const r = await run(f);
      assert.equal(r.verdict, 'INCOMPLETE', JSON.stringify({ drawings, missing: r.missingStages, causes: r.failureCauses }));
      assert.equal(r.stages.drawings.status, 'not_checked');
      assert.match(r.missingStages.join('\n'), /drawing comparison/);
      assert.notEqual(r.verdict, 'COMPLETE');
      if (drawings === 'unscaled') {
        assert.equal(r.stages.drawings.records[0].validation.status, 'reference_only');
        assert.equal(r.differencesList.length, 0);
      }
    } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('configured drawing with absent module reports drawing stage not_checked and never COMPLETE', async () => {
  const f = writeFixture({ drawings: 'pass', checkPoint: [0, 1.5, -5] });
  try {
    writeReview(f);
    const r = await run(f, { drawingModule: null });
    assert.equal(r.stages.drawings.status, 'not_checked');
    assert.match(r.stages.drawings.reasons.join(), /drawings\.mjs.*absent/);
    assert.notEqual(r.verdict, 'COMPLETE');
    assert.equal(r.verdict, 'INCOMPLETE');
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('missing photo and changed photo hash are INCOMPLETE, never COMPLETE', async () => {
  const f1 = writeFixture();
  try {
    writeReview(f1);
    fs.rmSync(path.join(f1.photosDir, 'synthetic', 'synth.jpg'));
    const r = await run(f1);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.equal(r.exitCode, 2);
    assert.match(r.stages.photos.reasons.join('\n'), /missing from the photo folder/);
    assert.match(r.missingStages.join('\n'), /photo comparison/);
  } finally { fs.rmSync(f1.dir, { recursive: true, force: true }); }

  const f2 = writeFixture();
  try {
    writeReview(f2);
    fs.writeFileSync(path.join(f2.photosDir, 'synthetic', 'synth.jpg'), 'changed bytes');
    const r = await run(f2);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.stages.photos.reasons.join('\n'), /hash mismatch/);
    assert.match(r.missingStages.join('\n'), /photo comparison/);
  } finally { fs.rmSync(f2.dir, { recursive: true, force: true }); }
});

test('Google source, reused check point, fix without source, stale review and same author are rejected with their causes', async () => {
  const google = writeFixture({ mutateEvidence: (ev) => { ev.sources[0].link = 'https://www.google.com/maps/place/test'; } });
  try {
    writeReview(google);
    const r = await run(google);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.stages.evidence.reasons.join('\n'), /Google Maps/);
  } finally { fs.rmSync(google.dir, { recursive: true, force: true }); }

  const reuse = writeFixture({ mutateEvidence: (ev) => { ev.photos.photo.check = [{ feature: ev.photos.photo.fit[0].feature, point: ev.photos.photo.fit[0].point, pixel: ev.photos.photo.fit[0].pixel, face: 'south' }]; } });
  try {
    writeReview(reuse);
    const r = await run(reuse);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.stages.evidence.reasons.join('\n'), /reused as fit point|overlaps fit point/);
  } finally { fs.rmSync(reuse.dir, { recursive: true, force: true }); }

  const fix = writeFixture({ mutateEvidence: (ev) => { ev.differences = [{ feature: 'wall', face: 'south', sourceIds: [], class: 'fix', state: 'open' }]; } });
  try {
    writeReview(fix);
    const r = await run(fix);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.stages.evidence.reasons.join('\n'), /fix without a source id/);
  } finally { fs.rmSync(fix.dir, { recursive: true, force: true }); }

  const stale = writeFixture();
  try {
    writeReview(stale);
    // change the evidence after the review was written
    fs.appendFileSync(stale.evidencePath, '\n');
    const r = await run(stale);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.review.reasons.join('\n'), /stale review/);
    assert.equal(r.review.stale, true);
    assert.match(r.missingStages.join('\n'), /independent review/);
  } finally { fs.rmSync(stale.dir, { recursive: true, force: true }); }

  const same = writeFixture();
  try {
    writeReview(same, { reviewer: 'Test Author' });
    const r = await run(same);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.review.reasons.join('\n'), /same as author/);
  } finally { fs.rmSync(same.dir, { recursive: true, force: true }); }
});

test('a model part moved by 1 m fails check points; an earlier model makes a check point worsened', async () => {
  const moved = writeFixture({ nearMaxX: 11 });
  try {
    writeReview(moved);
    const r = await run(moved);
    assert.equal(r.verdict, 'NEEDS_FIX', JSON.stringify({ missing: r.missingStages, causes: r.failureCauses }));
    assert.equal(r.exitCode, 1);
    assert.match(r.failureCauses.join('\n'), /check points failed/);
    assert.match(r.failureCauses.join('\n'), /off model/);
    assert.ok(r.photos[0].checks[0].modelOffsetM >= 0.9);
    assert.equal(r.photos[0].checks[0].onModel, false);
  } finally { fs.rmSync(moved.dir, { recursive: true, force: true }); }

  const beforeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-refine-before-'));
  const f = writeFixture({ nearMaxX: 10.2 });
  try {
    writeReview(f);
    fs.writeFileSync(path.join(beforeDir, 'near.glb'), packToGlb('m', (() => { const m = new MeshCollector(); box(m, F, WALL, [0, 10], [-10, 0], [0, 3]); return m.finalize(); })()));
    fs.writeFileSync(path.join(beforeDir, 'far.glb'), packToGlb('m', (() => { const m = new MeshCollector(); box(m, F, WALL, [0, 10], [-10, 0], [0, 3]); return m.finalize(); })()));
    const r = await run(f, { before: beforeDir });
    assert.equal(r.verdict, 'NEEDS_FIX', JSON.stringify({ missing: r.missingStages, causes: r.failureCauses }));
    assert.ok(r.beforeAfter);
    assert.equal(r.beforeAfter.comparisons[0].status, 'worsened');
    assert.match(r.failureCauses.join('\n'), /worsened|newly failing/);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); fs.rmSync(beforeDir, { recursive: true, force: true }); }
});

test('queue order, ETI/ZVE missing photos, two failed rounds stop for the owner and block a third round; COMPLETE resets rounds', async () => {
  assert.deepEqual(queueEntries().map((e) => e.id), ['informatik', 'library', 'nwz1', 'nwz2', 'hdm', 'iwz2', 'iwz1', 'arena2036', 'iz', 'mensa']);
  const initial = queueText();
  assert.match(initial, /Photo comparison missing: ETI \(eti\), ZVE \(zve\)/);
  assert.match(initial, /Next building: Informatik \(informatik\)/);
  let entry = advanceRefineState(null, 'NEEDS_FIX');
  assert.equal(entry.failedRounds, 1);
  assert.equal(entry.state, 'NEEDS_FIX');
  entry = advanceRefineState(entry, 'NEEDS_FIX');
  assert.equal(entry.failedRounds, 2);
  assert.equal(entry.state, 'STOPPED_NEEDS_OWNER');
  assert.equal(roundGuard(entry).blocked, true);
  const blocked = queueText({ buildings: { informatik: entry } });
  assert.match(blocked, /Informatik \(informatik\)  state=STOPPED_NEEDS_OWNER  failed rounds=2/);
  assert.match(blocked, /Next building: none - Informatik is STOPPED_NEEDS_OWNER \(owner decision needed; the queue does not continue silently\)/);
  assert.equal(nextBuilding(queueEntries({ buildings: { informatik: entry } })).id, null);
  const after = queueEntries({ buildings: { informatik: entry } });
  assert.equal(after[0].state, 'STOPPED_NEEDS_OWNER');
  assert.equal(advanceRefineState(entry, 'NEEDS_FIX').failedRounds, 3);
  assert.equal(advanceRefineState({ state: 'NEEDS_FIX', failedRounds: 1 }, 'COMPLETE').failedRounds, 0);

  const f = writeFixture();
  try {
    fs.writeFileSync(f.stateFile, JSON.stringify({ buildings: { synthetic: { state: 'STOPPED_NEEDS_OWNER', failedRounds: 2 } } }));
    const r = await run(f);
    assert.equal(r.verdict, 'NEEDS_FIX');
    assert.match(r.failureCauses.join('\n'), /STOPPED_NEEDS_OWNER.*third fix round/);
    assert.equal(r.state.entry.state, 'STOPPED_NEEDS_OWNER');
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('pure check-point helpers mark improved, stayed, worsened and off-model points', () => {
  const glb = boxGlb(10), tris = modelTrianglesList(glb);
  const photo = syntheticPhoto([10, 1.5, -5]);
  const { fit } = fitEvidencePhoto({ photo, axesDeg: 0 });
  const good = evaluateCheckPoints({ checks: photo.check, fit, width: WIDTH, height: HEIGHT, triangles: tris, axesDeg: 0 });
  assert.equal(checkSummary(good).pass, true);
  assert.equal(good[0].onModel, true);
  assert.ok(good[0].sizeM !== null && good[0].sizeM + good[0].residualPx > 0);
  const moved1 = evaluateCheckPoints({ checks: photo.check, fit, width: WIDTH, height: HEIGHT, triangles: modelTrianglesList(boxGlb(11)), axesDeg: 0 });
  assert.equal(moved1[0].onModel, false);
  const cmpStay = compareCheckPoints(good, good);
  assert.equal(cmpStay[0].status, 'stayed');
  const moved02 = evaluateCheckPoints({ checks: photo.check, fit, width: WIDTH, height: HEIGHT, triangles: modelTrianglesList(boxGlb(10.2)), axesDeg: 0 });
  const cmpWorse = compareCheckPoints(good, moved02);
  assert.equal(cmpWorse[0].status, 'worsened');
  assert.equal(cmpWorse[0].worsened, true);
  const cmpImprove = compareCheckPoints(moved02, good);
  assert.equal(cmpImprove[0].status, 'improved');
  const diff = buildDifferences({ photoResults: [{ name: 'photo', source: 'synth', faces: ['south'], checks: moved1, beforeAfter: null }], agentDifferences: [], knownSources: new Set(['synth']) });
  assert.equal(diff.validation.length, 0);
  assert.equal(diff.merged.length, 1);
  assert.equal(diff.merged[0].class, 'fix');
  assert.equal(diff.merged[0].state, 'open');
  assert.ok(diff.merged[0].sizePx !== null && diff.merged[0].sizePx >= 0);
  assert.equal(decideVerdict({ failures: ['x'] }).verdict, 'NEEDS_FIX');
  assert.equal(decideVerdict({ failures: [], review: { ok: false } }).verdict, 'INCOMPLETE');
  assert.equal(decideVerdict({ failures: [], review: { ok: true } }).verdict, 'COMPLETE');
  assert.equal(decideVerdict({ drawingNotChecked: true, drawingReasons: ['coarse'] }).missingStages[0].startsWith('drawing comparison'), true);
});

test('P1 failing drawing without sourceId resolves to the unique drawing source and gives NEEDS_FIX with valid difference', async () => {
  const f = writeFixture({
    drawings: 'pass', checkPoint: [0, 1.5, -5], maxX: 10.5,
    mutateEvidence: (ev) => { delete ev.drawings[0].sourceId; },
  });
  try {
    writeReview(f);
    const r = await run(f);
    assert.equal(r.stages.evidence.status, 'pass', r.stages.evidence.reasons.join('\n'));
    assert.equal(r.verdict, 'NEEDS_FIX', JSON.stringify({ missing: r.missingStages, causes: r.failureCauses, diff: r.differencesList }));
    assert.equal(r.exitCode, 1);
    assert.equal(r.stages.drawings.status, 'fail');
    const diff = r.differencesList.find((d) => d.origin === 'drawing');
    assert.ok(diff, 'drawing difference must exist');
    assert.deepEqual(diff.sourceIds, ['plan-src']);
    assert.equal(r.differences.validation.length, 0);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('P2 malformed evidence gives INCOMPLETE with validation reasons and replaces an old report', async () => {
  for (const mutate of [(ev) => { ev.sources = [null]; }, (ev) => { ev.differences = {}; }]) {
    const f = writeFixture({ mutateEvidence: mutate });
    try {
      fs.mkdirSync(f.out, { recursive: true });
      fs.writeFileSync(path.join(f.out, 'report.md'), 'STALE OLD REPORT\n');
      const r = await run(f);
      assert.equal(r.verdict, 'INCOMPLETE');
      assert.equal(r.stages.evidence.status, 'invalid');
      assert.ok(r.stages.evidence.reasons.length > 0);
      assert.match(r.missingStages.join('\n'), /evidence/);
      const report = fs.readFileSync(path.join(f.out, 'report.md'), 'utf8');
      assert.doesNotMatch(report, /STALE OLD REPORT/);
      assert.match(report, /evidence/);
      assert.ok(fs.existsSync(path.join(f.out, 'refine.json')));
    } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test('P3 review gate requires explicit verdict, normalised different reviewer and a different reviewerRef', () => {
  const hashes = { near: 'a'.repeat(64), far: 'b'.repeat(64), evidence: 'c'.repeat(64) };
  const base = { reviewer: 'Independent Reviewer', reviewerRef: 'worker:reviewer-1', verdict: 'approved', sha256: hashes };
  const status = (review) => reviewStatus({
    review, evidenceAuthor: 'Project Implementer (refine pipeline)', evidenceAuthorRef: 'worker:author-1',
    modelHashes: { near: hashes.near, far: hashes.far }, evidenceHash: hashes.evidence,
  });
  const noVerdict = { ...base }; delete noVerdict.verdict;
  assert.equal(status(noVerdict).ok, false);
  assert.match(status(noVerdict).reasons.join('\n'), /explicit accepted verdict/);
  for (const reviewer of ['Project Implementer (refine pipeline).', 'Project Implementer', 'project implementer (REFINE PIPELINE)']) {
    const s = status({ ...base, reviewer });
    assert.equal(s.ok, false, reviewer);
    assert.match(s.reasons.join('\n'), /same as author/);
  }
  const noRef = { ...base }; delete noRef.reviewerRef;
  assert.equal(status(noRef).ok, false);
  assert.match(status(noRef).reasons.join('\n'), /reviewerRef/);
  assert.equal(status({ ...base, reviewerRef: 'worker:author-1' }).ok, false);
  assert.match(status({ ...base, reviewerRef: 'worker:author-1' }).reasons.join('\n'), /author reference|same as/);
  assert.equal(status({ ...base, verdict: 'rejected' }).ok, false);
  assert.equal(status({ ...base, reviewer: 'Other Reviewer', reviewerRef: 'PR #25', verdict: 'accepted' }).ok, true);
});

test('P4 bad --before shows its real error in the report', async () => {
  const f = writeFixture();
  try {
    const r = await run(f, { before: 'no-such-ref-xyz' });
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.match(r.missingStages.join('\n'), /before model/);
    assert.match(r.report, /Before\/after: not checked \(/);
    assert.match(r.report, /no-such-ref-xyz/);
    assert.doesNotMatch(r.report, /no --before model given/);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('P5 every difference needs a measured size or nonempty sizeNote', () => {
  const known = new Set(['s']);
  const missing = validateDifferences([{ feature: 'wall', face: 'south', sourceIds: ['s'], class: 'estimated', state: 'fixed' }], known);
  assert.ok(missing.some((e) => /needs sizePx, sizeM or a nonempty sizeNote/.test(e)), missing.join(';'));
  const nullSizeM = validateDifferences([{ feature: 'wall', face: 'south', sourceIds: ['s'], class: 'estimated', state: 'fixed', sizeM: null }], known);
  assert.ok(nullSizeM.length > 0);
  assert.ok(nullSizeM.some((e) => /sizePx|sizeM|sizeNote/.test(e)));
  assert.deepEqual(validateDifferences([{ feature: 'wall', face: 'south', sourceIds: ['s'], class: 'estimated', state: 'fixed', sizeM: null, sizeNote: 'metres unavailable: no camera depth' }], known), []);
  assert.deepEqual(validateDifferences([{ feature: 'wall', face: 'south', sourceIds: ['s'], class: 'estimated', state: 'fixed', sizePx: 4 }], known), []);
});

test('P6 Google Maps/Street View hosts including g.co and streetview.google.com are rejected, unrelated hosts are not', () => {
  for (const link of ['https://g.co/maps/abc', 'https://streetview.google.com/x', 'https://maps.app.goo.gl/x', 'https://www.google.de/maps/place/x', 'https://earth.google.com/web/']) {
    assert.equal(isGoogleMapsLink(link), true, link);
  }
  for (const link of ['https://notgoogle.com/maps/x', 'https://example.org/maps/x', 'https://maps.example.org/x', 'https://google.com/search?q=x']) {
    assert.equal(isGoogleMapsLink(link), false, link);
  }
});

test('P7 README documents exact schemas, state file, reset, --review and drawing limits', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const needle of [
    'authorRef', 'reviewerRef', 'sizeNote', 'enlargement', '--review',
    'refine-state.json', 'STOPPED_NEEDS_OWNER', 'failedRounds', 'matching `photos`',
    '{ feature, point, pixel }', 'sha256: { near, far, evidence }', '0.25 m', 'modelStats', '"anchors"', '"features"', '"scale": { "state": "bar"', '"readingErrorPx"',
  ]) assert.ok(readme.includes(needle), needle);
});

test('P9 photo-missing queue line derives from config and clears when photos exist; COMPLETE resets failed rounds', () => {
  const noPhotos = queueText({}, { configs: { eti: { photos: {} }, zve: { photos: { p: {} } } } });
  assert.match(noPhotos, /Photo comparison missing: ETI \(eti\)/);
  assert.doesNotMatch(noPhotos, /ZVE/);
  const cleared = queueText({}, { configs: { eti: { photos: { p: {} } }, zve: { photos: { p: {} } } } });
  assert.match(cleared, /Photo comparison missing: none/);
  assert.equal(advanceRefineState({ state: 'NEEDS_FIX', failedRounds: 1 }, 'COMPLETE').failedRounds, 0);
});
