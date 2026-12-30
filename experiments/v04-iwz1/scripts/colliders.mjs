import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {coreGrid,hallOutline,origin,rotationDeg,lod2Ids,rectangles,specialOutlines} from './model.mjs';
import {sampleTerrainHeight} from '../../../src/world3d/terrain.ts';
import {decodeHeightsPackI16} from '../../../src/world3d/heightsCodec.ts';
import {turn} from '../../../tools/building-kit/lib/views.js';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const file=fileURLToPath(new URL('../colliders.json',import.meta.url));
export const canonicalColliderText=text=>text.replace(/\r\n/g,'\n');
// Use the runtime DGM decoder/sampler rather than the kit's older bilinear
// terrainAt, so the generated collision report is identical with or without
// the optional KITREVIEW patch.
const manifest=JSON.parse(fs.readFileSync(root+'assets/world/campus/manifest.json','utf8'));
const packed=fs.readFileSync(root+'assets/world/campus/heights.bin');
const decoded=decodeHeightsPackI16(packed.buffer.slice(packed.byteOffset,packed.byteOffset+packed.byteLength),manifest.heightsPack,manifest.chunks);
export function terrainAt(x,z){
 const c=manifest.chunks.find(({worldPosition:[cx,,cz]})=>x>=cx&&x<=cx+manifest.chunkSize&&z>=cz&&z<=cz+manifest.chunkSize);
 if(!c)return NaN;
 const t=c.terrain;
 const grid=decoded.get(c.id);
 if(!grid)return NaN;
 return sampleTerrainHeight(Float32Array.from(grid,v=>v*t.scale+t.offset),t.width,t.height,t.spacing,x-c.worldPosition[0],z-c.worldPosition[2]);
}
const d=JSON.parse(fs.readFileSync(root+'assets/world/colliders.json','utf8'));
export const round=(n)=>+n.toFixed(3);
export const local=(x,z)=>{const [a,,b]=turn([x-origin[0],0,z-origin[2]],-rotationDeg);return [round(a),round(b)];};
export const world=(x,z)=>{const [a,,b]=turn([x,0,z],rotationDeg);return [a+origin[0],b+origin[2]];};
export const originalFootprints=()=>d.footprints.filter(([i])=>lod2Ids.includes(d.ids[i])).flatMap(([i,rs])=>rs.map(r=>({id:d.ids[i],points:Array.from({length:r.length/2},(_,j)=>local(r[2*j],r[2*j+1]))})));
// Nonoverlapping tile rectangles exactly partition the modeled orthogonal core.
// They never close a courtyard or site passage. A separate low octagonal hall
// shares only an internal overlap with one tile; no fabricated drive opening.
export function coreTileOutlines(){
 const {xs,zs,nx,nz,H}=coreGrid(rectangles),used=new Uint8Array(H.length),out=[];
 for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
  const index=j*nx+i;if(!H[index]||used[index])continue;
  let e=i+1;while(e<nx&&H[j*nx+e]&&!used[j*nx+e])e++;
  let f=j+1;while(f<nz&&Array.from({length:e-i},(_,k)=>H[f*nx+i+k]&&!used[f*nx+i+k]).every(Boolean))f++;
  for(let z=j;z<f;z++)for(let x=i;x<e;x++)used[z*nx+x]=1;
  out.push([[xs[i],zs[j]],[xs[e],zs[j]],[xs[e],zs[f]],[xs[i],zs[f]]]);
 }
 
 return out;
}
export function modelOutlines(){return [...coreTileOutlines(),...specialOutlines.map(r=>r.map(p=>[...p])),hallOutline.map(p=>[...p])];}
export function inside(p,ring){
 let yes=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;
}
const distSeg=(p,a,b)=>{const dx=b[0]-a[0],dz=b[1]-a[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz||1)));return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dz);};
export function clearance(p,rings){let min=Infinity;for(const ring of rings){if(inside(p,ring))return 0;for(let k=0;k<ring.length;k++)min=Math.min(min,distSeg(p,ring[k],ring[(k+1)%ring.length]));}return min;}
const nearby=d.footprints.flatMap(([i,rs])=>rs.map(r=>({id:d.ids[i],points:Array.from({length:r.length/2},(_,j)=>local(r[2*j],r[2*j+1]))}))).filter(r=>{const x=r.points.map(p=>p[0]),z=r.points.map(p=>p[1]);return Math.min(...x)<100&&Math.max(...x)>-100&&Math.min(...z)<110&&Math.max(...z)>-90;});
export function routeProbe(points){
 const rings=[...modelOutlines(),...entryPostColliders],orig=nearby.map(r=>r.points),all=nearby.filter(r=>!lod2Ids.includes(r.id)).map(r=>r.points).concat(rings);
 let near=Infinity,fallback=Infinity,minY=Infinity,maxY=-Infinity,maxStep=0,last=null,n=0;
 for(let k=0;k<points.length-1;k++){
  const a=points[k],b=points[k+1],steps=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.25);
  for(let i=0;i<=steps;i++){const p=a.map((v,j)=>v+(b[j]-v)*i/steps),y=terrainAt(...world(...p));n++;near=Math.min(near,clearance(p,all));fallback=Math.min(fallback,clearance(p,orig));minY=Math.min(minY,y);maxY=Math.max(maxY,y);if(last!==null)maxStep=Math.max(maxStep,Math.abs(y-last));last=y;}
 }
 return {samples:n,nearClearanceM:round(near),fallbackClearanceM:round(fallback),terrainY:[round(minY),round(maxY)],maxTerrainStepAtQuarterM:round(maxStep),radius1_02MPlanarOnly:near>1.02&&fallback>1.02};
}
// P1 shows the white entrance canopy on two ground-reaching support posts.
// One local footprint per visible post (0.13 x 0.15 m each); the wall outlines
// stay byte-identical and the 2.53 m gap between posts stays open.
export const entryPostColliders=[
 [[-15.50,73.43],[-15.37,73.43],[-15.37,73.58],[-15.50,73.58]],
 [[-12.84,73.43],[-12.71,73.43],[-12.71,73.58],[-12.84,73.58]],
];
export function collisionData(){
 const outlines=[...modelOutlines(),...entryPostColliders];
 const routes=[
  {name:'west public road approach',points:[[-43.2,-50],[-43.2,30.4]],status:'OSM road centerline candidate'},
  {name:'west recessed pedestrian space',points:[[-43.2,30.4],[-9,30.4]],status:'planar candidate only; NO claim of vehicle access, no OSM road in gap'},
  {name:'east north road approach',points:[[30.4,-65],[30.4,-32]],status:'OSM road centerline candidate'},
 ].map(r=>({...r,probe:routeProbe(r.points)}));
 return {schema:'0711-iwz1-collision-proposal/1',origin,rotationDeg,lod2Ids,colliders:{outlines,circles:[]},fallbackOriginalFootprints:originalFootprints(),routes,notes:[
  'Candidate replacement outlines tile the model core plan and include the faceted stair/panel footprints; inner edges between tiles lie inside solid geometry. Existing fallback LoD2 collider records supplied separately. No production integration performed.',
  'Existing neighbouring building footprints retained in route probes. No passage through solid building modeled; west and south pedestrian entrances visually suggested only.',
  'No verified upper clearance, steps, bollards, props, vegetation, surface access or permission. Planar clearance != driveability.',
  'South artwork location left unoccupied near south entrance; exact artwork position not recreated.'
 ]};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const bytes=JSON.stringify(collisionData(),null,2)+'\n';
 if(process.argv.includes('--check')){if(!fs.existsSync(file)||canonicalColliderText(fs.readFileSync(file,'utf8'))!==bytes){console.error('colliders.json differs');process.exitCode=1;}else console.log('colliders.json identical');}
 else {fs.writeFileSync(file,bytes);console.log('colliders.json generated');}
}
