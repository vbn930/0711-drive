import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// @ts-expect-error node:crypto has no local type shim in this suite
import {createHash} from 'node:crypto';
import {spawnSync as nodeSpawnSync} from 'node:child_process';
const process = (globalThis as unknown as {process:{pid:number;platform:string;execPath:string}}).process;
const hostname = (os as unknown as {hostname():string}).hostname;
const spawnSync = nodeSpawnSync as unknown as (file:string,args:string[],options?:{cwd?:string;encoding:'utf8'})=>{pid:number;status:number|null;stdout:string;stderr:string};
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {heights} from '../integration/realWorld.ts';
import {parseChunkBuildings} from '../../src/world3d/chunkBuildingsCodec.ts';
// @ts-expect-error CLI and Vite plugin are plain ESM, not browser code.
import {loadState,effectiveAssetBytes,setOverride,resetOverride,unlockStale} from '../../scripts/world-placement/overrides.mjs';
// @ts-expect-error plain Node ESM
import {affectedTests} from '../../scripts/world-placement/affected.mjs';
// @ts-expect-error plain Node ESM
import {checkPlacement,buildingPoseRefusal} from '../../scripts/world-placement/check.mjs';
// @ts-expect-error plain Node ESM
import {verifyPublicDist} from '../../scripts/world-placement/verify-dist.mjs';
// @ts-expect-error plain Node ESM
import {applyFurnitureOverrides,buildStreetFurnitureAsset,furnitureConflict,furniturePieceId,furniturePlacementRefusal,loadStreetFurnitureWorld,round2,serializeAsset} from '../../scripts/build-street-furniture.mjs';
// @ts-expect-error plain Node ESM
import {lowestOverhead} from '../../scripts/street-furniture-overhead.mjs';
type LocalFs={
  mkdtempSync(prefix:string):string; mkdirSync(p:string,options:{recursive:boolean}):void;
  cpSync(src:string,dst:string,options:{recursive:boolean}):void;
  readFileSync(p:string):Uint8Array;writeFileSync(p:string,data:Uint8Array|string):void;
  existsSync(p:string):boolean;rmSync(p:string,options:{recursive?:boolean;force:boolean}):void;
  symlinkSync(source:string,destination:string):void;
};
const disk=fs as unknown as LocalFs;
const project=path.resolve('.');
const store='data/world-placement-overrides.json';
const B='assets/world/buildings/buildings.json',S='assets/world/signs/signs.json',F='assets/world/street-furniture.json';
const read=(root:string,rel:string)=>disk.readFileSync(path.resolve(root,rel));
const write=(root:string,rel:string,v:string|Uint8Array)=>disk.writeFileSync(path.resolve(root,rel),v);
const json=(root:string,rel:string)=>JSON.parse(new TextDecoder().decode(read(root,rel)));
const effectiveFurniture=(root:string)=>JSON.parse(new TextDecoder().decode(effectiveAssetBytes(root,'furniture')));
const rowsOf=(asset:{zones:Record<string,Array<Record<string,any>>>})=>Object.values(asset.zones).flat();
function copyProjectFile(root:string,rel:string){
  const src=path.resolve(project,rel),dst=path.resolve(root,rel);
  disk.mkdirSync(path.dirname(dst),{recursive:true});
  disk.cpSync(src,dst,{recursive:false});
}
function copyScripts(root:string){
  disk.mkdirSync(path.resolve(root,'scripts'),{recursive:true});
  disk.cpSync(path.resolve(project,'scripts/world-placement'),path.resolve(root,'scripts/world-placement'),{recursive:true});
  for(const rel of [
    'scripts/build-street-furniture.mjs','scripts/build-roads.mjs','scripts/signs/solve.mjs','scripts/signs/obstacles.mjs','scripts/signs/clearance.mjs','scripts/world/game-terrain.mjs','scripts/world/source-terrain.mjs','scripts/world/osm-cache.mjs',
    'scripts/street-furniture-known-contacts.mjs','scripts/street-furniture-overhead.mjs',
    'tools/building-kit/lib/glb.mjs','tools/building-kit/lib/geometry.mjs','tools/building-kit/lib/scene.mjs','tools/building-kit/lib/config.mjs','tools/building-kit/lib/lod2.mjs','tools/building-kit/lib/views.js',
    'src/world3d/buildings.ts','src/world3d/houseWalls.ts','src/world3d/chunkBuildingsCodec.ts','src/world3d/types.ts','src/world3d/heightsCodec.ts','src/buildings3d/data.ts','src/contracts/drive.ts','src/contracts/world.ts','src/world/worldBounds.ts','data/world-bounds.json',
  ])copyProjectFile(root,rel);
}
function copyBuildingKit(root:string,ids:string[]=['arena2036','library','informatik']) {
  for(const id of ids)copyProjectFile(root,`tools/building-kit/buildings/${id}.json`);
}
function toWorldXZ(b:Record<string,any>,x:number,z:number):[number,number] {
  const c=Math.cos(b.rotationYRad),s=Math.sin(b.rotationYRad);
  return [b.worldPosition[0]+x*c+z*s,b.worldPosition[2]-x*s+z*c];
}
function insideRing(ring:number[][],x:number,z:number) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if((zi>z)!==(zj>z)&&x<xi+(xj-xi)*(z-zi)/(zj-zi))inside=!inside;
  }
  return inside;
}
function safeMove(world:{heightAt:(x:number,z:number)=>number|null},row:Record<string,any>,kind:string,others:Array<Record<string,any>>=[]){
  const dirs=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
  const id=furniturePieceId(row);
  for(const d of [0.5,1,2,3,5,8,12,20]){
    for(const [ux,uz] of dirs){
      const x=Math.round((row.x+ux*d)*100)/100,z=Math.round((row.z+uz*d)*100)/100;
      if(x===row.x&&z===row.z)continue;
      if(furniturePlacementRefusal(world,kind,x,z)!==null)continue;
      if(furnitureConflict({...row,id,x,z},others)!==null)continue;
      return [x,z];
    }
  }
  throw new Error('no safe move found');
}
let temp:string;
beforeEach(()=>{
  // Test writes in a disposable tree, never the developer's overrides or asset directory.
  temp=disk.mkdtempSync(path.resolve(project,'world-placement-test-'));
  disk.mkdirSync(path.resolve(temp,'data'),{recursive:true});
  disk.mkdirSync(path.resolve(temp,'assets'),{recursive:true});
  disk.cpSync(path.resolve(project,'assets/world'),path.resolve(temp,'assets/world'),{recursive:true});
  copyProjectFile(temp,'data/world-placement-known-contacts.json');
  disk.mkdirSync(path.resolve(temp,'src/data'),{recursive:true});
  disk.cpSync(path.resolve(project,'src/data/campus-map.json'),path.resolve(temp,'src/data/campus-map.json'),{recursive:false});
});
afterEach(()=>disk.rmSync(temp,{recursive:true,force:true}));

