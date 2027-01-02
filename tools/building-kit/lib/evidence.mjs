// Reference evidence, difference lists, independent review records and the refinement queue.
// Public metadata only. Photos and drawings stay outside every Git checkout; only their SHA-256 is stored here.
import fs from 'node:fs';
import { loadConfig } from './config.mjs';

export const SOURCE_KINDS = ['photo', 'plan', 'section', 'elevation', 'orthophoto'];
export const DRAWING_SOURCE_KINDS = ['plan', 'section', 'elevation', 'orthophoto'];
export const SCALE_STATES = ['printed', 'bar', 'dimension', 'none'];
export const FACE_STATES = ['confirmed', 'estimated', 'not_found'];
export const DIFFERENCE_CLASSES = ['fix', 'estimated', 'no_source'];
export const DIFFERENCE_STATES = ['open', 'fixed', 'accepted'];
export const QUEUE_ORDER = ['informatik', 'library', 'nwz1', 'nwz2', 'hdm', 'iwz2', 'iwz1', 'arena2036', 'iz', 'mensa'];
/** Finished hand-authored buildings watched beside the main queue; their "no photos" state comes from the config. */
export const QUEUE_EXTRA = ['eti', 'zve'];
export const QUEUE_NAMES = {
  informatik: 'Informatik', library: 'Library', nwz1: 'NWZ I', nwz2: 'NWZ II', hdm: 'HdM',
  iwz2: 'IWZ II', iwz1: 'IWZ I', arena2036: 'ARENA2036', iz: 'IZ', mensa: 'Mensa', eti: 'ETI', zve: 'ZVE',
};
export const EVIDENCE_CLASSES = [
  'verified_fitted_camera_overlay', 'qualitative_photo_comparison', 'photo_reference_only',
  'verified_drawing_used', 'only_source_found', 'lod2_only_geometry',
];

const alias = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const CLASS_ALIASES = new Map([
  ['verified_fitted_camera_overlay', 'verified_fitted_camera_overlay'],
  ['verified_fitted_camera_overlay_', 'verified_fitted_camera_overlay'],
  ['verified_camera_overlay', 'verified_fitted_camera_overlay'],
  ['verified_fitted_camera_overlay', 'verified_fitted_camera_overlay'],
  ['qualitative_photo_comparison', 'qualitative_photo_comparison'],
  ['photo_reference_only', 'photo_reference_only'],
  ['photo_merely_planned_referenced', 'photo_reference_only'],
  ['verified_drawing_used', 'verified_drawing_used'],
  ['verified_drawing', 'verified_drawing_used'],
  ['verified_floor_section_drawing_used', 'verified_drawing_used'],
  ['only_source_found', 'only_source_found'],
  ['lod2_only_geometry', 'lod2_only_geometry'],
  ['lod2_only', 'lod2_only_geometry'],
]);

