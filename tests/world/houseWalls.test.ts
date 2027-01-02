import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { execPath } from 'node:process';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  buildChunkBuildingGeometries, collectProtectedHouseWallIds, selectWallTextureKey,
} from '../../src/world3d/buildings.ts';
import { expandChunkBuildings } from '../../src/world3d/chunkBuildingsCodec.ts';
import type { BuildingReplacementRef, PilotManifest } from '../../src/world3d/types.ts';
import {
  createHouseRenderTexture, houseWallLookForId, HOUSE_RENDER_TILE_SIZE, HOUSE_WALL_LOOK,
  makeHouseRenderPixels, selectHouseWallLook,
} from '../../src/world3d/houseWalls.ts';
import { texturesManifest } from './fixtures.ts';

const worldDir = 'assets/world/campus/';
const manifest = JSON.parse(fs.readFileSync(worldDir + 'manifest.json', 'utf8')) as PilotManifest;
const detailed = JSON.parse(fs.readFileSync('assets/world/buildings/buildings.json', 'utf8')).buildings as BuildingReplacementRef[];

describe('generic housing wall looks', () => {
  it('pins ID selection across repeat calls, reordering and all three reachable outcomes', () => {
    const ids = ['DEBW_5221000Qybq', 'DEBW_5221000QyrV', 'DEBW_5221000Qtxf'];
    expect(ids.map(houseWallLookForId)).toEqual([0, 1, 2]);
    for (let i=0;i<100;i++) expect([...ids].reverse().map(houseWallLookForId)).toEqual([2, 1, 0]);
  });

  it('uses the original batch and never changes other types, custom models or overrides', () => {
    const b = { id: 'DEBW_5221000QyrV', function: '31001_1010', measuredHeight: 8 };
    expect(selectWallTextureKey(b, texturesManifest)).toBe('punched_brick');
    expect(selectHouseWallLook(b, 'punched_brick', texturesManifest)).toBe(HOUSE_WALL_LOOK.offwhite);
    for (const fn of ['31001_3023','31001_2071',null,'unknown']) {
      expect(selectHouseWallLook({...b,function:fn}, 'punched_brick', texturesManifest)).toBe(HOUSE_WALL_LOOK.brick);
    }
    expect(selectHouseWallLook(b, 'facade_tiles', texturesManifest)).toBe(0);
    const override = {...texturesManifest,rules:{...texturesManifest.rules,landmarkOverrides:{[b.id]:'punched_brick'}}};
    expect(selectHouseWallLook(b, 'punched_brick', override)).toBe(0);
    const replacement = {
      id:'replacement', hideLod2Ids:['hidden'], trim:[{lod2Id:b.id,boxMin:[0,0,0],boxMax:[1,1,1]}],
      worldPosition:[0,0,0],rotationYRad:0,detailedGlb:'a',distantGlb:'b',switchDistanceM:1,
    } as BuildingReplacementRef;
    const ids = collectProtectedHouseWallIds([replacement]);
    expect([...ids]).toEqual(['hidden',b.id]);
    expect(selectHouseWallLook(b, 'punched_brick', texturesManifest, ids)).toBe(0);
  });

  it('meets the 60/25/15 share in all 807 actual generic houses after the 10A custom replacement, excludes custom/non-housing and varies named streets', () => {
    // The independently audited pre-trial inventory was 808 generic houses.
    // Exactly one previously offwhite residential LoD2 host is now a custom model.
    const hostId = 'DEBW_5221000Qxla';
    const replacement = detailed.find(b => b.id === 'allmandring-10a');
    expect(replacement?.hideLod2Ids).toEqual([hostId]);
    const chunk = manifest.chunks.find(c => c.id === 'c_2029_21596')!;
    const payload = expandChunkBuildings(JSON.parse(fs.readFileSync(worldDir + chunk.buildings.file, 'utf8')));
    const host = payload.buildings.find(b => b.id === hostId)!;
    expect(host.function).toBe('31001_1010');
    expect(selectWallTextureKey(host, texturesManifest)).toBe('punched_brick');
    expect(selectHouseWallLook(host, 'punched_brick', texturesManifest)).toBe(HOUSE_WALL_LOOK.offwhite);
    const protectedIds = collectProtectedHouseWallIds(detailed, manifest.replacements, chunk.replacements, payload.replacements);
    expect(protectedIds.has(hostId)).toBe(true);
    expect(selectHouseWallLook(host, 'punched_brick', texturesManifest, protectedIds)).toBe(HOUSE_WALL_LOOK.brick);
    const run = spawnSync(execPath, ['scripts/world/check-house-walls.mjs'], {encoding:'utf8'});
    expect(run.status).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result.totalGenericHouses).toBe(808 - 1);
    expect(result.looks).toEqual({punched_brick:124,offwhite:485 - 1,beige:199});
    expect(result.otherCount).toBeGreaterThan(0);
    expect(result.protectedCount).toBeGreaterThan(0);
    expect(result.uniformGroups).toEqual([]);
    expect(result.addressGroupsWith3Plus).toBeGreaterThanOrEqual(40);
    expect(result.sameNearest).toBeLessThan(result.nearestCount);
    [15,60,25].forEach((goal,i)=>expect(Math.abs(result.sharesPercent[i]-goal)).toBeLessThanOrEqual(5));
  }, 15_000);

  for (const chunkId of ['c_2027_21593','c_2032_21596','c_2029_21597']) {
    it(`keeps roof and every existing batch vertex/triangle/UV/tint unchanged: ${chunkId}`,()=>{
      const chunk = manifest.chunks.find(c=>c.id===chunkId)!;
      const payload = expandChunkBuildings(JSON.parse(fs.readFileSync(worldDir+chunk.buildings.file,'utf8')));
      const opts = {
        buildings: payload.buildings, roofBoundsLocal: chunk.roofTexture.boundsLocal,
        texturesManifest, passThroughSpecs:[], loopLocal: [], sampleTerrainLocalY:()=>0,
        protectedHouseWallIds: collectProtectedHouseWallIds(detailed,manifest.replacements,chunk.replacements,payload.replacements),
      };
      // Disabling only the new class decision is equivalent to old map usage;
      // compare exact geometry arrays for the same underlying source.
      const old = buildChunkBuildingGeometries({...opts,protectedHouseWallIds:new Set(payload.buildings.map(b=>b.id))});
      const next = buildChunkBuildingGeometries(opts);
      const comparable = ['position','normal','uv','color'];
      const equalGeometry = (a:THREE.BufferGeometry,b:THREE.BufferGeometry) => {
        for(const n of comparable) expect(a.getAttribute(n)?.array).toEqual(b.getAttribute(n)?.array);
        expect(a.index?.array).toEqual(b.index?.array);
      };
      try {
        expect([...next.wallGeometries.keys()]).toEqual([...old.wallGeometries.keys()]);
        equalGeometry(next.roofGeometry!,old.roofGeometry!);
        for(const [key,geo] of next.wallGeometries){
          const a=old.wallGeometries.get(key)!;equalGeometry(geo,a);
          if(key==='punched_brick'){
            const values=geo.getAttribute('houseWallLook');
            expect(values.array).toBeInstanceOf(Uint8Array);
            expect(values.count).toBe(geo.getAttribute('position').count);
            expect(new Set(values.array)).toEqual(new Set([0,1,2]));
            expect([...a.getAttribute('houseWallLook').array].every(v=>v===0)).toBe(true);
            // No mixed interpolants across faces; each original triangle has one constant look.
            const ids=geo.index!.array;for(let i=0;i<ids.length;i+=3) {
              if(values.getX(ids[i])!==values.getX(ids[i+1])||values.getX(ids[i])!==values.getX(ids[i+2]))throw Error('look differs within triangle');
            }
          }else expect(geo.getAttribute('houseWallLook')).toBeUndefined();
        }
      }finally{
        for(const built of [old,next]){built.roofGeometry?.dispose();for(const geo of built.wallGeometries.values())geo.dispose();}
      }
    });
  }

  it('generates deterministic opaque, repeatable plaster/window pixels and mipmap texture with broad dark windows',()=>{
    const pixels = makeHouseRenderPixels(), size = HOUSE_RENDER_TILE_SIZE;
    expect(pixels.length).toBe(size*size*4);
    expect(pixels).toEqual(makeHouseRenderPixels());
    const pixel=(x:number,y:number)=>[...pixels.slice(4*(y*size+x),4*(y*size+x)+4)];
    expect(pixel(5,5)[3]).toBe(255); // tint mask, not alpha blending
    expect(pixel(49,60)[3]).toBe(0);
    expect(pixel(49,60)[0]).toBeLessThan(pixel(5,5)[0]*.4);
    const tex=createHouseRenderTexture(2);
    try{
      expect(tex.wrapS).toBe(THREE.RepeatWrapping);
      expect(tex.wrapT).toBe(THREE.RepeatWrapping);
      expect(tex.generateMipmaps).toBe(true);
      expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(tex.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(tex.image.width*tex.image.height*4).toBe(65536);
      // A pane occupies 44% of the 3.17 m repeat horizontally (~1.39 m).
      // At 80m and a 720px/68deg camera that projects to >9 px.
      const paneWidth=19/6*.44;
      for(const distance of [20,80])expect(paneWidth*720/(2*distance*Math.tan(68*Math.PI/360))).toBeGreaterThan(9);
    }finally{tex.dispose();}
  });
});
