// All checks that need no browser. Each result is { name, result, detail }; result is pass, fail, accepted, not checked or info.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { loadConfig, REPO, scultaPath } from './config.mjs';
import { readGlb } from './glb.mjs';
import { backsSeen, bounds, closedness, flicker, triangles, wrongNormals, zeroArea } from './geometry.mjs';
import { bestShift, heightMap, lod2Surfaces, terrainAt } from './lod2.mjs';
import { waitForQuiet } from './quiet.mjs';
import { turn } from './views.js';

const fixed = (p, n = 2) => p.map((v) => v.toFixed(n)).join(', ');

export function meshChecks(model, limits, { flatNormals, closed, materials }, lod = 'near') {
  const out = [], add = (name, ok, detail) => out.push({ name, result: ok ? 'pass' : 'fail', detail }), { list, broken } = triangles(model);
  const some = (items) => (items.length ? `, first near ${fixed(items[0].at ?? items[0].v?.[0])}` : '');
  add('triangles', model.triangles > 0 && model.triangles <= limits.triangles, `${model.triangles} of ${limits.triangles}`);
  add('draw calls', model.drawCalls > 0 && model.drawCalls <= limits.drawCalls, `${model.drawCalls} of ${limits.drawCalls}`);
  add('file size', model.bytes <= limits.bytes, `${model.bytes} of ${limits.bytes} bytes`);
  add('embedded pictures', !model.images && !model.textures, `${model.images} images, ${model.textures} textures`);
  const unknown = [...new Set(model.parts.filter((p) => !materials.includes(p.material)).map((p) => p.name))];
  add('shared materials', !unknown.length, unknown.length ? `not in the shared set: ${unknown.join(', ')}` : `${new Set(model.parts.map((p) => p.material)).size} used`);
  const bare = model.parts.filter((p) => !p.normal || !p.uv || !p.color).map((p) => p.name);
  add('mesh data', !bare.length && !model.moved.length, [bare.length && `without normals, texture coordinates or colours: ${bare.join(', ')}`, model.moved.length && `moved nodes: ${model.moved.join(', ')}`].filter(Boolean).join('; ') || 'complete');
  add('broken triangles', !broken.length, broken.length ? `${broken.length}: ${broken[0]}` : 'none');
  const zero = zeroArea(list), wrong = wrongNormals(model, list, flatNormals), fight = flicker(list), seen = fight.filter((f) => !f.buried);
  add('zero-area triangles', !zero.length, `${zero.length}${some(zero)}`);
  add('normals', !wrong.length, `${wrong.length} against their corner order${some(wrong)}`);
  add('flicker', !seen.length, seen.length ? `${seen.length} overlapping pairs in one plane, together ${seen.reduce((s, f) => s + f.area, 0).toFixed(2)} m², largest ${seen[0].area.toFixed(3)} m² of ${seen[0].materials.join(' and ')} near ${fixed(seen[0].at)} (${fight.length - seen.length} more are buried)` : `none visible, ${fight.length} buried`);
  const back = backsSeen(list, bounds(list));
  add('holes seen from outside', !back.found.length && back.hits > 0, `${back.found.length} of ${back.rays} lines meet the back of a face first${back.found.length ? `, ${back.found[0].material} near ${fixed(back.found[0].at)}` : ''}`);
  const shells = model.parts.map((p, i) => ({ name: p.name, ...closedness(list, i) })), bad = shells.filter((s) => s.open || s.crowded || s.unbalanced || s.volume <= 0);
  const sum = (key) => bad.reduce((s, b) => s + b[key], 0), inside = bad.filter((s) => s.volume <= 0).map((s) => s.name);
  const text = bad.length ? `${sum('open')} open, ${sum('crowded')} shared by more than two, ${sum('unbalanced')} unbalanced edges in ${bad.map((s) => s.name).join(', ')}${inside.length ? `; no positive volume: ${inside.join(', ')}` : ''}` : '';
  if (closed?.includes(lod)) add('closed surfaces', !bad.length, text || 'every draw call is closed');
  else out.push({ name: 'closed surfaces', result: 'not checked', detail: `the config does not call this model closed${text ? ` (${text})` : ` but it is: add "${lod}" to "closed"`}` });
  return out;
}

