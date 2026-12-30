import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM shared constant module
import { OSM_CACHE_FILENAME } from '../../scripts/world/osm-cache.mjs';

type NodeProcess = { env: Record<string, string | undefined>; execPath: string };
type SpawnResult = { status: number | null; stdout: string; stderr: string };
type Spawn = (
  command: string,
  args: string[],
  options: { cwd?: string; encoding: 'utf8'; env?: Record<string, string | undefined> },
) => SpawnResult;
type NodeFs = {
  mkdtempSync(prefix: string): string;
  mkdirSync(path: string, options: { recursive: boolean }): void;
  writeFileSync(path: string, data: string): void;
  readFileSync(path: string, encoding: 'utf8'): string;
  existsSync(path: string): boolean;
  rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
};
const proc = (globalThis as unknown as { process: NodeProcess }).process;
const spawn = spawnSync as unknown as Spawn;
const disk = fs as unknown as NodeFs;

function pythonCommand(): string[] | null {
  const candidates: string[][] = [
    ...(proc.env.VD_PYTHON ? [[proc.env.VD_PYTHON]] : []),
    ['python3'],
    ['python'],
    ['uv', 'run', '--no-project', 'python'],
  ];
  for (const base of candidates) {
    const probe = spawn(base[0], [...base.slice(1), '--version'], { encoding: 'utf8' });
    if (probe.status === 0 && /Python 3/.test(`${probe.stdout}${probe.stderr}`)) return base;
  }
  return null;
}

const python = pythonCommand();
const localRaw = path.resolve('data/osm/campus-raw.osm.xml');

describe('fetch-osm shared cache safety', () => {
  it.skipIf(!python || !disk.existsSync(localRaw))(
    'refuses to replace an existing cache file with a different hash',
    () => {
      const tempCache = disk.mkdtempSync(path.join(os.tmpdir(), 'vdo-cache-'));
      try {
        const cacheDir = path.join(tempCache, 'osm');
        disk.mkdirSync(cacheDir, { recursive: true });
        const cacheFile = path.join(cacheDir, OSM_CACHE_FILENAME);
        disk.writeFileSync(cacheFile, 'different bytes');
        const result = spawn(
          python![0],
          [...python!.slice(1), '-I', '-X', 'utf8', 'scripts/world/fetch-osm.py'],
          {
            cwd: path.resolve('.'),
            encoding: 'utf8',
            env: { ...proc.env, VD_GEODATA_CACHE: tempCache },
          },
        );
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('refusing to replace cache file');
        expect(disk.readFileSync(cacheFile, 'utf8')).toBe('different bytes');
      } finally {
        disk.rmSync(tempCache, { recursive: true, force: true });
      }
    },
  );
});
