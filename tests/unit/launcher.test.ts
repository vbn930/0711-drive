import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { execPath } from 'node:process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error scripts/check-manifest.mjs is a plain Node ESM script without .d.ts
import { manifestProblem } from '../../scripts/check-manifest.mjs';

const campusManifest = JSON.parse(
  fs.readFileSync(path.resolve('assets/world/campus/manifest.json'), 'utf8'),
);

describe('launcher manifest check', () => {
  it('accepts the shipped campus manifest', () => {
    expect(manifestProblem(JSON.stringify(campusManifest))).toBeNull();
  });

  it.each([
    ['the index.html fallback for a missing file', '<!doctype html><title>0711 Drive</title>'],
    ['an empty body', ''],
    ['old v0.2 schema', JSON.stringify({ ...campusManifest, schema: 'campus-tile/0.1' })],
    ['unknown future schema', JSON.stringify({ ...campusManifest, schema: 'campus-tile/0.3' })],
    ['wrong CRS', JSON.stringify({ ...campusManifest, crs: 'EPSG:4326' })],
    ['wrong chunkSize', JSON.stringify({ ...campusManifest, chunkSize: 1 })],
    ['no chunks', JSON.stringify({ ...campusManifest, chunks: [] })],
    ['null chunk', JSON.stringify({ ...campusManifest, chunks: [null, ...campusManifest.chunks.slice(1)] })],
    ['missing heightsPack', JSON.stringify({ ...campusManifest, heightsPack: undefined })],
    ['non-string pack path', JSON.stringify({ ...campusManifest, heightsPack: { ...campusManifest.heightsPack, file: true } })],
    ['invalid pack encoding', JSON.stringify({ ...campusManifest, heightsPack: { ...campusManifest.heightsPack, encoding: 'float32' } })],
    ['missing pack sha256', JSON.stringify({ ...campusManifest, heightsPack: { ...campusManifest.heightsPack, sha256: '' } })],
    ['duplicate pack chunk IDs', JSON.stringify({ ...campusManifest, heightsPack: { ...campusManifest.heightsPack, chunkOrder: Array(campusManifest.chunks.length).fill(campusManifest.chunks[0].id) } })],
    ['wrong pack record offset', JSON.stringify({ ...campusManifest, chunks: [{ ...campusManifest.chunks[0], terrain: { ...campusManifest.chunks[0].terrain, byteOffset: 1 } }, ...campusManifest.chunks.slice(1)] })],
    ['wrong pack byte count', JSON.stringify({ ...campusManifest, heightsPack: { ...campusManifest.heightsPack, bytes: 1 } })],
    ['JSON null', 'null'],
  ])('rejects %s', (_name, body) => {
    expect(manifestProblem(body)).toEqual(expect.any(String));
  });

  it('runs the CLI on the shipped campus manifest and exits successfully', () => {
    const result = spawnSync(execPath, ['scripts/check-manifest.mjs', 'assets/world/campus/manifest.json'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Valid campus manifest.');
    expect(result.stderr).toBe('');
  });

  it('runs the CLI on malformed stdin and exits unsuccessfully', () => {
    const malformed = JSON.stringify({ schema: 'campus-tile/0.2', chunks: [null], heightsPack: { file: true } });
    const result = spawnSync(execPath, ['scripts/check-manifest.mjs', '-'], { input: malformed, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Invalid campus manifest:');
  });
});
