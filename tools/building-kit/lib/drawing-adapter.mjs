// Small adapter around the drawing comparison module (lib/drawings.mjs, built in a parallel task).
// The drawing module may be absent in this checkout: the stage is then reported as not_checked, never as passed.
export const DRAWING_MODULE = 'tools/building-kit/lib/drawings.mjs';

export async function loadDrawingModule() {
  try {
    const mod = await import('./drawings.mjs');
    if (typeof mod.validateDrawing !== 'function' || typeof mod.compareDrawing !== 'function') return null;
    return mod;
  } catch (error) {
    if (error && (error.code === 'ERR_MODULE_NOT_FOUND' || /Cannot find (module|package)/i.test(error.message ?? '')) && /drawings\.mjs/.test(error.message ?? '')) return null;
    throw error;
  }
}

/**
 * Runs validateDrawing and compareDrawing for every drawing record.
 * Contract: model = { triangles: Float64Array } with 9 numbers per triangle in model frame.
 * An absent module or empty drawing list yields status 'not_checked'.
 */
export function runDrawingComparison({ records = [], triangles, module = undefined } = {}) {
  if (!module) return { status: 'not_checked', reasons: [`drawing module ${DRAWING_MODULE} is absent`], records: [], residuals: [], overlays: [] };
  if (!records.length) return { status: 'not_checked', reasons: ['no drawing records in evidence'], records: [], residuals: [], overlays: [] };
  if (!(triangles instanceof Float64Array) || triangles.length % 9 !== 0) throw new Error('drawing model needs triangles: Float64Array with 9 numbers per triangle');
  const model = { triangles }, out = [], residuals = [], overlays = [], reasons = [];
  let anyFail = false, anyPass = false;
  for (const record of records) {
    if (!record || typeof record !== 'object') { anyFail = true; reasons.push('drawing record is not an object'); continue; }
    let validation;
    try { validation = module.validateDrawing(record); }
    catch (error) { anyFail = true; reasons.push(`drawing ${record.id ?? '?'}: validateDrawing failed: ${error.message}`); continue; }
    const vStatus = validation?.status ?? 'invalid', vReasons = Array.isArray(validation?.reasons) ? validation.reasons : [];
    if (vStatus === 'invalid') { anyFail = true; reasons.push(...vReasons.map((r) => `drawing ${record.id}: ${r}`)); out.push({ id: record.id ?? null, validation, compare: null }); continue; }
    let comparison;
    try { comparison = module.compareDrawing({ record, model }); }
    catch (error) { anyFail = true; reasons.push(`drawing ${record.id}: compareDrawing failed: ${error.message}`); out.push({ id: record.id, validation, compare: null }); continue; }
    const status = comparison?.status ?? 'not_checked';
    if (status === 'fail') { anyFail = true; for (const r of comparison.reasons ?? []) reasons.push(`drawing ${record.id}: ${r}`); }
    if (status === 'pass') anyPass = true;
    if (status === 'not_checked') for (const r of comparison.reasons ?? []) reasons.push(`drawing ${record.id}: ${r}`);
    out.push({ id: record.id, validation, compare: comparison });
    if (comparison?.overlaySvg) overlays.push({ id: record.id, svg: comparison.overlaySvg });
    if (vStatus === 'reference_only' && vReasons.length) reasons.push(...vReasons.map((r) => `drawing ${record.id}: ${r} (reference only, no metre difference)`));
    for (const r of comparison?.residuals ?? []) {
      residuals.push({
        recordId: record.id,
        sourceId: record.sourceId ?? record.id,
        face: record.face ?? 'all',
        ...r,
      });
    }
  }
  const status = anyFail ? 'fail' : anyPass ? 'pass' : 'not_checked';
  if (status === 'not_checked' && !reasons.length) reasons.push('no drawing record produced a measured comparison');
  return { status, reasons, records: out, residuals, overlays };
}

export async function drawingStage({ records = [], triangles, module = undefined } = {}) {
  const mod = module === undefined ? await loadDrawingModule() : module;
  return runDrawingComparison({ records, triangles, module: mod });
}
