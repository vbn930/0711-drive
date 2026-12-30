#!/usr/bin/env node
// Plain Node scene checks: passage, wall/collider agreement and ground contact.
// Usage: node scripts/scene-checks.mjs [<building>|all] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, REPO } from '../tools/building-kit/lib/config.mjs';
import { applyKnownScene, checkSceneBuilding, loadGameScene, sceneBuildingIds, staleKnownBuildings } from '../tools/building-kit/lib/scene.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const positional = args.filter((a) => !a.startsWith('--'));
if (positional.length > 1 || (positional[0] && positional[0].startsWith('-'))) {
  console.error('usage: node scripts/scene-checks.mjs [<building>|all] [--json]');
  process.exit(2);
}
const target = positional[0] ?? 'all';
try {
  const scene = loadGameScene();
  const sceneIds = sceneBuildingIds(scene);
  const ids = target === 'all' ? sceneIds : [target];
  if (target !== 'all') loadConfig(target); // unknown id is an error, never an empty run
  const knownFile = path.join(REPO, 'tools/building-kit/scene-known.json');
  const known = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, 'utf8')) : {};
  const results = ids.map((id) => {
    const result = checkSceneBuilding(id, { scene });
    return { id, checks: applyKnownScene(id, result.checks, known) };
  });
  for (const id of staleKnownBuildings(sceneIds, known)) {
    results.push({ id, checks: [{ name: 'scene-known', result: 'fail', detail: `stale scene-known entry for unknown building "${id}"` }] });
  }
  const counts = { pass: 0, fail: 0, not_checked: 0 };
  for (const b of results) for (const c of b.checks) counts[c.result === 'not checked' ? 'not_checked' : c.result]++;
  if (json) {
    process.stdout.write(JSON.stringify({ results, counts }) + '\n');
  } else {
    const lines = [`scene: ${counts.pass} pass, ${counts.fail} fail, ${counts.not_checked} not checked`];
    for (const b of results) for (const c of b.checks) lines.push(`${c.result.toUpperCase()} ${b.id} ${c.name}: ${c.detail}`);
    process.stdout.write(lines.slice(0, 20).join('\n') + '\n');
  }
  process.exitCode = counts.fail ? 1 : 0;
} catch (error) {
  if (json) process.stdout.write(JSON.stringify({ error: error.message }) + '\n');
  else console.error(error.message);
  process.exitCode = 1;
}
