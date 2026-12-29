// Builds the near and far model and the collider file. --check rebuilds and compares byte for byte.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { packToGlb } from '../../v04-generator/src/glb-writer.js';
import { buildMensa } from '../src/mensa.js';

const root = new URL('..', import.meta.url), check = process.argv.includes('--check');
const data = JSON.parse(fs.readFileSync(new URL('data/mensa.json', root), 'utf8'));
const built = buildMensa(data);
const round = (o) => JSON.parse(JSON.stringify(o, (_, x) => (typeof x === 'number' ? +x.toFixed(3) : x)));
const near = Buffer.from(packToGlb('mensa', built.near)), far = Buffer.from(packToGlb('mensa-far', built.far));
// What a car can touch, for the game: parts that begin at the ground. The rest hangs at least 1.8 m above it.
const low = built.colliders.parts.filter((p) => p.minY < -1);
const ground = round({
  outlines: low.filter((p) => p.kind === 'prism').map((p) => p.footprint),
  circles: low.filter((p) => p.kind === 'column').map((p) => [p.x, p.z, p.radius]),
});
const summary = { id: built.id, worldPosition: built.worldPosition, lod2Id: data.lod2Id, stats: built.stats, bytes: { near: near.length, far: far.length }, colliders: round(built.colliders), ground };
const files = { 'glb/mensa.glb': near, 'glb/mensa-far.glb': far, 'glb/mensa.json': Buffer.from(JSON.stringify(summary, null, 1) + '\n') };
let same = true;
for (const [name, bytes] of Object.entries(files)) {
  const url = new URL(name, root);
  if (check) {
    const old = fs.existsSync(url) ? fs.readFileSync(url) : Buffer.alloc(0);
    const equal = name.endsWith('.json') ? old.toString().replaceAll('\r\n', '\n') === bytes.toString() : old.equals(bytes);
    if (!equal) { same = false; console.log(`DIFFERS ${name}`); }
  } else fs.writeFileSync(url, bytes);
  console.log(name, bytes.length, createHash('sha256').update(bytes).digest('hex').slice(0, 12));
}
console.log(JSON.stringify(built.stats), JSON.stringify(built.colliders.opening));
if (check) console.log(same ? 'identical to the committed files' : 'NOT identical');
process.exit(same && built.stats.withinBudget ? 0 : 1);