export function normalizeEvidenceClass(value) {
  const key = alias(value);
  if (CLASS_ALIASES.has(key)) return CLASS_ALIASES.get(key);
  // The audit also writes classes as plain sentences, e.g. "Verified floor/section drawing used".
  const simple = key.replace(/\//g, '_').replace(/_+/g, '_');
  if (simple.startsWith('verified_fitted_camera')) return 'verified_fitted_camera_overlay';
  if (simple.startsWith('qualitative_photo')) return 'qualitative_photo_comparison';
  if (simple.startsWith('photo_merely') || simple === 'reference_only') return 'photo_reference_only';
  if (simple.startsWith('verified_') && simple.includes('drawing')) return 'verified_drawing_used';
  if (simple === 'only_source_found') return 'only_source_found';
  if (simple.startsWith('lod2_only')) return 'lod2_only_geometry';
  return null;
}

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPoint = (v, n = 3) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const isNonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
const HEX64 = /^[0-9a-f]{64}$/i;

/** Google Maps, Street View and Earth are forbidden as measurement or comparison input (owner rule). */
export function isGoogleMapsLink(link) {
  let url;
  try { url = new URL(String(link ?? '').trim()); } catch { return false; }
  if (!/^https?:$/.test(url.protocol.toLowerCase())) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const labels = host.split('.'), path = url.pathname.toLowerCase();
  if (host === 'g.co' || host.endsWith('.g.co') || host === 'goo.gl' || host.endsWith('.goo.gl')) return true;
  const afterGoogle = (idx) => labels.slice(idx + 1);
  const tldLike = (after) => after.length >= 1 && after.length <= 2 && after.every((l) => /^[a-z]{2,3}$/.test(l));
  let googleDomain = false;
  const gi = labels.indexOf('google');
  if (gi >= 0 && tldLike(afterGoogle(gi))) googleDomain = true;
  const ai = labels.indexOf('googleapis');
  if (ai >= 0 && tldLike(afterGoogle(ai))) googleDomain = true;
  if (!googleDomain) return false;
  if (labels.some((l) => ['maps', 'streetview', 'earth'].includes(l))) return true;
  return /(?:^|\/)(?:maps|streetview|earth)(?:\/|$)/.test(path) || path.includes('streetview');
}



const sourceKey = (s) => (s.licence ?? s.license);

export function validateSource(s, index = 0) {
  const errors = [], where = `sources[${index}]${isRecord(s) && isNonEmpty(s.id) ? ` (${s.id})` : ''}`;
  if (!isRecord(s)) return [`${where}: must be an object`];
  if (!isNonEmpty(s.id) || !/^[a-z0-9][a-z0-9-]*$/.test(s.id)) errors.push(`${where}: id must use small letters, digits and dashes`);
  if (!SOURCE_KINDS.includes(s.kind)) errors.push(`${where}: kind must be one of ${SOURCE_KINDS.join(', ')}`);
  if (!isNonEmpty(s.link) || !/^https?:\/\//i.test(s.link)) errors.push(`${where}: link must be a public http(s) link`);
  if (isNonEmpty(s.link) && isGoogleMapsLink(s.link)) errors.push(`${where}: Google Maps / Street View sources are rejected as measurement or comparison input`);
  if (!isNonEmpty(s.author)) errors.push(`${where}: author is missing (write "unknown" if not known)`);
  if (!isNonEmpty(sourceKey(s))) errors.push(`${where}: licence or view-only is missing`);
  if (!isNonEmpty(s.date)) errors.push(`${where}: date is missing (write "unknown" if not known)`);
  if (!isNonEmpty(s.facing)) errors.push(`${where}: facing direction is missing`);
  const faces = s.faces ?? s.facesCovered;
  if (!Array.isArray(faces) || !faces.length || !faces.every((f) => isNonEmpty(f))) errors.push(`${where}: faces must be a non-empty list of covered faces`);
  if (!isNonEmpty(s.file) || s.file !== s.file.split(/[\\/]/).pop() || s.file.includes('..')) errors.push(`${where}: file must be a plain private file name without folder`);
  if (typeof s.sha256 !== 'string' || !HEX64.test(s.sha256)) errors.push(`${where}: sha256 must be a 64 character SHA-256 of the private file`);
  const cls = normalizeEvidenceClass(s.evidenceClass);
  if (!cls) errors.push(`${where}: evidenceClass must be an audit evidence class (${EVIDENCE_CLASSES.join(', ')})`);
  if (['plan', 'section', 'elevation', 'orthophoto'].includes(s.kind)) {
    if (!isRecord(s.scale) || !SCALE_STATES.includes(s.scale.state)) errors.push(`${where}: drawing scale must have state ${SCALE_STATES.join(', ')}`);
  } else if (s.scale !== undefined && s.scale !== null && (!isRecord(s.scale) || !SCALE_STATES.includes(s.scale.state))) {
    errors.push(`${where}: scale state must be ${SCALE_STATES.join(', ')} when given`);
  }
  return errors;
}

const pointOf = (p) => p?.point ?? p?.world ?? p?.model;
const pixelOf = (p) => p?.pixel ?? p?.image ?? p?.px;
const featureOf = (p) => p?.feature ?? p?.name ?? p?.label;
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

/** Validation of one point list. Returns errors and normalized points. */
function validatePhotoPoints(list, where, { width, height, name }) {
  const errors = [], points = [];
  if (!Array.isArray(list)) return { errors: [`${where}: must be a list of marked points`], points };
  for (const [i, raw] of list.entries()) {
    const label = `${where}[${i}]`;
    if (!isRecord(raw)) { errors.push(`${label}: must be an object`); continue; }
    const feature = featureOf(raw), point = pointOf(raw), pixel = pixelOf(raw);
    if (!isNonEmpty(feature)) errors.push(`${label}: feature name is missing`);
    if (!isPoint(point)) errors.push(`${label}: point must be [x, y, z] in building axes`);
    if (!isPoint(pixel, 2)) errors.push(`${label}: pixel must be [u, v] in the photo`);
    if (isPoint(pixel, 2)) {
      const [u, v] = pixel;
      if (!(u >= 0 && u <= width && v >= 0 && v <= height)) errors.push(`${label}: pixel [${u}, ${v}] lies outside the ${width} x ${height} photo`);
    }
    if (raw.tolerancePx !== undefined && !(Number.isFinite(raw.tolerancePx) && raw.tolerancePx > 0)) errors.push(`${label}: tolerancePx must be a positive number`);
    if (isNonEmpty(feature) && isPoint(point) && isPoint(pixel, 2)) points.push({ feature, point, pixel, ...(raw.tolerancePx !== undefined ? { tolerancePx: raw.tolerancePx } : {}), ...(isNonEmpty(raw.face) ? { face: raw.face } : {}) });
  }
  return { errors, points };
}

export function validateEvidence(ev) {
  const errors = [];
  if (!isRecord(ev)) return ['evidence must be an object'];
  if (!isNonEmpty(ev.id) || !/^[a-z0-9][a-z0-9-]*$/.test(ev.id)) errors.push('id: small letters, digits and dashes');
  if (!isNonEmpty(ev.author)) errors.push('author is missing');
  if (!isNonEmpty(ev.authorRef)) errors.push('authorRef is missing (the author\'s worker, dispatch or PR reference)');
  if (ev.notes !== undefined && !isNonEmpty(ev.notes)) errors.push('notes must be text when present');

  const sources = ev.sources;
  const sourceMap = new Map();
  if (!Array.isArray(sources) || !sources.length) errors.push('sources: list of public reference metadata is missing');
  else {
    for (const [i, s] of sources.entries()) {
      errors.push(...validateSource(s, i));
      if (isRecord(s) && isNonEmpty(s.id)) {
        if (sourceMap.has(s.id)) errors.push(`sources: duplicate id "${s.id}"`);
        sourceMap.set(s.id, s);
      }
    }
  }

  if (!isRecord(ev.faces) || !Object.keys(ev.faces).length) errors.push('faces: object of faces with confirmed, estimated or not_found is missing');
  else for (const [face, rec] of Object.entries(ev.faces)) {
    if (!isRecord(rec) || !FACE_STATES.includes(rec.status)) { errors.push(`faces.${face}: status must be confirmed, estimated or not_found`); continue; }
    if (rec.status === 'not_found' && !isNonEmpty(rec.searched)) errors.push(`faces.${face}: not_found needs what was searched`);
    if (rec.searched !== undefined && !isNonEmpty(rec.searched)) errors.push(`faces.${face}: searched must be text when present`);
  }

  if (ev.photos !== undefined && !isRecord(ev.photos)) errors.push('photos: must be an object keyed by photo name');
  if (isRecord(ev.photos)) for (const [name, p] of Object.entries(ev.photos)) {
    const where = `photos.${name}`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) errors.push(`${where}: photo name uses small letters, digits and dashes`);
    if (!isRecord(p)) { errors.push(`${where}: must be an object`); continue; }
    if (!isNonEmpty(p.source) || !sourceMap.has(p.source)) errors.push(`${where}: source must name a source in this evidence file`);
    else if (sourceMap.get(p.source)?.kind !== 'photo') errors.push(`${where}: source "${p.source}" must be a photo source`);
    if (!(Number.isInteger(p.width) && p.width > 0) || !(Number.isInteger(p.height) && p.height > 0)) errors.push(`${where}: width and height must be positive whole numbers`);
    if (!isRecord(p.start) || !isPoint(p.start.eye) || !isPoint(p.start.look) || !(Number.isFinite(p.start.fov) && p.start.fov > 0 && p.start.fov < 120)) errors.push(`${where}: start camera with eye, look and fov is required`);
    const width = Number.isInteger(p.width) && p.width > 0 ? p.width : 1, height = Number.isInteger(p.height) && p.height > 0 ? p.height : 1;
    const fit = validatePhotoPoints(p.fit, `${where}.fit`, { width, height, name });
    errors.push(...fit.errors);
    if (fit.points.length < 4) errors.push(`${where}: fit needs at least 4 marked points`);
    const check = validatePhotoPoints(p.check, `${where}.check`, { width, height, name });
    if (p.check === undefined) errors.push(`${where}: check points are missing (keep them separate from the fit points)`);
    else errors.push(...check.errors);
    for (const c of check.points) for (const f of fit.points) {
      const sameFeature = alias(c.feature) === alias(f.feature);
      const samePixel = dist(c.pixel, f.pixel) < 1;
      const samePoint = dist(c.point, f.point) < 0.02;
      if (sameFeature || samePixel || samePoint) {
        errors.push(`${where}: check point "${c.feature}" overlaps fit point "${f.feature}"; a check point reused as fit point is rejected and check points are never used in the camera fit`);
        break;
      }
    }
    for (let i = 0; i < check.points.length; i++) for (let j = i + 1; j < check.points.length; j++) {
      const a = check.points[i], b = check.points[j];
      if (alias(a.feature) === alias(b.feature) || dist(a.pixel, b.pixel) < 1 || dist(a.point, b.point) < 0.02) errors.push(`${where}: check points "${a.feature}" and "${b.feature}" overlap`);
    }
  }

  if (ev.drawings !== undefined && !Array.isArray(ev.drawings) && !isRecord(ev.drawings)) errors.push('drawings: must be a list of drawing records or { status: "not_found", searched, records }');
  const drawingList = Array.isArray(ev.drawings) ? ev.drawings : isRecord(ev.drawings) ? (ev.drawings.records ?? []) : [];
  if (!Array.isArray(drawingList)) errors.push('drawings.records: must be a list of drawing records');
  if (isRecord(ev.drawings) && ev.drawings.status !== undefined && !['not_found', 'found'].includes(ev.drawings.status)) errors.push('drawings.status: must be not_found or found when given');
  const notFound = (isRecord(ev.drawings) && ev.drawings.status === 'not_found') || (isRecord(ev.drawingSearch) && ev.drawingSearch.status === 'not_found');
  if (notFound) {
    const searched = isRecord(ev.drawings) && ev.drawings.status === 'not_found' ? ev.drawings.searched : ev.drawingSearch?.searched;
    if (!isNonEmpty(searched)) errors.push('drawings: not_found needs what was searched');
  } else if (ev.drawingSearch !== undefined && (!isRecord(ev.drawingSearch) || ev.drawingSearch.status !== 'not_found' || !isNonEmpty(ev.drawingSearch.searched))) {
    errors.push('drawingSearch: must be { status: "not_found", searched }');
  }
  if (Array.isArray(drawingList)) for (const [i, d] of drawingList.entries()) {
    if (!isRecord(d)) { errors.push(`drawings[${i}]: must be an object`); continue; }
    if (!isNonEmpty(d.id)) errors.push(`drawings[${i}]: id is missing`);
    if (!['plan', 'section', 'elevation'].includes(d.kind)) errors.push(`drawings[${i}]: kind must be plan, section or elevation`);
    if (!isRecord(d.scale) || !SCALE_STATES.includes(d.scale.state)) errors.push(`drawings[${i}]: scale.state must be ${SCALE_STATES.join(', ')}`);
    const resolved = resolveDrawingSourceId(d, Array.from(sourceMap.values()));
    if (!resolved) errors.push(`drawings[${i}]: sourceId is missing, invalid or cannot be resolved to a drawing source in this evidence file`);
    if (d.scale?.state !== 'none') for (const key of ['anchors', 'features', 'view']) if (d[key] === undefined) errors.push(`drawings[${i}]: ${key} is missing`);
    if (d.anchors !== undefined && !Array.isArray(d.anchors)) errors.push(`drawings[${i}]: anchors must be a list`);
    if (d.features !== undefined && !Array.isArray(d.features)) errors.push(`drawings[${i}]: features must be a list`);
    if (d.mirror !== undefined && typeof d.mirror !== 'boolean') errors.push(`drawings[${i}]: mirror must be a boolean`);
  }
  if (Array.isArray(drawingList) && !drawingList.length && !notFound) errors.push('drawings: no drawing records; a building without a drawing must state not_found with what was searched');

  if (ev.differences !== undefined && !Array.isArray(ev.differences)) errors.push('differences: must be a list');
  const known = new Set(sourceMap.keys());
  if (Array.isArray(ev.differences)) errors.push(...validateDifferences(ev.differences, known).map((e) => `differences: ${e}`));
  return errors;
}

/** Resolves a drawing record to a source in the evidence file (explicit sourceId, matching id, or the only drawing source). */
export function resolveDrawingSourceId(record, sources = []) {
  if (!isRecord(record)) return null;
  const list = (Array.isArray(sources) ? sources : []).filter((s) => isRecord(s) && isNonEmpty(s.id) && isNonEmpty(s.kind));
  if (isNonEmpty(record.sourceId)) return list.some((s) => s.id === record.sourceId && DRAWING_SOURCE_KINDS.includes(s.kind)) ? record.sourceId : null;
  const byId = list.find((s) => s.id === record.id && DRAWING_SOURCE_KINDS.includes(s.kind));
  if (byId) return byId.id;
  const drawingSources = list.filter((s) => DRAWING_SOURCE_KINDS.includes(s.kind));
  return drawingSources.length === 1 ? drawingSources[0].id : null;
}

export function evidenceDrawingRecords(ev) {
  if (Array.isArray(ev?.drawings)) return ev.drawings;
  if (isRecord(ev?.drawings) && Array.isArray(ev.drawings.records)) return ev.drawings.records;
  return [];
}
export function evidenceDrawingNotFound(ev) {
  if (isRecord(ev?.drawings) && ev.drawings.status === 'not_found') return { searched: ev.drawings.searched ?? '' };
  if (isRecord(ev?.drawingSearch) && ev.drawingSearch.status === 'not_found') return { searched: ev.drawingSearch.searched ?? '' };
  return null;
}

export function validateDifferences(list, knownSources = null) {
  const errors = [];
  if (!Array.isArray(list)) return ['must be a list'];
  for (const [i, d] of list.entries()) {
    const where = `[${i}]${isRecord(d) && isNonEmpty(d.feature) ? ` (${d.feature})` : ''}`;
    if (!isRecord(d)) { errors.push(`${where}: must be an object`); continue; }
    if (!isNonEmpty(d.feature)) errors.push(`${where}: feature is missing`);
    if (!isNonEmpty(d.face)) errors.push(`${where}: face is missing`);
    if (!Array.isArray(d.sourceIds) || !d.sourceIds.every(isNonEmpty)) errors.push(`${where}: sourceIds must be a list of source ids`);
    const ids = Array.isArray(d.sourceIds) ? d.sourceIds : [];
    if (knownSources) for (const id of ids) if (!knownSources.has(id)) errors.push(`${where}: source id "${id}" is not in sources`);
    if (!DIFFERENCE_CLASSES.includes(d.class)) errors.push(`${where}: class must be fix, estimated or no_source`);
    if (!DIFFERENCE_STATES.includes(d.state)) errors.push(`${where}: state must be open, fixed or accepted`);
    if (d.class === 'fix' && !ids.length) errors.push(`${where}: fix without a source id is an error`);
    if (d.state === 'accepted' && !isNonEmpty(d.reason)) errors.push(`${where}: accepted without a reason is an error`);
    if (d.sizePx !== undefined && d.sizePx !== null && !(Number.isFinite(d.sizePx) && d.sizePx >= 0)) errors.push(`${where}: sizePx must be a non-negative number or null`);
    if (d.sizeM !== undefined && d.sizeM !== null && !(Number.isFinite(d.sizeM) && d.sizeM >= 0)) errors.push(`${where}: sizeM must be a non-negative number or null`);
    if (d.sizeNote !== undefined && !isNonEmpty(d.sizeNote)) errors.push(`${where}: sizeNote must explain why metres are not available`);
    if (!(Number.isFinite(d.sizePx) || Number.isFinite(d.sizeM) || isNonEmpty(d.sizeNote))) errors.push(`${where}: needs sizePx, sizeM or a nonempty sizeNote`);
    if (d.sizeM === null && !isNonEmpty(d.sizeNote)) errors.push(`${where}: sizeM is null without a nonempty sizeNote`);
  }
  return errors;
}

const lower = (s) => String(s ?? '').trim().toLowerCase();
const normalizeName = (s) => String(s ?? '').normalize('NFKD').replace(/\([^)]*\)/g, ' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const normalizeRef = (s) => String(s ?? '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const containedName = (a, b) => a.length > 0 && b.length > 0 && (a === b || a.includes(b) || b.includes(a));

/** Checks an independent review record against current model and evidence hashes. Any later change makes it stale. */
export function reviewStatus({ review, evidenceAuthor, evidenceAuthorRef, modelHashes, evidenceHash }) {
  if (!review) return { ok: false, missing: true, stale: false, reasons: ['no independent review record'] };
  const reasons = [];
  if (!isRecord(review)) return { ok: false, missing: false, stale: false, reasons: ['review record must be an object'] };
  const reviewer = review.reviewer ?? review.reviewedBy ?? review.author;
  if (!isNonEmpty(reviewer)) reasons.push('review record needs a reviewer');
  else if (isNonEmpty(evidenceAuthor) && containedName(normalizeName(reviewer), normalizeName(evidenceAuthor)))
    reasons.push(`reviewer "${reviewer}" is the same as author "${evidenceAuthor}" (or contains the author name after normalising case, spaces, punctuation and a parenthesised suffix); independent review needs a different reviewer`);
  const reviewerRef = review.reviewerRef ?? review.reviewRef ?? review.reference ?? review.worker ?? review.dispatch ?? review.pr ?? review.pullRequest;
  if (!isNonEmpty(reviewerRef)) reasons.push('review record needs a reviewerRef (worker, dispatch or PR reference)');
  else {
    const ref = normalizeRef(reviewerRef), authorRef = normalizeRef(evidenceAuthorRef ?? evidenceAuthor);
    if (authorRef && containedName(ref, authorRef)) reasons.push(`reviewerRef "${reviewerRef}" is the same as or contains the author reference "${evidenceAuthorRef ?? evidenceAuthor}"`);
  }
  if (!isNonEmpty(review.verdict)) reasons.push('review record needs an explicit accepted verdict (verdict is missing)');
  else if (!['accepted', 'approved', 'pass', 'passed', 'accept'].includes(lower(review.verdict))) reasons.push(`review verdict must be explicitly accepted (got "${review.verdict}")`);
  const hashBlock = isRecord(review.sha256) ? review.sha256 : isRecord(review.hashes) ? review.hashes : {};
  const near = hashBlock.near ?? review.nearSha256 ?? review.near ?? review.model?.near ?? review.models?.near;
  const far = hashBlock.far ?? review.farSha256 ?? review.far ?? review.model?.far ?? review.models?.far;
  const evidence = hashBlock.evidence ?? review.evidenceSha256 ?? review.evidence ?? review.evidenceHash;
  const missing = [['near', near, modelHashes?.near], ['far', far, modelHashes?.far], ['evidence', evidence, evidenceHash]].filter(([, got]) => !isNonEmpty(got)).map(([name]) => name);
  if (missing.length) reasons.push(`review record is not bound to the SHA-256 of ${missing.join(', ')}`);
  const stale = [];
  for (const [name, got, actual] of [['near model', near, modelHashes?.near], ['far model', far, modelHashes?.far], ['evidence', evidence, evidenceHash]]) {
    if (isNonEmpty(got) && isNonEmpty(actual) && lower(got) !== lower(actual)) stale.push(name);
  }
  if (stale.length) reasons.push(`stale review: ${stale.join(', ')} changed since the review`);
  return { ok: reasons.length === 0, missing: false, stale: stale.length > 0, reasons };
}

export function emptyState() { return { buildings: {} }; }
export function statePath() { return process.env.BUILDING_KIT_REFINE_STATE || ''; }
export function loadRefineState(file) {
  if (!file || !fs.existsSync(file)) return emptyState();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isRecord(raw)) return emptyState();
    return isRecord(raw.buildings) ? raw : { ...raw, buildings: {} };
  } catch { return emptyState(); }
}
export function saveRefineStateFile(file, state) {
  if (!file) return;
  const dir = file.replace(/[\\/][^\\/]*$/, '');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 1)}\n`);
}
export const saveRefineState = saveRefineStateFile;

/** Adds one refine result to the persisted state. Two failed fix rounds stop the building for the owner. */
export function advanceRefineState(prev, verdict) {
  const base = isRecord(prev) ? { ...prev } : {};
  const failedRounds = Number.isSafeInteger(base.failedRounds) ? base.failedRounds : 0;
  if (verdict === 'NEEDS_FIX') {
    const rounds = failedRounds + 1;
    return { ...base, state: rounds >= 2 ? 'STOPPED_NEEDS_OWNER' : 'NEEDS_FIX', failedRounds: rounds, lastVerdict: verdict };
  }
  if (verdict === 'COMPLETE') return { ...base, state: 'COMPLETE', failedRounds: 0, lastVerdict: verdict };
  return { ...base, state: 'INCOMPLETE', failedRounds, lastVerdict: verdict };
}

/** A building stopped after two failed rounds needs an owner decision; a third round is blocked. */
export function roundGuard(entry) {
  if (!isRecord(entry)) return { blocked: false };
  if (entry.state === 'STOPPED_NEEDS_OWNER' || (Number.isSafeInteger(entry.failedRounds) && entry.failedRounds >= 2)) {
    return { blocked: true, reason: 'STOPPED_NEEDS_OWNER: two failed fix rounds are used; a third fix round needs an owner decision' };
  }
  return { blocked: false };
}

export function queueEntries(state = emptyState()) {
  const map = isRecord(state?.buildings) ? state.buildings : {};
  return QUEUE_ORDER.map((id, index) => {
    const entry = isRecord(map[id]) ? map[id] : {};
    const rounds = Number.isSafeInteger(entry.failedRounds) ? entry.failedRounds : 0;
    return { index: index + 1, id, name: QUEUE_NAMES[id] ?? id, state: entry.state ?? 'PENDING', failedRounds: rounds, lastVerdict: entry.lastVerdict ?? null };
  });
}

export function nextBuilding(entries) {
  const first = entries.find((e) => e.state !== 'COMPLETE');
  if (!first) return { id: null, text: 'none (all buildings complete)' };
  const guard = roundGuard({ state: first.state, failedRounds: first.failedRounds });
  if (guard.blocked) return { id: null, blocked: first.id, text: `none - ${first.name} is STOPPED_NEEDS_OWNER (owner decision needed; the queue does not continue silently)` };
  return { id: first.id, text: `${first.name} (${first.id})` };
}

/** Derives which watched buildings have no photos configured; clears as soon as photos exist. */
export function photoMissingIds(configs = null) {
  const map = configs ?? Object.fromEntries(QUEUE_EXTRA.map((id) => {
    try { return [id, loadConfig(id)]; } catch { return [id, null]; }
  }));
  const get = (id) => (map instanceof Map ? map.get(id) : map?.[id]);
  return QUEUE_EXTRA.filter((id) => {
    const config = get(id);
    return config && !(isRecord(config.photos) && Object.keys(config.photos).length > 0);
  });
}

export function queueText(state = emptyState(), { configs = null } = {}) {
  const entries = queueEntries(state), next = nextBuilding(entries);
  const multiple = photoMissingIds(configs);
  const lines = ['Refine queue:'];
  for (const e of entries) lines.push(`${e.index}. ${e.name} (${e.id})  state=${e.state}  failed rounds=${e.failedRounds}`);
  lines.push(`Photo comparison missing: ${multiple.length ? multiple.map((id) => `${QUEUE_NAMES[id] ?? id} (${id})`).join(', ') : 'none'}`);
  lines.push(`Next building: ${next.text}`);
  return lines.join('\n');
}