describe('world placement overrides in isolated tree',()=>{
  it('no override => byte-exact originals and no-op does not create a store',()=>{
    const s=loadState(temp);
    expect(effectiveAssetBytes(temp,'building')).toEqual(read(temp,B));
    expect(effectiveAssetBytes(temp,'sign')).toEqual(read(temp,S));
    const b=s.buildings[0];
    expect(setOverride(temp,'building',b.id,{worldPosition:b.worldPosition},'no change').changed).toBe(false);
    expect(resetOverride(temp,'building',b.id).changed).toBe(false);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
  }, 30_000); // Copies the isolated asset tree before checking bytes; can exceed 5 s on a busy PC.
  it('sets only one building/sign record, preserves source/disjoint record bytes, no-op store, and reset',()=>{
    const state=loadState(temp), b=state.buildings[0], s=state.signs.find((r:{mount:string})=>r.mount==='posts');
    const beforeB=read(temp,B),beforeS=read(temp,S);
    const distance=b.switchDistanceM-1;
    expect(setOverride(temp,'building',b.id,{switchDistanceM:distance},'switch adjustment').changed).toBe(true);
    expect(setOverride(temp,'sign',s.id,{yaw:s.yaw+0.01},'sign face adjustment').changed).toBe(true);
    const applied=loadState(temp);
    expect(applied.buildings[0].switchDistanceM).toEqual(distance);
    expect(applied.buildings[0].worldPosition).toEqual(b.worldPosition);
    expect(applied.buildings[0].colliders).toEqual(b.colliders);
    expect(applied.signs.find((r:{id:string})=>r.id===s.id).yaw).toBeCloseTo(s.yaw+0.01);
    expect(read(temp,B)).toEqual(beforeB);expect(read(temp,S)).toEqual(beforeS);
    const effective=JSON.parse(new TextDecoder().decode(effectiveAssetBytes(temp,'sign')));
    expect(effective.signs.filter((r:{id:string})=>r.id!==s.id)).toEqual(state.originalSigns.filter((r:{id:string})=>r.id!==s.id));
    const other=state.signs.find((r:{id:string})=>r.id!==s.id);
    expect(new TextDecoder().decode(effectiveAssetBytes(temp,'sign'))).toContain(JSON.stringify(other));
    expect(new TextDecoder().decode(effectiveAssetBytes(temp,'sign'))).not.toContain('sign face adjustment');
    const privateBytes=read(temp,store);
    expect(setOverride(temp,'sign',s.id,{yaw:s.yaw+0.01},'new reason only').changed).toBe(false);
    expect(read(temp,store)).toEqual(privateBytes);
    expect(resetOverride(temp,'building',b.id).changed).toBe(true);
    expect(resetOverride(temp,'sign',s.id).changed).toBe(true);
    expect(effectiveAssetBytes(temp,'building')).toEqual(beforeB);
    expect(effectiveAssetBytes(temp,'sign')).toEqual(beforeS);
  }, 30_000); // Copies and rewrites the isolated asset tree; takes about 1.5 s alone and can exceed 5 s on a busy PC.
  it('refuses traversal, unsupported names/fields, nonfinite/inconsistent values, newline reason, and symlink',()=>{
    const state=loadState(temp),b=state.buildings[0],s=state.signs.find((r:{mount:string})=>r.mount==='posts');
    for(const bad of [
      ()=>setOverride(temp,'../building',b.id,{x:1},'x'),
      ()=>setOverride(temp,'building','../../x',{x:1},'x'),
      ()=>setOverride(temp,'building','unknown-building',{x:1},'x'),
      ()=>setOverride(temp,'building',b.id,{detailedGlb:'../../file'},'x'),
      ()=>setOverride(temp,'building',b.id,{worldPosition:[NaN,0,0]},'x'),
      ()=>setOverride(temp,'building',b.id,{x:100000},'x'),
      ()=>setOverride(temp,'building',b.id,{switchDistanceMobileM:999},'x'),
      ()=>setOverride(temp,'sign',s.id,{elevation:4},'x'),
      ()=>setOverride(temp,'sign',s.id,{yaw:0},'bad\nreason'),
    ])expect(bad).toThrow();
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,'data/canary','do not touch');
    let linked=false;try{disk.symlinkSync(path.resolve(temp,'data/canary'),path.resolve(temp,store));linked=true;}catch(error){if(process.platform!=='win32'||(error as {code?:string}).code!=='EPERM')throw error;console.warn('symlink rejection not checked: Windows process has no symlink privilege');}
    if(linked)expect(()=>setOverride(temp,'sign',s.id,{yaw:0},'x')).toThrow(/unsafe path/);
    expect(new TextDecoder().decode(read(temp,'data/canary'))).toBe('do not touch');
  });
  it('does not silently overwrite a concurrent writer',()=>{
    const b=loadState(temp).buildings[0];
    write(temp,store+'.lock',JSON.stringify({pid:process.pid,host:hostname(),token:'test-live'}));
    expect(()=>setOverride(temp,'building',b.id,{switchDistanceM:b.switchDistanceM-1},'x')).toThrow(/lock/);
    expect(()=>unlockStale(temp)).toThrow(/still alive/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
  });
  it('recovers only a proven-dead local writer lock; refuses building transforms and preserves 3D geometry',()=>{
    const b=loadState(temp).buildings.find((r:{id:string})=>r.id==='mensa');
    const child=spawnSync(process.execPath,['-e','']);
    expect(child.status).toBe(0);expect(child.pid).toBeGreaterThan(0);
    write(temp,store+'.lock',JSON.stringify({pid:child.pid,host:hostname(),token:'test-dead'}));
    expect(unlockStale(temp).changed).toBe(true);
    expect(()=>setOverride(temp,'building',b.id,{x:b.worldPosition[0]+.1},'move')).toThrow(/migration/);
    expect(()=>setOverride(temp,'building',b.id,{rotationYRad:b.rotationYRad+.01},'turn')).toThrow(/migration/);
    expect(setOverride(temp,'building',b.id,{switchDistanceM:b.switchDistanceM-1},'switch').changed).toBe(true);
    const after=loadState(temp).buildings.find((r:{id:string})=>r.id==='mensa');
    expect(after.colliders).toEqual(b.colliders);expect(after.trim).toEqual(b.trim);expect(after.hideLod2Ids).toEqual(b.hideLod2Ids);
    expect(JSON.parse(new TextDecoder().decode(effectiveAssetBytes(temp,'building'))).ground).toEqual(JSON.parse(new TextDecoder().decode(read(temp,B))).ground);
  });
  it('uses exact original CRLF bytes and refuses unsafe proposal from real CLI without creating overrides',()=>{
    const crlf=new TextDecoder().decode(read(temp,B)).replace(/\r?\n/g,'\r\n');write(temp,B,crlf);
    expect(new TextDecoder().decode(effectiveAssetBytes(temp,'building'))).toBe(crlf);
    copyScripts(temp);
    const b=loadState(temp).buildings.find((r:{id:string})=>r.id==='mensa');
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const rejected=run('set','building',b.id,'--x',String(b.worldPosition[0]+.1),'--reason','test','--json');expect(rejected.status).toBe(1);expect(rejected.stdout).toContain('migration');
    const bad=run('check','building',b.id,'--y',String(b.worldPosition[1]+1),'--json');expect(bad.status).toBe(1);expect(JSON.parse(bad.stdout).findings.some((v:{check:string,status:string})=>v.check==='terrain'&&v.status==='fail')).toBe(true);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    const list=run('list');expect(list.status).toBe(0);expect(list.stdout.trim().split(/\r?\n/).length).toBeLessThanOrEqual(20);
  });
  it('routes known changed paths before full suite, unknown path falls back, traversal fails',()=>{
    const p=affectedTests(project,['assets/world/buildings/buildings.json']);
    expect(p.all).toBe(false);expect(p.files).toContain('tests/world/buildingsData.test.ts');
    for(const test of ['tests/integration/building-collider-alignment.test.ts','tests/integration/buildings.test.ts','tests/integration/eti.test.ts','tests/integration/mensa.test.ts','tests/world/buildingAcceptancePoses.test.ts','tests/physics/surfaceColliders.test.ts'])expect(p.files).toContain(test);
    expect(affectedTests(project,['src/unknown/file.ts']).all).toBe(true);
    expect(affectedTests(project,['assets\\world\\buildings\\buildings.json']).all).toBe(false);
    expect(()=>affectedTests(project,['C:\\outside\\file.ts'])).toThrow();
    expect(affectedTests(project,[]).all).toBe(true);
    expect(()=>affectedTests(project,['../outside'])).toThrow();
  });
  it('release assertion rejects injected tool source and mismatched effective assets',()=>{
    const dist=path.resolve(temp,'dist');
    for(const sub of ['world/derived/buildings','world/derived/signs','assets'])disk.mkdirSync(path.resolve(dist,sub),{recursive:true});
    write(dist,'index.html','<html></html>');
    write(dist,'assets/game.js','console.log("game")');
    write(dist,'world/derived/buildings/buildings.json',read(temp,B));
    write(dist,'world/derived/signs/signs.json',read(temp,S));
    write(dist,'world/derived/street-furniture.json',read(temp,F));
    expect(verifyPublicDist(temp,dist).ok).toBe(true);
    write(dist,'assets/game.js','const schema="world-placement-overrides/1"');
    expect(()=>verifyPublicDist(temp,dist)).toThrow(/Dev placement code/);
    write(dist,'assets/game.js','console.log("game")');
    write(dist,'world/derived/buildings/buildings.json','{}');
    expect(()=>verifyPublicDist(temp,dist)).toThrow(/projection mismatch/);
  });
  it('furniture names come from source nodes and stay fixed when another piece is removed',()=>{
    const asset=json(temp,F), rows=rowsOf(asset);
    const ids=rows.map(r=>furniturePieceId(r));
    expect(ids.length).toBe(asset.stats.totalPlacements);
    expect(new Set(ids).size).toBe(ids.length);
    for(const id of ids)expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
    const removedIndex=ids.findIndex(id=>id.includes('cycleRack'));
    const removedId=ids[removedIndex];
    const expected=ids.filter(id=>id!==removedId);
    expect(rows.filter((_,i)=>i!==removedIndex).map(r=>furniturePieceId(r))).toEqual(expected);
    expect(rows.slice().reverse().map(r=>furniturePieceId(r)).sort()).toEqual(ids.slice().sort());
    expect(loadState(temp).furniture.length).toBe(rows.length);
    expect(setOverride(temp,'furniture',removedId,{removed:true},'stable removal').changed).toBe(true);
    const effective=effectiveFurniture(temp);
    expect(rowsOf(effective).map(r=>furniturePieceId(r))).toEqual(expected);
    expect(effective.stats.totalPlacements).toBe(rows.length-1);
    expect(resetOverride(temp,'furniture',removedId).changed).toBe(true);
    expect(effectiveAssetBytes(temp,'furniture')).toEqual(read(temp,F));
  });
  it('furniture can be moved, turned, removed and reset through overrides without editing the asset',()=>{
    const originalBytes=read(temp,F), asset=json(temp,F), originalText=new TextDecoder().decode(originalBytes);
    expect(effectiveAssetBytes(temp,'furniture')).toEqual(originalBytes);
    const row=rowsOf(asset).find(r=>r.kind==='bench')!;
    const id=furniturePieceId(row), world=loadStreetFurnitureWorld(temp);
    const [nx,nz]=safeMove(world,row,'bench',rowsOf(asset).filter(r=>furniturePieceId(r)!==id));
    expect(setOverride(temp,'furniture',id,{x:nx,z:nz},'move bench').changed).toBe(true);
    let effective=effectiveFurniture(temp);
    let moved=rowsOf(effective).find(r=>furniturePieceId(r)===id)!;
    expect(moved.x).toBe(nx);expect(moved.z).toBe(nz);
    expect(moved.y).toBe(round2(world.heightAt(nx,nz)!));
    expect(effective.stats.totalPlacements).toBe(asset.stats.totalPlacements);
    expect(new TextDecoder().decode(read(temp,F))).toBe(originalText);
    const heading=Math.round((row.heading+0.25<=Math.PI?row.heading+0.25:row.heading-0.25)*1000)/1000;
    expect(setOverride(temp,'furniture',id,{heading},'turn bench').changed).toBe(true);
    effective=effectiveFurniture(temp);moved=rowsOf(effective).find(r=>furniturePieceId(r)===id)!;
    expect(moved.heading).toBe(heading);expect(moved.x).toBe(nx);
    expect(setOverride(temp,'furniture',id,{removed:true},'remove bench').changed).toBe(true);
    effective=effectiveFurniture(temp);
    expect(rowsOf(effective).some(r=>furniturePieceId(r)===id)).toBe(false);
    expect(effective.stats.totalPlacements).toBe(asset.stats.totalPlacements-1);
    expect(effective.stats.byKind.bench).toBe(asset.stats.byKind.bench-1);
    expect(resetOverride(temp,'furniture',id).changed).toBe(true);
    expect(effectiveAssetBytes(temp,'furniture')).toEqual(originalBytes);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
  });
  it('reset after the last override restores the store absence',()=>{
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    const s=loadState(temp).signs.find((r:{mount:string})=>r.mount==='posts');
    expect(setOverride(temp,'sign',s.id,{yaw:s.yaw+0.01},'sign move').changed).toBe(true);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(true);
    expect(resetOverride(temp,'sign',s.id).changed).toBe(true);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    expect(effectiveAssetBytes(temp,'sign')).toEqual(read(temp,S));
  });
  it('furniture refuses unknown pieces, bad numbers, buildings, roads, stations and vanished override targets',()=>{
    const asset=json(temp,F), row=rowsOf(asset).find(r=>r.kind==='bench')!, id=furniturePieceId(row);
    const world=loadStreetFurnitureWorld(temp);
    expect(()=>setOverride(temp,'furniture','nosuch-piece',{heading:0},'x')).toThrow(/unknown furniture id/);
    expect(()=>setOverride(temp,'furniture',id,{heading:'0'},'x')).toThrow(/heading: expected finite number/);
    expect(()=>setOverride(temp,'furniture',id,{x:'12'},'x')).toThrow(/x: expected finite number/);
    expect(()=>setOverride(temp,'furniture',id,{removed:false},'x')).toThrow(/removed: must be true/);
    const colliders=json(temp,'assets/world/colliders.json');
    let buildingPoint:number[]|null=null;
    for(const fp of colliders.footprints){
      const flat=fp[1][0],p=[flat[0],flat[1]];
      if(world.findChunk(p[0],p[1])&&world.heightAt(p[0],p[1])!==null&&!world.inStationModel(p[0],p[1])&&world.inBuilding(p[0],p[1],0.7)&&!world.onRoadLane(p[0],p[1],0.7)){buildingPoint=p;break;}
    }
    expect(buildingPoint).toBeTruthy();
    expect(()=>setOverride(temp,'furniture',id,{x:buildingPoint![0],z:buildingPoint![1]},'inside building')).toThrow(/building footprint/);
    const roads=json(temp,'assets/world/roads.json');
    let roadPoint:number[]|null=null;
    for(const road of roads.roads){
      for(const p of road.points){
        if(world.findChunk(p[0],p[1])&&world.heightAt(p[0],p[1])!==null&&!world.inStationModel(p[0],p[1])&&world.onRoadLane(p[0],p[1],0.7)&&!world.inBuilding(p[0],p[1],0.7)){roadPoint=p;break;}
      }
      if(roadPoint)break;
    }
    expect(roadPoint).toBeTruthy();
    expect(()=>setOverride(temp,'furniture',id,{x:roadPoint![0],z:roadPoint![1]},'on road')).toThrow(/road lane/);
    let stationPoint:number[]|null=null;
    for(let dx=-10;dx<=10&&!stationPoint;dx++)for(let dz=-10;dz<=10&&!stationPoint;dz++){
      const p=[-255+dx,-220+dz];
      if(world.findChunk(p[0],p[1])&&world.heightAt(p[0],p[1])!==null&&world.inStationModel(p[0],p[1]))stationPoint=p;
    }
    expect(stationPoint).toBeTruthy();
    expect(()=>setOverride(temp,'furniture',id,{x:stationPoint![0],z:stationPoint![1]},'station')).toThrow(/station exclusion/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,store,JSON.stringify({schema:'world-placement-overrides/1',building:{},sign:{},furniture:{[id]:{changes:{x:'12'},reason:'bad number'}}},null,2)+'\n');
    expect(()=>loadState(temp)).toThrow(/x: expected finite number/);
    expect(()=>effectiveAssetBytes(temp,'furniture')).toThrow(/x: expected finite number/);
    disk.rmSync(path.resolve(temp,store),{recursive:false,force:true});
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const badNumber=run('set','furniture',id,'--x','abc','--reason','test','--json');
    expect(badNumber.status).toBe(1);expect(badNumber.stdout).toContain('finite numeric');
    const unknown=run('set','furniture','nosuch-piece','--heading','0','--reason','test','--json');
    expect(unknown.status).toBe(1);expect(unknown.stdout).toContain('Unknown furniture ID');
    const vanishedRow=rowsOf(asset).find(r=>furniturePieceId(r)!==id)!;
    const vanishedId=furniturePieceId(vanishedRow);
    const reduced=JSON.parse(new TextDecoder().decode(read(temp,F)));
    for(const [chunkId,rows] of Object.entries(reduced.zones as Record<string,Array<Record<string,unknown>>>)){
      reduced.zones[chunkId]=rows.filter(r=>furniturePieceId(r)!==vanishedId);
    }
    write(temp,F,JSON.stringify(reduced,null,1)+'\n');
    write(temp,store,JSON.stringify({schema:'world-placement-overrides/1',building:{},sign:{},furniture:{[vanishedId]:{changes:{heading:0},reason:'gone'}}},null,2)+'\n');
    expect(()=>loadState(temp)).toThrow(/override references unknown furniture id/);
    expect(()=>effectiveAssetBytes(temp,'furniture')).toThrow(/unknown furniture id/);
  });
  it('furniture CLI lists, finds near, sets, removes and resets with the shared store',()=>{
    const asset=json(temp,F), row=rowsOf(asset).find(r=>r.kind==='bench')!, id=furniturePieceId(row);
    const world=loadStreetFurnitureWorld(temp), [nx,nz]=safeMove(world,row,'bench',rowsOf(asset).filter(r=>furniturePieceId(r)!==id));
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const list=JSON.parse(run('list','furniture','--json').stdout);
    expect(list.count).toBe(asset.stats.totalPlacements);
    const near=JSON.parse(run('find','furniture','--x',String(row.x),'--z',String(row.z),'--radius','2','--json').stdout);
    expect(near.items[0].id).toBe(id);
    const checkRun=run('check','furniture',id,'--json');
    expect(checkRun.status).toBe(0);
    const check=JSON.parse(checkRun.stdout);
    expect(check.ok).toBe(true);expect(check.verdict).toBe('pass');
    expect(check.counts.not_checked).toBe(0);
    expect(check.counts.not_applicable).toBeUndefined();
    const set=run('set','furniture',id,'--x',String(nx),'--z',String(nz),'--reason','cli move','--json');
    expect(set.status).toBe(0);expect(JSON.parse(set.stdout).record.x).toBe(nx);
    const setHeading=run('set','furniture',id,'--yaw','0.5','--reason','cli turn','--json');
    expect(setHeading.status).toBe(0);expect(JSON.parse(setHeading.stdout).record.heading).toBe(0.5);
    const shown=JSON.parse(run('show','furniture',id,'--json').stdout);
    expect(shown.effective.x).toBe(nx);expect(shown.effective.heading).toBe(0.5);
    const removed=run('remove','furniture',id,'--reason','cli remove','--json');
    expect(removed.status).toBe(0);
    const afterRemove=JSON.parse(run('find','furniture','--x',String(row.x),'--z',String(row.z),'--radius','2','--json').stdout);
    expect(afterRemove.items.some((v:{id:string})=>v.id===id)).toBe(false);
    const reset=run('reset','furniture',id,'--json');
    expect(reset.status).toBe(0);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    expect(effectiveAssetBytes(temp,'furniture')).toEqual(read(temp,F));
  }, 30_000); // Launches all real placement CLI commands against a disposable asset tree; can exceed 5 s on a busy PC.
  it('furniture move across a real zone border changes zones, bounds and counts, and comes back byte-identical',()=>{
    const originalBytes=read(temp,F), asset=json(temp,F), rows=rowsOf(asset);
    const manifest=json(temp,'assets/world/campus/manifest.json');
    const chunks=manifest.chunks as Array<{id:string;worldPosition:[number,number,number]}>;
    const row=rows.find(r=>r.osmNodeId==='1718458879')!, id=furniturePieceId(row);
    const world=loadStreetFurnitureWorld(temp);
    expect(world.findChunk(row.x,row.z)?.id).toBe('c_2026_21593');
    const others=rows.filter(r=>furniturePieceId(r)!==id);
    let target:number[]|null=null;
    for(let dx=1;dx<=60&&!target;dx++)for(let dz=0;dz<=25&&!target;dz++)for(const sign of [1,-1]){
      if(target)break;
      const x=Math.round((row.x+dx)*100)/100,z=Math.round((row.z+dz*sign)*100)/100;
      if(world.findChunk(x,z)?.id!=='c_2027_21593')continue;
      if(furniturePlacementRefusal(world,'206',x,z)!==null)continue;
      if(furnitureConflict({...row,id,x,z},others)!==null)continue;
      target=[x,z];break;
    }
    expect(target).toBeTruthy();
    const applied=applyFurnitureOverrides(asset,{[id]:{changes:{x:target![0],z:target![1]},reason:'cross zone'}},{heightAt:world.heightAt,world});
    expect(applied.zones.c_2027_21593.some((r:Record<string,any>)=>furniturePieceId(r)===id)).toBe(true);
    expect(applied.zones.c_2026_21593.some((r:Record<string,any>)=>furniturePieceId(r)===id)).toBe(false);
    expect(setOverride(temp,'furniture',id,{x:target![0],z:target![1]},'cross zone').changed).toBe(true);
    const moved=effectiveFurniture(temp);
    expect(moved.zones.c_2026_21593.length).toBe(asset.zones.c_2026_21593.length-1);
    expect(moved.zones.c_2027_21593.length).toBe(asset.zones.c_2027_21593.length+1);
    expect(moved.zones.c_2027_21593.some((r:Record<string,any>)=>furniturePieceId(r)===id)).toBe(true);
    expect(moved.zones.c_2026_21593.some((r:Record<string,any>)=>furniturePieceId(r)===id)).toBe(false);
    expect(moved.zones.c_2027_21593).toEqual(applied.zones.c_2027_21593);
    expect(moved.zones.c_2026_21593).toEqual(applied.zones.c_2026_21593);
    for(const [chunkId,zoneRows] of Object.entries(moved.zones as Record<string,Array<Record<string,any>>>)){
      const chunk=chunks.find(c=>c.id===chunkId);expect(chunk).toBeDefined();
      const [ox,,oz]=chunk!.worldPosition,size=manifest.chunkSize as number;
      for(const r of zoneRows){
        expect(r.x).toBeGreaterThanOrEqual(ox);expect(r.x).toBeLessThan(ox+size);
        expect(r.z).toBeGreaterThanOrEqual(oz);expect(r.z).toBeLessThan(oz+size);
      }
    }
    expect(moved.stats.totalPlacements).toBe(asset.stats.totalPlacements);
    expect(moved.stats.byKind).toEqual(asset.stats.byKind);
    expect(moved.stats.occupiedZones).toBe(Object.keys(moved.zones).length);
    const movedRow=rowsOf(moved).find((r:Record<string,any>)=>furniturePieceId(r)===id)!;
    expect(movedRow.y).toBe(round2(world.heightAt(target![0],target![1])!));
    expect(setOverride(temp,'furniture',id,{x:row.x,z:row.z},'back across border').changed).toBe(true);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    expect(effectiveAssetBytes(temp,'furniture')).toEqual(originalBytes);
  });
  it('furniture check runs the shared safety screens and flags trees and displacement',()=>{
    const state=loadState(temp), asset=json(temp,F), rows=rowsOf(asset);
    const row=rows.find(r=>r.kind==='bench')!;
    const original={...row,id:furniturePieceId(row)};
    const normal=checkPlacement({root:temp,type:'furniture',original,effective:original,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    const names=new Set(normal.map(c=>c.check));
    for(const name of ['geometry','displacement','placement','terrain','roads','lod2','replacements','signs','vegetation','props_station','vertical_clearance','furniture'])expect(names.has(name)).toBe(true);
    const vegetation=json(temp,'assets/world/vegetation.json');
    let tree:number[]|null=null;
    for(const list of Object.values(vegetation.chunks as Record<string,number[][]>))for(const t of list){
      if(Math.hypot(t[0]-row.x,t[1]-row.z)>10){tree=[t[0],t[1]];break;}
    }if(!tree)for(const list of Object.values(vegetation.chunks as Record<string,number[][]>)){const t=list[0];tree=[t[0],t[1]];break;}
    expect(tree).toBeTruthy();
    const world=loadStreetFurnitureWorld(temp);
    const moved={...original,x:tree![0],z:tree![1],y:round2(world.heightAt(tree![0],tree![1])!)};
    const findings=checkPlacement({root:temp,type:'furniture',original,effective:moved,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    expect(findings.some(c=>c.check==='vegetation'&&c.status==='fail')).toBe(true);
    expect(findings.some(c=>c.check==='displacement'&&c.status==='fail')).toBe(true);
  });
  it('furniture refuses placing one piece on another and check reports the overlap',()=>{
    const asset=json(temp,F), rows=rowsOf(asset), benches=rows.filter(r=>r.kind==='bench');
    const a=benches[0], b=benches[1];
    expect(a).toBeDefined();expect(b).toBeDefined();
    const idA=furniturePieceId(a), world=loadStreetFurnitureWorld(temp);
    expect(()=>setOverride(temp,'furniture',idA,{x:b.x,z:b.z},'onto another bench')).toThrow(/overlaps another piece/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    expect(()=>applyFurnitureOverrides(asset,{[idA]:{changes:{x:b.x,z:b.z},reason:'onto another bench'}},{heightAt:world.heightAt,world})).toThrow(/overlaps another piece/);
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const result=run('check','furniture',idA,'--x',String(b.x),'--z',String(b.z),'--json');
    expect(result.status).toBe(1);
    const parsed=JSON.parse(result.stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.findings.some((v:{check:string;detail:string})=>v.check==='proposal_validation'||v.check==='furniture')&&parsed.findings.some((v:{detail:string})=>v.detail.includes('overlaps another piece'))).toBe(true);
  });
  it('furniture vertical clearance measures real overhead outlines and missing data stays not_checked',()=>{
    const state=loadState(temp), asset=json(temp,F), rows=rowsOf(asset);
    const world=loadStreetFurnitureWorld(temp);
    const synthetic=(id:string,kind:string,x:number,z:number,heading=0)=>({id,kind,x,y:round2(world.heightAt(x,z)!),z,heading,headingEstimated:false,osmNodeId:'1'});
    const check=(row:Record<string,any>)=>checkPlacement({root:temp,type:'furniture',original:row,effective:row,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    const lampUnderRoof=check(synthetic('synthetic-lamp','roadLamp',-1424.47,-888.65));
    const lampClearance=lampUnderRoof.find(c=>c.check==='vertical_clearance')!;
    expect(lampClearance.status).toBe('fail');
    expect(lampClearance.detail).toContain('city roof DEBW_5221000QfHL');
    const binUnderRoof=check(synthetic('synthetic-bin','bin',-1424.47,-888.65));
    expect(binUnderRoof.find(c=>c.check==='vertical_clearance')!.status).toBe('pass');
    const armBase=[-1426.65,-888.65] as [number,number];
    const armBaseY=round2(world.heightAt(armBase[0],armBase[1])!);
    expect(lowestOverhead(temp,[armBase],armBaseY)).toBeNull();
    const armOverhang=check(synthetic('synthetic-arm','roadLamp',armBase[0],armBase[1],0));
    const armClearance=armOverhang.find(c=>c.check==='vertical_clearance')!;
    expect(armClearance.status).toBe('fail');
    expect(armClearance.detail).toContain('city roof DEBW_5221000QfHL');
    expect(armClearance.detail).not.toContain('at -1426.65');
    const armAway=check(synthetic('synthetic-arm-away','roadLamp',armBase[0],armBase[1],Math.PI));
    expect(armAway.find(c=>c.check==='vertical_clearance')!.status).toBe('pass');
    const binAtArmBase=check(synthetic('synthetic-bin-arm-base','bin',armBase[0],armBase[1],0));
    expect(binAtArmBase.find(c=>c.check==='vertical_clearance')!.status).toBe('pass');
    const openLamp=rows.find(r=>furniturePieceId(r)==='osm-13626917023-roadLamp')!;
    expect(openLamp).toBeDefined();
    const openResult=check(openLamp);
    expect(openResult.find(c=>c.check==='vertical_clearance')!.status).toBe('pass');
    expect(openResult.some(c=>c.status==='fail'||c.status==='not_checked')).toBe(false);
    for(const c of openResult)expect(c.status).not.toBe('not_applicable');
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const openRun=run('check','furniture',furniturePieceId(openLamp),'--json');
    expect(openRun.status).toBe(0);
    const openParsed=JSON.parse(openRun.stdout);
    expect(openParsed.ok).toBe(true);expect(openParsed.complete).toBe(true);expect(openParsed.verdict).toBe('pass');
    expect(openParsed.counts.not_checked).toBe(0);
    expect(openParsed.counts.not_applicable).toBeUndefined();
    expect(openParsed.findings.some((f:{check:string})=>f.check==='vertical_clearance')).toBe(false);
    disk.rmSync(path.resolve(temp,'assets/world/station/station.json'),{recursive:false,force:true});
    const missingRun=run('check','furniture',furniturePieceId(openLamp),'--json');
    expect(missingRun.status).toBe(2);
    const missingParsed=JSON.parse(missingRun.stdout);
    expect(missingParsed.ok).toBe(false);expect(missingParsed.complete).toBe(false);expect(missingParsed.verdict).toBe('incomplete');
    expect(missingParsed.counts.not_checked).toBeGreaterThan(0);
    expect(missingParsed.findings.some((f:{check:string;status:string})=>f.check==='vertical_clearance'&&f.status==='not_checked')).toBe(true);
    const textRun=run('check','furniture',furniturePieceId(openLamp));
    expect(textRun.status).toBe(2);
    expect(textRun.stdout).toContain('incomplete');
    expect(textRun.stdout).toContain('not_checked');
  }, 30_000); // Checks actual overhead surfaces and multiple independent fresh CLI loads; can exceed 5 s on a busy PC.
  it('furniture rejects orphan known ids and unusable roof surfaces',()=>{
    const state=loadState(temp), asset=json(temp,F), rows=rowsOf(asset), world=loadStreetFurnitureWorld(temp);
    const knownRaw=read(temp,'data/world-placement-known-contacts.json');
    const known=JSON.parse(new TextDecoder().decode(knownRaw)) as {schema:string;pieces:Record<string,Record<string,{depthM:number}>>};
    const knownId=Object.keys(known.pieces)[0];
    const cleanRow=rows.find(r=>!Object.hasOwn(known.pieces,furniturePieceId(r)))!;
    const cleanId=furniturePieceId(cleanRow);
    const orphan=JSON.parse(new TextDecoder().decode(knownRaw)) as typeof known;
    orphan.pieces['ghost-piece']={'roads|parking:99999':{depthM:0}};
    write(temp,'data/world-placement-known-contacts.json',JSON.stringify(orphan,null,2)+'\n');
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const orphanRun=run('check','furniture',cleanId,'--json');
    expect(orphanRun.status).toBe(1);
    const orphanParsed=JSON.parse(orphanRun.stdout);
    expect(orphanParsed.ok).toBe(false);
    expect(orphanParsed.findings.some((f:{detail:string})=>f.detail.includes('unknown furniture id ghost-piece'))).toBe(true);
    write(temp,'data/world-placement-known-contacts.json',knownRaw);
    const changedAsset=JSON.parse(new TextDecoder().decode(read(temp,F)));
    const changedRow=rowsOf(changedAsset).find((r:Record<string,any>)=>furniturePieceId(r)===knownId)!;
    changedRow.id='renamed-'+knownId;
    write(temp,F,JSON.stringify(changedAsset,null,1)+'\n');
    const vanishedRun=run('check','furniture',cleanId,'--json');
    expect(vanishedRun.status).toBe(1);
    const vanishedParsed=JSON.parse(vanishedRun.stdout);
    expect(vanishedParsed.findings.some((f:{detail:string})=>f.detail.includes('unknown furniture id '+knownId))).toBe(true);
    write(temp,F,new TextDecoder().decode(read(project,F)));
    write(temp,'data/world-placement-known-contacts.json',knownRaw);
    const chunkPath='assets/world/campus/chunks/c_2026_21599/buildings.json';
    const chunk=parseChunkBuildings(new TextDecoder().decode(read(temp,chunkPath)));
    const qfhl=chunk.buildings.find((b:Record<string,any>)=>b.id==='DEBW_5221000QfHL') as Record<string,any>;
    for(const surface of qfhl.surfaces)if(surface.kind==='roof')surface.rings=[[0,0,0,0,0,0,0,0,0]];
    write(temp,chunkPath,JSON.stringify(chunk));
    const x=-1424.47,z=-888.65;
    const row={id:'synthetic-roof',kind:'roadLamp',x,y:round2(world.heightAt(x,z)!),z,heading:0,headingEstimated:false,osmNodeId:'1'};
    const result=checkPlacement({root:temp,type:'furniture',original:row,effective:row,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    const clearance=result.find(c=>c.check==='vertical_clearance')!;
    expect(clearance.status).toBe('not_checked');
    expect(clearance.detail).toContain('DEBW_5221000QfHL');
  });
  it('furniture overhead stays not_checked when a building has no roof surfaces left',()=>{
    const state=loadState(temp), world=loadStreetFurnitureWorld(temp);
    const chunkPath='assets/world/campus/chunks/c_2026_21599/buildings.json';
    const chunk=parseChunkBuildings(new TextDecoder().decode(read(temp,chunkPath)));
    const qfhl=chunk.buildings.find((b:Record<string,any>)=>b.id==='DEBW_5221000QfHL') as Record<string,any>;
    qfhl.surfaces=qfhl.surfaces.filter((s:Record<string,any>)=>s.kind!=='roof');
    write(temp,chunkPath,JSON.stringify(chunk));
    const x=-1424.47,z=-888.65;
    const row={id:'synthetic-roof',kind:'roadLamp',x,y:round2(world.heightAt(x,z)!),z,heading:0,headingEstimated:false,osmNodeId:'1'};
    const result=checkPlacement({root:temp,type:'furniture',original:row,effective:row,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    const clearance=result.find(c=>c.check==='vertical_clearance')!;
    expect(clearance.status).toBe('not_checked');
    expect(clearance.detail).toContain('DEBW_5221000QfHL');
  });
  it('furniture frozen contacts allow harmless turns and reject moved, deeper and new contacts',()=>{
    const state=loadState(temp), asset=json(temp,F), rows=rowsOf(asset);
    const known=json(temp,'data/world-placement-known-contacts.json');
    expect(Math.max(...Object.values(known.pieces['osm-4516880441-pedestrianLamp'] as Record<string,{depthM:number}>).map(v=>v.depthM))).toBeGreaterThan(8);
    const pieceId=Object.keys(known.pieces).find(id=>{
      const kind=rows.find(r=>furniturePieceId(r)===id)?.kind;
      return (kind==='pedestrianLamp'||kind==='roadLamp'||kind==='postBollard')&&Object.keys(known.pieces[id]).some(k=>k.startsWith('roads|'));
    })!;
    expect(pieceId).toBeDefined();
    const row=rows.find(r=>furniturePieceId(r)===pieceId)!;
    const original:Record<string,any>={...row,id:pieceId,heading:0};
    const turned={...original,heading:1.234};
    const turnedResult=checkPlacement({root:temp,type:'furniture',original,effective:turned,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    expect(turnedResult.some(c=>c.status==='fail'||c.status==='not_checked')).toBe(false);
    expect(turnedResult.find(c=>c.check==='roads')!.detail).toContain('frozen contacts retained');
    expect(setOverride(temp,'furniture',pieceId,{heading:1.234},'harmless turn').changed).toBe(true);
    expect(effectiveAssetBytes(temp,'furniture')).not.toEqual(read(temp,F));
    expect(resetOverride(temp,'furniture',pieceId).changed).toBe(true);
    let movedFail:Array<{check:string;status:string;detail:string}>|null=null;
    for(const [dx,dz] of [[0.05,0],[-0.05,0],[0,0.05],[0,-0.05]]){
      const moved={...original,x:round2(original.x+dx),z:round2(original.z+dz)};
      const result=checkPlacement({root:temp,type:'furniture',original,effective:moved,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
      if(result.some(c=>c.check==='roads'&&c.status==='fail'&&c.detail.includes('moved frozen'))){movedFail=result;break;}
    }
    expect(movedFail).toBeTruthy();
    const tempKnown=json(temp,'data/world-placement-known-contacts.json') as {schema:string;pieces:Record<string,Record<string,{depthM:number}>>};
    const key=Object.keys(tempKnown.pieces[pieceId])[0];
    tempKnown.pieces[pieceId][key].depthM-=0.01;
    write(temp,'data/world-placement-known-contacts.json',JSON.stringify(tempKnown,null,2)+'\n');
    const deeperResult=checkPlacement({root:temp,type:'furniture',original,effective:original,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    expect(deeperResult.some(c=>c.check==='roads'&&c.status==='fail'&&c.detail.includes('deeper than frozen'))).toBe(true);
    const newResult=checkPlacement({root:temp,type:'furniture',original,effective:{...original,kind:'bench'},buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{status:string}>;
    expect(newResult.some(c=>c.status==='fail')).toBe(true);
    const cleanRow=rows.find(r=>!Object.hasOwn(known.pieces,furniturePieceId(r)))!;
    const cleanId=furniturePieceId(cleanRow), cleanOriginal:Record<string,any>={...cleanRow,id:cleanId};
    const staleDoc=json(temp,'data/world-placement-known-contacts.json') as {schema:string;pieces:Record<string,Record<string,{depthM:number}>>};
    staleDoc.pieces[cleanId]={'roads|parking:99999':{depthM:0}};
    write(temp,'data/world-placement-known-contacts.json',JSON.stringify(staleDoc,null,2)+'\n');
    const staleResult=checkPlacement({root:temp,type:'furniture',original:cleanOriginal,effective:cleanOriginal,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
    const stale=staleResult.find(c=>c.check==='known_contacts')!;
    expect(stale.status).toBe('fail');
    expect(stale.detail).toContain('Stale frozen contact');
    expect(stale.detail).toContain('roads|parking:99999');
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    const staleRun=run('check','furniture',cleanId,'--json');
    expect(staleRun.status).toBe(1);
    const staleParsed=JSON.parse(staleRun.stdout);
    expect(staleParsed.ok).toBe(false);
    expect(staleParsed.findings.some((f:{detail:string})=>f.detail.includes('Stale frozen contact'))).toBe(true);
  }, 30_000); // Exercises the real frozen-contact geometry screens repeatedly; can exceed 5 s on a busy PC.
  it('two opposite roadLamp arms on one mast are allowed by rule and moved pieces keep their old id',()=>{
    const state=loadState(temp), asset=json(temp,F), rows=rowsOf(asset);
    const lampA=rows.find(r=>furniturePieceId(r)==='osm-11581807544-roadLamp')!;
    const lampB=rows.find(r=>furniturePieceId(r)==='osm-11581807545-roadLamp')!;
    expect(lampA).toBeDefined();expect(lampB).toBeDefined();
    expect(Math.hypot(lampA.x-lampB.x,lampA.z-lampB.z)).toBeLessThan(0.3);
    for(const row of [lampA,lampB]){
      const result=checkPlacement({root:temp,type:'furniture',original:row,effective:row,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string;detail:string}>;
      expect(result.some(c=>c.status==='fail'||c.status==='not_checked')).toBe(false);
      expect(result.find(c=>c.check==='furniture')!.status).toBe('pass');
    }
    const sameDirection={...lampB,id:'synthetic-same-direction',heading:lampA.heading};
    const bad=checkPlacement({root:temp,type:'furniture',original:sameDirection,effective:sameDirection,buildings:state.buildings,signs:state.signs,furniture:state.furniture}) as Array<{check:string;status:string}>;
    expect(bad.some(c=>c.check==='furniture'&&c.status==='fail')).toBe(true);
    const rackId='osm-11662728158-cycleRack-x-30969-z-54273';
    const rack=rows.find(r=>furniturePieceId(r)===rackId)!;
    expect(rack).toBeDefined();expect(rack.id).toBe(rackId);
    expect(rack.x).toBe(-309.69);expect(rack.z).toBe(-542.78);
    expect(loadState(temp).furniture.some((r:{id:string})=>r.id===rackId)).toBe(true);
    expect(setOverride(temp,'furniture',rackId,{x:rack.x,z:round2(rack.z-0.01)},'move rack again').changed).toBe(true);
    const moved=effectiveFurniture(temp);
    const movedRack=rowsOf(moved).find((r:Record<string,any>)=>r.id===rackId)!;
    expect(movedRack).toBeDefined();expect(movedRack.id).toBe(rackId);
    expect(resetOverride(temp,'furniture',rackId).changed).toBe(true);
  });
  it('furniture override application is deterministic without source XML',()=>{
    const sourceBytes=read(project,F), sourceText=new TextDecoder().decode(sourceBytes), sourceAsset=JSON.parse(sourceText);
    const row=rowsOf(sourceAsset).find(r=>r.kind==='bench')!, id=furniturePieceId(row);
    const overrides={[id]:{changes:{removed:true},reason:'remove bench'}};
    const appliedOnce=serializeAsset(applyFurnitureOverrides(sourceAsset,overrides));
    const appliedTwice=serializeAsset(applyFurnitureOverrides(sourceAsset,overrides));
    expect(appliedOnce).toBe(appliedTwice);
    expect(appliedOnce).not.toBe(sourceText);
  });
  it('furniture generator applies overrides deterministically and no-override output stays byte-identical',(context)=>{
    const sourceBytes=read(project,F), sourceText=new TextDecoder().decode(sourceBytes), sourceAsset=JSON.parse(sourceText);
    const row=rowsOf(sourceAsset).find(r=>r.kind==='bench')!, id=furniturePieceId(row);
    const overrides={[id]:{changes:{removed:true},reason:'remove bench'}};
    const appliedOnce=serializeAsset(applyFurnitureOverrides(sourceAsset,overrides));
    const sourceJson=json(project,'data/osm/SOURCE.json');
    const cachePath=path.join((os as unknown as {homedir():string}).homedir(),'.cache','vaihingen-drive-geodata','osm','campus-v03-raw.osm.xml');
    const env=(process as unknown as {env?:Record<string,string|undefined>}).env??{};
    const osmPath=[env.STREET_FURNITURE_OSM,path.resolve(project,sourceJson.rawXmlPath||'data/osm/campus-raw.osm.xml'),cachePath]
      .filter((p):p is string=>Boolean(p)).find(p=>disk.existsSync(p)&&(!sourceJson.rawXmlSha256||createHash('sha256').update(disk.readFileSync(p)).digest('hex').toUpperCase()===sourceJson.rawXmlSha256.toUpperCase()));
    if(!osmPath){context.skip('pinned OSM XML unavailable: set STREET_FURNITURE_OSM or provide the local cached extract');return;}
    const args={
      xml:read(project,osmPath),sourceJson,
      manifest:json(project,'assets/world/campus/manifest.json'),
      roadsAsset:json(project,'assets/world/roads.json'),
      collidersAsset:json(project,'assets/world/colliders.json'),
      stationAsset:json(project,'assets/world/station/station.json'),
      buildingsAsset:json(project,'assets/world/buildings/buildings.json'),
    };
    const plain=buildStreetFurnitureAsset(args);
    expect(serializeAsset(plain.asset)).toBe(sourceText);
    const withOverride=buildStreetFurnitureAsset({...args,overrides});
    const withOverrideAgain=buildStreetFurnitureAsset({...args,overrides});
    expect(serializeAsset(withOverride.asset)).toBe(serializeAsset(withOverrideAgain.asset));
    expect(withOverride.asset.stats.totalPlacements).toBe(sourceAsset.stats.totalPlacements-1);
    expect(serializeAsset(withOverride.asset)).toBe(appliedOnce);
    expect(()=>buildStreetFurnitureAsset({...args,overrides:{'osm-9999999999-bench':{changes:{heading:0},reason:'gone'}}})).toThrow(/unknown furniture id/);
  });
  it('real geometry checker flags deliberately floating, displaced and road-overlapping records',()=>{
    const state=loadState(temp), b=state.buildings[0], s=state.signs.find((r:{mount:string})=>r.mount==='posts');
    const run=(type:string,original:any,effective:any)=>checkPlacement({root:temp,type,original,effective,buildings:state.buildings,signs:state.signs}) as {check:string,status:string,detail:string}[];
    const normal=run('sign',s,s);
    expect(normal.some(c=>c.status==='pass')).toBe(true);
    expect(normal.filter(c=>c.status==='fail')).toEqual([]);
    const floating={...b,worldPosition:[b.worldPosition[0],b.worldPosition[1]+5,b.worldPosition[2]]};
    expect(run('building',b,floating).some(c=>c.check==='terrain'&&c.status==='fail')).toBe(true);
    const far={...b,worldPosition:[b.worldPosition[0]+15,b.worldPosition[1],b.worldPosition[2]]};
    expect(run('building',b,far).some(c=>c.check==='displacement'&&c.status==='fail')).toBe(true);
    const roadSign=state.signs.find((r:{id:string})=>r.id==='NB-11');
    const wallSign=state.signs.find((r:{id:string})=>r.id==='NB-05');
    expect(run('sign',roadSign,{...roadSign,x:roadSign.x+1.9}).some(c=>c.check==='roads'&&c.status==='fail')).toBe(true);
    expect(run('sign',wallSign,{...wallSign,x:wallSign.x+2.5,z:wallSign.z-1.9}).some(c=>c.check==='lod2'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,worldPosition:[b.worldPosition[0],b.worldPosition[1]-1,b.worldPosition[2]]}).some(c=>c.check==='terrain'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,switchDistanceM:200}).some(c=>c.check==='switch_distance'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,colliders:{outlines:[[[0,0],[1,1],[0,0]]],circles:[]}}).some(c=>c.check==='geometry'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,colliders:{...b.colliders,surfaces:[[[0,0,0],[1,1,1],[2,2,2]]]}}).some(c=>c.check==='geometry'&&c.status==='fail')).toBe(true);
  }, 30_000); // Runs the real placement checker for multiple geometry mutations; can exceed 5 s on a busy PC.
  it('non-solid wall sign fixture: good, 0.5 m gap, inside, beside, ground, passage, missing wall data',()=>{
    const manifestPath='assets/world/campus/manifest.json';
    const manifest=JSON.parse(new TextDecoder().decode(read(temp,manifestPath)));
    const chunk=manifest.chunks.find((c:{buildings?:{count?:number};terrain?:unknown;worldPosition?:number[]})=>c.buildings?.count&&c.terrain&&Array.isArray(c.worldPosition));
    expect(chunk).toBeDefined();
    const ox=chunk.worldPosition[0],oz=chunk.worldPosition[2],lx=200,lz=200;
    const signX=ox+lx,wallZ=oz+lz;
    const groundY=heights.heightAt(signX,wallZ);
    expect(groundY).not.toBeNull();
    const ground=groundY as number,wallBottom=ground-2,wallTop=ground+12,fxId='FIXTURE_WALL';
    const chunkFile='assets/world/campus/'+chunk.buildings.file;
    const data:any=parseChunkBuildings(new TextDecoder().decode(read(temp,chunkFile)));
    data.buildings.push({id:fxId,addresses:[],function:null,measuredHeight:14,baseY:wallBottom,surfaces:[
      {kind:'ground',rings:[[lx-20,wallBottom,lz-20,lx+20,wallBottom,lz-20,lx+20,wallBottom,lz,lx-20,wallBottom,lz]]},
      {kind:'wall',rings:[[lx-10,wallTop,lz,lx+10,wallTop,lz,lx+10,wallBottom,lz,lx-10,wallBottom,lz]]},
    ]});
    write(temp,chunkFile,JSON.stringify(data));
    const baseSign:any={id:'fixture-wall',type:'parody_mesh',x:signX,z:wallZ+.05,yaw:0,facing:'estimated',mount:'facade',width:4,height:1.2,totalHeight:1.2,colours:{},position:{method:'fixture',accuracyM:0},panels:[],
      parody:{sourceSha256:'0'.repeat(64),baseY:ground+2,near:{position:[-2,0,0,2,0,0,2,1.2,0,-2,1.2,0],normal:[],color:[]},far:{position:[],normal:[],color:[]},footprint:[],switchDistanceM:60,switchDistanceMobileM:40}};
    const state=loadState(temp);
    const results=(effective:any)=>checkPlacement({root:temp,type:'sign',original:baseSign,effective,buildings:state.buildings,signs:state.signs}) as {check:string;status:string;detail:string}[];
    const wall=(effective:any)=>results(effective).find(c=>c.check==='wall');
    expect(results(baseSign).filter(c=>c.status==='fail')).toEqual([]);
    expect(wall(baseSign)?.status).toBe('pass');
    expect(wall({...baseSign,z:wallZ+.5})?.status).toBe('fail');
    expect(wall({...baseSign,z:wallZ-.05})?.status).toBe('fail');
    expect(wall({...baseSign,x:signX+14})?.status).toBe('fail');
    expect(wall({...baseSign,parody:{...baseSign.parody,baseY:ground-.5}})?.status).toBe('fail');
    const colPath='assets/world/colliders.json';
    const col=JSON.parse(new TextDecoder().decode(read(temp,colPath)));
    col.corridors.push({buildingId:fxId,halfWidthM:2,assumedClearanceM:4,centerline:[[signX,wallZ-5],[signX,wallZ+5]]});
    write(temp,colPath,JSON.stringify(col));
    expect(wall(baseSign)?.status).toBe('fail');
    expect(wall({...baseSign,parody:{...baseSign.parody,baseY:ground+5}})?.status).toBe('pass');
    const sizeManifestPath='assets/world/campus/manifest.json';
    const sizeManifest=JSON.parse(new TextDecoder().decode(read(temp,sizeManifestPath)));
    const noChunkSize={...sizeManifest}; delete noChunkSize.chunkSize;
    write(temp,sizeManifestPath,JSON.stringify(noChunkSize));
    expect(wall(baseSign)?.status).toBe('not_checked');
    expect(wall(baseSign)?.detail).toContain('chunkSize missing');
    write(temp,sizeManifestPath,JSON.stringify(sizeManifest));
    write(temp,chunkFile,'{broken');
    expect(wall(baseSign)?.status).toBe('not_checked');
  }, 30_000); // Runs repeated real facade geometry screens in an isolated asset tree; can exceed 5 s on a busy PC.
  it('building pose override moves unchanged model/colliders/ground with complete evidence',()=>{
    copyBuildingKit(temp);
    const state=loadState(temp), id='arena2036', original=state.buildings.find((r:any)=>r.id===id);
    const originalBytes=read(temp,B), target=[original.worldPosition[0]+0.1,original.worldPosition[1],original.worldPosition[2]];
    const turned=original.rotationYRad+0.001;
    const result=setOverride(temp,'building',id,{worldPosition:target,rotationYRad:turned},'fixture safe move');
    expect(result.changed).toBe(true);
    expect(result.record.worldPosition).toEqual(target);
    expect(result.record.rotationYRad).toBe(turned);
    expect(result.record.colliders).toEqual(original.colliders);
    expect(result.record.hideLod2Ids).toEqual(original.hideLod2Ids);
    expect(result.record.trim).toEqual(original.trim);
    expect(read(temp,B)).toEqual(originalBytes);
    const effective=loadState(temp), moved=effective.buildings.find((r:any)=>r.id===id);
    const checks=checkPlacement({root:temp,type:'building',original,effective:moved,buildings:effective.buildings,signs:effective.signs}) as Array<{check:string;status:string;detail:string}>;
    expect(buildingPoseRefusal(checks)).toBeNull();
    for(const name of ['geometry','displacement','switch_distance','placement_dependencies','lod2_registry','terrain','ground_contact','ground_mask','pose_alignment','source_lod2','passage'])
      expect(checks.find(c=>c.check===name)!.status).toBe('pass');
    expect(checks.find(c=>c.check==='collider_source')!.status).toBe('not_checked');
    expect(checks.find(c=>c.check==='collider_source')!.detail).toBe('Manual colliders; no generated source');
    const effectiveAsset=JSON.parse(new TextDecoder().decode(effectiveAssetBytes(temp,'building')));
    expect(effectiveAsset.buildings.find((r:any)=>r.id===id).worldPosition).toEqual(target);
    expect(effectiveAsset.buildings.find((r:any)=>r.id===id).rotationYRad).toBe(turned);
    expect(effectiveAsset.ground).toEqual(JSON.parse(new TextDecoder().decode(originalBytes)).ground);
    expect(effectiveAsset.buildings.filter((r:any)=>r.id!==id)).toEqual(state.originalBuildings.filter((r:any)=>r.id!==id));
    copyScripts(temp);
    const cli=path.resolve(temp,'scripts/world-placement/cli.mjs');
    const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{cwd:temp,encoding:'utf8'});
    expect(run('reset','building',id,'--json').status).toBe(0);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    const cliSet=run('set','building',id,'--x',String(target[0]),'--reason','cli fixture move','--json');
    expect(cliSet.status).toBe(0);
    expect(JSON.parse(cliSet.stdout).record.worldPosition).toEqual(target);
    const cliCheck=run('check','building',id,'--json');
    expect(cliCheck.status).toBe(2);
    const parsed=JSON.parse(cliCheck.stdout);
    expect(parsed.ok).toBe(false);
    expect(parsed.findings.every((f:{check:string;status:string})=>f.check==='collider_source'&&f.status==='not_checked')).toBe(true);
    expect(run('reset','building',id,'--json').status).toBe(0);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    expect(effectiveAssetBytes(temp,'building')).toEqual(originalBytes);
  },60000);
  it('building pose overrides refuse unsupported source dependencies with concrete reasons',()=>{
    const state=loadState(temp), byId=(id:string)=>state.buildings.find((r:any)=>r.id===id);
    expect(()=>setOverride(temp,'building','nwz2',{x:byId('nwz2').worldPosition[0]+0.1},'trim')).toThrow(/source LoD2 trim.*source migration/);
    expect(()=>setOverride(temp,'building','iz',{x:byId('iz').worldPosition[0]+0.1},'surface')).toThrow(/vertical surface\/volume.*migration/);
    expect(()=>setOverride(temp,'building','mensa',{x:byId('mensa').worldPosition[0]+0.1},'mensa')).toThrow(/vertical surface\/volume.*migration/);
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:[100000,0,-536]},'chunk')).toThrow(/owner chunk/);
    expect(()=>setOverride(temp,'building','arena2036',{colliders:{outlines:[[[0,0],[1,1],[0,0]]],circles:[]}},'colliders')).toThrow(/unsupported building field colliders/);
    expect(()=>setOverride(temp,'building','arena2036',{x:byId('arena2036').worldPosition[0]+2.5},'too far')).toThrow(/displacement failed:.*maximum 2m/);
    const b=byId('arena2036');
    const changed=checkPlacement({root:temp,type:'building',original:b,effective:{...b,colliders:{...b.colliders,outlines:[[[0,0],[1,0],[0,1]]]}},buildings:state.buildings,signs:state.signs}) as Array<{check:string;status:string;detail:string}>;
    expect(changed.find(c=>c.check==='placement_dependencies')!.status).toBe('fail');
    expect(changed.find(c=>c.check==='placement_dependencies')!.detail).toContain('colliders');
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
  },30000);
  it('building pose overrides require real ground contact and pose alignment evidence',()=>{
    copyBuildingKit(temp);
    const state=loadState(temp), b=state.buildings.find((r:any)=>r.id==='arena2036');
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:[b.worldPosition[0],b.worldPosition[1]+0.2,b.worldPosition[2]]},'floating pose')).toThrow(/ground_contact failed:/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    const movedShape={...b,worldPosition:[b.worldPosition[0]+0.1,b.worldPosition[1],b.worldPosition[2]],colliders:{...b.colliders,outlines:b.colliders.outlines.map((ring:number[][])=>ring.map(([x,z])=>[x+0.5,z]))}};
    const checks=checkPlacement({root:temp,type:'building',original:b,effective:movedShape,buildings:state.buildings,signs:state.signs}) as Array<{check:string;status:string;detail:string}>;
    expect(checks.find(c=>c.check==='placement_dependencies')!.status).toBe('fail');
    expect(checks.find(c=>c.check==='pose_alignment')!.status).toBe('fail');
  },60000);
  it('building pose check rejects new obstacle contacts in disposable fixtures',()=>{
    copyBuildingKit(temp);
    const state=loadState(temp), b=state.buildings.find((r:any)=>r.id==='arena2036');
    let edge:number[]|null=null;
    for(const ring of b.colliders.outlines)for(let i=0;i<ring.length;i++){
      const a=ring[i],c=ring[(i+1)%ring.length],q=toWorldXZ(b,(a[0]+c[0])/2,(a[1]+c[1])/2);
      if(!edge||q[0]>edge[0])edge=q;
    }
    expect(edge).toBeTruthy();
    const vegPath='assets/world/vegetation.json',veg=json(temp,vegPath);
    const vegKey=Object.keys(veg.chunks)[0];
    veg.chunks[vegKey].push([edge![0]+0.15,edge![1],10,10,0]);
    write(temp,vegPath,JSON.stringify(veg));
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:[b.worldPosition[0]+0.3,b.worldPosition[1],b.worldPosition[2]]},'tree contact')).toThrow(/vegetation failed:.*new\/worsened/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,vegPath,new TextDecoder().decode(read(project,'assets/world/vegetation.json')));
    const roadsPath='assets/world/roads.json',roads=json(temp,roadsPath);
    roads.parkingAreas.push([edge![0]+0.12,edge![1]-0.2,edge![0]+0.42,edge![1]-0.2,edge![0]+0.42,edge![1]+0.2,edge![0]+0.12,edge![1]+0.2]);
    write(temp,roadsPath,JSON.stringify(roads));
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:[b.worldPosition[0]+0.3,b.worldPosition[1],b.worldPosition[2]]},'parking contact')).toThrow(/roads failed:.*new\/worsened/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,roadsPath,new TextDecoder().decode(read(project,'assets/world/roads.json')));
    const buildingData=json(temp,B);
    buildingData.buildings.push({id:'fixture_neighbor',worldPosition:[edge![0]+0.35,0,edge![1]],rotationYRad:0,hideLod2Ids:['FIXTURE_N'],trim:[],colliders:{outlines:[[[-0.1,-0.5],[0.1,-0.5],[0.1,0.5],[-0.1,0.5]]],circles:[]}});
    write(temp,B,JSON.stringify(buildingData,null,1)+'\n');
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:[b.worldPosition[0]+0.3,b.worldPosition[1],b.worldPosition[2]]},'replacement overlap')).toThrow(/replacements failed:.*fixture_neighbor/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
  },90000);
  it('building pose check refuses moves that leave made-ground or hidden source-LoD2 dependencies',()=>{
    copyBuildingKit(temp);
    const state=loadState(temp);
    const informatik=state.buildings.find((r:any)=>r.id==='informatik');
    const buildingData=json(temp,B), ground=buildingData.ground.find((g:any)=>g.chunk===informatik.chunk);
    const localSamples:number[][]=[[0,0]];
    for(const ring of informatik.colliders.outlines){
      let cx=0,cz=0;
      for(let i=0;i<ring.length;i++){const a=ring[i],c=ring[(i+1)%ring.length];localSamples.push(a,[(a[0]+c[0])/2,(a[1]+c[1])/2]);cx+=a[0];cz+=a[1];}
      localSamples.push([cx/ring.length,cz/ring.length]);
    }
    for(const [x,z,r] of informatik.colliders.circles)localSamples.push([x,z],[x+r,z],[x-r,z],[x,z+r],[x,z-r]);
    const materialAt=(x:number,z:number)=>{
      if(!insideRing(ground.area,x,z))return null;
      let material=ground.base;
      for(const zone of ground.zones)if(insideRing(zone.polygon,x,z))material=zone.material+(zone.lot?':lot':'');
      return material;
    };
    const chosen=localSamples.map(p=>({p,orig:toWorldXZ(informatik,p[0],p[1]),moved:toWorldXZ({...informatik,worldPosition:[informatik.worldPosition[0]+0.1,informatik.worldPosition[1],informatik.worldPosition[2]]},p[0],p[1])}))
      .find(({orig,moved})=>materialAt(orig[0],orig[1])!==null&&materialAt(moved[0],moved[1])!==null);
    expect(chosen).toBeTruthy();
    const originalMaterial=materialAt(chosen!.orig[0],chosen!.orig[1])!;
    const replacement=originalMaterial.startsWith('grass')?'paving':'grass';
    const mx=chosen!.moved[0],mz=chosen!.moved[1];
    ground.zones.push({material:replacement,polygon:[[mx-0.04,mz-0.04],[mx+0.04,mz-0.04],[mx+0.04,mz+0.04],[mx-0.04,mz+0.04]]});
    write(temp,B,JSON.stringify(buildingData,null,1)+'\n');
    expect(()=>setOverride(temp,'building','informatik',{worldPosition:[informatik.worldPosition[0]+0.1,informatik.worldPosition[1],informatik.worldPosition[2]]},'ground mask change')).toThrow(/ground_mask failed:.*changes made-ground/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,B,new TextDecoder().decode(read(project,B)));
    const arena=state.buildings.find((r:any)=>r.id==='arena2036');
    const collidersPath='assets/world/colliders.json',colliders=json(temp,collidersPath);
    const hiddenIndex=colliders.ids.indexOf('DEBW_522JR00002C');
    expect(hiddenIndex).toBeGreaterThanOrEqual(0);
    const local=arena.colliders.outlines[0][0],world=toWorldXZ(arena,local[0],local[1]);
    colliders.footprints=colliders.footprints.filter((f:any)=>f[0]!==hiddenIndex);
    colliders.footprints.push([hiddenIndex,[[world[0]-0.01,world[1]-0.01,world[0]+0.01,world[1]-0.01,world[0]+0.01,world[1]+0.01,world[0]-0.01,world[1]+0.01]]]);
    write(temp,collidersPath,JSON.stringify(colliders));
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:[arena.worldPosition[0]+0.2,arena.worldPosition[1],arena.worldPosition[2]]},'off LoD2')).toThrow(/source_lod2 failed:.*no longer overlaps hidden source LoD2 DEBW_522JR00002C/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
  },120000);
  it('building pose override never accepts missing mandatory evidence',()=>{
    copyBuildingKit(temp);
    const b=loadState(temp).buildings.find((r:any)=>r.id==='arena2036');
    const target=[b.worldPosition[0]+0.1,b.worldPosition[1],b.worldPosition[2]];
    const configPath='tools/building-kit/buildings/arena2036.json',configBytes=read(temp,configPath);
    disk.rmSync(path.resolve(temp,configPath),{recursive:false,force:true});
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:target},'missing config')).toThrow(/ground_contact not checked:.*config unavailable/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,configPath,configBytes);
    const nearPath='assets/world/buildings/'+b.detailedGlb,nearBytes=read(temp,nearPath);
    disk.rmSync(path.resolve(temp,nearPath),{recursive:false,force:true});
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:target},'missing model')).toThrow(/ground_contact not checked:.*near model.*unavailable/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,nearPath,nearBytes);
    const roadsPath='assets/world/roads.json',roadsBytes=read(temp,roadsPath);
    write(temp,roadsPath,'{broken');
    expect(()=>setOverride(temp,'building','arena2036',{worldPosition:target},'broken roads')).toThrow(/(passage|roads) not checked:.*Evidence unavailable/);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    write(temp,roadsPath,roadsBytes);
  },120000);
  it('building pose keeps old switch overrides, reset restores exact bytes and release dist excludes tools',()=>{
    copyBuildingKit(temp);
    const state=loadState(temp), b=state.buildings.find((r:any)=>r.id==='arena2036'), originalBytes=read(temp,B);
    const oldSwitch=b.switchDistanceM-1, target=[b.worldPosition[0]+0.1,b.worldPosition[1],b.worldPosition[2]];
    write(temp,store,JSON.stringify({schema:'world-placement-overrides/1',building:{[b.id]:{changes:{switchDistanceM:oldSwitch},reason:'legacy switch override'}},sign:{},furniture:{}},null,2)+'\n');
    expect(loadState(temp).buildings.find((r:any)=>r.id===b.id).switchDistanceM).toBe(oldSwitch);
    expect(effectiveAssetBytes(temp,'building')).not.toEqual(originalBytes);
    const result=setOverride(temp,'building',b.id,{worldPosition:target},'pose plus legacy');
    expect(result.changed).toBe(true);
    expect(result.override.changes).toEqual({switchDistanceM:oldSwitch,worldPosition:target});
    const effective=loadState(temp), moved=effective.buildings.find((r:any)=>r.id===b.id);
    expect(moved.switchDistanceM).toBe(oldSwitch);
    expect(moved.worldPosition).toEqual(target);
    expect(moved.colliders).toEqual(b.colliders);
    expect(moved.hideLod2Ids).toEqual(b.hideLod2Ids);
    expect(moved.trim).toEqual(b.trim);
    const dist=path.resolve(temp,'dist');
    for(const sub of ['world/derived/buildings','world/derived/signs','assets'])disk.mkdirSync(path.resolve(dist,sub),{recursive:true});
    write(dist,'index.html','<html></html>');
    write(dist,'assets/game.js','console.log("game")');
    write(dist,'world/derived/buildings/buildings.json',effectiveAssetBytes(temp,'building'));
    write(dist,'world/derived/signs/signs.json',effectiveAssetBytes(temp,'sign'));
    write(dist,'world/derived/street-furniture.json',effectiveAssetBytes(temp,'furniture'));
    const verified=verifyPublicDist(temp,dist);
    expect(verified.ok).toBe(true);
    expect(verified.files).toBe(5);
    expect(fs.existsSync(path.resolve(dist,'world-placement-overrides.json'))).toBe(false);
    expect(fs.existsSync(path.resolve(dist,'data/world-placement-overrides.json'))).toBe(false);
    write(dist,'world-placement-overrides.json','{}');
    expect(()=>verifyPublicDist(temp,dist)).toThrow(/Dev placement path/);
    expect(resetOverride(temp,'building',b.id).changed).toBe(true);
    expect(disk.existsSync(path.resolve(temp,store))).toBe(false);
    expect(effectiveAssetBytes(temp,'building')).toEqual(originalBytes);
  },60000);
});
