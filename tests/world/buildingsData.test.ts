import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import {
  createGroundPlan, loadBuildingsData, parseBuildingsData, toModelXZ, toWorldXZ,
} from '../../src/buildings3d/data.ts';
import { splitReplacedBuildings } from '../../src/world3d/buildings.ts';
import type { BuildingData, PilotManifest } from '../../src/world3d/types.ts';

const CAMPUS = path.resolve('assets/world/campus');
const json = (file: string) => JSON.parse(fs.readFileSync(path.join(CAMPUS, file), 'utf8'));
const manifest = json('manifest.json') as PilotManifest;
const data = parseBuildingsData(raw);

const lod2 = (chunkId: string) => {
  const meta = manifest.chunks.find((c) => c.id === chunkId)!;
  return { meta, buildings: json(meta.buildings.file).buildings as BuildingData[] };
};
const changed = (edit: (copy: any) => void) => {
  const copy = structuredClone(raw) as any;
  edit(copy);
  return () => parseBuildingsData(copy);
};

describe('buildings.json', () => {
  it('lists the two pilot buildings with files that exist and distances inside the limits', () => {
    expect(data.buildings.map((b) => b.id)).toEqual(['informatik', 'nwz2']);
    const limit: Record<string, number> = { informatik: 150, nwz2: 300 };
    for (const b of data.buildings) {
      expect(b.switchDistanceM).toBeLessThanOrEqual(limit[b.id]);
      expect(b.switchDistanceMobileM).toBeLessThan(b.switchDistanceM);
      for (const file of [b.detailedGlb, b.distantGlb]) {
        expect(fs.readFileSync(path.resolve('assets/world/buildings', file)).byteLength, file).toBeGreaterThan(1_000);
      }
    }
  });

  it('hides buildings that exist in the chunk the model is mounted with', () => {
    for (const b of data.buildings) {
      const ids = lod2(b.chunk).buildings.map((x) => x.id);
      for (const id of b.hideLod2Ids) expect(ids).toContain(id);
    }
  });

  it.each([
    ['another schema', (d: any) => (d.schema = 'x')],
    ['a repeated id', (d: any) => (d.buildings[1].id = d.buildings[0].id)],
    ['a missing model', (d: any) => delete d.buildings[0].distantGlb],
    ['a bad position', (d: any) => (d.buildings[0].worldPosition = [0, 0])],
    ['no switch distance', (d: any) => (d.buildings[0].switchDistanceM = 0)],
    ['no colliders', (d: any) => (d.buildings[0].colliders.outlines = [])],
    ['an unknown ground material', (d: any) => (d.ground[0].zones[0].material = 'lava')],
  ])('refuses %s', (_name, edit) => {
    expect(changed(edit)).toThrow(/Invalid buildings file/);
  });

  it('reports a missing file', async () => {
    await expect(loadBuildingsData('x', async () => new Response(null, { status: 404 }))).rejects.toThrow('HTTP 404');
  });

  it('converts between model and world coordinates', () => {
    for (const b of data.buildings) {
      const [x, z] = toModelXZ(b, ...toWorldXZ(b, 12.5, -30));
      expect(x).toBeCloseTo(12.5, 9);
      expect(z).toBeCloseTo(-30, 9);
    }
  });
});

describe('splitting LoD2', () => {
  it('takes out the replaced building and only the stray panel of its neighbour', () => {
    const nwz = data.buildings.find((b) => b.id === 'nwz2')!;
    const { meta, buildings } = lod2(nwz.chunk);
    const { kept, replaced } = splitReplacedBuildings(
      buildings, data.buildings, [meta.worldPosition[0], meta.worldPosition[2]],
    );
    const surfaces = (list: readonly BuildingData[]) => list.reduce((n, b) => n + b.surfaces.length, 0);
    expect(kept.some((b) => b.id === nwz.hideLod2Ids[0])).toBe(false);
    const before = buildings.find((b) => b.id === 'DEBW_5221000QyPy')!;
    const after = kept.find((b) => b.id === before.id)!;
    const cut = before.surfaces.length - after.surfaces.length;
    expect(cut).toBeGreaterThan(0);
    expect(cut).toBeLessThan(before.surfaces.length * 0.2);
    // Nothing gets lost: the rest is shown until the model is ready.
    expect(surfaces(kept) + surfaces(replaced.get('nwz2')!)).toBe(surfaces(buildings));
  });
});

describe('made ground', () => {
  const plan = createGroundPlan(data.ground);
  it('knows its area and its car parks', () => {
    expect(plan.covers(-117, -150)).toBe(true);
    expect(plan.isLot(-117, -145)).toBe(true);
    expect(plan.covers(-88, -145)).toBe(true);
    expect(plan.isLot(-88, -145)).toBe(false);
    expect(plan.covers(300, 300)).toBe(false);
  });
});
