import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { execPath } from 'node:process';
import { describe,expect,it } from 'vitest';
import type { HeightSampler } from '../../../src/contracts/world.ts';
import { createCollisionWorld } from '../../../src/physics/collisionWorld.ts';
import { getSharedStreetFurnitureGeometry } from '../../../src/streetFurniture/index.ts';
import { createStreetFurnitureLayerFromAsset,parseStreetFurnitureAsset } from '../../../src/streetFurniture/layer.ts';
import { SCULPTURE_PLACEMENTS, withSculpturePlacements, sculptureWorldRing } from '../../../src/sculptures/placements.ts';

const source=parseStreetFurnitureAsset(JSON.parse(fs.readFileSync('assets/world/street-furniture.json','utf8')));
const asset=withSculpturePlacements(source);
const heights:HeightSampler={sample:()=>({terrainY:0,driveY:0,normal:[0,1,0],grade:0,kind:"terrain",chunkId:"fake"}),heightAt:()=>0,contains:()=>true};
const count=(kind:typeof SCULPTURE_PLACEMENTS[number]['kind'],lod:'near'|'far')=>getSharedStreetFurnitureGeometry(kind,lod).getAttribute('position').count/3;

describe('campus sculptures runtime integration',()=>{
  it('pins exactly four verified placements while withholding Bandtäle',()=>{
    expect(SCULPTURE_PLACEMENTS).toHaveLength(4);
    expect(new Set(SCULPTURE_PLACEMENTS.map(p=>p.osmNodeId)).size).toBe(4);
    expect(Object.values(asset.zones).flat().length-Object.values(source.zones).flat().length).toBe(4);
    expect(withSculpturePlacements(asset)).toEqual(asset);
    expect(Object.values(asset.zones).flat().some(p=>p.kind==='sculptureBalance')).toBe(false);
  });
  it('checks pinned paths, buildings, station, furniture, tree trunks, tile and terrain',()=>{
    const run=spawnSync(execPath,['scripts/world/check-sculptures.mjs'],{encoding:'utf8'});
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const result=JSON.parse(run.stdout);
    expect(result).toHaveLength(4);
    for(const r of result)expect(Math.min(...Object.values(r.bins).map((b:any)=>b[0]??Infinity))).toBeGreaterThanOrEqual(.5);
  });
  for(const profile of ['desktop','mobile'] as const) {
    it(`registers base collision independently of residency (${profile})`,()=>{
      const bundle=createStreetFurnitureLayerFromAsset(asset,heights,profile);
      try {
        expect(bundle.layer.staticFootprints).toHaveLength(4);
        expect(bundle.layer.staticColliders).toHaveLength(28);
        const world=createCollisionWorld(heights);
        world.add(bundle.layer.staticColliders!);
        world.addFootprints(bundle.layer.staticFootprints!);
        for(const p of SCULPTURE_PLACEMENTS){
          expect(world.isClear(p.x,p.z,.25)).toBe(false);
          const ring=sculptureWorldRing(p);
          const edge=ring[0], dx=edge[0]-p.x,dz=edge[1]-p.z;
          const norm=Math.hypot(dx,dz),nx=dx/norm,nz=dz/norm;
          const x=edge[0]+nx*2,z=edge[1]+nz*2;
          expect(world.isClear(x,z,.25)).toBe(true);
          expect(world.resolveCircle(x,z,p.x,p.z,.25)).not.toBeNull();
        }
      } finally {bundle.dispose();}
    });
    it(`uses the existing batched shader and bounds near/far draw/triangles (${profile})`,()=>{
      const before=createStreetFurnitureLayerFromAsset(source,heights,profile);
      const after=createStreetFurnitureLayerFromAsset(asset,heights,profile);
      try {
        const ids=[...new Set(SCULPTURE_PLACEMENTS.map(p=>p.chunkId))];
        for(const id of ids){
          const chunk={id,originX:0,originZ:0,size:250,stride:1 as const};
          expect(before.layer.mount(chunk)).not.toBeNull();
          expect(after.layer.mount(chunk)).not.toBeNull();
        }
        let maxTriangles=0,maxDraws=0;
        for(const p of SCULPTURE_PLACEMENTS){
          for(const [x,z] of [[p.x,p.z],[p.x+92,p.z],[p.x-92,p.z],[p.x,p.z-500]]){
            before.update(x,z);after.update(x,z);
            const a=after.stats(),b=before.stats(),delta=a.visibleTriangles-b.visibleTriangles,draws=a.visibleDrawCalls-b.visibleDrawCalls;
            expect(delta).toBeGreaterThanOrEqual(0);
            expect(delta).toBeLessThanOrEqual(476);
            expect(draws).toBeGreaterThanOrEqual(0);
            expect(draws).toBeLessThanOrEqual(ids.length);
            maxTriangles=Math.max(maxTriangles,delta);maxDraws=Math.max(maxDraws,draws);
          }
          before.update(p.x,p.z);after.update(p.x,p.z);
          expect(after.stats().visibleTriangles-before.stats().visibleTriangles).toBeGreaterThanOrEqual(count(p.kind,'near'));
        }
        expect(maxTriangles).toBeGreaterThan(0);
        console.log(`sculptures ${profile}: measured max extra triangles=${maxTriangles}, visible draws=${maxDraws}`);
        for(const p of SCULPTURE_PLACEMENTS){
          const only={...asset,zones:{[p.chunkId]:[p]}};
          const lod=createStreetFurnitureLayerFromAsset(only,heights,profile);
          try{
            lod.layer.mount({id:p.chunkId,originX:0,originZ:0,size:250,stride:1});
            lod.update(p.x,p.z);
            expect(lod.stats().visibleTriangles).toBe(count(p.kind,'near'));
            lod.update(p.x+92,p.z);
            expect(lod.stats().visibleTriangles).toBe(count(p.kind,'far'));
            expect(lod.stats().visibleDrawCalls).toBe(1);
            lod.update(p.x+500,p.z);
            expect(lod.stats().visibleDrawCalls).toBe(0);
          }finally{lod.dispose();}
        }
      } finally {before.dispose();after.dispose();}
    });
  }
});
