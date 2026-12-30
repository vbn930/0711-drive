import fs from 'node:fs';
import {zones,groundedZones,isElevated,groundAt} from './model.mjs';
import {makeFrame,toXZ} from '../../../tools/building-kit/parts/frame.js';
const round=n=>+n.toFixed(6),rect=(x0,x1,z0,z1)=>[[x0,z0],[x1,z0],[x1,z1],[x0,z1]];
const contains=(p,r)=>{let hit=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[2]>p[1])!==(b[2]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[2])/(b[2]-a[2])+a[0])hit=!hit;}return hit;};
export function colliderData(){
 const outlines=groundedZones.map(q=>q.ring.map(([x,,z])=>[x,z]));
 const cf=makeFrame(31.3,-86.5,Math.PI/2),pf=makeFrame(42.55,-39.5,-Math.PI/2);
 const map=(f,r)=>r.map(([u,d])=>toXZ(f,u,d).map(round));
 outlines.push(rect(31.55,34.4,-86.5,-77.8),map(cf,rect(0,8.7,.03,.20)),map(pf,rect(.30,5.5,-1,.04)));
 const circles=[];
 for(const z of zones.filter(z=>isElevated(z)&&[27,41,81,136,154,161].includes(z.id))){
  const xs=z.ring.map(v=>v[0]),zs=z.ring.map(v=>v[2]),miX=Math.min(...xs),maX=Math.max(...xs),miZ=Math.min(...zs),maZ=Math.max(...zs);
  const lines=[maX-.55];if(z.id===136)lines.push(miX+.29);
  for(const x of lines){const f=makeFrame(x,miZ,Math.PI/2),n=Math.max(1,Math.floor((maZ-miZ)/7.5));const at=Array.from({length:n},(_,i)=>1.2+(maZ-miZ-2.4)*(i+.35)/n).filter(u=>contains(toXZ(f,u,0),z.ring)&&Number.isFinite(groundAt(...toXZ(f,u,0))));for(const u of at)circles.push([...toXZ(f,u,0).map(round),.15]);}
 }
 for(const u of [.72,8])circles.push([...toXZ(cf,u,3.50).map(round),.125]);
 return {ground:{outlines,circles},source:'HdM source roof cells and matching recessed ground masses, entrance, support columns; elevated cells clear of car-height band, full existing north pass-through corridor stays open.'};
}
export function buildColliders(check){const f=new URL('../glb/game-colliders.json',import.meta.url),s=JSON.stringify(colliderData(),null,2)+'\n';if(check){if(!fs.existsSync(f)||fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n')!==s)throw Error('HdM game-colliders.json differs');}else fs.writeFileSync(f,s);}
