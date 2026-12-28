import { describe, expect, it } from 'vitest';
import { manifest } from '../world/fixtures.ts';
// @ts-expect-error scripts/check-manifest.mjs is a plain Node ESM script without .d.ts
import { manifestProblem } from '../../scripts/check-manifest.mjs';

describe('launcher manifest check', () => {
  it('accepts the shipped manifest', () => {
    expect(manifestProblem(JSON.stringify(manifest))).toBeNull();
  });

  it.each([
    ['the index.html fallback for a missing file', '<!doctype html><title>0711 Drive</title>'],
    ['an empty body', ''],
    ['another schema', JSON.stringify({ ...manifest, schema: 'campus-tile/0.2' })],
    ['no chunks', JSON.stringify({ ...manifest, chunks: [] })],
    ['JSON null', 'null'],
  ])('rejects %s', (_name, body) => {
    expect(manifestProblem(body)).toEqual(expect.any(String));
  });
});
