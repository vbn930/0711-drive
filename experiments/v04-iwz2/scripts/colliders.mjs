import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {coreGrid,origin,rotationDeg,lod2Ids,halls,bottom} from './model.mjs';
import {terrainAt,canonicalColliderText,inside,clearance} from '../../v04-iwz1/scripts/colliders.mjs';
import {turn} from '../../../tools/building-kit/lib/views.js';
const root=fileURLToPath(new URL('../../../',import.meta.url));
export {terrainAt,canonicalColliderText,inside};
export const round=n=>+n.toFixed(3);
export const local=(x,z)=>{const [a,,b]=turn([x-origin[0],0,z-origin[2]],-rotationDeg);return [round(a),round(b)];};
export const world=(x,z)=>{const [a,,b]=turn([x,0,z],rotationDeg);return [a+origin[0],b+origin[2]];};
const d=JSON.parse(fs.readFileSync(root+'assets/world/colliders.json','utf8'));
const records=d.footprints.flatMap(([i,rs])=>rs.map(r=>({id:d.ids[i],points:Array.from({length:r.length/2},(_,j)=>local(r[2*j],r[2*j+1]))})));
export const originalFootprints=()=>records.filter(r=>lod2Ids.includes(r.id));
export function coreTileOutlines(){
 const {xs,zs,nx,nz,H}=coreGrid(),used=new Uint8Array(H.length),out=[];
 for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
  const index=j*nx+i;if(!H[index]||used[index])continue;
  let e=i+1;while(e<nx&&H[j*nx+e]&&!used[j*nx+e])e++;
  let f=j+1;while(f<nz&&Array.from({length:e-i},(_,k)=>H[f*nx+i+k]&&!used[f*nx+i+k]).every(Boolean))f++;
  for(let z=j;z<f;z++)for(let x=i;x<e;x++)used[z*nx+x]=1;
  out.push([[xs[i],zs[j]],[xs[e],zs[j]],[xs[e],zs[f]],[xs[i],zs[f]]]);
 }
 return out;
}
export function modelOutlines(){return [...coreTileOutlines(),...halls.map(h=>h.ring)];}
export function collisionData(){
 const outlines=modelOutlines(),near=records.filter(r=>!lod2Ids.includes(r.id)).map(r=>r.points).concat(outlines),before=records.map(r=>r.points);
 const probes=[{name:'east side candidate',points:[[45,-34],[45,-4]]},{name:'north edge candidate',points:[[-42,-42],[42,-42]]}].map(r=>{
  let pref=Infinity,next=Infinity,min=Infinity,n=0;
  let [a,b]=r.points,k=Math.ceil(Math.hypot(a[0]-b[0],a[1]-b[1])/.25);
  for(let i=0;i<=k;i++){let p=a.map((v,j)=>v+(b[j]-v)*i/k);pref=Math.min(pref,clearance(p,before));next=Math.min(next,clearance(p,near));min=Math.min(min,terrainAt(...world(...p)));n++;}
  return {...r,samples:n,fallbackClearanceM:round(pref),modelClearanceM:round(next),minimumTerrainY:round(min),qualification:'planar candidate only, not verified legal or car-accessible'};
 });
 return {schema:'0711-iwz2-collision-proposal/1',origin,rotationDeg,lod2Ids,colliders:{outlines,circles:[]},fallbackOriginalFootprints:originalFootprints(),probes,notes:['Three target source bodies only. Southern QyJT remains unassigned; IWZ I QyCg/QyM7 excluded.','Candidate outline tiles plus hall rings are model-derived, no runtime registration or proposed car route through entrances.','Other LoD2 colliders retained in probes.']};
}
