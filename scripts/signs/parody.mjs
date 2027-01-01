import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {compileParodySvg,buildParodyGeometry,PARODY_CAPS} from './parody-mesh.mjs';
export const PARODY_SOURCE='data/signs/parody';
const APPROVED_SHA = Object.freeze({
  "hdm-lawn": "4e84b17833aa65323ff43b5eaffdeed533b6dff8dee9476a482d81e870579fbe",
  "hlrs": "d5eeea1b0d023fb730e9ef8acb33562c16c8b5c857b09ff03ea4dac3c41d8ada",
  "fkfs": "2461d5784e5f2766409bb882dff99ef569a20b0534819e111187cefcbb93de68",
  "arena": "bdf83c6144e31e45d9a75b4b32757da5e4f244ef19b4114c7f774edcfe790ae7",
  "hdm-strip": "f66a029517a0622b328f0c4be06455a6c7e1e756fb372606ba27f90612d920dc",
  "zve": "0a3cdf3a39baa64430ceb904e1c18833ea59af64ce9a4ab9e39d29cc12013ede"
});
const hash=p=>crypto.createHash('sha256').update(p).digest('hex');
export function buildParodies(root){
 const sourceDir=path.join(root,PARODY_SOURCE),config=JSON.parse(fs.readFileSync(path.join(sourceDir,'placements.json'),'utf8'));
 if(config.approvedZipSha256!=='e91fe2b6e7f4bba00aa523e810208f517bc88789fcfde0ce3a11474892a73878')throw Error('Approved parody ZIP checksum changed');
 if(config.entries.length!==6||new Set(config.entries.map(e=>e.id)).size!==6)throw Error('Expected six distinct approved SVGs');
 const detailedHosts=new Set(JSON.parse(fs.readFileSync(path.join(root,'assets/world/buildings/buildings.json'),'utf8')).buildings
  .filter(b=>typeof b.detailedGlb==='string'&&/^models\/[a-zA-Z0-9_-]+\.glb\.gz$/.test(b.detailedGlb)).map(b=>b.id));
 const manifest=JSON.parse(fs.readFileSync(path.join(root,'assets/world/campus/manifest.json'),'utf8'));
 const detailedLod2Ids=new Set(JSON.parse(fs.readFileSync(path.join(root,'assets/world/buildings/buildings.json'),'utf8')).buildings.flatMap(b=>b.hideLod2Ids));
 const isLod2Host=p=>{
   if(typeof p.lod2HostId!=='string'||detailedLod2Ids.has(p.lod2HostId))return false;
   const owner=manifest.chunks.find(c=>p.x>=c.worldPosition[0]&&p.x<c.worldPosition[0]+manifest.chunkSize&&p.z>=c.worldPosition[2]&&p.z<c.worldPosition[2]+manifest.chunkSize);
   if(!owner)return false;
   return JSON.parse(fs.readFileSync(path.join(root,'assets/world/campus',owner.buildings.file),'utf8')).buildings.some(b=>b.id===p.lod2HostId);
 };
 const active=[];
 for(const p of config.entries){
  const svg=fs.readFileSync(path.join(sourceDir,p.id+'.svg'));
  if(p.svgSha256!==APPROVED_SHA[p.id]||hash(svg)!==APPROVED_SHA[p.id])throw Error('Approved SVG changed: '+p.id);
  const compiled=compileParodySvg(p.id,svg.toString('utf8')),near=buildParodyGeometry(compiled,p),far=buildParodyGeometry(compiled,{...p,lod:'far'});
  if(near.position.length/9!==PARODY_CAPS[p.id])throw Error('Approved triangle count mismatch: '+p.id);
  if(!p.enabled)continue;
  if(![p.x,p.z,p.yaw,p.baseY,p.accuracyM,p.switchDistanceM,p.switchDistanceMobileM].every(Number.isFinite)||p.switchDistanceMobileM>=p.switchDistanceM)throw Error('Invalid enabled placement '+p.id);
  if(!['photo and detailed building geometry estimate','approved schematic and campus geometry estimate'].includes(p.placementMethod))throw Error('Invalid placement method '+p.id);
  if(p.mount==='posts'&&(!Array.isArray(p.footprint)||p.footprint.length<3||p.hostBuildingId!==undefined||p.lod2HostId!==undefined||p.maxWallGapM!==undefined))throw Error('Invalid solid footprint placement '+p.id);
  if(p.mount==='facade'&&((p.lod2HostId!==undefined?(p.hostBuildingId!==undefined||!isLod2Host(p)):!detailedHosts.has(p.hostBuildingId))||!p.hideFar||!Number.isFinite(p.maxWallGapM)||p.maxWallGapM<=0||p.maxWallGapM>.15||p.footprint?.length))throw Error('Missing detailed host, wall gap limit or unsafe distant sign '+p.id);
  if(!['posts','facade'].includes(p.mount))throw Error('Unsupported placement mount '+p.id);
  const yMax=Math.max(...near.position.filter((_,i)=>i%3===1));
  active.push({id:'parody-'+p.id,type:'parody_mesh',x:p.x,z:p.z,yaw:p.yaw,facing:'estimated',mount:p.mount,width:p.width,height:p.height,totalHeight:+yMax.toFixed(5),colours:{},position:{method:p.placementMethod,accuracyM:p.accuracyM},panels:[],
   parody:{sourceSha256:p.svgSha256,baseY:p.baseY,near,far,footprint:p.footprint??[],switchDistanceM:p.switchDistanceM,switchDistanceMobileM:p.switchDistanceMobileM,...(p.mount==='facade'?{...(p.lod2HostId?{lod2HostId:p.lod2HostId}:{hostBuildingId:p.hostBuildingId}),maxWallGapM:p.maxWallGapM}:{}),...(p.replaceSignId?{replaceSignId:p.replaceSignId}:{})}});
 }
 return active;
}
