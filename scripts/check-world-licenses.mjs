// Inventory a production build. Unknown assets, missing files and changed
// payloads must be reviewed before they can be distributed.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { decodeHeightsPackI16, int16GridToRawBytes } from '../src/world3d/heightsCodec.ts';
import { parseChunkBuildings } from '../src/world3d/chunkBuildingsCodec.ts';

const worldBounds = JSON.parse(readFileSync(new URL('../data/world-bounds.json', import.meta.url), 'utf8'));
const expectedChunks =
  (worldBounds.chunkIxMax - worldBounds.chunkIxMin + 1) *
  (worldBounds.chunkIyMax - worldBounds.chunkIyMin + 1);
const root = fileURLToPath(new URL('../dist/world/', import.meta.url));
const bundledThreeLicense = readFileSync(new URL('../dist/THREE-LICENSE.txt', import.meta.url));
const installedThreeLicense = readFileSync(new URL('../node_modules/three/LICENSE', import.meta.url));
assert.deepEqual(bundledThreeLicense, installedThreeLicense, 'Three.js MIT notice missing or changed');
console.log('THREE-LICENSE.txt	Three.js MIT licence (full notice)');
const creditsHtml = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const bundledFflate = readFileSync(new URL('../dist/FFLATE-LICENSE.txt', import.meta.url));
const fflateNotice = readFileSync(new URL('../public/FFLATE-LICENSE.txt', import.meta.url));
assert.deepEqual(bundledFflate, fflateNotice, 'fflate MIT notice missing or changed');
assert.match(fflateNotice.toString(), /MIT License\s+Copyright \(c\) 2023 Arjun Barrett/);
assert.ok(creditsHtml.includes('./FFLATE-LICENSE.txt'), 'Missing fflate credit');
console.log('FFLATE-LICENSE.txt\tfflate MIT licence (full notice)');
const creditsDoc = readFileSync(new URL('../experiments/campus/ATTRIBUTION.md', import.meta.url), 'utf8');
const read = (file) => readFileSync(path.join(root, file));
const json = (file) => JSON.parse(read(file));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const lgl = 'LGL dl-de/by-2-0';
const osm = '© OpenStreetMap contributors ODbL 1.0';
const both = lgl + ' + ' + osm;
const font = 'DejaVu Sans Condensed subset, Bitstream Vera licence (signs/LICENSE-DejaVu.txt)';
const inventory = new Map([
  ['campus/manifest.json', lgl],
  ['campus/route.json', both],
  ['campus/landmarks.json', both],
  ['derived/roads.json', osm],
  ['derived/vegetation.json', osm + ' (filtered using LGL outlines)'],
  ['derived/colliders.json', both],
  ['derived/ODbL-NOTICE.md', 'Attribution notice for ' + both + ' + CC0 1.0'],
  ['textures/textures.json', 'CC0 1.0 texture credits and provenance'],
  ['derived/signs/signs.json', both + ' (campus sign text and positions)'],
  ['derived/street-furniture.json', both + ' (OSM street furniture positions on LGL terrain)'],
  ['derived/signs/SignSans-Regular.ttf', font],
  ['derived/signs/SignSans-Bold.ttf', font],
  ['derived/signs/LICENSE-DejaVu.txt', 'Licence of the sign font'],
]);

function register(folder, entry, license) {
  const file = folder + '/' + entry.file;
  assert.equal(sha256(read(file)), entry.sha256, file);
  inventory.set(file, license);
}

const manifest = json('campus/manifest.json');
assert.equal(manifest.schema, 'campus-tile/0.2');
assert.equal(manifest.license, 'https://www.govdata.de/dl-de/by-2-0');
assert.equal(manifest.chunks.length, expectedChunks);
assert.ok(manifest.heightsPack, 'manifest.heightsPack missing');
register('campus', manifest.heightsPack, lgl);
const heightsBuf = read('campus/' + manifest.heightsPack.file);
assert.equal(heightsBuf.byteLength, manifest.heightsPack.bytes, 'heights.bin length mismatch');
const decodedHeights = decodeHeightsPackI16(
  heightsBuf.buffer.slice(heightsBuf.byteOffset, heightsBuf.byteOffset + heightsBuf.byteLength),
  manifest.heightsPack,
  manifest.chunks,
);

for (const chunk of manifest.chunks) {
  assert.equal(chunk.terrain.file, manifest.heightsPack.file, `${chunk.id} terrain must reference heightsPack`);
  assert.equal(typeof chunk.terrain.byteOffset, 'number', `${chunk.id} terrain missing byteOffset`);
  const raw = int16GridToRawBytes(decodedHeights.get(chunk.id));
  assert.equal(raw.byteLength, chunk.terrain.bytes, `${chunk.id} decoded terrain size mismatch`);
  assert.equal(sha256(raw), chunk.terrain.sha256, `${chunk.id} decoded terrain sha256 mismatch`);
  for (const asset of [chunk.buildings, chunk.roofTexture, ...chunk.ortho]) {
    register('campus', asset, lgl);
  }
  const decodedBuildings = parseChunkBuildings(read('campus/' + chunk.buildings.file).toString('utf8'));
  assert.equal(decodedBuildings.schema, 'campus-tile/0.2', `${chunk.id} buildings schema`);
  assert.equal(decodedBuildings.chunk, chunk.id, `${chunk.id} buildings chunk id`);
  assert.equal(decodedBuildings.buildings.length, chunk.buildings.count, `${chunk.id} buildings count`);
  assert.equal(
    decodedBuildings.buildings.reduce((total, building) => total + building.surfaces.length, 0),
    chunk.buildings.surfaces,
    `${chunk.id} buildings surface count`,
  );
}

