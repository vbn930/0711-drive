import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHUNK_GEOMETRY_ENCODING,
  encodeChunkBuildings,
  expandChunkBuildings,
  parseChunkBuildings,
} from '../../src/world3d/chunkBuildingsCodec.ts';
import { loadChunkBuildings } from '../../src/world3d/loader.ts';
import type { BuildingsFile, PilotManifest } from '../../src/world3d/types.ts';

const CAMPUS = path.resolve('assets/world/campus');
const manifest = JSON.parse(fs.readFileSync(path.join(CAMPUS, 'manifest.json'), 'utf8')) as PilotManifest;

/** Canonical JSON preserving JavaScript's signed zero token for round-trip tests. */
const canonicalJson = (value: unknown) =>
  JSON.stringify(value, (_key, item) =>
    Object.is(item, -0)
      ? (JSON as unknown as { rawJSON: (text: string) => unknown }).rawJSON('-0')
      : item,
  );

function expectExactNumbers(actual: unknown, expected: unknown): void {
  if (typeof expected === 'number') {
    expect(typeof actual).toBe('number');
    expect(Object.is(actual, expected)).toBe(true);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual)).toBe(true);
    expect((actual as unknown[]).length).toBe(expected.length);
    expected.forEach((item, index) => expectExactNumbers((actual as unknown[])[index], item));
    return;
  }
  if (expected && typeof expected === 'object') {
    expect(actual).not.toBeNull();
    expect(Array.isArray(actual)).toBe(false);
    expect(typeof actual).toBe('object');
    expect(Object.keys(actual as object)).toEqual(Object.keys(expected));
    for (const [key, item] of Object.entries(expected)) {
      expectExactNumbers((actual as Record<string, unknown>)[key], item);
    }
    return;
  }
  expect(actual).toBe(expected);
}

function countNumbers(value: unknown): { numbers: number; negativeZeros: number } {
  if (typeof value === 'number') {
    return { numbers: 1, negativeZeros: Object.is(value, -0) ? 1 : 0 };
  }
  const total = { numbers: 0, negativeZeros: 0 };
  const add = (item: unknown) => {
    const part = countNumbers(item);
    total.numbers += part.numbers;
    total.negativeZeros += part.negativeZeros;
  };
  if (Array.isArray(value)) value.forEach(add);
  else if (value && typeof value === 'object') Object.values(value as Record<string, unknown>).forEach(add);
  return total;
}

