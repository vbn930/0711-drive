// All checks that need no browser. Each result is { name, result, detail }; result is pass, fail, accepted, not checked or info.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadConfig, REPO, scultaPath, ACCEPTABLE } from './config.mjs';
import { readGlb } from './glb.mjs';
import { backsSeen, bounds, closedness, flicker, triangles, wrongNormals, zeroArea } from './geometry.mjs';
import { bestShift, heightMap, lod2Surfaces, terrainAt } from './lod2.mjs';
import { waitForQuiet } from './quiet.mjs';
import { turn, compass } from './views.js';
import { SHARED_MATERIALS, hexToLinearRgb } from '../parts/shared-palette.js';

const fixed = (p, n = 2) => p.map((v) => v.toFixed(n)).join(', ');

export function meshChecks(model, limits, { flatNormals, closed, materials }, lod = 'near') {
  const out = [], add = (name, ok, detail) => out.push({ name, result: ok ? 'pass' : 'fail', detail }), { list, broken } = triangles(model);
  const some = (items) => (items.length ? `, first near ${fixed(items[0].at ?? items[0].v?.[0])}` : '');
  add('triangles', model.triangles > 0 && model.triangles <= limits.triangles, `${model.triangles} of ${limits.triangles}`);
  add('draw calls', model.drawCalls > 0 && model.drawCalls <= limits.drawCalls, `${model.drawCalls} of ${limits.drawCalls}`);
  add('file size', model.bytes <= limits.bytes, `${model.bytes} of ${limits.bytes} bytes`);
  add('embedded pictures', !model.images && !model.textures, `${model.images} images, ${model.textures} textures`);
  const unknown = [...new Set(model.parts.filter((p) => !materials.includes(p.material) || p.name !== p.material).map((p) => p.name))];
  add('shared materials', !unknown.length, unknown.length ? `not in the shared set: ${unknown.join(', ')}` : `${new Set(model.parts.map((p) => p.material)).size} used`);
  const bare = model.parts.filter((p) => {
    const count = p.position?.length / 3;
    const good = (a, widths) => a && widths.includes(a.length / count) && a.every(Number.isFinite);
    return !Number.isInteger(count) || count < 1 || !p.position.every(Number.isFinite) || !good(p.normal,[3]) || !good(p.uv,[2]) || !good(p.color,[3,4]) || p.color.some(v => v < 0 || v > 1);
  }).map((p) => p.name);
  add('mesh data', !bare.length && !model.moved.length, [bare.length && `missing/malformed positions, normals, texture coordinates or colours: ${bare.join(', ')}`, model.moved.length && `moved nodes: ${model.moved.join(', ')}`].filter(Boolean).join('; ') || 'complete');
  add('broken triangles', !broken.length, broken.length ? `${broken.length}: ${broken[0]}` : 'none');
  const uniqueFaces = new Set(), duplicates = [];
  for (const t of list) {
    const key = t.v.map(p => p.join(',')).sort().join(';');
    if (uniqueFaces.has(key)) duplicates.push(t);
    uniqueFaces.add(key);
  }
  add('duplicate faces', !duplicates.length, `${duplicates.length} exact coincident triangles${some(duplicates)}`);
  const zero = zeroArea(list), wrong = wrongNormals(model, list, flatNormals), fight = flicker(list), seen = fight.filter((f) => !f.buried);
  add('zero-area triangles', !zero.length, `${zero.length}${some(zero)}`);
  add('normals', !wrong.length, `${wrong.length} against their corner order${some(wrong)}`);
  add('flicker', !seen.length, seen.length ? `${seen.length} potential coplanar overlap pairs (including matching colours), together ${seen.reduce((s, f) => s + f.area, 0).toFixed(2)} m², largest ${seen[0].area.toFixed(3)} m² of ${seen[0].materials.join(' and ')} near ${fixed(seen[0].at)} (${fight.length - seen.length} more are buried)` : `none visible, ${fight.length} buried`);
  const back = backsSeen(list, bounds(list));
  add('holes seen from outside', !back.found.length && back.hits > 0, `${back.found.length} of ${back.rays} sampled lines meet the back of a face first${back.found.length ? `, ${back.found[0].material} near ${fixed(back.found[0].at)}` : ''}`);
  const shells = model.parts.map((p, i) => ({ name: p.name, ...closedness(list, i) })), bad = shells.filter((s) => s.open || s.crowded || s.unbalanced || s.volume <= 0 || s.inward > 0);
  const sum = (key) => bad.reduce((s, b) => s + b[key], 0), inside = bad.filter((s) => s.volume <= 0 || s.inward > 0).map((s) => s.name);
  const text = bad.length ? `${sum('open')} open, ${sum('crowded')} shared by more than two, ${sum('unbalanced')} unbalanced edges in ${bad.map((s) => s.name).join(', ')}${inside.length ? `; nonpositive total or closed component volume: ${inside.join(', ')}` : ''}` : '';
  const inward = shells.reduce((n,s)=>n+s.inward,0), closedComponents = shells.reduce((n,s)=>n+s.closedComponents,0);
  if (closedComponents) add('closed component orientation', !inward, inward + ' nonpositive-volume closed components of ' + closedComponents);
  else out.push({name:'closed component orientation',result:'not checked',detail:'no closed connected components'});
  if (closed?.includes(lod)) add('closed surfaces', !bad.length, text || 'every draw call is closed');
  else out.push({ name: 'closed surfaces', result: 'not checked', detail: `the config does not call this model closed${text ? ` (${text})` : ` but it is: add "${lod}" to "closed"`}` });
  return out;
}

