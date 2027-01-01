#!/usr/bin/env node
// Real committed world/roads, deterministic virtual 60/30Hz frame cadence.
// Network payloads are local JSON and textures/GPU upload are stubs: actual
// terrain + road CPU work is measured, not real GPU/driver frame performance.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as THREE from 'three';
import {ChunkStreamer} from '../../src/world3d/streamer.ts';
import {decodeHeightsPack} from '../../src/world3d/loader.ts';
import {createTerrainHeightSampler} from '../../src/world3d/heightSampler.ts';
import {distanceToChunkXZ} from '../../src/world3d/coords.ts';
import {createRoadLayer,parseCampusRoadsAsset} from '../../src/layers/roadLayer.ts';
import {createGroundPlan,parseBuildingsData} from '../../src/buildings3d/data.ts';
import {parseChunkBuildings} from '../../src/world3d/chunkBuildingsCodec.ts';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const manifest=read('assets/world/campus/manifest.json'),route=read('assets/world/campus/route.json'),size=manifest.chunkSize;
const textureManifest=read('experiments/campus/fixtures/textures/textures.json');
const pack=fs.readFileSync('assets/world/campus/heights.bin');
const terrain=decodeHeightsPack(pack.buffer.slice(pack.byteOffset,pack.byteOffset+pack.byteLength),manifest.heightsPack,manifest.chunks);
const heights=createTerrainHeightSampler(manifest.chunks,terrain,size);
const roads=parseCampusRoadsAsset(read('assets/world/roads.json')),plan=createGroundPlan(parseBuildingsData(read('assets/world/buildings/buildings.json')).ground);
const buildings=new Map(manifest.chunks.map(c=>[c.id,parseChunkBuildings(fs.readFileSync('assets/world/campus/'+c.buildings.file,'utf8'))]));
const baseline=process.argv.includes('--baseline-entry');
const reportOnly=process.argv.includes('--measure-only');
const origin={x:150,z:-45},station={x:-185,z:-45};
const nearRadius=80; // mobile, reduced view scale: same clamp used in streamer.
const motion={vx:0,vz:0};
const later=()=>new Promise(r=>setImmediate(r));
const tileAt=({x,z})=>manifest.chunks.find(c=>{
 const [ox,,oz]=c.worldPosition;return x>=ox&&x<ox+size&&z>=oz&&z<oz+size;
});
const visible=o=>!!o&&o.visible&&(!o.parent||visible(o.parent));
const distance=(c,p)=>distanceToChunkXZ(p.x,p.z,c.worldPosition,size);

function harness(fps,cpuCadenceFrames=0) {
 let time=0,frame=0,longest=0,longestCallback=0,longestUpdate=0;
 const queue=[];
 const schedule=(cb,cpu=false)=>{
  const next=(Math.floor((time+1e-6)/(1000/fps))+1)*(1000/fps);
  // Stress mode models a starved CPU work pump without changing the real
  // road generator or geometry: ordinary render callbacks keep their cadence.
  queue.push({at:cpu?(cpuCadenceFrames?time+cpuCadenceFrames*1000/fps:Math.min(next,time+16)):next,cb});
 };
 const facade={materials:new Map(Object.keys(textureManifest.textures).map(k=>[k,new THREE.MeshStandardMaterial()])),estimatedGpuBytes:0,dispose(){}};
 const streamer=new ChunkStreamer({manifestUrl:'/world/campus/manifest.json',manifest,route,texturesManifest:textureManifest,facadeLib:facade,profile:'mobile',maxAnisotropy:2,
  preloadedTerrains:terrain,loadChunkDataFn:async(_url,c)=>({terrainHeights:terrain.get(c.id),buildings:buildings.get(c.id),bytesLoaded:c.buildings.bytes}),loadTextureFn:async()=>({texture:new THREE.Texture(),gpuBytes:1}),
  nextFrame:cb=>schedule(cb),nextRoadCpuFrame:cb=>schedule(cb,true),preparer:{uploadTexture(){},uploadObjects(){},dispose(){}},now:()=>time,
 });
 streamer.addLayer(createRoadLayer(roads,heights,plan));
 streamer.setViewDistanceScale(.55);
 const cpu=(f,isUpdate=false)=>{
  const a=performance.now();f();const dt=performance.now()-a;
  longest=Math.max(longest,dt);if(isUpdate)longestUpdate=Math.max(longestUpdate,dt);else longestCallback=Math.max(longestCallback,dt);
 };
 const update=(p,v=motion)=>cpu(()=>streamer.update(p.x,p.z,v),true);
 async function next(p,v=motion,skipUpdate=()=>false){
  await later();
  const end=(frame+1)*1000/fps;
  let n=0;
  while(queue.length){
   queue.sort((a,b)=>a.at-b.at);if(queue[0].at>end+1e-6)break;
   const {at,cb}=queue.shift();time=Math.max(time,at);cpu(cb);await later();
   if(++n>1e4)throw Error('event pump stuck');
  }
  time=end;frame++;if(p&&!skipUpdate())update(p,v);
  await later();
 }
 async function wait(promise,p){
  let done=false,error;promise.then(()=>done=true,e=>{done=true;error=e;});
  let frames=0;while(!done){if(++frames>1000)throw Error('settling timed out');await next(p,motion,()=>done);}
  if(error)throw error;
  return frames;
 }
 async function settle(p){
  let quiet=0;for(let i=0;i<1000;i++){
   await next(p);
   quiet=streamer.inFlightCount===0&&streamer.preparingCount===0&&queue.length===0?quiet+1:0;
   if(quiet>=3)return;
  }
  throw Error('idle timed out');
 }
 const isFine=c=>{
  const m=streamer.root.getObjectByName(c.id+'_terrain');return !!m&&m.geometry.getAttribute('position').count>5000;
 };
 const hasVisibleAsphalt=c=>visible(streamer.root.getObjectByName('road-asphalt:'+c.id));
 const nearFine=p=>manifest.chunks.filter(c=>distance(c,p)<=nearRadius).every(isFine);
 const status=p=>{
  const t=tileAt(p);return {tile:t?.id,nearFine:nearFine(p),fine:!!t&&isFine(t),asphalt:!!t&&hasVisibleAsphalt(t)};
 };
 const resetMeasure=()=>{longest=0;longestCallback=0;longestUpdate=0;};
 const metrics=()=>({longestCpuStepMs:+longest.toFixed(3),longestScheduledCallbackMs:+longestCallback.toFixed(3),longestUpdateMs:+longestUpdate.toFixed(3)});
 return {streamer,next,update,wait,settle,isFine,status,nearFine,resetMeasure,metrics,dispose(){streamer.disposeAll();for(const m of facade.materials.values())m.dispose();}};
}