describe('chunk buildings indexed geometry codec', () => {
  it('keeps legacy files without geometryEncoding unchanged', () => {
    const legacy: BuildingsFile = {
      schema: 'campus-tile/0.2',
      chunk: 'c_2030_21596',
      buildings: [
        {
          id: 'LEGACY',
          addresses: ['Legacy 1'],
          function: null,
          measuredHeight: 9.5,
          baseY: -0.5,
          surfaces: [{ kind: 'ground', rings: [[0, 0, 0, 1, 0, 0, 0, 0, 1]] }],
        },
      ],
    };
    expect(expandChunkBuildings(legacy)).toBe(legacy);
    expect(parseChunkBuildings(JSON.stringify(legacy))).toEqual(legacy);
  });

  it('round-trips metadata, rings and signed zeros through versioned tuples', () => {
    const doc: BuildingsFile = {
      schema: 'campus-tile/0.2',
      chunk: 'c_2030_21596',
      buildings: [
        {
          id: 'B1',
          addresses: ['Signed Zero 1'],
          function: '31001',
          measuredHeight: 12.5,
          baseY: -0.5,
          surfaces: [
            {
              kind: 'ground',
              rings: [[-0, -0.5, 1.5, 2.25, 3.5, -0, 4, 5, 6, -0, -0.5, 1.5]],
            },
            {
              kind: 'wall',
              rings: [[-0, -0.5, 1.5, 2.25, 3.5, -0, 4, 5, 6]],
            },
            {
              kind: 'roof',
              rings: [[4, 5, 6, 2.25, 3.5, -0, -0, -0.5, 1.5]],
            },
          ],
        },
        {
          id: 'B2',
          addresses: [],
          function: null,
          measuredHeight: null,
          baseY: 0,
          surfaces: [{ kind: 'roof', rings: [[7, 8, 9, 10, 11, 12, 13, 14, 15]] }],
        },
      ],
    };
    const encoded = encodeChunkBuildings(doc);
    expect(encoded.geometryEncoding).toBe(CHUNK_GEOMETRY_ENCODING);
    expect(encoded.buildings[0].vertices.length).toBeLessThan(7 * 3);
    expect(encoded.buildings[0].surfaces.map((surface) => surface[0])).toEqual([0, 1, 2]);
    expect(encoded.buildings[0].surfaces[0][1][0]).toHaveLength(4);
    const text = canonicalJson(encoded);
    expect(text).toContain('"geometryEncoding":"indexed-tuples-v1"');
    expect(text).toContain('-0');
    const decoded = parseChunkBuildings(text);
    expectExactNumbers(decoded, doc);
    expect(countNumbers(decoded).negativeZeros).toBe(7);
  });

  it('decodes all 64 production chunks with exact counts and 33 signed zeros', () => {
    let buildings = 0;
    let surfaces = 0;
    let rings = 0;
    let points = 0;
    let numeric = { numbers: 0, negativeZeros: 0 };
    for (const chunk of manifest.chunks) {
      const file = path.join(CAMPUS, chunk.buildings.file);
      const raw = fs.readFileSync(file) as unknown as { byteLength: number };
      expect(raw.byteLength).toBe(chunk.buildings.bytes);
      const text = fs.readFileSync(file, 'utf8');
      const wire = JSON.parse(text) as { geometryEncoding?: string };
      expect(wire.geometryEncoding).toBe(CHUNK_GEOMETRY_ENCODING);
      const decoded = parseChunkBuildings(text);
      expect(decoded.schema).toBe('campus-tile/0.2');
      expect(decoded.chunk).toBe(chunk.id);
      expect(decoded.buildings).toHaveLength(chunk.buildings.count);
      let chunkSurfaces = 0;
      for (const building of decoded.buildings) {
        buildings++;
        chunkSurfaces += building.surfaces.length;
        for (const surface of building.surfaces) {
          surfaces++;
          for (const ring of surface.rings) {
            rings++;
            expect(ring.length % 3).toBe(0);
            expect(ring.every(Number.isFinite)).toBe(true);
            points += ring.length / 3;
          }
        }
        const counted = countNumbers(building);
        numeric = {
          numbers: numeric.numbers + counted.numbers,
          negativeZeros: numeric.negativeZeros + counted.negativeZeros,
        };
      }
      expect(chunkSurfaces).toBe(chunk.buildings.surfaces);
    }
    expect({ buildings, surfaces, rings, points }).toEqual({
      buildings: 1653,
      surfaces: 29875,
      rings: 29897,
      points: 141477,
    });
    expect(numeric).toEqual({ numbers: 427737, negativeZeros: 33 });
  });

  const malformedCases: Array<[string, (doc: any) => void, RegExp]> = [
    ['unknown encoding', (doc: any) => (doc.geometryEncoding = 'indexed-tuples-v2'), /Unknown chunk geometry encoding/],
    ['null encoding', (doc: any) => (doc.geometryEncoding = null), /Unknown chunk geometry encoding/],
    ['numeric encoding', (doc: any) => (doc.geometryEncoding = 1), /Unknown chunk geometry encoding/],
    ['missing vertices', (doc: any) => delete doc.buildings[0].vertices, /Invalid indexed vertices/],
    ['vertex triple not complete', (doc: any) => doc.buildings[0].vertices.push(1, 2), /Invalid indexed vertices/],
    ['non-finite vertex', (doc: any) => (doc.buildings[0].vertices[0] = Infinity), /Invalid indexed vertices/],
    ['string vertex', (doc: any) => (doc.buildings[0].vertices[0] = '1'), /Invalid indexed vertices/],
    ['surfaces not list', (doc: any) => (doc.buildings[0].surfaces = null), /Invalid indexed surfaces/],
    ['building not object', (doc: any) => (doc.buildings[0] = null), /Invalid indexed building/],
    ['legacy surface object in tuples mode', (doc: any) => (doc.buildings[0].surfaces[0] = { kind: 0, rings: [] }), /Invalid indexed surface/],
    ['surface tuple too short', (doc: any) => (doc.buildings[0].surfaces[0] = [0]), /Invalid indexed surface/],
    ['surface kind out of range', (doc: any) => (doc.buildings[0].surfaces[0][0] = 3), /Invalid indexed surface/],
    ['surface kind negative', (doc: any) => (doc.buildings[0].surfaces[0][0] = -1), /Invalid indexed surface/],
    ['surface kind fractional', (doc: any) => (doc.buildings[0].surfaces[0][0] = 1.5), /Invalid indexed surface/],
    ['surface kind string', (doc: any) => (doc.buildings[0].surfaces[0][0] = '1'), /Invalid indexed surface/],
    ['rings not list', (doc: any) => (doc.buildings[0].surfaces[0][1] = null), /Invalid indexed surface/],
    ['ring not list', (doc: any) => (doc.buildings[0].surfaces[0][1][0] = null), /Invalid indexed ring/],
    ['ring too short', (doc: any) => (doc.buildings[0].surfaces[0][1][0] = [0, 1]), /Invalid indexed ring/],
    ['negative vertex index', (doc: any) => (doc.buildings[0].surfaces[0][1][0][0] = -1), /Invalid vertex index/],
    ['large vertex index', (doc: any) => (doc.buildings[0].surfaces[0][1][0][0] = 99999999), /Invalid vertex index/],
    ['fractional vertex index', (doc: any) => (doc.buildings[0].surfaces[0][1][0][0] = 0.5), /Invalid vertex index/],
    ['string vertex index', (doc: any) => (doc.buildings[0].surfaces[0][1][0][0] = '0'), /Invalid vertex index/],
    ['boolean vertex index', (doc: any) => (doc.buildings[0].surfaces[0][1][0][0] = true), /Invalid vertex index/],
    ['missing buildings list', (doc: any) => (doc.buildings = null), /Invalid indexed buildings list/],
  ];
  it.each(malformedCases)('rejects malformed indexed data: %s', (_name, mutate, pattern) => {
    const first = manifest.chunks.find((chunk) => chunk.buildings.count > 0)!;
    const valid = JSON.parse(fs.readFileSync(path.join(CAMPUS, first.buildings.file), 'utf8'));
    mutate(valid);
    expect(() => expandChunkBuildings(valid)).toThrow(pattern);
  });

  it('rejects malformed indexed data through the production loader', async () => {
    const chunk = manifest.chunks.find((item) => item.buildings.count > 0)!;
    const valid = JSON.parse(fs.readFileSync(path.join(CAMPUS, chunk.buildings.file), 'utf8'));
    const load = (text: string) =>
      loadChunkBuildings(
        'http://game.test/world/campus/manifest.json',
        chunk,
        async () => new Response(text, { headers: { 'content-type': 'application/json' } }),
      );
    expect((await load(JSON.stringify(valid))).buildings.length).toBe(chunk.buildings.count);
    const badIndex = structuredClone(valid);
    badIndex.buildings[0].surfaces[0][1][0][0] = 99999999;
    await expect(load(JSON.stringify(badIndex))).rejects.toThrow(/Invalid vertex index/);
    const badEncoding = structuredClone(valid);
    badEncoding.geometryEncoding = 'unknown';
    await expect(load(JSON.stringify(badEncoding))).rejects.toThrow(/Unknown chunk geometry encoding/);
    await expect(load(JSON.stringify({ ...valid, buildings: [{ id: 'x', surfaces: [] }] }))).rejects.toThrow(
      /Invalid indexed vertices/,
    );
  });
});
