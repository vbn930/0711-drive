import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error scripts/check-manifest.mjs is a plain Node ESM script without .d.ts
import { manifestProblem } from '../../scripts/check-manifest.mjs';

const campusManifest = JSON.parse(
  fs.readFileSync(path.resolve('assets/world/campus/manifest.json'), 'utf8'),
);

describe('launcher manifest check', () => {
  it('accepts the shipped 56-chunk campus manifest', () => {
    expect(manifestProblem(JSON.stringify(campusManifest))).toBeNull();
  });

  it.each([
    ['the index.html fallback for a missing file', '<!doctype html><title>0711 Drive</title>'],
    ['an empty body', ''],
    ['old v0.2 schema', JSON.stringify({ ...campusManifest, schema: 'campus-tile/0.1' })],
    ['unknown future schema', JSON.stringify({ ...campusManifest, schema: 'campus-tile/0.3' })],
    ['no chunks', JSON.stringify({ ...campusManifest, chunks: [] })],
    ['missing heightsPack', JSON.stringify({ ...campusManifest, heightsPack: undefined })],
    ['JSON null', 'null'],
  ])('rejects %s', (_name, body) => {
    expect(manifestProblem(body)).toEqual(expect.any(String));
  });
});
