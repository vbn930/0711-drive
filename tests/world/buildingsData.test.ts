import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import raw from '../../assets/world/buildings/buildings.json';
import expectedRaw from './building-acceptance-expectations.json';
import {
  createGroundPlan, loadBuildingsData, parseBuildingsData, toModelXZ, toWorldXZ,
} from '../../src/buildings3d/data.ts';
import { splitReplacedBuildings } from '../../src/world3d/buildings.ts';
import { parseChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';
import type { BuildingData, PilotManifest } from '../../src/world3d/types.ts';

const CAMPUS = path.resolve('assets/world/campus');
const json = (file: string) => JSON.parse(fs.readFileSync(path.join(CAMPUS, file), 'utf8'));
const manifest = json('manifest.json') as PilotManifest;
const data = parseBuildingsData(raw);

const lod2 = (chunkId: string) => {
  const meta = manifest.chunks.find((c) => c.id === chunkId)!;
  return { meta, buildings: parseChunkBuildings(fs.readFileSync(path.join(CAMPUS, meta.buildings.file), 'utf8')).buildings as BuildingData[] };
};
const changed = (edit: (copy: any) => void) => {
  const copy = structuredClone(raw) as any;
  edit(copy);
  return () => parseBuildingsData(copy);
};

describe('buildings.json', () => {
  it('lists the hand-made buildings with files that exist and distances inside the limits', () => {
    expect(data.buildings.map((b) => b.id)).toEqual(expect.arrayContaining(['informatik', 'nwz2', 'mensa', 'eti']));
    // Every building has exactly one entry in the shared expectations.
    const expected = expectedRaw as Record<string, { maxSwitchDistanceM?: number }>;
    expect(data.buildings.map((b) => b.id).sort()).toEqual(Object.keys(expected).sort());
    // A new building may be near at up to 200 m. Only the first two carry the limit they were accepted with.
    expect(Object.keys(expected).filter((id) => expected[id].maxSwitchDistanceM !== undefined).sort()).toEqual(['informatik', 'nwz2']);
    expect([expected.informatik.maxSwitchDistanceM, expected.nwz2.maxSwitchDistanceM]).toEqual([150, 300]);
    for (const b of data.buildings) {
      expect(b.switchDistanceM, b.id).toBeLessThanOrEqual(expected[b.id].maxSwitchDistanceM ?? 200);
      expect(b.switchDistanceMobileM).toBeLessThan(b.switchDistanceM);
      for (const file of [b.detailedGlb, b.distantGlb]) {
        expect(fs.readFileSync(path.resolve('assets/world/buildings', file)).byteLength, file).toBeGreaterThan(1_000);
      }
    }
  });

  it('uses intact UTF-8 licence attribution text on the file and every building', () => {
    for (const text of [data.attribution, ...data.buildings.map((b) => b.attribution ?? '')]) {
      expect(text).toContain('Datenquelle: LGL, www.lgl-bw.de, dl-de/by-2-0 (Daten verändert)');
      expect(text).not.toMatch(/ver\?ndert|\uFFFD/);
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
    ['no name for the credits', (d: any) => delete d.buildings[0].creditName],
    ['a bad budget spot', (d: any) => (d.buildings[0].budgetSpots = [{ name: 'x', x: 1, z: 2 }])],
    ['a bad start flag', (d: any) => (d.buildings[0].fetchAfterStart = 'yes')],
    ['a malformed 3D surface', (d: any) => (d.buildings[0].colliders.surfaces = [[[0,0],[1,1,1],[2,2,2]]])],
    ['a degenerate 3D surface', (d: any) => (d.buildings[0].colliders.surfaces = [[[0,0,0],[1,1,1],[2,2,2]]])],
    ['a reversed solid volume', (d: any) => (d.buildings[0].colliders.volumes = [{outline:[[0,0],[1,0],[1,1]],minY:3,maxY:2}])],
    ['a bad far collision policy', (d: any) => (d.buildings[0].farCollisionSafe = 'yes')],
    ['empty hide ids', (d: any) => (d.buildings[0].hideLod2Ids = [])],
    ['duplicate hide owner', (d: any) => d.buildings[1].hideLod2Ids.push(d.buildings[0].hideLod2Ids[0])],
    ['duplicate local hide id', (d: any) => d.buildings[0].hideLod2Ids.push(d.buildings[0].hideLod2Ids[0])],
    ['zero mobile switch distance', (d: any) => (d.buildings[0].switchDistanceMobileM = 0)],
    ['coincident ring', (d: any) => (d.buildings[0].colliders.outlines = [[[0,0],[0,0],[0,0]]])],
    ['collinear ring', (d: any) => (d.buildings[0].colliders.outlines = [[[0,0],[1,1],[2,2]]])],
    ['array-like collider object', (d: any) => (d.buildings[0].colliders.outlines = {length: 1})],
    ['missing circle array', (d: any) => delete d.buildings[0].colliders.circles],
    ['duplicate budget spot', (d: any) => {d.buildings[0].budgetSpots = [{name:'same',x:1,z:2,heading:0}];d.buildings[1].budgetSpots = [{name:'same',x:2,z:3,heading:0}];}],
    ['non-array budget spots', (d: any) => (d.buildings[0].budgetSpots = {})],
    ['no colliders', (d: any) => (d.buildings[0].colliders.outlines = [])],
    ['an unknown ground material', (d: any) => (d.ground[0].zones[0].material = 'lava')],
    ['a degenerate courtyard hole', (d: any) => (d.buildings[0].colliders.holes = [[[0,0],[0,0],[0,0]]])],
    ['non-array courtyard holes', (d: any) => (d.buildings[0].colliders.holes = {})],
  ])('refuses %s', (_name, edit) => {
    expect(changed(edit)).toThrow(/Invalid buildings file/);
  });

  it('matches generated collider source, including all outlines and circles', () => {
    for (const b of raw.buildings) {
      if ('colliderSource' in b && typeof b.colliderSource === 'string') {
        expect(b.colliders, b.id).toEqual(JSON.parse(fs.readFileSync(path.resolve(b.colliderSource), 'utf8')).ground);
      }
    }
  });

  it.each(['iwz1', 'iwz2'])('uses the generated %s placement and colliders', (id) => {
    const proposal = JSON.parse(fs.readFileSync(path.resolve('experiments', 'v04-' + id, 'colliders.json'), 'utf8'));
    const entry = data.buildings.find((b) => b.id === id)!;
    expect(entry.worldPosition).toEqual(proposal.origin);
    expect(entry.rotationYRad).toBeCloseTo(proposal.rotationDeg * Math.PI / 180, 10);
    expect(entry.hideLod2Ids).toEqual(proposal.lod2Ids);
    expect(entry.colliders).toEqual(proposal.colliders);
  });

  it('reports a missing file', async () => {
    await expect(loadBuildingsData('x', async () => new Response(null, { status: 404 }))).rejects.toThrow('HTTP 404');
  });

  it('replaces the whole Mensa and only the Mensa', () => {
    expect(data.buildings.find((b) => b.id === 'mensa')!.hideLod2Ids).toEqual(['DEBW_5221000Qycz']);
  });

  it('replaces only the ETI I/II body and leaves the separate lecture halls QyG2', () => {
    const eti = data.buildings.find((b) => b.id === 'eti')!;
    expect(eti.chunk).toBe('c_2030_21597');
    expect(eti.hideLod2Ids).toEqual(['DEBW_5221000Qxmf']);
    expect(data.buildings.flatMap((b) => b.hideLod2Ids)).not.toContain('DEBW_5221000QyG2');
  });

  it('keeps clean UTF-8 Daten verändert in every attribution string', () => {
    for (const b of data.buildings) {
      expect(b.attribution, b.id).toContain('Daten verändert');
      expect(b.attribution, b.id).not.toMatch(/ver\?ndert|ver\uFFFDndert/);
    }
    expect(data.attribution).toContain('Daten verändert');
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
      buildings, [nwz], [meta.worldPosition[0], meta.worldPosition[2]],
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

  it.each(data.buildings.filter((b) => !b.trim?.length))('takes out the LoD2 of $id and nothing else of its chunk', (entry) => {
    const { meta, buildings } = lod2(entry.chunk);
    const { kept, replaced } = splitReplacedBuildings(
      buildings, [entry], [meta.worldPosition[0], meta.worldPosition[2]],
    );
    const old = buildings.filter((b) => entry.hideLod2Ids.includes(b.id));
    expect(old).toHaveLength(entry.hideLod2Ids.length);
    const count = (list: readonly BuildingData[]) => list.map((b) => [b.id, b.surfaces.length]);
    expect(count(replaced.get(entry.id)!)).toEqual(count(old));
    // Other models may share the chunk; everything they do not replace stays.
    const others = entry.hideLod2Ids;
    expect(count(kept)).toEqual(count(buildings.filter((b) => !others.includes(b.id))));
  });
  it('conserves all source surfaces while replacing multiple owners in the same chunk', () => {
    for (const id of new Set(data.buildings.map(b=>b.chunk))) {
      const {meta,buildings}=lod2(id);
      const entries=data.buildings.filter(b=>b.chunk===id);
      const {kept,replaced}=splitReplacedBuildings(buildings,entries,[meta.worldPosition[0],meta.worldPosition[2]]);
      const total=(xs:readonly BuildingData[])=>xs.reduce((n,b)=>n+b.surfaces.length,0);
      expect(total(kept)+[...replaced.values()].reduce((n,xs)=>n+total(xs),0)).toBe(total(buildings));
      for(const entry of entries){
        for(const target of entry.hideLod2Ids) {
          expect(kept.some(b=>b.id===target),target).toBe(false);
          expect(replaced.get(entry.id)?.some(b=>b.id===target),target).toBe(true);
        }
      }
    }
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