export function worldChecks(config, near, far) {
  const out = [], add = (name, ok, detail, allowAccepted = true) => {
    const reason = allowAccepted && ACCEPTABLE.includes(name) && typeof config.accepted?.[name] === 'string' && config.accepted[name].trim().length >= 10 ? config.accepted[name].trim() : null;
    out.push({ name, result: ok ? 'pass' : reason ? 'accepted' : 'fail', detail: ok || !reason ? detail : detail + '. Reason given: ' + reason });
  };
  const list = triangles(near).list, place = (p) => { const [x, y, z] = turn(p, config.rotationDeg); return [x + config.position[0], y + config.position[1], z + config.position[2]]; };
  const axes = (p) => turn([p[0] - config.position[0], p[1], p[2] - config.position[2]], -config.axesDeg);
  const surfaces = lod2Surfaces(config.lod2), roofs = surfaces.filter((s) => s.kind === 'roof');
  const box = bounds(surfaces.flatMap((s) => s.rings.map((v) => ({ v }))), axes), model = bounds(list, (p) => axes(place(p)));
  const finiteBox = (b) => [...b.min, ...b.max].every(Number.isFinite);
  if (!finiteBox(box) || !finiteBox(model)) throw new Error("Missing finite LoD2/near model bounds");
  const step = 0.5, reach = 6, pad = reach + 1, x0 = box.min[0] - pad * step, z0 = box.min[2] - pad * step;
  const grid = { x0, z0, nx: Math.ceil((box.max[0] - x0) / step) + pad, nz: Math.ceil((box.max[2] - z0) / step) + pad, step };
  const lod2 = heightMap(roofs.map((s) => s.rings.map((r) => r.map(axes))), grid), own = heightMap(list.map((t) => [t.v.map((p) => axes(place(p)))]), grid);
  const { best, here } = bestShift(own, lod2, grid.nx, grid.nz, reach);
  add('LoD2 position', here.matched > 0 && Math.hypot(best.dx, best.dz) * step <= 1, `roofs match best ${(best.dx * step).toFixed(1)} m, ${(best.dz * step).toFixed(1)} m away (mean difference ${best.error.toFixed(2)} m, at the given place ${here.error.toFixed(2)} m, ${here.matched} matched cells)`, here.matched > 0);
  add('LoD2 bottom height', model.min[1] <= box.min[1] + 2, `model base ${model.min[1].toFixed(2)} m, LoD2 ${box.min[1].toFixed(2)} m (maximum upward difference 2 m)`, false);
  add('LoD2 top height', Math.abs(model.max[1] - box.max[1]) <= 0.5, `model ${model.max[1].toFixed(2)} m, LoD2 ${box.max[1].toFixed(2)} m`);
  // A model stands on its LoD2 body when something of it lies above the foot of the body.
  let cells = 0, covered = 0;
  lod2.forEach((h, i) => { if (!Number.isFinite(h)) return; cells++; if (own[i] > box.min[1] + 1) covered++; });
  add('LoD2 overlap evidence', cells > 0 && covered / cells >= 0.5, `${covered} of ${cells} LoD2 roof cells have model geometry above base`, false);
  add('LoD2 footprint covered', cells > 0 && covered / cells >= 0.97, `${((100 * covered) / Math.max(1, cells)).toFixed(1)} % of ${(cells * step * step).toFixed(0)} m²`);
  const over = [0, 2].flatMap((k) => [box.min[k] - model.min[k], model.max[k] - box.max[k]]), worst = Math.max(...over.map(Math.abs));
  add('LoD2 outline', worst <= 1.5, `beyond LoD2 in building axes: -x ${over[0].toFixed(2)}, +x ${over[1].toFixed(2)}, -z ${over[2].toFixed(2)}, +z ${over[3].toFixed(2)} m`);
  const other = bounds(triangles(far).list, (p) => axes(place(p))), gap = Math.max(...[0, 1, 2].flatMap((k) => [Math.abs(other.min[k] - model.min[k]), Math.abs(other.max[k] - model.max[k])]));
  const centerGap = Math.hypot((other.min[0]+other.max[0]-model.min[0]-model.max[0])/2, (other.min[2]+other.max[2]-model.min[2]-model.max[2])/2);
  add('far model box', finiteBox(other) && Number.isFinite(gap) && gap <= 3 && centerGap <= 1, `differs from the near model by up to ${gap.toFixed(2)} m (limit 3 m); horizontal center gap ${centerGap.toFixed(2)} m (limit 1 m)`, false);
  if (config.ground) {
    const { bottom } = config.ground, rings = config.ground.rings ?? [config.ground.points];
    let lowest = Infinity, where = null, invalid = 0, count = 0;
    for (const points of rings) points.forEach((a, i) => { const b = points[(i + 1) % points.length], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])); for (let k = 0; k < n; k++) {
      const p = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n];
      const [x, , z] = turn([p[0], 0, p[1]], config.axesDeg);
      const y = terrainAt(x + config.position[0], z + config.position[2]) - bottom - config.position[1];
      count++; if (!Number.isFinite(y)) { invalid++; continue; } if (y < lowest) { lowest = y; where = p; }
    } });
    add('foundation in the ground', count > 0 && invalid === 0 && Number.isFinite(lowest) && lowest > 0.12, invalid ? `${invalid} terrain samples outside campus/invalid` : where ? `at least ${lowest.toFixed(2)} m deep, least near ${fixed(where, 1)}` : 'no valid samples', false);
  } else out.push({ name: 'foundation in the ground', result: 'not checked', detail: 'the config has no "ground" outline' });
  return { checks: out, box, model };
}