async function stationaryCase(fps,kind){
 const h=harness(fps);
 try{
  let preload=null;
  if(kind!=='first-start'){
   h.update(origin);await h.settle(origin);preload=h.status(station);
   assert.equal(preload.fine,false,'station must start as a resident coarse tile');
   assert.ok(h.streamer.getLoadedChunkIds().includes(preload.tile),'coarse tile must be resident');
  }
  h.resetMeasure();
  let prepareFrames=0;
  // First playable start and fast travel use the actual readiness API in
  // both revisions. The older direct-reposition entry point did not call it;
  // --baseline-entry reproduces that code path, not an artificial delay.
  if(kind!=='direct-reposition'||!baseline){
   prepareFrames=await h.wait(h.streamer.ensureLoaded(station.x,station.z),kind==='first-start'?null:origin);
  }
  const readyState=h.status(station);
  h.update(station);
  let frame=0,missing=0;
  const first=h.status(station);
  for(;frame<1000;frame++){
   const s=h.status(station);
   if(s.nearFine&&s.asphalt)break;
   if(!s.asphalt)missing++;
   await h.next(station);
  }
  assert.ok(frame<1000,'arrival did not finish');
  return {fps,case:kind,preload,readyState,first,prepareFrames,untilAllNearFineFrames:frame,framesWithoutRoad:missing,secondsWithoutRoad:+(missing/fps).toFixed(4),...h.metrics()};
 }finally{h.dispose();}
}

async function corner(fps,direction,cpuCadenceFrames=0){
 const h=harness(fps,cpuCadenceFrames);
 try{
  const [dx,dz]=direction,speed=200/3.6;
  const a={x:-250-dx*70,z:-dz*70},b={x:-250+dx*70,z:dz*70};
  const len=Math.hypot(b.x-a.x,b.z-a.z),v={vx:(b.x-a.x)/len*speed,vz:(b.z-a.z)/len*speed};
  h.update(a);await h.settle(a);h.resetMeasure();
  const samples=[];let entered=false,missing=0,entryFrame=null,firstRoadFrame=null;
  const target=tileAt(b);assert.ok(target);
  assert.equal(h.isFine(target),false,'corner target starts coarse');
  const end=Math.ceil(len/speed*fps)+fps*12;
  for(let i=0;i<=end;i++){
   const t=Math.min(len/speed,i/fps),p={x:a.x+v.vx*t,z:a.z+v.vz*t};
   await h.next(p,v);
   const s=h.status(p);
   if(s.tile===target.id){
    if(!entered){entered=true;entryFrame=i;}
    if(!s.asphalt)missing++;
    else if(firstRoadFrame===null)firstRoadFrame=i;
   }
   samples.push({frame:i,x:p.x,z:p.z,tile:s.tile,nearFine:s.nearFine,asphalt:s.asphalt});
   if(i>=Math.ceil(len/speed*fps)&&entered&&firstRoadFrame!==null)break;
  }
  assert.ok(entered&&firstRoadFrame!==null,'corner did not enter a paved tile');
  return {fps,case:'200-kmh-corner',cpuCadenceFrames,direction:direction.join(','),target:target.id,entryFrame,firstRoadFrame,framesWithoutRoad:missing,secondsWithoutRoad:+(missing/fps).toFixed(4),...h.metrics(),samples};
 }finally{h.dispose();}
}
const rows=[];
for(const fps of [60,30]){
 for(const kind of ['fast-travel','direct-reposition','first-start'])rows.push(await stationaryCase(fps,kind));
 for(const direction of [[1,1],[-1,-1],[1,-1],[-1,1]])rows.push(await corner(fps,direction));
 // A controlled four-frame CPU-pump starvation proves urgency instead of
 // relying on machine-dependent normal road build times.
 rows.push(await corner(fps,[1,-1],4));
}
const summary=rows.map(({samples,...row})=>row);
const out=process.argv.includes('--out')?process.argv[process.argv.indexOf('--out')+1]:'output/road-arrival.json';
fs.mkdirSync(path.dirname(out),{recursive:true});
fs.writeFileSync(out,JSON.stringify({baselineEntry:baseline,rows},null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
if(!reportOnly){
 for(const r of rows){
  assert.equal(r.framesWithoutRoad,0,r.case+' '+r.fps+'Hz');
  if(r.case!=='200-kmh-corner'){
   assert.equal(r.readyState.nearFine,true,r.case+' arrival readiness');
   assert.equal(r.first.nearFine,true,r.case+' first visible frame');
  }
 }
}
