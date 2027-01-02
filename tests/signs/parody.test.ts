import fs from 'node:fs';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import {expect,it} from 'vitest';
// @ts-expect-error offline source builder
import {buildParodies} from '../../scripts/signs/parody.mjs';
// @ts-expect-error offline SVG mesh compiler
import {compileParodySvg,buildParodyGeometry,PARODY_CAPS} from '../../scripts/signs/parody-mesh.mjs';
import {isParody,makeParodyMeshGeometry,parodySolid,validParody} from '../../src/signs/parodyGeometry.ts';
import {createSignsLayerFromParts,parseSignsAsset,partitionCampusSigns} from '../../src/signs/signsLayer.ts';
// @ts-expect-error plain Node ESM
import {checkPlacement} from '../../scripts/world-placement/check.mjs';
import {createGame,heights} from '../integration/realWorld.ts';
import {isPoseClear} from '../../src/physics/index.ts';

const raw=JSON.parse(fs.readFileSync('assets/world/signs/signs.json','utf8')),records=parseSignsAsset(raw).signs.filter(isParody);
const config=JSON.parse(fs.readFileSync('data/signs/parody/placements.json','utf8'));
const buildings=JSON.parse(fs.readFileSync('assets/world/buildings/buildings.json','utf8')).buildings;
const detailedBuildingIds=new Set(buildings.filter(b=>typeof b.detailedGlb==='string').map(b=>b.id));
const signs=parseSignsAsset(raw).signs;
const runPlacement=(o,e)=>checkPlacement({root:process.cwd(),type:'sign',original:o,effective:e,buildings,signs}) as {check:string;status:string;detail:string}[];
const wallCheck=(o,e)=>runPlacement(o,e).find(c=>c.check==='wall');
const posts=records.filter(s=>s.mount==='posts'), walls=records.filter(s=>s.mount==='facade'&&s.parody.hostBuildingId);
it('all six exact approved SVGs produce deterministic budgeted geometry, all six active with certified mounts',()=>{
 expect(records.map(r=>r.id)).toEqual(['parody-hdm-lawn','parody-hlrs','parody-fkfs','parody-arena','parody-hdm-strip','parody-zve']);
 expect(buildParodies(process.cwd())).toEqual(records);
 for(const p of config.entries){
  const source=fs.readFileSync('data/signs/parody/'+p.id+'.svg');
  expect(createHash('sha256').update(source).digest('hex')).toBe(p.svgSha256);
  const c=compileParodySvg(p.id,source.toString('utf8'));expect(compileParodySvg(p.id,source.toString('utf8'))).toEqual(c);
  const near=buildParodyGeometry(c,p),far=buildParodyGeometry(c,{...p,lod:'far'});
  expect(near.position.length/9).toBe(PARODY_CAPS[p.id]);expect([0,12]).toContain(far.position.length/9);
  expect(near.position.every(Number.isFinite)&&near.color.every(Number.isFinite)).toBe(true);
  for(let i=0;i<near.normal.length;i+=3)expect(Math.hypot(...near.normal.slice(i,i+3))).toBeCloseTo(1,5);
  expect(()=>compileParodySvg(p.id,source.toString('utf8').replace(/L(?=[\s-]*\d)/,'C'))).toThrow();
 }
});
it('approved post bases, actual terrain, solid footprint and car approach agree',()=>{
 const {world}=createGame();
 for(const s of posts){
  expect(validParody(s,heights,detailedBuildingIds)).toBe(true);
  const pose={x:s.x,z:s.z,heading:s.yaw};
  expect(isPoseClear(world,pose,2.4)).toBe(true);
  const {colliders,footprints}=parodySolid(s);expect(colliders.length).toBe(4);expect(footprints.length).toBe(1);
  world.add(colliders);world.addFootprints(footprints);
  expect(isPoseClear(world,pose,2.4)).toBe(false);
  const g=makeParodyMeshGeometry(s,'near');
  expect(g.boundingBox!.min.y).toBeLessThanOrEqual(heights.heightAt(s.x,s.z)!+.03);
  g.dispose();
 }
});
it('actual layer untextured, nonemissive, one active LOD, distant loose sign hidden; missing optional assets contribute no solid geometry',()=>{
 const normalMaterial=new THREE.MeshStandardMaterial();
 let host:'near'|'far'|null='near';
 const layer=createSignsLayerFromParts([],normalMaterial,0,110,records,'mobile',()=>host);
 expect(layer.staticColliders?.length).toBe(12);expect(layer.staticFootprints?.length).toBe(3);
 const parodyMaterial=layer.warmupMaterials[1].material as THREE.MeshStandardMaterial;
 expect(parodyMaterial.map).toBeNull();expect(parodyMaterial.emissive.getHex()).toBe(0);
 for(const s of records){
  const root=layer.mount({id:s.id,originX:Math.floor(s.x/250)*250,originZ:Math.floor(s.z/250)*250,size:250,stride:1,keptLod2Ids:new Set(s.parody.lod2HostId?[s.parody.lod2HostId]:[])})!;
  const near=root.getObjectByName(s.id+':near')!,far=root.getObjectByName(s.id+':far');
  layer.update(s.x,s.z,1);expect(near.visible).toBe(true);if(far)expect(far.visible).toBe(false);
  if(s.parody.hostBuildingId){expect(far).toBeUndefined();host='far';layer.update(s.x,s.z,1);expect(near.visible).toBe(false);host=null;layer.update(s.x,s.z,1);expect(near.visible).toBe(false);host='near';layer.update(s.x,s.z,1);expect(near.visible).toBe(true);}
  layer.update(s.x+80,s.z,1);expect(near.visible).toBe(false);if(far)expect(far.visible).toBe(true);
  layer.update(s.x+150,s.z,1);if(far)expect(far.visible).toBe(false);
  layer.unmount(s.id);
 }
 layer.dispose();
 const missing=createSignsLayerFromParts([],new THREE.MeshStandardMaterial(),0,110,[],'mobile');
 expect(missing.staticColliders).toEqual([]);expect(missing.staticFootprints).toEqual([]);missing.dispose();
});
it('valid HLRZ replaces NB-23; missing or broken HLRZ keeps it, never both',()=>{
 const all=parseSignsAsset(raw).signs;
 const hlrs=all.find(s=>s.id==='parody-hlrs')!;
 const state=list=>{const {signs,parodies}=partitionCampusSigns(list,heights,detailedBuildingIds);const ids=r=>r.map(s=>s.id);
  const keep=ids(signs).includes('NB-23'),show=ids(parodies).includes('parody-hlrs');
  expect(keep&&show).toBe(false);expect(keep||show).toBe(true);return {keep,show};};
 expect(state(all).keep).toBe(false);expect(state(all).show).toBe(true);
 expect(state(all.filter(s=>s.id!=='parody-hlrs')).keep).toBe(true);
 expect(state(all.filter(s=>s.id!=='parody-hlrs')).show).toBe(false);
 const broken={...hlrs,parody:{...hlrs.parody,near:{...hlrs.parody.near,position:hlrs.parody.near.position.slice(1)}}};
 const b=state(all.map(s=>s.id==='parody-hlrs'?broken:s));
 expect(b.keep).toBe(true);expect(b.show).toBe(false);
});
it('every enabled parody sign passes every applicable checkPlacement screen',()=>{
 expect(records.length).toBe(config.entries.filter(p=>p.enabled).length);
 const common=['geometry','displacement','switch_distance','terrain','roads','lod2','replacements','signs','vegetation','props_station','vertical_clearance'];
 for(const s of records){
  const checks=runPlacement(s,s);
  const names=s.mount==='facade'?[...common,'wall']:common;
  expect(checks.map(c=>c.check).sort(),s.id+' check inventory').toEqual(names.sort());
  expect(checks.filter(c=>c.status!=='pass'),s.id).toEqual([]);
 }
}, 30_000); // Runs all real placement screens for every enabled parody; can exceed 5 s on a busy PC.
it('every enabled grounded parody sign fails road, wall, high and low mutations',()=>{
 const buildings=JSON.parse(fs.readFileSync('assets/world/buildings/buildings.json','utf8')).buildings;
 const signs=parseSignsAsset(raw).signs;
 const roads=JSON.parse(fs.readFileSync('assets/world/roads.json','utf8')).roads;
 const col=JSON.parse(fs.readFileSync('assets/world/colliders.json','utf8'));
 const run=(o,e)=>checkPlacement({root:process.cwd(),type:'sign',original:o,effective:e,buildings,signs}) as {check:string;status:string;detail:string}[];
 const roadPoint=(x,z)=>{let best=null;for(const r of roads)for(let i=1;i<r.points.length;i++){
  const a=r.points[i-1],b=r.points[i],dx=b[0]-a[0],dz=b[1]-a[1],den=dx*dx+dz*dz;
  const t=den?Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/den)):0;
  const q=[a[0]+t*dx,a[1]+t*dz],d=Math.hypot(q[0]-x,q[1]-z);if(!best||d<best.d)best={d,q};}
  return best.q;};
 const wallPoint=(x,z)=>{let best=null;
  for(const [,rings] of col.footprints){const ring=rings[0],pts=[];for(let i=0;i<ring.length;i+=2)pts.push([ring[i],ring[i+1]]);
   let cx=0,cz=0;for(const p of pts){cx+=p[0];cz+=p[1];}cx/=pts.length;cz/=pts.length;
   for(let i=0;i<pts.length;i++){const a=pts[i],b=pts[(i+1)%pts.length],dx=b[0]-a[0],dz=b[1]-a[1],den=dx*dx+dz*dz;
    const t=den?Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/den)):0;
    const q=[a[0]+t*dx,a[1]+t*dz],d=Math.hypot(q[0]-x,q[1]-z);if(!best||d<best.d){
     const l=Math.hypot(cx-q[0],cz-q[1])||1;best={d,q:[q[0]+(cx-q[0])/l*.05,q[1]+(cz-q[1])/l*.05]};}}}
  return best.q;};
 expect(records.length).toBeGreaterThan(0);
 for(const s of posts){
  const rd=roadPoint(s.x,s.z);
  expect(run(s,{...s,x:rd[0],z:rd[1]}).some(c=>c.check==='roads'&&c.status==='fail'),s.id+' road').toBe(true);
  const wp=wallPoint(s.x,s.z);
  expect(run(s,{...s,x:wp[0],z:wp[1]}).some(c=>c.check==='lod2'&&c.status==='fail'),s.id+' wall').toBe(true);
  expect(run(s,{...s,parody:{...s.parody,baseY:s.parody.baseY+1}}).some(c=>c.check==='terrain'&&c.status==='fail'),s.id+' high').toBe(true);
  expect(run(s,{...s,parody:{...s.parody,baseY:s.parody.baseY-1}}).some(c=>c.check==='terrain'&&c.status==='fail'),s.id+' low').toBe(true);
 }
}, 30_000); // Runs the real placement checker for each grounded sign mutation; can exceed 5 s on a busy PC.