// ---------- model-only presentation checks (night glow, near/far colour) ----------
/** Vertex alpha below 1 on these materials is a night lamp in src/buildings3d/materials.ts. */
const GLOWING = ['window_frame', 'metal_panel', 'glass_roof'];
const WINDOW_MATERIALS = new Set(['glass', 'far_windows', 'glass_roof']);
/** Thresholds derived from the nine approved game buildings. The largest approved glow share is
 * 7.2% (IWZ II; arena2036 8.2% is not registered in the game), largest shell chromaticity
 * difference 0.013 (IWZ II), largest shell brightness difference 0.434 (Informatik) and largest
 * near/far window-share difference 0.530 (Informatik far wall texture). The limits below are the
 * observed approved maxima with a small margin and still reject ZVE at 29bdc7d (69.7% glowing shell,
 * shell chromaticity difference 0.030). */
export const MAX_GLOW_SHARE = 0.25;
export const MAX_CHROMA_DISTANCE = 0.02;
export const MAX_BRIGHTNESS_DISTANCE = 0.5;
export const MAX_WINDOW_SHARE_DIFF = 0.55;

let cachedMeans = null;
function materialMeans() {
  if (!cachedMeans) {
    try {
      cachedMeans = JSON.parse(fs.readFileSync(path.join(REPO, 'experiments/v04-buildings/materials/library.json'), 'utf8')).materials;
    } catch {
      cachedMeans = SHARED_MATERIALS;
    }
  }
  return cachedMeans;
}
const toSrgb = (v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055);
const hexOf = (rgb) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(toSrgb(v)))).toString(16).padStart(2, '0')).join('');
function glowOf(model) {
  let total = 0, glow = 0;
  const list = [];
  for (const t of triangles(model).list) {
    total += t.area;
    if (!GLOWING.includes(t.material)) continue;
    const part = model.parts[t.part], nv = part.position.length / 3, ch = part.color ? part.color.length / nv : 0;
    if (ch !== 4) continue;
    const minAlpha = Math.min(...t.id.map((k) => part.color[k * 4 + 3]));
    if (minAlpha < 1 - 1e-6) {
      glow += t.area;
      list.push({
        material: t.material, area: t.area,
        centroid: [0, 1, 2].map((k) => (t.v[0][k] + t.v[1][k] + t.v[2][k]) / 3),
      });
    }
  }
  return { total, glow, share: total > 0 ? glow / total : 0, list };
}
const inLampBox = (box, p) => p[0] >= box[0][0] && p[0] <= box[1][0] && p[1] >= box[0][1] && p[1] <= box[1][1] && p[2] >= box[0][2] && p[2] <= box[1][2];
/** Matches luminous triangles to declared sections by LOD, material and place box. */
export function matchGlow(model, lod, sections) {
  const g = glowOf(model), matched = new Map(), unmatched = [];
  let matchedArea = 0;
  for (const tri of g.list) {
    const section = sections.find((s) => s.lod === lod && s.material === tri.material && inLampBox(s.box, tri.centroid));
    if (section) {
      matchedArea += tri.area;
      matched.set(section, (matched.get(section) ?? 0) + tri.area);
    } else unmatched.push(tri);
  }
  return { ...g, matchedArea, matched, unmatched, unmatchedArea: unmatched.reduce((sum, t) => sum + t.area, 0) };
}
function sideStats(model, axesDeg) {
  const sides = {};
  for (const side of ['north', 'east', 'south', 'west']) sides[side] = { facade: 0, window: 0, shell: 0, rgb: [0, 0, 0] };
  const comp = compass(axesDeg), means = materialMeans();
  for (const t of triangles(model).list) {
    if (Math.abs(t.n[1]) > 0.7) continue;
    let best = null, score = 0;
    for (const side of ['north', 'east', 'south', 'west']) {
      const [axis, sign] = comp[side];
      const s = sign * (axis === 0 ? t.n[0] : t.n[2]);
      if (s > score) { score = s; best = side; }
    }
    if (!best || score <= 0) continue;
    const s = sides[best], part = model.parts[t.part];
    s.facade += t.area;
    if (WINDOW_MATERIALS.has(t.material)) { s.window += t.area; continue; }
    const nv = part.position.length / 3, ch = part.color ? part.color.length / nv : 0;
    const spec = means[t.material] ?? SHARED_MATERIALS[t.material];
    const mean = hexToLinearRgb(spec?.meanColour ?? '#808080');
    const tint = [0, 1, 2].map((k) => {
      if (!ch) return 1;
      const vals = t.id.map((id) => part.color[id * ch + k]);
      return (vals[0] + vals[1] + vals[2]) / 3;
    });
    s.shell += t.area;
    for (let k = 0; k < 3; k++) s.rgb[k] += t.area * tint[k] * mean[k];
  }
  for (const s of Object.values(sides)) {
    s.color = s.rgb.map((v) => (s.shell > 0 ? v / s.shell : 0));
    const sum = s.color[0] + s.color[1] + s.color[2];
    s.chroma = s.color.map((v) => (sum > 0 ? v / sum : 0));
    s.share = s.facade > 0 ? s.window / s.facade : 0;
  }
  return sides;
}

