// Drafts a starter building card JSON from existing LGL LoD2 + DGM1 terrain + landmarks data.
// Unknown fields are explicitly marked "estimated" or "not_found" — never invented as "confirmed".
// Usage: node experiments/v04-generator/scripts/draft-card.mjs <lod2Id> [--out <path>] [--preset <name>] [--id <slug>] [--name-ko <label>]
import fs from 'node:fs';
import path from 'node:path';
import { loadCampusData } from './pipeline-lib.mjs';
import { extractLod2Building } from '../src/lod2-extract.js';
import { simplifyRing, signedAreaXZ } from '../src/mesh-builder.js';
import { PRESET_NAMES, PRESETS } from '../src/presets.js';

const args = process.argv.slice(2);
const lod2Id = args.find((a) => !a.startsWith('--'));
if (!lod2Id) {
  console.error('Usage: node draft-card.mjs <lod2Id> [--out <path>] [--preset <name>] [--id <slug>] [--name-ko <label>]');
  process.exit(1);
}
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const outPath = opt('--out');
const preset = opt('--preset');
const customId = opt('--id');
const nameKo = opt('--name-ko');

if (preset && !PRESET_NAMES.includes(preset)) {
  console.error(`Unknown preset "${preset}". Allowed: ${PRESET_NAMES.join(', ')}`);
  process.exit(1);
}

const { findLod2, worldHeightAt, landmarks } = loadCampusData();
const { building, chunk } = findLod2(lod2Id);
const lod2 = extractLod2Building(building, chunk.worldPosition, worldHeightAt);
const lm = landmarks.find((l) => l.lod2Id === lod2Id);

let ring = simplifyRing(lod2.outerRing);
if (signedAreaXZ(ring) > 0) ring.reverse();

// Analyze faces: compass direction, length, terrain min/max along each wall
const faceSummary = {};
for (let i = 0; i < ring.length; i++) {
  const a = ring[i], b = ring[(i + 1) % ring.length];
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz);
  if (len < 0.2) continue;
  const nx = -dz / len, nz = dx / len;
  const dir = Math.abs(nz) >= Math.abs(nx) ? (nz < 0 ? 'north' : 'south') : (nx > 0 ? 'east' : 'west');
  const gA = worldHeightAt(lod2.worldPosition[0] + a[0], lod2.worldPosition[2] + a[1]);
  const gB = worldHeightAt(lod2.worldPosition[0] + b[0], lod2.worldPosition[2] + b[1]);
  const entry = (faceSummary[dir] ||= { maxLen: 0, edgeCount: 0, minG: Infinity, maxG: -Infinity });
  entry.edgeCount++;
  if (len > entry.maxLen) entry.maxLen = len;
  if (Number.isFinite(gA)) { entry.minG = Math.min(entry.minG, gA); entry.maxG = Math.max(entry.maxG, gA); }
  if (Number.isFinite(gB)) { entry.minG = Math.min(entry.minG, gB); entry.maxG = Math.max(entry.maxG, gB); }
}

const address = (building.addresses && building.addresses[0]) || lm?.addresses?.[0] || null;
const slug = customId || lod2Id.toLowerCase(); // Address labels are not unique.

// Estimate storey count from LoD2 height above average terrain (marked estimated!)
const allG = Object.values(faceSummary).flatMap((f) => [f.minG, f.maxG]).filter(Number.isFinite);
const avgG = allG.length ? allG.reduce((s, v) => s + v, 0) / allG.length : lod2.baseY;
const chosenPreset = preset || (building.function === '31001_1020' ? 'dormitory_plaster' : 'punched_concrete');
const style = PRESETS[chosenPreset];
const availableH = lod2.topY - avgG - style.roof.edge.parapetHeight.value;
if (availableH < 2) throw new Error(`LoD2 ${lod2Id}: insufficient exposed height for supported storey (available ${availableH.toFixed(2)}m, minimum 2m); manual low-object model required`);
const estStoreys = Math.max(1, Math.min(20, Math.round(availableH / 3.3)));
const estStoreyH = +(availableH / estStoreys).toFixed(2);
if (estStoreyH > 8) throw new Error(`LoD2 ${lod2Id}: exceeds supported storey height; manual volumes required`);

// Function code hint from ALKIS (31001_1020 = dormitory/residential, 31001_3023/3024 = university/institute)
const useLabel =
  building.function === '31001_1020'
    ? 'dormitory / residential (ALKIS 31001_1020)'
    : building.function === '31001_3023' || building.function === '31001_3024'
      ? 'university / institute (ALKIS ' + building.function + ')'
      : 'building (ALKIS ' + (building.function || 'unknown') + ')';

const facePattern = structuredClone(style.faces.default.pattern);
const bandHeight = style.wall.bandHeight.value;
facePattern.head.value = +Math.min(facePattern.head.value, estStoreyH - bandHeight - 0.05).toFixed(2);
// The pattern is an estimate; no actual shading has been observed.
facePattern.shading.status = 'not_found';
const faceDefault = { bayWidth: structuredClone(style.faces.default.bayWidth), pattern: facePattern };
const faces = { default: structuredClone(faceDefault) };
for (const dir of ['north', 'south', 'east', 'west']) {
  const info = faceSummary[dir];
  faces[dir] = {
    ...structuredClone(faceDefault),
    ...(info
      ? {
          _draftHint: `LoD2 ${dir}: ${info.edgeCount} edge(s), longest ${info.maxLen.toFixed(1)} m, terrain ${info.minG.toFixed(2)}..${info.maxG.toFixed(2)} m`,
        }
      : {}),
  };
}

const draft = {
  schema: 'building-card/0.1',
  id: slug,
  preset: chosenPreset,
  seed: Math.abs(lod2Id.split('').reduce((h, c) => ((h * 31) + c.charCodeAt(0)) | 0, 7)) % 10000,
  name: { value: lm?.label || address || lod2Id, status: address || lm ? 'confirmed' : 'estimated' },
  ...(nameKo ? { nameKo: { value: nameKo, status: 'confirmed' } } : {}),
  address: { value: address || 'unknown', status: address ? 'confirmed' : 'not_found' },
  lod2Ids: { value: [lod2Id], status: 'confirmed' },
  features: [
    { value: `LoD2 footprint (${ring.length} outer edges, ${lod2.holes.length} hole(s)), roof top ${lod2.topY.toFixed(2)} m`, status: 'confirmed' },
    { value: `Use: ${useLabel}, chunk ${chunk.id}`, status: 'confirmed' },
    { value: `Draft facade from preset "${chosenPreset}" — replace with photo-confirmed material, bays, and entrance`, status: 'estimated' },
    { value: `Flat envelope at maximum LoD2 roof height: ${building.surfaces.filter(s => s.kind === 'roof').length} roof surface(s) require manual fit if non-flat or stepped`, status: 'estimated' },
  ],
  storeys: {
    count: { value: estStoreys, status: 'estimated' },
    heights: { value: Array(estStoreys).fill(estStoreyH), status: 'estimated' },
    plinthHeight: { value: 0.2, status: 'estimated' },
  },
  faces,
  entrances: [],
  balconies: [],
  outsideStairs: [],
};

const jsonText = JSON.stringify(draft, null, 2) + '\n';
if (outPath) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, jsonText);
  console.log(`Draft card written to ${outPath} (${lod2Id}, ${ring.length} edges, ${estStoreys} est. storeys, preset=${chosenPreset})`);
} else {
  process.stdout.write(jsonText);
}
