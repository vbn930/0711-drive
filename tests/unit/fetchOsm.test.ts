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

function probePython(base: string[]): boolean {
  const probe = spawn(base[0], [...base.slice(1), '--version'], { encoding: 'utf8' });
  return probe.status === 0 && /Python 3/.test(`${probe.stdout}${probe.stderr}`);
}

function pythonCommand(): string[] | null {
  const configured: string[][] = [
    ...(proc.env.WORLD_PYTHON ? [[proc.env.WORLD_PYTHON]] : []),
    ...(proc.env.VD_PYTHON ? [[proc.env.VD_PYTHON]] : []),
  ];
  if (configured.length) {
    for (const base of configured) if (probePython(base)) return base;
    throw new Error(
      `Configured Python executable failed --version probe: ${configured.map((c) => c[0]).join(', ')}`,
    );
  }
  const candidates: string[][] = [
    ['python3'],
    ['python'],
    ['py', '-3'],
    ['uv', 'run', '--no-project', 'python'],
  ];
  for (const base of candidates) if (probePython(base)) return base;
  return null;
}

const python = pythonCommand();
const localRaw = path.resolve('data/osm/campus-raw.osm.xml');

function runPythonScript(script: string, args: string[], env: Record<string, string | undefined> = proc.env) {
  return spawn(
    python![0],
    [...python!.slice(1), '-I', '-X', 'utf8', script, ...args],
    { cwd: path.resolve('.'), encoding: 'utf8', env },
  );
}

function runCase(scenario: string): void {
  const temp = disk.mkdtempSync(path.join(os.tmpdir(), `vdo-${scenario}-`));
  try {
    const result = runPythonScript('tests/helpers/fetch_osm_cases.py', [scenario, temp]);
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain(`OK ${scenario}`);
  } finally {
    disk.rmSync(temp, { recursive: true, force: true });
  }
}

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
        const result = runPythonScript('scripts/world/fetch-osm.py', [], {
          ...proc.env,
          VD_GEODATA_CACHE: tempCache,
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('refusing to replace cache file');
        expect(disk.readFileSync(cacheFile, 'utf8')).toBe('different bytes');
      } finally {
        disk.rmSync(tempCache, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!python)('leaves existing files byte-for-byte after a failed download (normal and --record-pin)', () => {
    runCase('failed-download');
  });

  it.skipIf(!python)('leaves existing files byte-for-byte after a wrong download hash', () => {
    runCase('wrong-hash');
  });

  it.skipIf(!python)('leaves local, cache and SOURCE untouched when --record-pin meets a different cache', () => {
    runCase('record-pin-cache-refusal');
  });

  it.skipIf(!python)('--record-pin updates SOURCE, local, cache and deterministic archive for offline fresh checkout', () => {
    runCase('record-pin-refresh');
  });

  it.skipIf(!python)('--record-pin rolls back and fails closed on injected staging/commit failures', () => {
    runCase('record-pin-transaction');
  });

  it.skipIf(!python)('--record-pin cleans staged temps and propagates KeyboardInterrupt during staging', () => {
    runCase('record-pin-staging-interrupt');
  });

  it.skipIf(!python)('--record-pin rolls back partial replacement and propagates KeyboardInterrupt during commit', () => {
    runCase('record-pin-commit-interrupt');
  });

  it.skipIf(!python)('--record-pin removes its own linked cache after post-link interrupt and reloads offline', () => {
    runCase('record-pin-link-interrupt');
  });

  it.skipIf(!python)('--record-pin rollback preserves an unrelated racing cache of equal content', () => {
    runCase('record-pin-racing-cache');
  });

  it.skipIf(!python)('--record-pin cleans up interrupts after temp creation and during temp close', () => {
    runCase('record-pin-temp-creation-interrupt');
  });

  it.skipIf(!python)('publishes the shared cache atomically with two concurrent writers', () => {
    runCase('concurrent');
  });

  it.skipIf(!python)('materializes the pinned bundled archive and fails closed on a corrupt archive', () => {
    runCase('bundled-archive');
  });
});