export function worldChecks(config, near, far) {
  const out = [], add = (name, ok, detail) => out.push({ name, result: ok ? 'pass' : config.accepted[name] ? 'accepted' : 'fail', detail: ok || !config.accepted[name] ? detail : `${detail}. Reason given: ${config.accepted[name]}` });
  const list = triangles(near).list, place = (p) => { const [x, y, z] = turn(p, config.rotationDeg); return [x + config.position[0], y + config.position[1], z + config.position[2]]; };
  const axes = (p) => turn([p[0] - config.position[0], p[1], p[2] - config.position[2]], -config.axesDeg);
  const surfaces = lod2Surfaces(config.lod2), roofs = surfaces.filter((s) => s.kind === 'roof');
  const box = bounds(surfaces.flatMap((s) => s.rings.map((v) => ({ v }))), axes), model = bounds(list, (p) => axes(place(p)));
  const step = 0.5, reach = 6, pad = reach + 1, x0 = box.min[0] - pad * step, z0 = box.min[2] - pad * step;
  const grid = { x0, z0, nx: Math.ceil((box.max[0] - x0) / step) + pad, nz: Math.ceil((box.max[2] - z0) / step) + pad, step };
  const lod2 = heightMap(roofs.map((s) => s.rings.map((r) => r.map(axes))), grid), own = heightMap(list.map((t) => [t.v.map((p) => axes(place(p)))]), grid);
  const { best, here } = bestShift(own, lod2, grid.nx, grid.nz, reach);
  add('LoD2 position', Math.hypot(best.dx, best.dz) * step <= 1, `roofs match best ${(best.dx * step).toFixed(1)} m, ${(best.dz * step).toFixed(1)} m away (mean difference ${best.error.toFixed(2)} m, at the given place ${here.error.toFixed(2)} m)`);
  add('LoD2 top height', Math.abs(model.max[1] - box.max[1]) <= 0.5, `model ${model.max[1].toFixed(2)} m, LoD2 ${box.max[1].toFixed(2)} m`);
  // A model stands on its LoD2 body when something of it lies above the foot of the body.
  let cells = 0, covered = 0;
  lod2.forEach((h, i) => { if (Number.isNaN(h)) return; cells++; if (own[i] > box.min[1] + 1) covered++; });
  add('LoD2 footprint covered', cells > 0 && covered / cells >= 0.97, `${((100 * covered) / Math.max(1, cells)).toFixed(1)} % of ${(cells * step * step).toFixed(0)} m²`);
  const over = [0, 2].flatMap((k) => [box.min[k] - model.min[k], model.max[k] - box.max[k]]), worst = Math.max(...over.map(Math.abs));
  add('LoD2 outline', worst <= 1.5, `beyond LoD2 in building axes: -x ${over[0].toFixed(2)}, +x ${over[1].toFixed(2)}, -z ${over[2].toFixed(2)}, +z ${over[3].toFixed(2)} m`);
  const other = bounds(triangles(far).list, (p) => axes(place(p))), gap = Math.max(...[0, 1, 2].flatMap((k) => [Math.abs(other.min[k] - model.min[k]), Math.abs(other.max[k] - model.max[k])]));
  out.push({ name: 'far model box', result: 'info', detail: `differs from the near model by up to ${gap.toFixed(2)} m` });
  if (config.ground) {
    const { points, bottom } = config.ground;
    let lowest = Infinity, where = null;
    points.forEach((a, i) => { const b = points[(i + 1) % points.length], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])); for (let k = 0; k < n; k++) { const [x, , z] = turn([a[0] + ((b[0] - a[0]) * k) / n, 0, a[1] + ((b[1] - a[1]) * k) / n], config.axesDeg), y = terrainAt(x + config.position[0], z + config.position[2]) - bottom; if (!(y >= lowest)) { lowest = y; where = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]; } } });
    add('foundation in the ground', lowest > 0.12, `at least ${lowest.toFixed(2)} m deep, least near ${fixed(where, 1)}`);
  } else out.push({ name: 'foundation in the ground', result: 'not checked', detail: 'the config has no "ground" outline' });
  return { checks: out, box, model };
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