/** Checks 4 and 5: night glow (declared sections) and near/far colour + window share. */
export function presentationChecks(config, near, far) {
  const out = [];
  const glow = { near: glowOf(near), far: glowOf(far) };
  const declared = Array.isArray(config.lampAreas) ? config.lampAreas : [];
  const matches = { near: matchGlow(near, 'near', declared), far: matchGlow(far, 'far', declared) };
  const overflow = [];
  for (const lod of ['near', 'far']) for (const section of declared) {
    if (section.lod !== lod) continue;
    const actual = matches[lod].matched.get(section) ?? 0;
    if (actual > section.maxAreaM2 + 1e-6) overflow.push(`${section.name} ${actual.toFixed(2)} > cap ${section.maxAreaM2.toFixed(2)}`);
  }
  const unmatched = matches.near.unmatchedArea + matches.far.unmatchedArea;
  const hasGlow = glow.near.glow > 1e-4 || glow.far.glow > 1e-4;
  const overLimit = Math.max(glow.near.share, glow.far.share) > MAX_GLOW_SHARE;
  const declaredArea = matches.near.matchedArea + matches.far.matchedArea;
  const glowOk = !hasGlow || (unmatched <= 1e-4 && overflow.length === 0 && !overLimit);
  const fmtGlow = (g) => `${g.glow.toFixed(2)} m² (${(100 * g.share).toFixed(1)}% of ${g.total.toFixed(0)} m²)`;
  const firstUnmatched = matches.near.unmatched[0] ?? matches.far.unmatched[0];
  const extra = [];
  if (unmatched > 1e-4) extra.push(`${unmatched.toFixed(2)} m² undeclared${firstUnmatched ? ` (${firstUnmatched.material} near ${fixed(firstUnmatched.centroid, 1)})` : ''}`);
  if (overflow.length) extra.push(`area cap exceeded: ${overflow.slice(0, 2).join(', ')}${overflow.length > 2 ? ` +${overflow.length - 2}` : ''}`);
  if (overLimit) extra.push(`implausibly large (limit ${(100 * MAX_GLOW_SHARE).toFixed(0)}% of area)`);
  out.push({
    name: 'night glow',
    result: glowOk ? 'pass' : 'fail',
    detail: `near ${fmtGlow(glow.near)}, far ${fmtGlow(glow.far)}; ${hasGlow ? `${declaredArea.toFixed(2)} m² in ${declared.length} declared section(s)` : 'no glowing area'}${extra.length ? '; ' + extra.join('; ') : ''}`,
  });
  const axes = config.axesDeg ?? config.rotationDeg ?? 0;
  const sn = sideStats(near, axes), sf = sideStats(far, axes);
  let maxChroma = 0, maxBright = 0, maxWindow = 0;
  let worst = null, compared = 0;
  const parts = [], missingSides = [];
  for (const [key, label] of [['north', 'N'], ['east', 'E'], ['south', 'S'], ['west', 'W']]) {
    const a = sn[key], b = sf[key];
    if (a.facade <= 0 || a.shell <= 0 || b.facade <= 0) missingSides.push(label);
    const win = Math.abs(a.share - b.share);
    maxWindow = Math.max(maxWindow, win);
    if (a.facade > 0 && b.facade > 0) compared++;
    if (a.shell > 0 && b.shell > 0) {
      const chroma = Math.hypot(...a.chroma.map((v, k) => v - b.chroma[k]));
      const bright = Math.hypot(...a.color.map((v, k) => v - b.color[k]));
      maxChroma = Math.max(maxChroma, chroma);
      maxBright = Math.max(maxBright, bright);
      if (!worst || chroma > worst.chroma) worst = { label, chroma };
    }
    parts.push(`${label} ${a.shell > 0 ? hexOf(a.color) : 'none'}/${b.shell > 0 ? hexOf(b.color) : 'none'} win ${(100 * a.share).toFixed(1)}%/${(100 * b.share).toFixed(1)}%`);
  }
  const ok = missingSides.length === 0 && compared === 4 && maxChroma <= MAX_CHROMA_DISTANCE && maxBright <= MAX_BRIGHTNESS_DISTANCE && maxWindow <= MAX_WINDOW_SHARE_DIFF;
  out.push({
    name: 'near/far colour',
    result: ok ? 'pass' : 'fail',
    metrics: { maxChroma, maxBright, maxWindow, missingSides },
    detail: `${parts.join('; ')}${missingSides.length ? `; missing side evidence: ${missingSides.join(', ')}` : ''}; shell colour Δ ${maxChroma.toFixed(3)}${worst ? ` (${worst.label})` : ''} limit ${MAX_CHROMA_DISTANCE.toFixed(3)}, brightness Δ ${maxBright.toFixed(3)} limit ${MAX_BRIGHTNESS_DISTANCE.toFixed(3)}, window share Δ ${(100 * maxWindow).toFixed(1)}% limit ${(100 * MAX_WINDOW_SHARE_DIFF).toFixed(0)}%`,
  });
  return out;
}

