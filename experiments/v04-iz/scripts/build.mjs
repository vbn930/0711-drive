// Builds the near and far model and the collider file. --check rebuilds and compares byte for byte.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { packToGlb } from '../../v04-generator/src/glb-writer.js';
import { buildIz } from '../src/iz.js';

const root = new URL('..', import.meta.url), check = process.argv.includes('--check');
const data = JSON.parse(fs.readFileSync(new URL('data/iz.json', root), 'utf8'));
const built = buildIz(data);
const round = (o) => JSON.parse(JSON.stringify(o, (_, x) => (typeof x === 'number' ? +x.toFixed(3) : x)));
const near = Buffer.from(packToGlb('iz', built.near)), far = Buffer.from(packToGlb('iz-far', built.far));
const summary = { id: built.id, worldPosition: built.worldPosition, lod2Id: data.lod2Id, stats: built.stats, bytes: { near: near.length, far: far.length }, colliders: round(built.colliders) };
const files = { 'glb/iz.glb': near, 'glb/iz-far.glb': far, 'glb/iz.json': Buffer.from(JSON.stringify(summary, null, 1) + '\n') };
let same = true;
for (const [name, bytes] of Object.entries(files)) {
  const url = new URL(name, root);
  if (check) {
    const old = fs.existsSync(url) ? fs.readFileSync(url) : Buffer.alloc(0);
    const equal = old.equals(bytes);
    if (!equal) { same = false; console.log(`DIFFERS ${name}`); }
  } else fs.writeFileSync(url, bytes);
  console.log(name, bytes.length, createHash('sha256').update(bytes).digest('hex').slice(0, 12));
}
console.log(JSON.stringify(built.stats));
if (check) console.log(same ? 'identical to the files on disk' : 'different from the files on disk');
process.exit(same && built.stats.withinBudget ? 0 : 1);
