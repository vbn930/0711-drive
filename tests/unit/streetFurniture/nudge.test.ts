import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain Node ESM generator module
import { buildStreetFurnitureAsset, furnitureConflict, furniturePlacementRefusal, loadStreetFurnitureWorld } from '../../../scripts/build-street-furniture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

describe('street furniture lane nudging', () => {
  it('separates two distinct OSM nodes sharing one road projection without a collision (2c23229 regression)', () => {
    const BufferCtor = (globalThis as unknown as { Buffer: { from(s: string, enc: string): Uint8Array } }).Buffer;
    const xml = BufferCtor.from(
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<osm version="0.6">\n' +
      '  <node id="10183430201" lat="48.7468727" lon="9.1124629"><tag k="highway" v="street_lamp"/></node>\n' +
      '  <node id="13444816384" lat="48.7468637" lon="9.1124799"><tag k="amenity" v="waste_basket"/></node>\n' +
      '</osm>\n',
      'utf8',
    );
    const { asset } = buildStreetFurnitureAsset({
      xml,
      sourceJson: { license: 'ODbL 1.0' },
      manifest: read('assets/world/campus/manifest.json'),
      roadsAsset: read('assets/world/roads.json'),
      collidersAsset: read('assets/world/colliders.json'),
      stationAsset: read('assets/world/station/station.json'),
      buildingsAsset: read('assets/world/buildings/buildings.json'),
      overrides: null,
      sourceFixes: null,
    });
    const rows = (Object.values(asset.zones) as Array<Array<Record<string, any>>>)
      .flat()
      .filter((row) => row.osmNodeId === '10183430201' || row.osmNodeId === '13444816384');
    expect(rows).toHaveLength(2);
    const lamp = rows.find((row) => row.kind === 'roadLamp')!;
    const bin = rows.find((row) => row.kind === 'bin')!;
    expect(lamp.movedM).toBeGreaterThan(0);
    expect(bin.movedM).toBeGreaterThan(0);
    expect(Math.hypot(lamp.x - bin.x, lamp.z - bin.z)).toBeGreaterThan(0.3);
    expect(furnitureConflict(bin, [lamp])).toBeNull();
    const world = loadStreetFurnitureWorld(ROOT);
    for (const row of rows) {
      expect(furniturePlacementRefusal(world, row.kind, row.x, row.z)).toBeNull();
    }
  });
});