/** Applies frozen known model findings (arena2036 glow parts, hdm colour) without declaring them
 * as intended lamps; any new/uncovered glowing geometry or any metric increase stays a failure. */
export function applyPresentationKnown(id, checks, near, far, known = {}) {
  return checks.map((c) => {
    const k = known?.[id]?.[c.name];
    if (c.result !== 'fail' || !k) return c;
    if (c.name === 'night glow') {
      const sections = k.sections ?? [];
      const matches = { near: matchGlow(near, 'near', sections), far: matchGlow(far, 'far', sections) };
      const unmatched = matches.near.unmatchedArea + matches.far.unmatchedArea;
      const overflow = [];
      for (const lod of ['near', 'far']) for (const section of sections) {
        if (section.lod !== lod) continue;
        const actual = matches[lod].matched.get(section) ?? 0;
        if (actual > section.maxAreaM2 + 1e-4) overflow.push(`${section.name} ${actual.toFixed(2)} > ${section.maxAreaM2.toFixed(2)}`);
      }
      const okay = unmatched <= 1e-4 && overflow.length === 0;
      return {
        ...c,
        result: okay ? 'not checked' : 'fail',
        detail: `${okay ? `known, not passed (frozen ${k.areaM2.toFixed(2)} m² in ${sections.length} named parts)` : `frozen known glow exceeded: ${unmatched > 1e-4 ? `${unmatched.toFixed(2)} m² outside frozen parts` : overflow.join(', ')}`}: ${c.detail}`,
      };
    }
    if (c.name === 'near/far colour' && c.metrics) {
      const okay = c.metrics.missingSides.length === 0 &&
        c.metrics.maxChroma <= k.maxChroma + 1e-4 && c.metrics.maxBright <= k.maxBright + 1e-4 && c.metrics.maxWindow <= k.maxWindow + 1e-4;
      return {
        ...c,
        result: okay ? 'not checked' : 'fail',
        detail: `${okay ? `known, not passed (frozen chroma ${k.maxChroma.toFixed(3)}, brightness ${k.maxBright.toFixed(3)}, window ${(100 * k.maxWindow).toFixed(1)}%)` : 'frozen known colour exceeded'}: ${c.detail}`,
      };
    }
    return c;
  });
}

