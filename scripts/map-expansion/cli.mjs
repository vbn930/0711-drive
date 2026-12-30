#!/usr/bin/env node
// Local development-only entrypoint for the map-expansion preview/verification pipeline.
// It never ships in the game bundle; the Python implementation reuses scripts/world/common.py
// for the production coordinate conversion and the existing world build/validation scripts.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requirements = 'scripts/world/requirements.txt';
const uvAvailable = spawnSync('uv', ['--version'], { encoding: 'utf8' }).status === 0;
const python = process.env.WORLD_PYTHON
  ? [process.env.WORLD_PYTHON]
  : uvAvailable
    ? ['uv', 'run', '--no-project', '--with-requirements', requirements, 'python']
    : [process.platform === 'win32' ? 'python' : 'python3'];
const pythonArgs = [
  ...python.slice(1),
  '-I',
  '-X',
  'utf8',
  path.join(root, 'scripts/world/map_expansion.py'),
  ...process.argv.slice(2),
];
const result = spawnSync(python[0], pythonArgs, {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, MAP_EXPANSION_ROOT: root, PYTHONUTF8: '1' },
});
if (result.error) console.error(String(result.error));
if (fs.existsSync(path.join(root, 'output'))) {
  // output/ is git-ignored; nothing else is written by the launcher itself.
}
process.exit(result.status ?? 1);
