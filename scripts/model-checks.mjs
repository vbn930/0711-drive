#!/usr/bin/env node
// Model-only night glow and near/far colour checks for all configured models.
// Usage: node scripts/model-checks.mjs [<building>|all] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { listIds, loadConfig, REPO } from '../tools/building-kit/lib/config.mjs';
import { readGlb } from '../tools/building-kit/lib/glb.mjs';
import { checkDeliveredNight } from './buildings/check-night-projection.mjs';
import { applyPresentationKnown, presentationChecks } from '../tools/building-kit/lib/verify.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const positional = args.filter((a) => !a.startsWith('--'));
if (positional.length > 1 || (positional[0] && positional[0].startsWith('-'))) {
  console.error('usage: node scripts/model-checks.mjs [<building>|all] [--json]');
  process.exit(2);
}
const target = positional[0] ?? 'all';
try {
  const ids = target === 'all' ? listIds() : [target];
  if (target !== 'all') loadConfig(target);
  const knownFile = path.join(REPO, 'tools/building-kit/presentation-known.json');
  const known = fs.existsSync(knownFile) ? JSON.parse(fs.readFileSync(knownFile, 'utf8')) : {};
  const results = ids.map((id) => {
    const config = loadConfig(id);
    const missing = ['near', 'far'].filter((lod) => !fs.existsSync(config.files[lod]));
    if (missing.length) return { id, checks: [{ name: 'model files', result: 'not_checked', detail: `missing ${missing.join(', ')} GLB` }] };
    const near = readGlb(config.files.near), far = readGlb(config.files.far);
    const checks = applyPresentationKnown(id, presentationChecks(config, near, far), near, far, known);
    const night = checkDeliveredNight(id);
    if (night) checks.push(night);
    return { id, checks };
  });
  const counts = { pass: 0, fail: 0, not_checked: 0 };
  for (const b of results) for (const c of b.checks) counts[c.result === 'not checked' ? 'not_checked' : c.result]++;
  if (json) process.stdout.write(JSON.stringify({ results, counts }) + '\n');
  else {
    const lines = [`models: ${counts.pass} pass, ${counts.fail} fail, ${counts.not_checked} not checked`];
    for (const b of results) for (const c of b.checks) lines.push(`${c.result.toUpperCase()} ${b.id} ${c.name}: ${c.detail}`);
    process.stdout.write(lines.slice(0, 20).join('\n') + '\n');
  }
  process.exitCode = counts.fail ? 1 : 0;
} catch (error) {
  if (json) process.stdout.write(JSON.stringify({ error: error.message }) + '\n');
  else console.error(error.message);
  process.exitCode = 1;
}