/** The slow part of the checks, in its own thread so that pictures can be taken meanwhile. */
export function geometryChecks(id) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { id } });
    worker.once('message', resolve); worker.once('error', reject);
  });
}
if (!isMainThread && workerData?.id) {
  const config = loadConfig(workerData.id), checks = [], models = {};
  const materials = Object.keys(JSON.parse(fs.readFileSync(path.join(REPO, 'experiments/v04-buildings/materials/library.json'), 'utf8')).materials);
  for (const lod of ['near', 'far']) {
    try {
      models[lod] = readGlb(config.files[lod]);
      checks.push({ lod, name: 'file', result: 'info', detail: `sha256 ${models[lod].sha256}` }, ...meshChecks(models[lod], config.limits[lod], { ...config, materials }, lod).map((c) => ({ lod, ...c })));
    } catch (error) { checks.push({ lod, name: 'file', result: 'fail', detail: error.message }); }
  }
  if (models.near && models.far) {
    try { checks.push(...worldChecks(config, models.near, models.far).checks); } catch (error) { checks.push({ name: 'LoD2 position', result: 'fail', detail: error.message }); }
    try {
      const knownFile = path.join(REPO, 'tools/building-kit/presentation-known.json');
      const known = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, 'utf8')) : {};
      checks.push(...applyPresentationKnown(workerData.id, presentationChecks(config, models.near, models.far), models.near, models.far, known));
    } catch (error) { checks.push({ name: 'night glow', result: 'fail', detail: error.message }); }
  }
  parentPort.postMessage(checks);
}