it('detailed delivered near facade attachment certifies actual back coverage; floating, embedded and beside each fail',()=>{
 const buildings=JSON.parse(fs.readFileSync('assets/world/buildings/buildings.json','utf8')).buildings;
 const signs=parseSignsAsset(raw).signs;
 const wc=(o,e)=>checkPlacement({root:process.cwd(),type:'sign',original:o,effective:e,buildings,signs}).find(c=>c.check==='wall');
 expect(walls.map(s=>s.id)).toEqual(['parody-arena','parody-hdm-strip']);
 for(const s of walls){
  expect(validParody(s,heights,detailedBuildingIds)).toBe(true);
  expect(parodySolid(s)).toEqual({colliders:[],footprints:[]});
  expect(s.parody.far.position).toEqual([]);
  expect(wc(s,s)?.status,s.id).toBe('pass');
  expect(wc(s,s)?.detail).toContain('delivered near GLB');
  const sn=Math.sin(s.yaw),c=Math.cos(s.yaw);
  const variants=[
    {...s,x:s.x+.5*sn,z:s.z+.5*c},
    {...s,x:s.x-.5*sn,z:s.z-.5*c},
    {...s,x:s.x+65*c,z:s.z-65*sn},
  ];
  for(const [i,p] of variants.entries()){
    const check=wc(s,p);
    console.log('DETAILED_WALL',s.id,['floating .5m','embedded .5m','beside wall'][i],check);
    expect(check?.status,s.id+' mutation '+i).toBe('fail');
  }
  expect(wc(s,{...s,parody:{...s.parody,hostBuildingId:'bad-host'}})?.status).toBe('fail');
 }
}, 30_000); // Checks real delivered near facade geometry for every mutation; can exceed 5 s on a busy PC.
it('photo-backed ZWE pylon is grounded, has exact solid base and no unsupported floating far body',()=>{
 const s=posts.find(s=>s.id==='parody-zve')!;expect(s.mount).toBe('posts');
 expect(s.parody.hostBuildingId).toBeUndefined();
 expect(s.parody.far.position).toEqual([]);
 const g=makeParodyMeshGeometry(s,'near'),bounds=g.boundingBox!;
 expect(bounds.min.y).toBeCloseTo(s.parody.baseY,4);
 expect(bounds.max.y-bounds.min.y).toBeCloseTo(2,4);
 expect(parodySolid(s).footprints).toHaveLength(1);
 g.dispose();
 const buildings=JSON.parse(fs.readFileSync('assets/world/buildings/buildings.json','utf8')).buildings;
 const signs=parseSignsAsset(raw).signs;
 const results=checkPlacement({root:process.cwd(),type:'sign',original:s,effective:s,buildings,signs});
 for(const name of ['terrain','roads','lod2','replacements','signs','vegetation','props_station'])expect(results.find(c=>c.check===name)?.status,name).toBe('pass');
});

