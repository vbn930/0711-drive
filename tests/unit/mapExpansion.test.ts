import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type NodeProcess = { env: Record<string, string | undefined>; execPath: string };
type SpawnResult = { status: number | null; stdout: string; stderr: string };
type Spawn = (
  command: string,
  args: string[],
  options: { cwd?: string; encoding: 'utf8' },
) => SpawnResult;
type NodeFs = {
  mkdtempSync(prefix: string): string;
  mkdirSync(p: string, options: { recursive: boolean }): void;
  writeFileSync(p: string, data: string): void;
  readFileSync(p: string, encoding: 'utf8'): string;
  statSync(p: string): { size: number };
  rmSync(p: string, options: { recursive: boolean; force: boolean }): void;
};
const proc = (globalThis as unknown as { process: NodeProcess }).process;
const spawn = spawnSync as unknown as Spawn;
const disk = fs as unknown as NodeFs;

const root = path.resolve('.');
const cli = path.join(root, 'scripts/map-expansion/cli.mjs');
let tmp: string;

function run(args: string[]) {
  const r = spawn(proc.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

function readJson(file: string) {
  return JSON.parse(disk.readFileSync(file, 'utf8'));
}

const bounds64 = {
  chunkSize: 250,
  chunkIxMin: 2026,
  chunkIxMax: 2033,
  chunkIyMin: 21593,
  chunkIyMax: 21600,
  regionOriginUtm: [508000.0, 5399000.0],
};

beforeAll(() => {
  tmp = disk.mkdtempSync(path.join(os.tmpdir(), 'map-expansion-test-'));
});
afterAll(() => {
  disk.rmSync(tmp, { recursive: true, force: true });
});

describe('map expansion preview and evidence validators', () => {
  it('previews unchanged canonical east bounds read-only with a legible map and estimates', () => {
    const scope = path.join(tmp, 'east');
    const r = run(['preview', '--scope', scope, '--bounds', 'data/world-bounds.json', '--name', 'east']);
    expect(r.code).toBe(0);
    const p = readJson(path.join(scope, 'preview.json'));
    expect(p.status).toBe('unchanged');
    expect(p.unchanged).toBe(true);
    expect(p.addedTileIds).toEqual([]);
    expect(p.removedTileIds).toEqual([]);
    expect(p.proposed.worldBounds).toEqual({ minX: -1500, maxX: 500, minZ: -1250, maxZ: 750 });
    expect(p.proposed.tileIds).toHaveLength(64);
    expect(p.estimates.proposed.buildings).toMatchObject({ available: true, value: 1653 });
    expect(p.estimates.proposed.roads).toMatchObject({ available: true, value: 620 });
    expect(p.estimates.proposed.trees).toMatchObject({ available: true, value: 5500 });
    expect(p.estimates.proposed.sizes.campus.bytes).toBeGreaterThan(0);
    expect(p.readOnly.pinnedSourceFilesChanged).toEqual([]);
    expect(disk.statSync(path.join(scope, 'preview-map.png')).size).toBeGreaterThan(10000);
    expect(disk.readFileSync(path.join(scope, 'preview-map.svg'), 'utf8')).toContain('c_2033_21600');
  });

  it('previews the 56-to-64 east expansion with added tile ids and scope estimates', () => {
    const old = path.join(tmp, 'old56.json');
    disk.writeFileSync(old, JSON.stringify({ ...bounds64, chunkIxMax: 2032 }));
    const scope = path.join(tmp, 'dryrun');
    const r = run(['preview', '--scope', scope, '--current', old, '--bounds', 'data/world-bounds.json', '--name', 'dryrun']);
    expect(r.code).toBe(0);
    const p = readJson(path.join(scope, 'preview.json'));
    expect(p.status).toBe('proposed');
    expect(p.addedTileIds).toHaveLength(8);
    expect(p.addedTileIds.every((id: string) => id.startsWith('c_2033_'))).toBe(true);
    expect(p.removedTileIds).toEqual([]);
    expect(p.estimates.current.buildings.value).toBe(1447);
    expect(p.estimates.proposed.buildings.value).toBe(1653);
    expect(p.estimates.current.sizes.campus.basis).toContain('estimate');
  });

  it('handles invalid and out-of-scope bounds with clear nonzero exits', () => {
    const invalid = path.join(tmp, 'invalid.json');
    disk.writeFileSync(invalid, JSON.stringify({ ...bounds64, chunkSize: 100 }));
    const ri = run(['preview', '--scope', path.join(tmp, 'bad'), '--bounds', invalid]);
    expect(ri.code).toBe(1);
    expect(readJson(path.join(tmp, 'bad', 'preview.json')).status).toBe('invalid');

    const out = path.join(tmp, 'out.json');
    disk.writeFileSync(out, JSON.stringify({ ...bounds64, chunkIxMax: 2034 }));
    const ro = run(['preview', '--scope', path.join(tmp, 'out'), '--bounds', out]);
    expect(ro.code).toBe(1);
    const po = readJson(path.join(tmp, 'out', 'preview.json'));
    expect(po.status).toBe('out_of_scope');
    expect(po.reason).toContain('extend/pin');

    const mosaicOut = path.join(tmp, 'mosaic-out.json');
    disk.writeFileSync(mosaicOut, JSON.stringify({ ...bounds64, chunkIxMin: 2023 }));
    const rm = run(['preview', '--scope', path.join(tmp, 'mosaic'), '--bounds', mosaicOut]);
    expect(rm.code).toBe(1);
    expect(readJson(path.join(tmp, 'mosaic', 'preview.json')).status).toBe('out_of_scope');
  }, 30_000); // Runs three independent real preview CLI processes; can exceed 5 s on a busy PC.

  it('handles a non-east aligned scope change generically (removed north row)', () => {
    const scope = path.join(tmp, 'north');
    const south = path.join(tmp, 'south.json');
    disk.writeFileSync(south, JSON.stringify({ ...bounds64, chunkIyMax: 21599 }));
    const r = run(['preview', '--scope', scope, '--bounds', south, '--name', 'north']);
    expect(r.code).toBe(0);
    const p = readJson(path.join(scope, 'preview.json'));
    expect(p.status).toBe('proposed');
    expect(p.removedTileIds).toHaveLength(8);
    expect(p.removedTileIds.every((id: string) => id.endsWith('_21600'))).toBe(true);
    expect(disk.readFileSync(path.join(scope, 'preview-map.svg'), 'utf8')).toContain('c_2026_21600');
    expect(p.estimates.proposed.tiles).toBe(56);
    expect(p.readOnly.pinnedSourceFilesChanged).toEqual([]);
  });

  it('validates reference provenance and comparison coverage without declaring missing evidence a pass', () => {
    const scope = path.join(tmp, 'east');
    const evidenceDir = path.join(root, 'output/map-expansion/test-evidence');
    disk.mkdirSync(evidenceDir, { recursive: true });
    disk.writeFileSync(path.join(evidenceDir, 'model.png'), 'x');
    disk.writeFileSync(path.join(evidenceDir, 'blend.png'), 'x');
    const goodRefs = path.join(tmp, 'refs-good.json');
    disk.writeFileSync(goodRefs, JSON.stringify({
      references: [{
        id: 'LGL-DOP20', buildingId: 'map-input', url: 'https://opengeodata.lgl-bw.de/', evidence_kind: 'verified_drawing',
        status: 'confirmed', proves: 'orthophoto date and scale at 0.2 m GSD', date: '2026-12-11', scale: '1:1 (0.2 m/px)',
        orientation: 'north-up UTM32N', license: { access: 'public', licence: 'dl-de/by-2-0' },
      }],
    }));
    const goodComp = path.join(tmp, 'comp-good.json');
    disk.writeFileSync(goodComp, JSON.stringify({
      comparisons: [{
        buildingId: 'DEBW_TEST', view: 'south', photo: 'https://example.test/photo.jpg', model: 'output/map-expansion/test-evidence/model.png',
        blend: 'output/map-expansion/test-evidence/blend.png', fit: { status: 'accepted', rmsPx: 4.2, maxPx: 8.1, eyeClearanceM: 1.6 },
        residuals: ['ridge 12 px residual documented'],
      }],
    }));
    const okRun = run(['compare', '--scope', scope, '--references', goodRefs, '--comparisons', goodComp]);
    expect(okRun.code).toBe(0);

    const badRefs = path.join(tmp, 'refs-bad.json');
    disk.writeFileSync(badRefs, JSON.stringify({ references: [{ id: 'x', buildingId: 'b', url: 'https://example.test', evidence_kind: 'lod2_only', status: 'confirmed', proves: 'photo alignment', date: 'unknown', scale: 'no scale', orientation: 'n/a', license: 'view only' }] }));
    const badComp = path.join(tmp, 'comp-bad.json');
    disk.writeFileSync(badComp, JSON.stringify({ comparisons: [{ buildingId: 'b', view: 'south', photo: 'https://example.test/p.jpg', model: 'https://example.test/m.png', blend: 'https://example.test/b.png', fit: { status: 'accepted', rmsPx: 13, maxPx: 25, eyeClearanceM: 5 }, residuals: ['x'] }] }));
    const badRun = run(['compare', '--scope', scope, '--references', badRefs, '--comparisons', badComp]);
    expect(badRun.code).toBe(1);
    const c = readJson(path.join(scope, 'compare.json'));
    expect(c.status).toBe('fail');
    expect(c.referencesValidation.errors.join(' ')).toContain('photo alignment');
    expect(c.comparisonsValidation.errors.join(' ')).toContain('rmsPx');
  });

  it('rejects empty reference and comparison documents instead of passing', () => {
    const scope = path.join(tmp, 'east');
    const emptyRefs = path.join(tmp, 'empty-refs.json');
    const emptyComp = path.join(tmp, 'empty-comp.json');
    disk.writeFileSync(emptyRefs, JSON.stringify({ references: [] }));
    disk.writeFileSync(emptyComp, JSON.stringify({ comparisons: [] }));
    const r = run(['compare', '--scope', scope, '--references', emptyRefs, '--comparisons', emptyComp]);
    expect(r.code).toBe(1);
    const c = readJson(path.join(scope, 'compare.json'));
    expect(c.status).toBe('fail');
    expect(c.referencesValidation.count).toBe(0);
    expect(c.comparisonsValidation.count).toBe(0);
    expect(c.referencesValidation.errors.join(' ')).toContain('empty');
    expect(c.comparisonsValidation.errors.join(' ')).toContain('empty');
  });

  it('requires reference local_file to be absolute, existing, and sha256-verified', () => {
    const scope = path.join(tmp, 'east');
    const evidenceDir = path.join(root, 'output/map-expansion/test-evidence');
    disk.mkdirSync(evidenceDir, { recursive: true });
    disk.writeFileSync(path.join(evidenceDir, 'model.png'), 'x');
    disk.writeFileSync(path.join(evidenceDir, 'blend.png'), 'x');
    disk.writeFileSync(path.join(evidenceDir, 'ref-good.jpg'), 'x'); // sha256("x")
    const goodHash = '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881';
    const comp = path.join(tmp, 'comp-local.json');
    disk.writeFileSync(comp, JSON.stringify({
      comparisons: [{
        buildingId: 'DEBW_TEST', view: 'south', photo: 'https://example.test/photo.jpg', model: 'output/map-expansion/test-evidence/model.png',
        blend: 'output/map-expansion/test-evidence/blend.png', fit: { status: 'accepted', rmsPx: 4.2, maxPx: 8.1, eyeClearanceM: 1.6 },
        residuals: ['ridge 12 px residual documented'],
      }],
    }));
    const baseRef = {
      buildingId: 'map-input', evidence_kind: 'reference_link_only', status: 'seen', proves: 'facade rhythm reference',
      date: '2026-12-30', scale: 'unscaled', orientation: 'south', license: { access: 'view_only', licence: 'reference only' },
    };
    const goodRefs = path.join(tmp, 'refs-local-good.json');
    disk.writeFileSync(goodRefs, JSON.stringify({
      references: [{ ...baseRef, id: 'local-good', local_file: path.join(evidenceDir, 'ref-good.jpg'), sha256: goodHash }],
    }));
    const ok = run(['compare', '--scope', scope, '--references', goodRefs, '--comparisons', comp]);
    expect(ok.code).toBe(0);
    expect(readJson(path.join(scope, 'compare.json')).status).toBe('pass');

    const badRefs = path.join(tmp, 'refs-local-bad.json');
    disk.writeFileSync(badRefs, JSON.stringify({
      references: [
        { ...baseRef, id: 'local-relative', local_file: 'DOC/photos/nonexistent.jpg' },
        { ...baseRef, id: 'local-missing', local_file: path.join(tmp, 'does-not-exist.jpg'), sha256: goodHash },
        { ...baseRef, id: 'local-no-sha', local_file: path.join(evidenceDir, 'ref-good.jpg') },
        { ...baseRef, id: 'local-bad-sha', local_file: path.join(evidenceDir, 'ref-good.jpg'), sha256: '0'.repeat(64) },
        { ...baseRef, id: 'local-in-repo', local_file: path.join(root, 'package.json'), sha256: '0'.repeat(64) },
      ],
    }));
    const bad = run(['compare', '--scope', scope, '--references', badRefs, '--comparisons', comp]);
    expect(bad.code).toBe(1);
    const c = readJson(path.join(scope, 'compare.json'));
    expect(c.status).toBe('fail');
    const errors = c.referencesValidation.errors.join(' ');
    expect(errors).toContain('relative path rejected');
    expect(errors).toContain('local file missing');
    expect(errors).toContain('valid 64-hex sha256');
    expect(errors).toContain('sha256 mismatch');
    expect(errors).toContain('inside Git checkout');
  });

  it('rejects empty or partial browser-budget evidence and accepts a complete verified payload', () => {
    const scope = path.join(tmp, 'east');
    disk.writeFileSync(path.join(scope, 'build.json'), JSON.stringify({ assetManifest: { digest: 'a'.repeat(64) } }));
    const evDir = path.join(scope, 'evidence');
    disk.mkdirSync(evDir, { recursive: true });
    disk.writeFileSync(path.join(evDir, 'budgets-desktop.json'), '{}');
    disk.writeFileSync(path.join(evDir, 'budgets-mobile.json'), JSON.stringify({ playableMiB: 4 }));
    const bad = run(['external-evidence', '--scope', scope]);
    expect(bad.code).toBe(1);
    const badDoc = readJson(path.join(scope, 'external-evidence.json'));
    expect(badDoc.status).toBe('fail');
    expect(badDoc.browserBudget).toHaveLength(2);
    expect(badDoc.browserBudget.every((x: { status: string }) => x.status === 'fail')).toBe(true);
    expect(badDoc.browserBudget.map((x: { detail: string }) => x.detail).join(' ')).toContain('spots');

    const digest = 'a'.repeat(64);
    disk.writeFileSync(path.join(evDir, 'budgets-desktop.json'), JSON.stringify({
      profile: 'desktop', assetDigest: digest, playableMiB: 5.1, tourMiB: 12.6, playableS: 2.4,
      spots: { spawn: { drawCalls: 50, triangles: 160000, textureMiB: 80 } },
    }));
    disk.writeFileSync(path.join(evDir, 'budgets-mobile.json'), JSON.stringify({
      profile: 'mobile', assetDigest: digest, playableMiB: 4.2, tourMiB: 12.4, playableS: 4.6,
      spots: { spawn: { drawCalls: 42, triangles: 92000, textureMiB: 60 } },
    }));
    const ok = run(['external-evidence', '--scope', scope]);
    expect(ok.code).toBe(0);
    const okDoc = readJson(path.join(scope, 'external-evidence.json'));
    expect(okDoc.status).toBe('pass');
    expect(okDoc.counts).toEqual({ pass: 2, fail: 0, not_checked: 0 });
    expect(okDoc.browserBudget.every((x: { status: string }) => x.status === 'pass')).toBe(true);
  });

  it('validates filled classification rows and rejects GPU/notes as photo alignment evidence', () => {
    const scope = path.join(tmp, 'east');
    const r = run(['classify', '--scope', scope]);
    expect(r.code).toBe(2);
    const template = path.join(scope, 'classification-template.csv');
    const lines = disk.readFileSync(template, 'utf8').split(/\r?\n/).filter(Boolean);
    const header = lines[0].replace(/^\uFEFF/, '');
    const cols = header.split(',');
    // Pick a row whose unquoted fields contain no commas so the fixture stays simple.
    const line = lines.slice(1).find((l) => l.split(',').length === cols.length);
    const first = (line ?? '').split(',');
    const row = Object.fromEntries(cols.map((c, i) => [c, first[i] ?? '']));
    const filledRow = cols.map((c) => {
      if (c === 'class') return 'B';
      if (c === 'wall') return 'glass_ribbon';
      if (c === 'colour') return '#c8c8c8';
      if (c === 'storeys') return '4';
      if (c === 'basis') return 'photos 1-3 and public page';
      if (c === 'evidence_kind') return 'qualitative_photo_comparison';
      if (c === 'status') return 'seen';
      return row[c] ?? '';
    }).join(',');
    const filled = [header, filledRow].join('\n') + '\n';
    const good = path.join(tmp, 'classes-good.csv');
    disk.writeFileSync(good, filled);
    const rg = run(['classify', '--scope', scope, '--classes', good]);
    expect(rg.code).toBe(2); // scope still awaits other roadside buildings, no validation errors
    expect(readJson(path.join(scope, 'classification.json')).errors).toEqual([]);
    const bad = path.join(tmp, 'classes-bad.csv');
    disk.writeFileSync(bad, filled.replace('photos 1-3 and public page', 'GPU test and LoD2 shape used as photo alignment'));
    const rb = run(['classify', '--scope', scope, '--classes', bad]);
    expect(rb.code).toBe(1);
    expect(readJson(path.join(scope, 'classification.json')).errors.join(' ')).toContain('GPU');
  }, 30_000); // Runs three independent classification CLI processes over the real scope; can exceed 5 s on a busy PC.
});
