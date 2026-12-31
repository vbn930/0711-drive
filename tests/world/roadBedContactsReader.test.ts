import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

type NodeProcess = { env: Record<string, string | undefined>; execPath: string };
type SpawnResult = { status: number | null; stdout: string; stderr: string };
type Spawn = (
  command: string,
  args: string[],
  options: { cwd?: string; encoding: 'utf8' },
) => SpawnResult;
const proc = (globalThis as unknown as { process: NodeProcess }).process;
const spawn = spawnSync as unknown as Spawn;

function pythonCommand(): string[] | null {
  const candidates: string[][] = [
    ...(proc.env.WORLD_PYTHON ? [[proc.env.WORLD_PYTHON]] : []),
    ...(proc.env.VD_PYTHON ? [[proc.env.VD_PYTHON]] : []),
    ['python3'],
    ['python'],
    ['uv', 'run', '--no-project', '--with-requirements', 'scripts/world/requirements.txt', 'python'],
  ];
  for (const base of candidates) {
    const probe = spawn(
      base[0],
      [...base.slice(1), '-c', 'import numpy, json; print("PY_NUMPY_OK")'],
      { encoding: 'utf8' },
    );
    if (probe.status === 0 && probe.stdout.includes('PY_NUMPY_OK')) return base;
  }
  return null;
}

const python = pythonCommand();
const repo = path.resolve('.');

describe.skipIf(!python)('road-bed contact audit building reader', () => {
  it('reads both legacy and compact chunk buildings through the real audit path with identical reports', () => {
    const result = spawn(
      python![0],
      [...python!.slice(1), '-I', '-X', 'utf8', 'tests/helpers/road_bed_contacts_cases.py', repo],
      { cwd: repo, encoding: 'utf8' },
    );
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      legacy: { ok: boolean; error: string | null; files: Record<string, { bytes: number; sha256: string }> };
      compact: { ok: boolean; error: string | null; files: Record<string, { bytes: number; sha256: string }> };
      reportFilesIdentical: boolean;
    };
    expect(parsed.legacy.ok, parsed.legacy.error ?? '').toBe(true);
    expect(parsed.compact.ok, parsed.compact.error ?? '').toBe(true);
    expect(parsed.compact.files).toEqual(parsed.legacy.files);
    expect(parsed.reportFilesIdentical).toBe(true);
    expect(Object.keys(parsed.compact.files).sort()).toEqual(['buildings-contact.csv', 'moved-anchors.csv', 'summary.json']);
  });
});
