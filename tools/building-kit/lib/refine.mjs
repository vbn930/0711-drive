// Connected refinement flow: evidence -> photo comparison -> drawing comparison -> difference list ->
// model checks -> same-camera re-comparison -> independent review -> queue.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { KIT, REPO, insideGit, loadConfig } from './config.mjs';
import { FIT, solveCamera, measureFittedFrame, buildFittedComparison } from './photos.mjs';
import { projectPoint } from './camera-fit.js';
import { turn } from './views.js';
import { readGlb, parseGlb } from './glb.mjs';
import { triangles } from './geometry.mjs';
import {
  validateEvidence, validateDifferences, reviewStatus, advanceRefineState, roundGuard,
  loadRefineState, saveRefineStateFile, queueText, evidenceDrawingRecords, evidenceDrawingNotFound,
  resolveDrawingSourceId,
} from './evidence.mjs';
import { drawingStage } from './drawing-adapter.mjs';

export const CHECK_SURFACE_TOL_M = 0.35;
export const CHECK_SEARCH_M = 3;
export const CHECK_MIN_IMPROVE_PX = 0.25;

export const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
export const sha256File = (file) => sha256(fs.readFileSync(file));

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Closest point on triangle abc to p (Ericson, Real-Time Collision Detection). */
export function closestPointOnTriangle(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, mul(ab, d1 / (d1 - d3)));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, mul(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) return add(b, mul(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
  const denom = 1 / (va + vb + vc);
  return add(a, add(mul(ab, vb * denom), mul(ac, vc * denom)));
}

/** Triangles of a GLB model as [[v0,v1,v2], ...] in the model/GLB frame. */
export function modelTrianglesList(glbModel) {
  return triangles(glbModel).list.map((t) => t.v);
}

/** Flat Float64Array with 9 numbers per triangle for the drawing contract. */
export function modelTrianglesFloat64(glbModel) {
  const list = triangles(glbModel).list, flat = new Float64Array(list.length * 9);
  list.forEach((t, i) => {
    for (let k = 0; k < 3; k++) flat.set(t.v[k], i * 9 + k * 3);
  });
  return flat;
}

export function nearestPointOnModel(point, tris, maxDist = CHECK_SEARCH_M) {
  let best = null, bestD2 = maxDist * maxDist;
  for (const [a, b, c] of tris) {
    const h = closestPointOnTriangle(point, a, b, c);
    const dx = h[0] - point[0], dy = h[1] - point[1], dz = h[2] - point[2], d2 = dx * dx + dy * dy + dz * dz;
    if (d2 <= bestD2) { bestD2 = d2; best = h; }
  }
  return best ? { point: best, distance: Math.sqrt(bestD2) } : null;
}

/** Fit camera from the fit points only. Check points are never passed to the solver. */
export function fitEvidencePhoto({ photo, axesDeg }) {
  const photoLike = { width: photo.width, height: photo.height, start: photo.start, points: photo.fit.map((p) => [p.feature, p.point, p.pixel]) };
  const { fit, correspondences } = solveCamera(photoLike, axesDeg);
  return { fit, correspondences };
}

/**
 * Evaluates check points on one model with a fixed camera. The model surface point nearest to the
 * check point's marked 3D location is projected, so a part moved by about a metre shows up both as
 * an off-model point and as a changed residual. The camera is never re-fitted here.
 */
export function evaluateCheckPoints({ checks, fit, width, height, triangles: tris, axesDeg, rotationDeg = 0 }) {
  return checks.map((cp) => {
    const W = cp.point, Wglb = turn(W, axesDeg - rotationDeg);
    const near = nearestPointOnModel(Wglb, tris, CHECK_SEARCH_M);
    const tol = cp.tolerancePx ?? FIT.maxPx;
    const out = {
      feature: cp.feature, face: cp.face ?? null, point: W, pixel: cp.pixel, tolerancePx: tol,
      onModel: false, modelOffsetM: null, residualPx: null, sizeM: null, sizeNote: 'metres not available: no model surface within the search radius',
      depth: null, pass: false,
    };
    if (!near) return out;
    out.modelOffsetM = +near.distance.toFixed(4);
    out.onModel = near.distance <= CHECK_SURFACE_TOL_M;
    const Hworld = turn(near.point, rotationDeg);
    const [u, v, depth] = projectPoint(fit, Hworld, width, height);
    if (Number.isFinite(u) && Number.isFinite(v) && depth > 0) {
      const residualPx = Math.hypot(u - cp.pixel[0], v - cp.pixel[1]);
      const metresPerPixel = (depth * 2 * Math.tan((fit.fov * Math.PI) / 360)) / height;
      out.depth = +depth.toFixed(3);
      out.residualPx = +residualPx.toFixed(3);
      out.sizeM = +(residualPx * metresPerPixel).toFixed(3);
      out.sizeNote = null;
    } else {
      out.sizeNote = 'metres not available: point projects behind the camera';
    }
    out.pass = out.onModel && out.residualPx !== null && out.residualPx <= tol && out.residualPx <= FIT.maxPx;
    return out;
  });
}

export function checkSummary(results) {
  const finite = results.filter((r) => r.residualPx !== null);
  const rmsPx = finite.length === results.length && results.length ? Math.sqrt(finite.reduce((s, r) => s + r.residualPx ** 2, 0) / results.length) : null;
  const maxPx = finite.length === results.length && results.length ? Math.max(...finite.map((r) => r.residualPx)) : null;
  const offModel = results.filter((r) => !r.onModel).length;
  const failed = results.filter((r) => !r.pass).length;
  const pass = results.length > 0 && failed === 0 && rmsPx !== null && rmsPx <= FIT.rmsPx && maxPx !== null && maxPx <= FIT.maxPx;
  return {
    count: results.length, failed, offModel,
    rmsPx: rmsPx === null ? null : +rmsPx.toFixed(2), maxPx: maxPx === null ? null : +maxPx.toFixed(2),
    pass,
  };
}

export function compareCheckPoints(before, after) {
  if (!before || before.length !== after.length) throw new Error('before and after check point lists differ');
  return after.map((a, i) => {
    const b = before[i];
    if (a.feature !== b.feature) throw new Error(`before/after check point order differs (${b.feature} vs ${a.feature})`);
    const br = b.residualPx, ar = a.residualPx;
    const worsenedPx = br !== null && ar !== null && ar > br + CHECK_MIN_IMPROVE_PX;
    const lostModelPoint = b.onModel && !a.onModel;
    const newlyFailing = b.pass && !a.pass;
    const worsened = worsenedPx || lostModelPoint || newlyFailing;
    let improved = false;
    if (!worsened) {
      if (!b.onModel && a.onModel) improved = true;
      else if (b.pass === false && a.pass === true) improved = true;
      else if (br === null && ar !== null) improved = true;
      else if (br !== null && ar !== null && ar < br - CHECK_MIN_IMPROVE_PX) improved = true;
    }
    return {
      feature: a.feature, face: a.face,
      before: { residualPx: br, modelOffsetM: b.modelOffsetM, onModel: b.onModel, pass: b.pass },
      after: { residualPx: ar, modelOffsetM: a.modelOffsetM, onModel: a.onModel, pass: a.pass },
      status: worsened ? 'worsened' : improved ? 'improved' : 'stayed',
      worsened, newlyFailing,
    };
  });
}

export function beforeAfterSummary(comparisons) {
  const by = (s) => comparisons.filter((c) => c.status === s).map((c) => c.feature);
  const worsened = comparisons.filter((c) => c.worsened || c.newlyFailing);
  return {
    improved: by('improved'), stayed: by('stayed'), worsened: by('worsened'),
    newlyFailing: comparisons.filter((c) => c.newlyFailing).map((c) => c.feature),
    failure: worsened.length > 0,
  };
}

/** Generates difference entries from check-point and drawing residuals, then merges agent entries. */
export function buildDifferences({ photoResults = [], drawingResults = [], agentDifferences = [], knownSources = new Set() }) {
  const out = new Map(), add = (d) => out.set(d.key, d);
  for (const ph of photoResults) {
    for (const c of ph.checks ?? []) {
      if (c.pass) continue;
      const key = `check:${ph.name}:${c.feature}`;
      const d = {
        key, feature: c.feature, face: c.face ?? ph.faces?.[0] ?? 'unknown', sourceIds: [ph.source],
        sizePx: c.residualPx ?? null, sizeM: c.sizeM ?? null,
        class: 'fix', state: 'open', origin: 'check-point',
      };
      if (c.sizeM === null) d.sizeNote = c.sizeNote ?? 'metres not available: no camera depth';
      add(d);
    }
    for (const cmp of ph.beforeAfter ?? []) {
      if (cmp.worsened && !ph.checks?.find((c) => c.feature === cmp.feature && !c.pass)) {
        const a = cmp.after;
        const key = `worsened:${ph.name}:${cmp.feature}`;
        const d = {
          key, feature: cmp.feature, face: cmp.face ?? ph.faces?.[0] ?? 'unknown', sourceIds: [ph.source],
          sizePx: a.residualPx ?? null, sizeM: null,
          sizeNote: 'worsened since the before model; metres not available from this comparison',
          class: 'fix', state: 'open', origin: 'before-after',
        };
        add(d);
      }
    }
  }
  for (const dr of drawingResults) {
    for (const r of dr.residuals ?? []) {
      if (r.status !== 'fail') continue;
      const key = `drawing:${dr.id}:${r.feature}`;
      const ids = knownSources.has(dr.sourceId) ? [dr.sourceId] : knownSources.has(dr.id) ? [dr.id] : [];
      add({
        key, feature: r.feature, face: r.face ?? 'all', sourceIds: ids,
        sizePx: null, sizeM: Number.isFinite(r.deltaM) ? Math.abs(r.deltaM) : null,
        sizeNote: 'measured in metres from the drawing; pixels do not apply',
        class: 'fix', state: 'open', origin: 'drawing',
      });
    }
  }
  const generated = [...out.values()];
  for (const [i, raw] of agentDifferences.entries()) {
    const key = raw.key ?? `agent:${i}:${raw.feature ?? 'difference'}`;
    if (raw.key && out.has(raw.key)) out.set(raw.key, { ...out.get(raw.key), ...raw, origin: 'agent', generatedOrigin: out.get(raw.key).origin });
    else out.set(key, { ...raw, key, origin: raw.origin ?? 'agent' });
  }
  return { generated, merged: [...out.values()], validation: validateDifferences([...out.values()], knownSources) };
}

/** Look at the needs in a consistent order. Failures win over missing stages only after required inputs exist. */
export function decideVerdict({ evidenceInvalid = false, missingInputs = [], failures = [], differenceErrors = [], drawingNotChecked = false, drawingReasons = [], notCheckedStages = [], openDifferences = 0, review = { ok: false, reasons: ['no independent review record'] } }) {
  if (evidenceInvalid) return { verdict: 'INCOMPLETE', missingStages: [...missingInputs, 'evidence'], failureCauses: [] };
  if (missingInputs.length) return { verdict: 'INCOMPLETE', missingStages: missingInputs, failureCauses: [] };
  if (differenceErrors.length) return { verdict: 'INCOMPLETE', missingStages: ['differences: invalid difference list'], failureCauses: differenceErrors };
  if (failures.length) return { verdict: 'NEEDS_FIX', missingStages: [], failureCauses: failures };
  if (openDifferences > 0) return { verdict: 'NEEDS_FIX', missingStages: [], failureCauses: [`${openDifferences} open difference${openDifferences === 1 ? '' : 's'} in the difference list`] };
  if (drawingNotChecked) return { verdict: 'INCOMPLETE', missingStages: [`drawing comparison: ${shortList(drawingReasons, 2) || 'configured drawing not checked'}`], failureCauses: [] };
  if (notCheckedStages.length || !review.ok) return { verdict: 'INCOMPLETE', missingStages: [...new Set([...notCheckedStages, ...(review.ok ? [] : ['independent review'])])], failureCauses: [] };
  return { verdict: 'COMPLETE', missingStages: [], failureCauses: [] };
}

function resolvePhotoSource(photosDir, id, file) {
  return [path.join(photosDir, id, file), path.join(photosDir, file)].find((f) => fs.existsSync(f)) ?? null;
}

function resolveBeforeModels(config, before, out) {
  if (!before) return null;
  if (fs.existsSync(before) && fs.statSync(before).isDirectory()) {
    const nearFile = [path.join(before, path.basename(config.files.near)), path.join(before, 'near.glb')].find((f) => fs.existsSync(f));
    const farFile = [path.join(before, path.basename(config.files.far)), path.join(before, 'far.glb')].find((f) => fs.existsSync(f));
    if (!nearFile || !farFile) throw new Error(`before folder ${before} must contain ${path.basename(config.files.near)} and ${path.basename(config.files.far)} (or near.glb and far.glb)`);
    return { label: before, near: parseGlb(fs.readFileSync(nearFile)), far: parseGlb(fs.readFileSync(farFile)), nearBytes: fs.readFileSync(nearFile), farBytes: fs.readFileSync(farFile) };
  }
  const fromGit = (lod) => {
    const rel = path.relative(REPO, config.files[lod]).replaceAll('\\', '/');
    const res = spawnSync('git', ['-C', REPO, 'show', `${before}:${rel}`], { maxBuffer: 128 * 1024 * 1024 });
    if (res.status !== 0 || !res.stdout?.length) throw new Error(`before git ref "${before}" has no ${rel}: ${String(res.stderr ?? '').trim()}`);
    return parseGlb(res.stdout);
  };
  const near = fromGit('near'), far = fromGit('far');
  return { label: before, near, far, nearBytes: null, farBytes: null };
}

function shortList(list, max = 3) {
  if (!list?.length) return '';
  return list.length > max ? `${list.slice(0, max).join('; ')} (+${list.length - max} more)` : list.join('; ');
}

export function refineReportText(result) {
  const lines = [`# refine ${result.id}: ${result.verdict}`, ''];
  if (result.missingStages?.length) lines.push(`Missing stages: ${shortList(result.missingStages, 4)}`);
  if (result.failureCauses?.length) lines.push(`Failures: ${shortList(result.failureCauses, 5)}`);
  const ph = result.stages?.photos;
  if (ph?.status === 'pass' || ph?.status === 'fail') {
    const fits = (result.photos ?? []).map((p) => `${p.name} ${p.fit.rmsPx}/${p.fit.maxPx}`).join(', ');
    const checks = (result.photos ?? []).reduce((s, p) => s + (p.checks?.length ?? 0), 0), passed = (result.photos ?? []).reduce((s, p) => s + (p.checkSummary?.failed === 0 ? p.checkSummary.count : 0), 0);
    lines.push(`Photo comparison: ${ph.status}. fits ${fits || 'none'}; check points ${passed}/${checks} pass`);
  } else lines.push(`Photo comparison: ${ph?.status ?? 'not_checked'}${ph?.reasons?.length ? ` (${shortList(ph.reasons, 2)})` : ''}`);
  if (result.beforeAfter) lines.push(`Before/after: ${result.beforeAfter.improved.length} improved, ${result.beforeAfter.stayed.length} stayed, ${result.beforeAfter.worsened.length} worsened, ${result.beforeAfter.newlyFailing.length} newly failing`);
  else if (result.before?.error) lines.push(`Before/after: not checked (${result.before.error})`);
  else lines.push('Before/after: not checked (no --before model given)');
  lines.push(`Drawing comparison: ${result.stages?.drawings?.status ?? 'not_checked'}${result.stages?.drawings?.reasons?.length ? ` (${shortList(result.stages.drawings.reasons, 1)})` : ''}`);
  const mc = result.modelChecks?.counts;
  lines.push(`Model checks: ${mc ? `${mc.pass} pass, ${mc.fail} fail, ${mc.notChecked} not checked, ${mc.accepted} accepted` : 'not checked'}`);
  lines.push(`Differences: ${result.differences?.open ?? 0} open, ${result.differences?.count ?? 0} total (${result.differences?.generated ?? 0} generated)`);
  lines.push(`Review: ${result.review?.ok ? 'independent review accepted' : `not passed (${shortList(result.review?.reasons ?? ['missing'], 2)})`}`);
  for (const o of (result.openPoints ?? []).slice(0, 6)) lines.push(`Open: ${o}`);
  lines.push('');
  lines.push(`Output: refine.json and this report are outside the repository.`);
  return lines.slice(0, 20).join('\n') + '\n';
}

/**
 * Full refine run for one building. The CLI passes the browser session options; tests can call the pure helpers.
 */
export async function refineBuilding({ id, photos = null, out = null, before = null, stateFile = null, reviewFile = null, evidenceFile = null, drawingModule = undefined, runModelChecks = true, runBrowser = true, config = null }) {
  const outDir = path.resolve(out ?? path.join(os.tmpdir(), '0711-building-kit-refine', id));
  if (insideGit(outDir)) throw new Error('The refine output folder is inside a Git checkout. Reports and comparison pictures stay outside Git.');
  fs.mkdirSync(outDir, { recursive: true });
  // Never leave an older report behind as if it were current; write a fail-closed placeholder first.
  const reportFile = path.join(outDir, 'report.md'), jsonFile = path.join(outDir, 'refine.json');
  fs.rmSync(reportFile, { force: true });
  fs.rmSync(jsonFile, { force: true });
  fs.writeFileSync(jsonFile, `${JSON.stringify({ id, verdict: 'INCOMPLETE', exitCode: 2, missingStages: ['run did not finish'], failureCauses: [], stages: {} }, null, 1)}\n`);
  fs.writeFileSync(reportFile, `# refine ${id}: INCOMPLETE\n\nMissing stages: run did not finish\n`);
  config = config ?? loadConfig(id);
  const statePath = stateFile ?? process.env.BUILDING_KIT_REFINE_STATE ?? path.join(REPO, 'output/building-kit/refine-state.json');
  const state = loadRefineState(statePath);
  const prevEntry = state.buildings?.[id] ?? null;
  const guard = roundGuard(prevEntry);

  const result = {
    id, verdict: 'INCOMPLETE', exitCode: 2, missingStages: [], failureCauses: [], openPoints: [],
    stages: {
      evidence: { status: 'not_checked', reasons: [] },
      photos: { status: 'not_checked', reasons: [] },
      drawings: { status: 'not_checked', reasons: [] },
      differences: { status: 'not_checked', reasons: [] },
      modelChecks: { status: 'not_checked', reasons: [] },
      review: { status: 'not_checked', reasons: [] },
    },
    photos: [], differences: [], differencesList: [], modelChecks: { counts: { pass: 0, fail: 0, accepted: 0, notChecked: 0, info: 0 }, failed: [] },
    beforeAfter: null, before: { requested: before, error: null, label: null },
    review: { ok: false, reasons: [] }, hashes: { near: null, far: null, evidence: null },
    state: { path: statePath, entry: prevEntry },
  };

  if (guard.blocked) {
    result.verdict = 'NEEDS_FIX';
    result.exitCode = 1;
    result.failureCauses.push(guard.reason);
    result.stages.modelChecks.status = 'not_checked';
    result.stages.modelChecks.reasons.push('third fix round blocked by STOPPED_NEEDS_OWNER');
    result.report = refineReportText(result);
    fs.writeFileSync(jsonFile, `${JSON.stringify(result, null, 1)}\n`);
    fs.writeFileSync(reportFile, result.report);
    return result;
  }

  // ---------- evidence and sources ----------
  const evPath = evidenceFile ?? path.join(KIT, 'evidence', `${id}.json`);
  let evidence = null, evidenceErrors = [], evidenceSha = null;
  if (!fs.existsSync(evPath)) evidenceErrors.push(`evidence/${id}.json is missing`);
  else {
    const raw = fs.readFileSync(evPath);
    evidenceSha = sha256(raw);
    result.hashes.evidence = evidenceSha;
    try {
      evidence = JSON.parse(raw.toString('utf8'));
      evidenceErrors = validateEvidence(evidence);
      if (evidence && typeof evidence === 'object' && evidence.id !== id) evidenceErrors.push(`evidence id "${evidence.id}" does not match "${id}"`);
    } catch (error) { evidenceErrors.push(`evidence/${id}.json is not valid JSON: ${error.message}`); }
  }
  const evidenceInvalid = evidenceErrors.length > 0;
  result.stages.evidence = { status: evidenceInvalid ? 'invalid' : 'pass', path: evPath, sha256: evidenceSha, reasons: evidenceErrors };
  if (evidenceInvalid) result.missingStages.push('evidence', ...evidenceErrors.map((e) => `evidence: ${e}`));

  const configPhotoNames = Object.keys(config.photos ?? {});
  const evidencePhotoNames = Object.keys(evidence?.photos ?? {});
  const missingInputs = [];
  if (!configPhotoNames.length) {
    missingInputs.push('photo comparison: the config has no photos configured');
    result.stages.photos = { status: 'not_checked', reasons: ['photo comparison missing: the config has no photos configured'] };
  } else if (evidenceInvalid) {
    result.stages.photos = { status: 'not_checked', reasons: ['photo comparison not run because the evidence file is invalid or missing'] };
  } else {
    const unconfigured = [];
    for (const name of configPhotoNames) if (!evidencePhotoNames.includes(name)) unconfigured.push(`photo comparison: unconfigured photo ${name} is in the building config but not in the evidence file`);
    for (const name of evidencePhotoNames) if (!configPhotoNames.includes(name)) unconfigured.push(`photo comparison: unconfigured photo ${name} is in the evidence file but not configured for the building`);
    if (unconfigured.length) {
      missingInputs.push(...unconfigured);
      result.stages.photos = { status: 'not_checked', reasons: unconfigured };
    } else {
      result.stages.photos = { status: 'pending', reasons: [] };
    }
  }

  const photoStageCanRun = result.stages.photos.status === 'pending' && configPhotoNames.length > 0 && !evidenceInvalid;
  const photoFiles = [];
  if (photoStageCanRun) {
    if (!photos || !fs.existsSync(photos)) {
      const reason = `photo folder missing${photos ? `: ${photos}` : ' (give --photos <dir>)'}`;
      missingInputs.push(`photo comparison: ${reason}`);
      result.stages.photos = { status: 'not_checked', reasons: [reason] };
    } else if (insideGit(photos)) {
      const reason = 'the photo folder is inside a Git checkout. Photos stay outside Git.';
      missingInputs.push(`photo comparison: ${reason}`);
      result.stages.photos = { status: 'not_checked', reasons: [reason] };
    } else {
      for (const [name, photo] of Object.entries(evidence.photos)) {
        const src = evidence.sources.find((s) => s.id === photo.source);
        const file = resolvePhotoSource(photos, id, src?.file);
        if (!file) { missingInputs.push(`photo comparison: photo ${name}: ${src?.file ?? 'file'} is missing from the photo folder`); photoFiles.push({ name, missing: true }); continue; }
        const actual = sha256File(file);
        if (actual !== src.sha256.toLowerCase()) { missingInputs.push(`photo comparison: photo ${name}: hash mismatch for ${src.file} (evidence ${src.sha256.slice(0, 12)}, file ${actual.slice(0, 12)})`); photoFiles.push({ name, missing: 'hash', actual }); continue; }
        photoFiles.push({ name, file, actual });
      }
      if (missingInputs.length) result.stages.photos = { status: 'not_checked', reasons: missingInputs.slice() };
    }
  }
  // Missing photo inputs are required missing stages; never a pass.
  if (result.stages.photos.status === 'not_checked' && missingInputs.length) result.stages.photos.reasons = [...new Set([...(result.stages.photos.reasons ?? []), ...missingInputs])];

  // ---------- models and hashes ----------
  let nearGlb = null, farGlb = null, modelError = null, nearTris = null;
  try {
    if (!fs.existsSync(config.files.near) || !fs.existsSync(config.files.far)) throw new Error(`model files not found: ${config.files.near}, ${config.files.far}`);
    const nearBuf = fs.readFileSync(config.files.near), farBuf = fs.readFileSync(config.files.far);
    result.hashes.near = sha256(nearBuf);
    result.hashes.far = sha256(farBuf);
    nearGlb = parseGlb(nearBuf);
    farGlb = parseGlb(farBuf);
    nearTris = modelTrianglesList(nearGlb);
  } catch (error) { modelError = error.message; result.stages.modelChecks.reasons.push(modelError); }

  // ---------- before model ----------
  let beforeModels = null, beforeError = null;
  if (before) {
    result.before.requested = before;
    try { beforeModels = resolveBeforeModels(config, before, outDir); result.before.label = beforeModels.label; }
    catch (error) { beforeError = error.message; result.before.error = beforeError; missingInputs.push(`before model: ${beforeError}`); }
  } else {
    result.before = { requested: null, error: null, label: null };
  }

  // ---------- photo comparison ----------
  let drawingRecordsResult = null;
  if (photoStageCanRun && !missingInputs.length && nearTris) {
    const fits = [], failures = [];
    const session = runBrowser ? await (await import('./session.mjs')).startSession() : null;
    try {
      if (session) await session.open(id);
      const compareDir = path.join(outDir, id);
      if (session) fs.mkdirSync(compareDir, { recursive: true });
      const attribution = session ? await session.page.textContent('footer') : '';
      for (const { name, file } of photoFiles) {
        const photo = evidence.photos[name], src = evidence.sources.find((s) => s.id === photo.source);
        let calibration;
        try { calibration = fitEvidencePhoto({ photo, axesDeg: config.axesDeg }); }
        catch (error) { failures.push(`photo ${name}: camera fit failed: ${error.message}`); result.photos.push({ name, source: photo.source, fit: null, error: error.message }); continue; }
        const { fit, correspondences } = calibration;
        const { width, height } = photo;
        let measured = null, clearance = null, standing = true, fitPass = fit.rmsPx <= FIT.rmsPx && fit.maxPx <= FIT.maxPx;
        if (session) {
          const page = session.page;
          await page.setViewportSize({ width, height });
          const res = await page.evaluate(([cam, w, h]) => window.__kit.setFittedCamera(cam, w, h, false), [{ ...fit, sunDirection: photo.sunDirection, neighbours: photo.neighbours, fog: photo.fog }, width, height]);
          clearance = res?.clearance ?? null;
          const frame = await page.evaluate((pts) => window.__kit.captureFittedFrame(pts), correspondences.map((p) => p.world));
          measured = correspondences.length ? measureFittedFrame(frame, fit, correspondences, width, height) : null;
          if (measured && (measured.rmsPx > FIT.rmsPx || measured.maxPx > FIT.maxPx)) fitPass = false;
          if (!(measured && measured.rmsPx <= FIT.rmsPx && measured.maxPx <= FIT.maxPx)) fitPass = false;
          standing = clearance !== null && clearance >= FIT.clearance[0] && clearance <= FIT.clearance[1];
          if (!standing && !photo.cameraHeightNote) fitPass = false;
          try {
            const target = path.join(compareDir, `compare-${name}.jpg`);
            await buildFittedComparison(page, file, frame, target, calibration, measured, attribution);
          } catch (error) { failures.push(`photo ${name}: comparison picture failed: ${error.message}`); }
        } else {
          standing = true; // browser checks (ground clearance and framebuffer) are not run in pure mode
        }
        const fitRms = measured?.rmsPx ?? fit.rmsPx, fitMax = measured?.maxPx ?? fit.maxPx;
        if (!(fitPass && fit.rmsPx <= FIT.rmsPx && fit.maxPx <= FIT.maxPx)) failures.push(`photo ${name}: camera fit refused (RMS ${fitRms} px, worst ${fitMax} px; limits ${FIT.rmsPx} and ${FIT.maxPx}${!standing ? `, eye clearance ${clearance} m outside ${FIT.clearance.join(' to ')} m` : ''})`);
        else if (session && !standing && photo.cameraHeightNote) result.openPoints.push(`photo ${name}: camera height ${clearance === null ? 'unknown' : `${Number(clearance).toFixed(1)} m`} above ground not checked (${photo.cameraHeightNote})`);

        const checks = photo.check ?? [];
        if (!checks.length) {
          missingInputs.push(`photo comparison: photo ${name}: no check points configured (unrun check is never a pass)`);
          result.photos.push({ name, source: photo.source, fit: { rmsPx: fitRms, maxPx: fitMax, solverRmsPx: fit.rmsPx, eye: fit.eye, clearance, standing, pass: fitPass }, checkSummary: null, checks: [] });
          continue;
        }
        const current = evaluateCheckPoints({ checks, fit, width, height, triangles: nearTris, axesDeg: config.axesDeg, rotationDeg: config.rotationDeg ?? 0 });
        let comparison = null;
        if (beforeModels) {
          try {
            const beforeTris = modelTrianglesList(beforeModels.near);
            const prev = evaluateCheckPoints({ checks, fit, width, height, triangles: beforeTris, axesDeg: config.axesDeg, rotationDeg: config.rotationDeg ?? 0 });
            comparison = compareCheckPoints(prev, current);
          } catch (error) { failures.push(`photo ${name}: before/after comparison failed: ${error.message}`); }
        }
        const cs = checkSummary(current);
        if (!cs.pass) {
          const bad = current.filter((c) => !c.pass).map((c) => `${c.feature}${c.onModel ? '' : ' off model'}${c.residualPx === null ? '' : ` ${c.residualPx} px`}`);
          failures.push(`photo ${name}: check points failed (${bad.slice(0, 3).join('; ')}${bad.length > 3 ? ` +${bad.length - 3}` : ''}; limits RMS ${FIT.rmsPx} px, max ${FIT.maxPx} px, surface ${CHECK_SURFACE_TOL_M} m)`);
        }
        if (comparison) {
          for (const c of comparison) if (c.worsened || c.newlyFailing) failures.push(`photo ${name}: check point "${c.feature}" ${c.newlyFailing ? 'newly failing' : 'worsened'} (before ${c.before.residualPx ?? 'no model point'} px, after ${c.after.residualPx ?? 'no model point'} px)`);
        }
        result.photos.push({
          name, source: photo.source, faces: src?.faces ?? [], file: src?.file,
          fit: { rmsPx: fitRms, maxPx: fitMax, solverRmsPx: fit.rmsPx, eye: fit.eye, clearance, standing, pass: fitPass },
          checkSummary: cs, checks: current, beforeAfter: comparison,
        });
      }
    } finally {
      if (session) await session.close();
    }
    result.stages.photos = { status: missingInputs.length ? 'not_checked' : failures.length ? 'fail' : 'pass', reasons: failures, photos: result.photos.length };
  }
  if (photoStageCanRun && missingInputs.length) {
    // A photo missing or unconfigured is an exact missing stage, never a pass.
    result.stages.photos.status = 'not_checked';
    result.stages.photos.reasons = [...new Set([...(result.stages.photos.reasons ?? []), ...missingInputs])];
  }
  if (result.stages.photos.status === 'fail') result.failureCauses.push(...(result.stages.photos.reasons ?? []));
  else if (result.stages.photos.status === 'not_checked' && photoStageCanRun) result.stages.photos.reasons = [...new Set([...(result.stages.photos.reasons ?? []), ...missingInputs])];

  // ---------- drawing comparison ----------
  const drawingRecords = evidence && !evidenceInvalid ? evidenceDrawingRecords(evidence) : [];
  const drawingNotFound = evidence && !evidenceInvalid ? evidenceDrawingNotFound(evidence) : null;
  if (evidenceInvalid) {
    result.stages.drawings = { status: 'not_checked', reasons: ['drawing comparison not run because the evidence file is invalid or missing'], configured: false };
  } else if (!modelError) {
    const dr = await drawingStage({ records: drawingRecords, triangles: modelTrianglesFloat64(nearGlb), module: drawingModule, notFound: drawingNotFound });
    drawingRecordsResult = dr;
    result.stages.drawings = { status: dr.status, reasons: dr.reasons, configured: drawingRecords.length > 0, searched: dr.searched ?? drawingNotFound?.searched ?? null, records: dr.records.map((r) => ({ id: r.id, validation: r.validation, compare: r.compare ? { status: r.compare.status, reasons: r.compare.reasons, fit: r.compare.fit, residuals: r.compare.residuals } : null })) };
    if (dr.overlays.length) {
      const dir = path.join(outDir, 'drawings');
      fs.mkdirSync(dir, { recursive: true });
      for (const o of dr.overlays) fs.writeFileSync(path.join(dir, `overlay-${String(o.id).replace(/[^a-z0-9_-]/gi, '_')}.svg`), o.svg);
    }
    if (dr.status === 'not_checked') result.openPoints.push(`drawing comparison not checked: ${shortList(dr.reasons, 2)}`);
    if (dr.status === 'not_found') result.openPoints.push(`drawing comparison not_found: no drawing found; searched: ${dr.searched}`);
  } else {
    result.stages.drawings = { status: 'not_checked', reasons: ['model missing or invalid'], configured: drawingRecords.length > 0 };
  }

  // ---------- differences ----------
  const photoResultsWithName = result.photos.map((p) => ({ ...p }));
  // Each drawing residual carries its own recordId/sourceId; resolve the record's source when omitted.
  const perDrawing = [];
  for (const r of drawingRecordsResult?.residuals ?? []) {
    let item = perDrawing.find((x) => x.id === r.recordId);
    if (!item) {
      const rec = drawingRecords.find((d) => d?.id === r.recordId);
      const sourceId = resolveDrawingSourceId(rec, evidence?.sources) ?? r.sourceId;
      item = { id: r.recordId, sourceId, residuals: [] };
      perDrawing.push(item);
    }
    item.residuals.push({ ...r, sourceId: item.sourceId });
  }
  const safeEvidenceSources = Array.isArray(evidence?.sources) ? evidence.sources : [];
  const safeAgentDifferences = Array.isArray(evidence?.differences) ? evidence.differences : [];
  const diff = buildDifferences({
    photoResults: photoResultsWithName,
    drawingResults: perDrawing,
    agentDifferences: safeAgentDifferences,
    knownSources: new Set(safeEvidenceSources.filter((s) => s && typeof s === 'object' && typeof s.id === 'string').map((s) => s.id)),
  });
  result.differencesList = diff.merged;
  result.differences = {
    count: diff.merged.length, generated: diff.generated.length,
    open: diff.merged.filter((d) => d.state === 'open').length,
    validation: diff.validation,
  };
  result.stages.differences = { status: diff.validation.length ? 'invalid' : 'pass', reasons: diff.validation };

  // ---------- model checks ----------
  if (!modelError && runModelChecks) {
    try {
      const verify = await import('./verify.mjs');
      const checks = [...await verify.geometryChecks(id), ...await verify.commandChecks(config)];
      const counts = { pass: 0, fail: 0, accepted: 0, notChecked: 0, info: 0 };
      for (const c of checks) {
        if (c.result === 'pass') counts.pass++;
        else if (c.result === 'fail') counts.fail++;
        else if (c.result === 'accepted') counts.accepted++;
        else if (c.result === 'not checked') counts.notChecked++;
        else if (c.result === 'info') counts.info++;
      }
      const failed = checks.filter((c) => c.result === 'fail');
      const open = checks.filter((c) => c.result === 'not checked');
      result.modelChecks = { counts, failed, open, checks };
      result.stages.modelChecks = { status: failed.length ? 'fail' : 'pass', reasons: failed.map((c) => `${c.lod ? `${c.lod}: ` : ''}${c.name}: ${c.detail}`), counts };
      for (const c of failed) result.failureCauses.push(`model check failed: ${c.lod ? `${c.lod}: ` : ''}${c.name}: ${c.detail}`);
      for (const c of open.slice(0, 6)) result.openPoints.push(`model check not checked: ${c.lod ? `${c.lod}: ` : ''}${c.name}: ${c.detail}`);
    } catch (error) {
      result.modelChecks = { counts: { pass: 0, fail: 1, accepted: 0, notChecked: 0, info: 0 }, failed: [{ name: 'model checks', result: 'fail', detail: error.message }] };
      result.stages.modelChecks = { status: 'fail', reasons: [error.message], counts: result.modelChecks.counts };
      result.failureCauses.push(`model checks could not run: ${error.message}`);
    }
  } else if (modelError) {
    result.stages.modelChecks = { status: 'fail', reasons: [modelError] };
    result.failureCauses.push(`model files: ${modelError}`);
  } else {
    result.stages.modelChecks = { status: 'not_checked', reasons: ['model checks disabled for this run'] };
  }

  // ---------- before/after summary ----------
  if (beforeModels) {
    const all = result.photos.flatMap((p) => p.beforeAfter ?? []);
    result.beforeAfter = { label: beforeModels.label, improved: [], stayed: [], worsened: [], newlyFailing: [], failure: false, comparisons: all };
    const s = beforeAfterSummary(all);
    result.beforeAfter = { label: beforeModels.label, ...s, comparisons: all };
    for (const c of all) if (c.worsened || c.newlyFailing) result.failureCauses.push(`before/after worsened check point: ${c.feature} (${c.newlyFailing ? 'newly failing' : 'worsened'})`);
  } else if (beforeError) {
    result.openPoints.push(`before/after not checked: ${beforeError}`);
  }

  // ---------- independent review ----------
  const reviewPath = reviewFile ?? path.join(KIT, 'evidence', `${id}.review.json`);
  let review = null;
  if (fs.existsSync(reviewPath)) { try { review = JSON.parse(fs.readFileSync(reviewPath, 'utf8')); } catch (error) { review = { error: `review record is not valid JSON: ${error.message}` }; } }
  const rs = review && review.error ? { ok: false, missing: false, stale: false, reasons: [review.error] } : reviewStatus({ review, evidenceAuthor: evidence?.author, evidenceAuthorRef: evidence?.authorRef, modelHashes: { near: result.hashes.near, far: result.hashes.far }, evidenceHash: evidenceSha });
  result.review = { ...rs, path: reviewPath, reviewer: review?.reviewer ?? null };
  result.stages.review = { status: rs.ok ? 'pass' : 'not_checked', reasons: rs.reasons };

  // ---------- drawing failures make the run NEEDS_FIX; configured unrun drawings block COMPLETE ----------
  if (result.stages.drawings.status === 'fail') result.failureCauses.push(...result.stages.drawings.reasons.map((r) => `drawing comparison: ${r}`));
  const drawingNotChecked = drawingRecords.length > 0 && result.stages.drawings.status === 'not_checked';

  const notCheckedStages = [];
  if (result.stages.photos.status === 'not_checked') notCheckedStages.push('photo comparison');
  if (result.stages.modelChecks.status === 'not_checked') notCheckedStages.push('model checks');
  if (result.stages.drawings.status === 'not_checked' && !drawingNotChecked) notCheckedStages.push('drawing comparison');
  if (result.stages.evidence.status === 'not_checked') notCheckedStages.push('evidence');
  const verdictInfo = decideVerdict({
    evidenceInvalid,
    missingInputs: [...new Set(missingInputs)],
    failures: result.failureCauses,
    differenceErrors: diff.validation,
    drawingNotChecked,
    drawingReasons: result.stages.drawings.reasons,
    notCheckedStages,
    openDifferences: result.differences.open,
    review: rs,
  });
  // An absent drawing module is reported as not_checked; a configured drawing that is not checked stays in the verdict.
  result.verdict = verdictInfo.verdict;
  result.missingStages = [...new Set([...result.missingStages, ...verdictInfo.missingStages])];
  if (verdictInfo.verdict === 'INCOMPLETE' && !result.failureCauses.length) result.failureCauses = verdictInfo.failureCauses;
  result.exitCode = result.verdict === 'COMPLETE' ? 0 : result.verdict === 'NEEDS_FIX' ? 1 : 2;
  if (result.verdict === 'INCOMPLETE') result.openPoints.push(...result.missingStages);
  // A stopped building never silently continues: record the exact queue state in the result.
  if (result.verdict === 'NEEDS_FIX' && prevEntry && (prevEntry.state === 'STOPPED_NEEDS_OWNER' || prevEntry.failedRounds >= 2)) result.queueBlocked = true;

  // ---------- queue state ----------
  const nextEntry = advanceRefineState(prevEntry, result.verdict);
  state.buildings = state.buildings ?? {};
  state.buildings[id] = nextEntry;
  saveRefineStateFile(statePath, state);
  result.state = { path: statePath, entry: nextEntry };
  if (nextEntry.state === 'STOPPED_NEEDS_OWNER') result.openPoints.push(`${id} is STOPPED_NEEDS_OWNER after ${nextEntry.failedRounds} failed fix rounds; the queue does not continue silently`);

  result.report = refineReportText(result);
  result.reportPath = reportFile;
  result.jsonPath = jsonFile;
  fs.writeFileSync(result.jsonPath, `${JSON.stringify(result, null, 1)}\n`);
  fs.writeFileSync(result.reportPath, result.report);
  return result;
}

export function printQueue(stateFile = null) {
  const state = loadRefineState(stateFile ?? process.env.BUILDING_KIT_REFINE_STATE ?? path.join(REPO, 'output/building-kit/refine-state.json'));
  return queueText(state);
}