it('Arena outward shift by exactly 0.12m exceeds its wall gap allowance',()=>{
 const s=walls.find(s=>s.id==='parody-arena')!;
 expect(wallCheck(s,s)?.status).toBe('pass');
 const shifted={...s,x:s.x+.12*Math.sin(s.yaw),z:s.z+.12*Math.cos(s.yaw)};
 const result=wallCheck(s,shifted);
 console.log('ARENA_FLOAT_012',result);
 expect(result?.status).toBe('fail');
});
it('mirrored-X near position reverses winding and fails detailed wall certification',()=>{
 for(const s of walls){
  const mirrored={...s,parody:{...s.parody,near:{...s.parody.near,position:s.parody.near.position.map((v,i)=>i%3===0?-v:v)}}};
  const result=wallCheck(s,mirrored);
  console.log('MIRRORED_X',s.id,result);
  expect(result?.status,s.id).toBe('fail');
  expect(result?.detail).toContain('winding');
  const recomputed={...mirrored,parody:{...mirrored.parody,near:{...mirrored.parody.near,
   normal:s.parody.near.normal.map((v,i)=>i%3===0?v:-v)}}};
  expect(wallCheck(s,recomputed)?.status,s.id+' mirrored with recomputed normals').toBe('fail');
 }
});
it('a facade sign can use any actual detailed building host declared in the registry',()=>{
 const s=walls[0];
 const host=buildings.find(b=>b.id==='library');
 expect(host?.detailedGlb).toBeTruthy();
 const other={...s,parody:{...s.parody,hostBuildingId:host.id}};
 expect(validParody(other,heights,detailedBuildingIds)).toBe(true);
 expect(partitionCampusSigns([other],heights,detailedBuildingIds).parodies).toEqual([other]);
 expect(validParody({...other,parody:{...other.parody,hostBuildingId:'bad-host'}},heights,detailedBuildingIds)).toBe(false);
});

