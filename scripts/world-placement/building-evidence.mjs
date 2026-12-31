/** Evidence for a building pose override: kit config, near/far models, source LoD2 footprints.
 * All reads stay below root so disposable fixtures work without the public branch. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseGlb } from '../../tools/building-kit/lib/glb.mjs';
import { triangles } from '../../tools/building-kit/lib/geometry.mjs';
import { parseChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
const validRing = (ring) => Array.isArray(ring) && ring.length >= 3 && ring.every((p) => vec(p, 2));

function regularFile(root, rel, label) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.startsWith('/') || rel.split('/').some((part) => !part || part === '.' || part === '..'))
    throw new Error(`${label} path is invalid`);
  const abs = path.resolve(root, rel);
  const relFromRoot = path.relative(path.resolve(root), abs);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) throw new Error(`${label} escapes the fixture root`);
  let stat;
  try { stat = fs.lstatSync(abs); } catch (error) { throw new Error(`${label} unavailable (${rel}): ${String(error.message ?? error)}`); }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${label} is not a regular file: ${rel}`);
  return abs;
}

export function loadBuildingConfig(root, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new Error('building ID is invalid');
  const rel = `tools/building-kit/buildings/${id}.json`;
  const abs = regularFile(root, rel, 'building kit config');
  let config;
  try { config = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (error) { throw new Error(`building kit config ${rel} is invalid: ${String(error.message ?? error)}`); }
  if (!config || !Array.isArray(config.position) || !config.position.every(finite))
    throw new Error(`building kit config ${rel}: position unavailable`);
  if (config.rotationDeg !== undefined && !finite(config.rotationDeg) || config.axesDeg !== undefined && !finite(config.axesDeg))
    throw new Error(`building kit config ${rel}: rotation unavailable`);
  const ground = config.ground;
  if (!ground || (!validRing(ground.points) && !(Array.isArray(ground.rings) && ground.rings.length > 0 && ground.rings.every(validRing))))
    throw new Error(`building kit config ${rel}: ground support outline unavailable`);
  return config;
}

export function loadBuildingModels(root, entry) {
  const load = (rel, label) => {
    if (typeof rel !== 'string' || !/^models\/[A-Za-z0-9_.-]+\.glb\.gz$/.test(rel))
      throw new Error(`${label} path is invalid`);
    const abs = regularFile(root, `assets/world/buildings/${rel}`, label);
    let bytes;
    try { bytes = zlib.gunzipSync(fs.readFileSync(abs)); } catch (error) { throw new Error(`${label} unavailable (${rel}): ${String(error.message ?? error)}`); }
    let model;
    try { model = parseGlb(bytes); } catch (error) { throw new Error(`${label} invalid (${rel}): ${String(error.message ?? error)}`); }
    const parsed = triangles(model);
    if (parsed.broken.length || !parsed.list.length) throw new Error(`${label} has no valid triangles (${rel})`);
    return model;
  };
  return {
    near: load(entry.detailedGlb, `near model ${entry.id}`),
    far: load(entry.distantGlb, `far model ${entry.id}`),
  };
}

/** LoD2 ground footprints in world xz for passage checking, read from fixture chunks. */
export function loadLod2Footprints(root, ids) {
  if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string' && id))
    throw new Error('hideLod2Ids unavailable');
  const manifestAbs = regularFile(root, 'assets/world/campus/manifest.json', 'campus manifest');
  const manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'));
  if (!Array.isArray(manifest.chunks)) throw new Error('campus manifest is invalid');
  const wanted = new Set(ids), found = new Set(), out = [];
  for (const chunk of manifest.chunks) {
    if (!chunk || !chunk.buildings || !(chunk.buildings.count > 0)) continue;
    const file = chunk.buildings.file;
    if (typeof file !== 'string' || !/^chunks\/[A-Za-z0-9_-]+\/buildings\.json$/.test(file))
      throw new Error(`invalid campus chunk buildings path for ${chunk.id}`);
    if (!Array.isArray(chunk.worldPosition) || !chunk.worldPosition.every(finite))
      throw new Error(`invalid campus chunk position for ${chunk.id}`);
    const dataAbs = regularFile(root, `assets/world/campus/${file}`, `campus chunk ${chunk.id}`);
    let text;
    try { text = fs.readFileSync(dataAbs, 'utf8'); } catch (error) { throw new Error(`campus chunk ${chunk.id} unavailable: ${String(error.message ?? error)}`); }
    if (!ids.some((id) => text.includes(id))) continue;
    let data;
    try { data = parseChunkBuildings(text); } catch (error) { throw new Error(`campus chunk ${chunk.id} is invalid buildings data: ${String(error.message ?? error)}`); }
    if (!Array.isArray(data.buildings)) throw new Error(`campus chunk ${chunk.id} buildings missing`);
    const [ox, , oz] = chunk.worldPosition;
    for (const building of data.buildings) {
      if (!wanted.has(building.id)) continue;
      found.add(building.id);
      let count = 0;
      for (const surface of building.surfaces ?? []) {
        if (surface.kind !== 'ground') continue;
        if (!Array.isArray(surface.rings) || !surface.rings.length) throw new Error(`LoD2 ${building.id} ground rings missing`);
        const rings = surface.rings.map((ring) => {
          if (!Array.isArray(ring) || ring.length < 9 || ring.length % 3 || !ring.every(finite))
            throw new Error(`LoD2 ${building.id} ground ring invalid`);
          const pts = [];
          for (let i = 0; i < ring.length; i += 3) pts.push([ring[i] + ox, ring[i + 2] + oz]);
          return pts;
        });
        out.push({ outer: rings[0], holes: rings.slice(1) });
        count++;
      }
      if (!count) throw new Error(`LoD2 ${building.id} has no ground footprint in the campus data`);
    }
  }
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`LoD2 ${missing.join(', ')} is not in the fixture campus data`);
  return out;
}
