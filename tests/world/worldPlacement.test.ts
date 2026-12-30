import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync as nodeSpawnSync} from 'node:child_process';
const process = (globalThis as unknown as {process:{pid:number;platform:string;execPath:string}}).process;
const hostname = (os as unknown as {hostname():string}).hostname;
const spawnSync = nodeSpawnSync as unknown as (file:string,args:string[],options?:{cwd?:string;encoding:'utf8'})=>{pid:number;status:number|null;stdout:string;stderr:string};
import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {heights} from '../integration/realWorld.ts';
// @ts-expect-error CLI and Vite plugin are plain ESM, not browser code.
import {loadState,effectiveAssetBytes,setOverride,resetOverride,unlockStale} from '../../scripts/world-placement/overrides.mjs';
// @ts-expect-error plain Node ESM
import {affectedTests} from '../../scripts/world-placement/affected.mjs';
// @ts-expect-error plain Node ESM
import {checkPlacement} from '../../scripts/world-placement/check.mjs';
// @ts-expect-error plain Node ESM
import {verifyPublicDist} from '../../scripts/world-placement/verify-dist.mjs';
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
const B='assets/world/buildings/buildings.json',S='assets/world/signs/signs.json';
const read=(root:string,rel:string)=>disk.readFileSync(path.resolve(root,rel));
const write=(root:string,rel:string,v:string|Uint8Array)=>disk.writeFileSync(path.resolve(root,rel),v);
let temp:string;
beforeEach(()=>{
  // Test writes in a disposable tree, never the developer's overrides or asset directory.
  temp=disk.mkdtempSync(path.resolve(project,'world-placement-test-'));
  disk.mkdirSync(path.resolve(temp,'data'),{recursive:true});
  disk.mkdirSync(path.resolve(temp,'assets'),{recursive:true});
  disk.cpSync(path.resolve(project,'assets/world'),path.resolve(temp,'assets/world'),{recursive:true});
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
    disk.mkdirSync(path.resolve(temp,'scripts'),{recursive:true});disk.cpSync(path.resolve(project,'scripts/world-placement'),path.resolve(temp,'scripts/world-placement'),{recursive:true});
    disk.mkdirSync(path.resolve(temp,'src/world3d'),{recursive:true});disk.cpSync(path.resolve(project,'src/world3d/heightsCodec.ts'),path.resolve(temp,'src/world3d/heightsCodec.ts'),{recursive:false});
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
    expect(verifyPublicDist(temp,dist).ok).toBe(true);
    write(dist,'assets/game.js','const schema="world-placement-overrides/1"');
    expect(()=>verifyPublicDist(temp,dist)).toThrow(/Dev placement code/);
    write(dist,'assets/game.js','console.log("game")');
    write(dist,'world/derived/buildings/buildings.json','{}');
    expect(()=>verifyPublicDist(temp,dist)).toThrow(/projection mismatch/);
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
    expect(run('sign',wallSign,{...wallSign,x:wallSign.x+1.9}).some(c=>c.check==='lod2'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,worldPosition:[b.worldPosition[0],b.worldPosition[1]-1,b.worldPosition[2]]}).some(c=>c.check==='terrain'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,switchDistanceM:200}).some(c=>c.check==='switch_distance'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,colliders:{outlines:[[[0,0],[1,1],[0,0]]],circles:[]}}).some(c=>c.check==='geometry'&&c.status==='fail')).toBe(true);
    expect(run('building',b,{...b,colliders:{...b.colliders,surfaces:[[[0,0,0],[1,1,1],[2,2,2]]]}}).some(c=>c.check==='geometry'&&c.status==='fail')).toBe(true);
  });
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
    const data=JSON.parse(new TextDecoder().decode(read(temp,chunkFile)));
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
  });
});
