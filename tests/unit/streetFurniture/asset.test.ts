import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createStreetFurnitureSector,
  STREET_FURNITURE_KINDS,
  type StreetFurnitureKind,
} from '../../../src/streetFurniture/index.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('street furniture placement asset', () => {
  const asset = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/world/street-furniture.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/world/campus/manifest.json'), 'utf8'));
  const validKinds = new Set<string>(STREET_FURNITURE_KINDS);
  const chunkById = new Map<string, { worldPosition: [number, number, number] }>(
    manifest.chunks.map((c: { id: string; worldPosition: [number, number, number] }) => [c.id, c]),
  );

  it('has valid schema, ODbL 1.0 licence metadata and deterministic stats', () => {
    expect(asset.schema).toBe('campus-street-furniture/0.1');
    expect(asset.license).toBe('ODbL 1.0');
    expect(asset.attribution).toMatch(/© OpenStreetMap contributors/);
    expect(asset.sources.osmXmlSha256).toMatch(/^[0-9A-F]{64}$/);
    const zoneIds = Object.keys(asset.zones);
    expect(zoneIds.length).toBe(asset.stats.occupiedZones);
    expect(zoneIds).toEqual([...zoneIds].sort());
    const count = zoneIds.reduce((sum, id) => sum + asset.zones[id].length, 0);
    expect(count).toBe(asset.stats.totalPlacements);
    expect(count).toBeGreaterThan(500);
  });

  it('keeps every placement valid and inside its assigned 250 m chunk', () => {
    const size = manifest.chunkSize;
    for (const [chunkId, rows] of Object.entries(asset.zones) as Array<[string, Array<Record<string, unknown>>]>) {
      const chunk = chunkById.get(chunkId);
      expect(chunk).toBeDefined();
      const [ox, , oz] = chunk!.worldPosition;
      for (const r of rows) {
        expect(validKinds.has(String(r.kind))).toBe(true);
        expect(typeof r.x).toBe('number');
        expect(typeof r.y).toBe('number');
        expect(typeof r.z).toBe('number');
        expect(typeof r.heading).toBe('number');
        expect(typeof r.headingEstimated).toBe('boolean');
        expect(r.x as number).toBeGreaterThanOrEqual(ox);
        expect(r.x as number).toBeLessThan(ox + size);
        expect(r.z as number).toBeGreaterThanOrEqual(oz);
        expect(r.z as number).toBeLessThan(oz + size);
      }
    }
  });

  it('merges the densest real zone into exactly one draw call', () => {
    const densest = Object.entries(asset.zones as Record<string, Array<{
      kind: StreetFurnitureKind; x: number; y: number; z: number; heading: number;
    }>>).sort((a, b) => b[1].length - a[1].length)[0];
    const sector = createStreetFurnitureSector(
      densest[1].map((r) => ({ kind: r.kind, lod: 'near', x: r.x, y: r.y, z: r.z, heading: r.heading })),
    );
    try {
      expect(sector.counts.drawCalls).toBe(1);
      expect(sector.counts.instances).toBe(densest[1].length);
      expect(sector.counts.triangles).toBeGreaterThan(0);
    } finally {
      sector.dispose();
    }
  });
});
