// Runs the full validation, generation, budget, and watertightness pipeline on ALL cards in cards/.
// Updates glb/index.json, glb/lod2-inputs.json, and glb/build-summary.json, and prints a summary table.
// Exits non-zero if any card fails validation, budget, watertightness, or --check byte comparison.
// Usage: node experiments/v04-generator/scripts/make-all.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { validateCard } from '../src/validator.js';
import { generateBuilding } from '../src/generator.js';
import { packToGlb } from '../src/glb-writer.js';
import { GEN_ROOT, loadAndResolveCard, getLod2ForCard, checkWatertight, KOREAN_NAMES } from './pipeline-lib.mjs';

const check = process.argv.includes('--check');
const cardFiles = fs
  .readdirSync(path.join(GEN_ROOT, 'cards'))
  .filter((f) => f.endsWith('.json'))
  .sort();

// Preflight duplicate IDs before changing any generated files.
const seenIds = new Set();
for (const file of cardFiles) {
  const { card } = loadAndResolveCard(path.join(GEN_ROOT, 'cards', file));
  if (seenIds.has(card.id)) throw new Error(`Duplicate card ID: ${card.id} (${file})`);
  seenIds.add(card.id);
}
const lod2Inputs = {};
const summary = [];
const indexEntries = [];
let failed = false;

console.log('ID               | Near tris/dc | Far tris/dc | Card KB | GLB KB | Gen ms | Watertight | Status');
console.log('-----------------|--------------|-------------|---------|--------|--------|------------|-------');

for (const file of cardFiles) {
  const relCard = `cards/${file}`;
  const fullPath = path.join(GEN_ROOT, relCard);
  const { raw, rawText, card, baseCard } = loadAndResolveCard(fullPath);
  const val = validateCard(raw, { baseCard });
  if (!val.valid) {
    console.error(`FAIL ${file}: ${val.errors.join('; ')}`);
    failed = true;
    continue;
  }

  const { lod2, chunkId } = getLod2ForCard(card);
  lod2Inputs[card.id] = {
    ...lod2,
    chunkId,
    groundSamples: lod2.groundSamples
      ? { ...lod2.groundSamples, heights: Array.from(lod2.groundSamples.heights, (v) => +v.toFixed(3)) }
      : null,
  };

  const t0 = performance.now();
  const built = generateBuilding(raw, lod2, { baseCard });
  const genMs = performance.now() - t0;
  const water = checkWatertight(built);
  const nearGlb = Buffer.from(packToGlb(card.id, built.near));
  const farGlb = Buffer.from(packToGlb(`${card.id}-far`, built.far));
  const nearPath = path.join(GEN_ROOT, 'glb', `${card.id}.glb`);
  const farPath = path.join(GEN_ROOT, 'glb', `${card.id}-far.glb`);

  let same = true;
  if (check) {
    if (!fs.existsSync(nearPath) || !fs.readFileSync(nearPath).equals(nearGlb)) same = false;
    if (!fs.existsSync(farPath) || !fs.readFileSync(farPath).equals(farGlb)) same = false;
  } else {
    fs.writeFileSync(nearPath, nearGlb);
    fs.writeFileSync(farPath, farGlb);
  }

  const ok = built.stats.withinBudget && water.ok && same;
  if (!ok) failed = true;

  const cardBytes = Buffer.byteLength(rawText, 'utf8');
  const cardGz = zlib.gzipSync(rawText).length;
  const nearGz = zlib.gzipSync(nearGlb).length;
  const farGz = zlib.gzipSync(farGlb).length;

  summary.push({
    id: card.id,
    lod2Id: card.lod2Ids.value[0],
    cardBytes,
    cardGz,
    genMs: +genMs.toFixed(2),
    nearTriangles: built.stats.nearTriangles,
    nearDrawCalls: built.stats.nearDrawCalls,
    nearGlbBytes: nearGlb.length,
    nearGlbGz: nearGz,
    farTriangles: built.stats.farTriangles,
    farDrawCalls: built.stats.farDrawCalls,
    farGlbBytes: farGlb.length,
    farGlbGz: farGz,
    withinBudget: built.stats.withinBudget,
    watertight: water.ok,
    provenance: val.stats,
    nearSha: createHash('sha256').update(nearGlb).digest('hex').slice(0, 12),
  });

  indexEntries.push({
    id: card.id,
    name: card.name.value,
    nameKo: card.nameKo?.value || KOREAN_NAMES[card.id] || card.name.value,
    lod2Id: card.lod2Ids.value[0],
    cardPath: `experiments/v04-generator/${relCard}`,
    nearGlb: `experiments/v04-generator/glb/${card.id}.glb`,
    farGlb: `experiments/v04-generator/glb/${card.id}-far.glb`,
    origin: built.worldPosition,
    size: {
      cardBytes,
      cardGz,
      nearGlbBytes: nearGlb.length,
      farGlbBytes: farGlb.length,
      nearTriangles: built.stats.nearTriangles,
      farTriangles: built.stats.farTriangles,
      nearDrawCalls: built.stats.nearDrawCalls,
      farDrawCalls: built.stats.farDrawCalls,
    },
    status: ok ? 'verified' : 'failed',
  });

  console.log(
    `${card.id.padEnd(16)} | ` +
      `${String(built.stats.nearTriangles).padStart(6)} / ${built.stats.nearDrawCalls}dc | ` +
      `${String(built.stats.farTriangles).padStart(5)} / ${built.stats.farDrawCalls}dc | ` +
      `${(cardBytes / 1024).toFixed(1).padStart(7)} | ` +
      `${((nearGlb.length + farGlb.length) / 1024).toFixed(1).padStart(6)} | ` +
      `${genMs.toFixed(1).padStart(6)} | ` +
      `${(water.ok ? 'OK' : `FAIL(${water.misses})`).padEnd(10)} | ` +
      `${ok ? 'PASS' : !same ? 'DIFFERS' : 'FAIL'}`,
  );
}

if (!check) {
  fs.writeFileSync(path.join(GEN_ROOT, 'glb/lod2-inputs.json'), JSON.stringify(lod2Inputs, null, 1) + '\n');
  fs.writeFileSync(path.join(GEN_ROOT, 'glb/build-summary.json'), JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(
    path.join(GEN_ROOT, 'glb/index.json'),
    JSON.stringify({ schema: 'building-index/0.1', buildings: indexEntries }, null, 2) + '\n',
  );
}

if (failed) process.exit(1);
