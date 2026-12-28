// Inventory a production build. Unknown assets, missing files and changed
// payloads must be reviewed before they can be distributed.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../dist/world/', import.meta.url));
const read = (file) => readFileSync(path.join(root, file));
const json = (file) => JSON.parse(read(file));
const lgl = 'LGL dl-de/by-2-0';
const osm = '© OpenStreetMap contributors ODbL 1.0';
const both = lgl + ' + ' + osm;
const inventory = new Map([
  ['pilot/manifest.json', lgl],
  ['pilot/route.json', both],
  ['pilot/landmarks.json', both],
  ['derived/vegetation.json', osm + ' (filtered using LGL outlines)'],
  ['derived/colliders.json', both],
  ['derived/ODbL-NOTICE.md', 'Attribution notice for ' + both + ' + CC0 1.0'],
  ['textures/textures.json', 'CC0 1.0 texture credits and provenance'],
]);

function register(folder, entry, license) {
  const file = folder + '/' + entry.file;
  assert.equal(createHash('sha256').update(read(file)).digest('hex'), entry.sha256, file);
  inventory.set(file, license);
}

const manifest = json('pilot/manifest.json');
assert.equal(manifest.license, 'https://www.govdata.de/dl-de/by-2-0');
assert.equal(manifest.chunks.length, 19);
for (const chunk of manifest.chunks) {
  for (const asset of [chunk.terrain, chunk.buildings, chunk.roofTexture, ...chunk.ortho]) {
    register('pilot', asset, lgl);
  }
}
const textures = Object.values(json('textures/textures.json').textures);
assert.equal(textures.length, 6);
for (const texture of textures) {
  assert.equal(texture.license, 'CC0 1.0');
  register('textures', texture, [texture.provider, texture.asset, texture.license].join(' '));
}
assert.equal(json('derived/vegetation.json').license, 'ODbL 1.0');
assert.match(read('derived/ODbL-NOTICE.md').toString(), /© OpenStreetMap contributors/);

function list(folder = '') {
  return readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(folder, entry.name);
    return entry.isDirectory() ? list(file) : [file];
  });
}
const files = list().sort();
assert.deepEqual(files, [...inventory.keys()].sort(), 'Unexpected or missing world files');
for (const file of files) {
  const source = file.startsWith('derived/')
    ? new URL('../assets/world/' + file.slice('derived/'.length), import.meta.url)
    : new URL('../experiments/campus/fixtures/' + file, import.meta.url);
  assert.ok(read(file).equals(readFileSync(source)), 'Build differs from source: ' + file);
  console.log(file + '\t' + inventory.get(file));
}
console.log(`Verified ${files.length} files in dist/world.`);
