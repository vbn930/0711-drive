// One-command pipeline for a single building card:
//   validate -> generate near/far GLBs -> budget & 3D raycast watertightness check -> optional shots & photo blend -> short report.
// Exits non-zero on any failure.
// Usage: node experiments/v04-generator/scripts/make-building.mjs <cardPath> [--no-shots] [--shots <dir>] [--compare-photo <path>] [--report <path>]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { validateCard } from '../src/validator.js';
import { generateBuilding } from '../src/generator.js';
import { packToGlb } from '../src/glb-writer.js';
import { GEN_ROOT, loadAndResolveCard, getLod2ForCard, checkWatertight, KOREAN_NAMES } from './pipeline-lib.mjs';

const args = process.argv.slice(2);
const cardPath = args.find((a) => !a.startsWith('--'));
if (!cardPath) {
  console.error('Usage: node make-building.mjs <cardPath> [--no-shots] [--shots <dir>] [--compare-photo <path>] [--report <path>]');
  process.exit(1);
}
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
};
const noShots = args.includes('--no-shots');
const shotsDir = opt('--shots');
const comparePhoto = opt('--compare-photo');
const reportPath = opt('--report');

const { raw, rawText, card, baseCard } = loadAndResolveCard(cardPath);
const val = validateCard(raw, { baseCard });
if (!val.valid) {
  console.error(`FAIL validation (${cardPath}):\n  - ${val.errors.join('\n  - ')}`);
  process.exit(1);
}

const { lod2, chunkId } = getLod2ForCard(card);
const t0 = performance.now();
const built = generateBuilding(raw, lod2, { baseCard });
const genMs = performance.now() - t0;

const water = checkWatertight(built);
if (!built.stats.withinBudget) {
  console.error(`FAIL budget (${card.id}): near ${built.stats.nearTriangles}t/${built.stats.nearDrawCalls}dc, far ${built.stats.farTriangles}t/${built.stats.farDrawCalls}dc`);
  process.exit(1);
}
if (!water.ok) {
  console.error(`FAIL watertightness (${card.id}): inverted=${water.inverted}, rayMisses=${water.misses}/${water.totalRays}`);
  process.exit(1);
}

const nearGlb = Buffer.from(packToGlb(card.id, built.near));
const farGlb = Buffer.from(packToGlb(`${card.id}-far`, built.far));
// Refuse to overwrite a different LoD2 building under a reused card ID.
const lod2Path = path.join(GEN_ROOT, 'glb/lod2-inputs.json');
const lod2All = fs.existsSync(lod2Path) ? JSON.parse(fs.readFileSync(lod2Path, 'utf8')) : {};
const nearPath = path.join(GEN_ROOT, 'glb', `${card.id}.glb`);
const farPath = path.join(GEN_ROOT, 'glb', `${card.id}-far.glb`);
const previous = lod2All[card.id];
if ((previous && previous.id !== lod2.id) || (!previous && (fs.existsSync(nearPath) || fs.existsSync(farPath)))) {
  throw new Error(`Card ID ${card.id} already belongs to a different or unknown LoD2 building; choose a unique --id`);
}
fs.writeFileSync(nearPath, nearGlb);
fs.writeFileSync(farPath, farGlb);
lod2All[card.id] = {
  ...lod2,
  chunkId,
  groundSamples: lod2.groundSamples
    ? { ...lod2.groundSamples, heights: Array.from(lod2.groundSamples.heights, (v) => +v.toFixed(3)) }
    : null,
};
fs.writeFileSync(lod2Path, JSON.stringify(lod2All, null, 1) + '\n');

const summary = {
  id: card.id,
  name: card.name.value,
  nameKo: card.nameKo?.value || KOREAN_NAMES[card.id] || card.name.value,
  lod2Id: card.lod2Ids.value[0],
  origin: built.worldPosition,
  cardBytes: Buffer.byteLength(rawText, 'utf8'),
  cardGz: zlib.gzipSync(rawText).length,
  nearTriangles: built.stats.nearTriangles,
  nearDrawCalls: built.stats.nearDrawCalls,
  nearGlbBytes: nearGlb.length,
  farTriangles: built.stats.farTriangles,
  farDrawCalls: built.stats.farDrawCalls,
  farGlbBytes: farGlb.length,
  genMs: +genMs.toFixed(2),
  watertight: water,
  provenance: val.stats,
  status: 'ok',
};

// Optional automatic shots + fitted photo comparison + likeness check (when --shots is provided and not --no-shots)
if (!noShots && shotsDir) {
  const { captureBuildingShots } = await import('./compare-photo.mjs');
  const likeness = await captureBuildingShots({
    id: card.id,
    card,
    built,
    outDir: shotsDir,
    comparePhoto: comparePhoto || null,
  });
  if (likeness) summary.likeness = likeness;
}

if (reportPath) {
  fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2) + '\n');
}

const likeStr = summary.likeness
  ? ` | solverRMS=${summary.likeness.cameraFit.rmsPx}px framebufferRMS=${summary.likeness.cameraFit.measured.rmsPx}px winIoU=${summary.likeness.windowLikeness?.meanIoU ?? '-'} colAdj=${summary.likeness.wallColourLikeness?.exposureAdjustedDeltaRgb ?? '-'}`
  : '';
console.log(
  `OK ${summary.id.padEnd(16)} near=${summary.nearTriangles}t/${summary.nearDrawCalls}dc ` +
    `far=${summary.farTriangles}t/${summary.farDrawCalls}dc ` +
    `card=${(summary.cardBytes / 1024).toFixed(1)}KB ` +
    `gen=${summary.genMs}ms ` +
    `rays=${water.totalRays - water.misses}/${water.totalRays} inverted=${water.inverted}${likeStr}`,
);
