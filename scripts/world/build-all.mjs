#!/usr/bin/env node
// Regenerates every world asset derived from the pinned OSM extract and cached LGL cells.
// Usage: npm run world:build
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requirements = 'scripts/world/requirements.txt';
const uv = process.env.WORLD_PYTHON
  ? [process.env.WORLD_PYTHON]
  : spawnSync('uv', ['--version'], { encoding: 'utf8' }).status === 0
    ? ['uv', 'run', '--no-project', '--with-requirements', requirements, 'python']
    : [process.platform === 'win32' ? 'python' : 'python3'];

function run(label, command, args) {
  console.log(`\n[world:build] ${label}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const py = (script, args = []) => run(script, uv[0], [...uv.slice(1), '-I', '-X', 'utf8', script, ...args]);
const node = (script, args = []) => run(script, process.execPath, [script, ...args]);

py('scripts/world/fetch-lgl.py', ['--verify-only']);
py('scripts/world/fetch-osm.py');
py('scripts/world/build-campus.py');
node('scripts/build-roads.mjs');
node('scripts/build-colliders.mjs');
node('scripts/build-vegetation.mjs');
node('scripts/build-street-furniture.mjs');
if (fs.existsSync(path.join(root, 'scripts/buildings/build-buildings.mjs'))) {
  node('scripts/buildings/build-buildings.mjs');
}
console.log('\n[world:build] world assets regenerated.');