const textures = Object.values(json('textures/textures.json').textures);
assert.equal(textures.length, 6);
for (const texture of textures) {
  assert.equal(texture.license, 'CC0 1.0');
  assert.ok(creditsHtml.includes(texture.assetPage), `Missing or stale game credit for ${texture.asset}`);
  assert.ok(creditsDoc.includes(texture.assetPage), `Missing or stale attribution document credit for ${texture.asset}`);
  register('textures', texture, [texture.provider, texture.asset, texture.license].join(' '));
}
assert.equal(json('derived/roads.json').license, 'ODbL 1.0');
assert.equal(json('derived/vegetation.json').license, 'ODbL 1.0');
const signs = json('derived/signs/signs.json');
assert.equal(signs.license, 'ODbL 1.0');
assert.match(signs.attribution, /© OpenStreetMap contributors.*dl-de\/by-2-0/);
assert.match(signs.sources?.osmXmlSha256 ?? '', /^[0-9a-f]{64}$/i, 'Missing sign snapshot SHA-256');
const furniture = json('derived/street-furniture.json');
assert.equal(furniture.schema, 'campus-street-furniture/0.1');
assert.equal(furniture.license, 'ODbL 1.0');
assert.match(furniture.attribution, /© OpenStreetMap contributors.*dl-de\/by-2-0/);
assert.match(furniture.sources?.osmXmlSha256 ?? '', /^[0-9a-f]{64}$/i, 'Missing street furniture snapshot SHA-256');
assert.match(read('derived/ODbL-NOTICE.md').toString(), /street-furniture\.json/);
assert.match(read('derived/signs/LICENSE-DejaVu.txt').toString(), /Bitstream Vera Fonts Copyright/);
assert.ok(creditsHtml.includes('./world/derived/signs/LICENSE-DejaVu.txt'), 'Missing sign font credit');
assert.match(read('derived/ODbL-NOTICE.md').toString(), /© OpenStreetMap contributors/);

// Hand-made buildings, their drawn materials and the ground zones around them.
const buildings = json('derived/buildings/buildings.json');
assert.equal(buildings.schema, 'campus-buildings/0.1');
assert.equal(buildings.license, 'https://www.govdata.de/dl-de/by-2-0');
assert.match(buildings.attribution, /Datenquelle: LGL, www\.lgl-bw\.de, dl-de\/by-2-0/);
inventory.set('derived/buildings/buildings.json', lgl + ' (measured from, changed)');
for (const entry of buildings.files) {
  assert.match(entry.license, /^Own work, /, entry.file);
  assert.equal(read('derived/buildings/' + entry.file).byteLength, entry.bytes, entry.file);
  register('derived/buildings', entry, entry.license);
}
const modelCredit = creditsHtml.match(/The models of ([^.]*?) and the ground around them/)?.[1] ?? '';
const modelNotice = read('derived/ODbL-NOTICE.md').toString().match(/The hand-made models of ([^.]*?), their materials/)?.[1] ?? '';
for (const { id, creditName, attribution } of buildings.buildings) {
  assert.ok(creditName && modelCredit.includes(creditName), `Missing game credit for the building ${id}`);
  assert.ok(modelNotice.includes(creditName), `Missing attribution notice for the building ${id}`);
  assert.match(attribution, /Datenquelle: LGL, www\.lgl-bw\.de, dl-de\/by-2-0/, id);
}
assert.match(read('derived/ODbL-NOTICE.md').toString(), /buildings\/buildings\.json/);

// S-Bahn station and stops. The positions come from OpenStreetMap, so the file is under ODbL.
const station = json('derived/station/station.json');
assert.equal(station.schema, 'campus-station/0.1');
assert.equal(station.license, 'ODbL 1.0');
assert.match(station.attribution, /© OpenStreetMap contributors.*dl-de\/by-2-0/);
inventory.set('derived/station/station.json', both + ' (measured from, changed)');
for (const entry of station.files) {
  assert.match(entry.license, /^Own work, /, entry.file);
  assert.equal(read('derived/station/' + entry.file).byteLength, entry.bytes, entry.file);
  register('derived/station', entry, entry.license);
}
assert.match(creditsHtml, /S-Bahn station/, 'Missing game credit for the station');
assert.match(read('derived/ODbL-NOTICE.md').toString(), /station\/station\.json/);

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
    : file.startsWith('campus/')
      ? new URL('../assets/world/campus/' + file.slice('campus/'.length), import.meta.url)
      : new URL('../experiments/campus/fixtures/' + file, import.meta.url);
  assert.ok(read(file).equals(readFileSync(source)), 'Build differs from source: ' + file);
  console.log(file + '\t' + inventory.get(file));
}
console.log(`Verified ${files.length} files in dist/world.`);