it('full facade placement checks catch a non-wall switch-distance regression',()=>{
 for(const s of walls){
  const mutated={...s,parody:{...s.parody,switchDistanceM:171}};
  const checks=runPlacement(s,mutated);
  expect(checks.find(c=>c.check==='wall')?.status).toBe('pass');
  expect(checks.find(c=>c.check==='switch_distance')?.status).toBe('fail');
  expect(checks.filter(c=>c.status!=='pass').map(c=>c.check)).toContain('switch_distance');
 }
});
it('offline placement provenance and host selection follow data, not approved SVG ID',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'parody-placements-'));
 try{
  fs.mkdirSync(path.join(root,'data/signs'),{recursive:true});
  fs.cpSync('data/signs/parody',path.join(root,'data/signs/parody'),{recursive:true});
  fs.mkdirSync(path.join(root,'assets/world/buildings'),{recursive:true});
  fs.copyFileSync('assets/world/buildings/buildings.json',path.join(root,'assets/world/buildings/buildings.json'));
  fs.mkdirSync(path.join(root,'assets/world/campus/chunks/c_2033_21598'),{recursive:true});
  for(const name of ['manifest.json','chunks/c_2033_21598/buildings.json'])fs.copyFileSync(path.join('assets/world/campus',name),path.join(root,'assets/world/campus',name));

  const c=structuredClone(config),p=c.entries.find(p=>p.id==='arena');
  p.hostBuildingId='library';
  p.placementMethod='approved schematic and campus geometry estimate';
  const file=path.join(root,'data/signs/parody/placements.json');
  fs.writeFileSync(file,JSON.stringify(c));
  const other=buildParodies(root).find(s=>s.id==='parody-arena');
  expect(other.parody.hostBuildingId).toBe('library');
  expect(other.position.method).toBe(p.placementMethod);
  expect(validParody(other,heights,detailedBuildingIds)).toBe(true);
  p.hostBuildingId='bad-host';fs.writeFileSync(file,JSON.stringify(c));
  expect(()=>buildParodies(root)).toThrow('Missing detailed host');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
it('certified per-sign wall gap allowance cannot be raised by a placement proposal',()=>{
 const s=walls.find(s=>s.id==='parody-arena')!;
 expect(wallCheck(s,{...s,parody:{...s.parody,maxWallGapM:.15}})?.status).toBe('fail');
 expect(wallCheck(s,{...s,parody:{...s.parody,maxWallGapM:.16}})?.status).toBe('fail');
 const {hostBuildingId,maxWallGapM,...legacy}=s.parody;
 expect(wallCheck(s,{...s,parody:legacy})?.status).toBe('fail');
});

it('FKFZ exact LoD2 host, continuous backing, gap and winding; never appears without actual kept host',()=>{
 const s=records.find(s=>s.id==='parody-fkfs')!;
 expect(s.parody.lod2HostId).toBe('DEBW_5221000c6K7');
 expect(s.parody.hostBuildingId).toBeUndefined();expect(s.parody.far.position).toEqual([]);
 expect(parodySolid(s)).toEqual({colliders:[],footprints:[]});
 const base=wallCheck(s,s);expect(base?.status).toBe('pass');expect(base?.detail).toContain('0.040..0.040');
 const n=[Math.sin(s.yaw),Math.cos(s.yaw)],t=[Math.cos(s.yaw),-Math.sin(s.yaw)];
 for(const delta of [-.08,.02])expect(wallCheck(s,{...s,x:s.x+delta*n[0],z:s.z+delta*n[1]})?.status).toBe('fail');
 expect(wallCheck(s,{...s,x:s.x+10*t[0],z:s.z+10*t[1]})?.status).toBe('fail');
 expect(wallCheck(s,{...s,parody:{...s.parody,baseY:28.5}})?.status).toBe('fail');
 expect(wallCheck(s,{...s,parody:{...s.parody,lod2HostId:'DEBW_5221000Qzwd'}})?.status).toBe('fail');
 expect(wallCheck(s,{...s,parody:{...s.parody,maxWallGapM:.15}})?.status).toBe('fail');
 expect(wallCheck(s,{...s,parody:{...s.parody,near:{...s.parody.near,position:s.parody.near.position.map((v,i)=>i%3===0?-v:v)}}})?.status).toBe('fail');
 const clearance=runPlacement(s,s).find(c=>c.check==='vertical_clearance');expect(clearance?.status).toBe('pass');expect(clearance?.detail).toContain('27.');
 const layer=createSignsLayerFromParts([],new THREE.MeshStandardMaterial(),0,110,[s],'mobile');
 const chunk={id:'c_2033_21598',originX:250,originZ:-750,size:250,stride:1 as const};
 expect(layer.mount({...chunk,keptLod2Ids:new Set(['DEBW_5221000Qzwd'])})).toBeNull();
 const mounted=layer.mount({...chunk,keptLod2Ids:new Set([s.parody.lod2HostId!])})!;
 layer.update(s.x,s.z,1);expect(mounted.getObjectByName(s.id+':near')?.visible).toBe(true);
 layer.unmount(chunk.id);expect(layer.mount(chunk)).toBeNull();layer.dispose();
}, 30_000); // Reads the actual LoD2 host and verifies the delivered geometry and runtime attachment; can exceed 5 s on a busy PC.