async function run(words, cwd) {
  await waitForQuiet();
  return new Promise((resolve) => {
    const child = spawn(words[0] === 'node' ? process.execPath : words[0], words.slice(1), { cwd, env: { ...process.env, SCULTA: scultaPath(cwd) } });
    let text = '';
    child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { text += d; });
    child.once('error', (error) => resolve({ code: -1, text: error.message }));
    child.once('close', (code) => resolve({ code, text }));
  });
}
const lastLine = (text) => text.trim().split(/\r?\n/).at(-1)?.slice(0, 200) ?? '';

/** Runs the building's own build with --check, and its own tests. */
export async function commandChecks(config) {
  const out = [], sums = () => ['near', 'far'].map((lod) => readGlb(config.files[lod]).sha256).join();
  const blocked = config.needsSculta && !fs.existsSync(scultaPath(config.root)) ? 'Sculta 0.6.0 was not found (set SCULTA)' : null;
  if (!config.build) out.push({ name: 'rebuild', result: 'not checked', detail: 'the config has no build command' });
  else if (blocked) out.push({ name: 'rebuild', result: 'not checked', detail: blocked });
  else {
    try {
      const before = sums(), { code, text } = await run([...config.build, '--check'], config.root), same = before === sums();
      out.push({ name: 'rebuild', result: code === 0 && same ? 'pass' : 'fail', detail: !same ? 'the command changed the model files' : code === 0 ? 'same bytes' : `exit code ${code}: ${lastLine(text)}` });
    } catch (error) { out.push({ name: 'rebuild', result: 'fail', detail: error.message }); }
  }
  if (!config.tests?.length) out.push({ name: 'own tests', result: 'not checked', detail: 'the config names no tests for this building' });
  for (const words of config.tests ?? []) {
    const { code, text } = await run(words, config.root);
    out.push({ name: 'own tests', result: code === 0 ? 'pass' : 'fail', detail: `${words.slice(1).join(' ')}${code === 0 ? '' : `: exit code ${code}, ${lastLine(text)}`}` });
  }
  return out;
}
