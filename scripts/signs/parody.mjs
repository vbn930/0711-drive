import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {compileParodySvg,buildParodyGeometry,PARODY_CAPS} from './parody-mesh.mjs';
export const PARODY_SOURCE='data/signs/parody';
const APPROVED_SHA = Object.freeze({
  "hdm-lawn": "4e84b17833aa65323ff43b5eaffdeed533b6dff8dee9476a482d81e870579fbe",
  "hlrs": "d5eeea1b0d023fb730e9ef8acb33562c16c8b5c857b09ff03ea4dac3c41d8ada",
  "fkfs": "2461d5784e5f2766409bb882dff99ef569a20b0534819e111187cefcbb93de68",
  "arena": "110a320302928cce01513ea67d3bedeaee800065b7b944cfaf0681bd32d47715",
  "hdm-strip": "f0039eba5c11820810a1f28060f4ba05981f637c5844ec93f57953e43007a8c3",
  "zve": "0a3cdf3a39baa64430ceb904e1c18833ea59af64ce9a4ab9e39d29cc12013ede"
});
const hash=p=>crypto.createHash('sha256').update(p).digest('hex');
export function buildParodies(root){
 const sourceDir=path.join(root,PARODY_SOURCE),config=JSON.parse(fs.readFileSync(path.join(sourceDir,'placements.json'),'utf8'));
 if(config.approvedZipSha256!=='e91fe2b6e7f4bba00aa523e810208f517bc88789fcfde0ce3a11474892a73878')throw Error('Approved parody ZIP checksum changed');
 if(config.entries.length!==6||new Set(config.entries.map(e=>e.id)).size!==6)throw Error('Expected six distinct approved SVGs');
 const active=[];
 for(const p of config.entries){
  const svg=fs.readFileSync(path.join(sourceDir,p.id+'.svg'));
  if(p.svgSha256!==APPROVED_SHA[p.id]||hash(svg)!==APPROVED_SHA[p.id])throw Error('Approved SVG changed: '+p.id);
  const compiled=compileParodySvg(p.id,svg.toString('utf8')),near=buildParodyGeometry(compiled,p),far=buildParodyGeometry(compiled,{...p,lod:'far'});
  if(near.position.length/9!==PARODY_CAPS[p.id])throw Error('Approved triangle count mismatch: '+p.id);
  if(!p.enabled)continue;
  if(![p.x,p.z,p.yaw,p.baseY,p.accuracyM,p.switchDistanceM,p.switchDistanceMobileM].every(Number.isFinite)||p.switchDistanceMobileM>=p.switchDistanceM)throw Error('Invalid enabled placement '+p.id);
  if(p.mount==='posts'&&(!Array.isArray(p.footprint)||p.footprint.length<3))throw Error('Missing solid footprint '+p.id);
  const yMax=Math.max(...near.position.filter((_,i)=>i%3===1));
  active.push({id:'parody-'+p.id,type:'parody_mesh',x:p.x,z:p.z,yaw:p.yaw,facing:'estimated',mount:p.mount,width:p.width,height:p.height,totalHeight:+yMax.toFixed(5),colours:{},position:{method:'approved schematic and campus geometry estimate',accuracyM:p.accuracyM},panels:[],
   parody:{sourceSha256:p.svgSha256,baseY:p.baseY,near,far,footprint:p.footprint??[],switchDistanceM:p.switchDistanceM,switchDistanceMobileM:p.switchDistanceMobileM,...(p.replaceSignId?{replaceSignId:p.replaceSignId}:{})}});
 }
 return active;
}
